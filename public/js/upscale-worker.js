/* Melhorar imagem: super-resolução com o Swin2SR, fora da thread da interface. O resultado
 * sai em 2× ou 4×; em 2×, o modo "Foto real" usa um modelo 4× e reduz pela metade, o que dá
 * um 2× mais limpo em fotos com ruído ou compressão.
 * O modelo carregado fica na memória do worker: a página manda as fotos da fila uma depois
 * da outra para o mesmo worker, e só a primeira paga o carregamento.
 * A página manda os pixels (RGBA) e recebe de volta um bloco pronto por vez, que ela
 * mesma encaixa no resultado (e onde recoloca a transparência). Nenhuma imagem é enviada:
 * só o modelo é baixado do Hugging Face, uma vez, e fica no cache do navegador. */
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.0/dist/transformers.min.js';
// Modelos por modo (a página escolhe). `scale` é o quanto o modelo amplia por conta própria.
const MODELS = {
  fast: { id: 'Xenova/swin2SR-lightweight-x2-64', revision: '92a21aca5713f20faf9a87590cdfbdce2e34112c', scale: 2 },
  // Treinado em fotos reais degradadas (ruído, JPG). Arquivo de ~50 MB, bem mais lento sem placa de vídeo.
  real: { id: 'Xenova/swin2SR-realworld-sr-x4-64-bsrgan-psnr', revision: 'd0e9926970c93e472ce2392373d72597fc849027', scale: 4 },
};
// Blocos de 192 px: miolo de 160 px + 16 px de contexto de cada lado. A borda de um bloco
// não tem vizinhos e sai pior, então só o miolo é aproveitado. 192 é múltiplo de 8 (a
// janela de atenção do modelo) e todos os blocos têm o mesmo tamanho, o que evita
// recompilar os shaders do WebGPU a cada bloco.
const CORE = 160, PAD = 16, TILE = CORE + PAD * 2;
// Escala entregue à página: 2× (padrão) ou 4× (só com o modelo que amplia 4×).
let SCALE = 2;
let lib, model, device, current = 'fast';
const post = (message, transfer = []) => self.postMessage(message, transfer);

async function loadModel(key, force) {
  current = key;
  const { id, revision } = MODELS[key];
  post({ type: 'progress', phase: 'load' });
  lib ||= await import(LIB);
  lib.env.allowLocalModels = false;
  // Várias threads no WASM só existem com isolamento de origem; sem ele, uma só.
  lib.env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  let error, gpuReady = false;
  if (!force && navigator.gpu) {
    try { gpuReady = !!await navigator.gpu.requestAdapter(); } catch {}
  }
  // fp32 nos dois casos. O model_fp16.onnx desta revisão falha no ONNX Runtime ("Shape
  // mismatch attempting to re-use buffer" no Slice final) e os quantizados perdem detalhe,
  // que é justamente o que a ferramenta entrega. Com um arquivo só, cair do WebGPU para o
  // WASM também não baixa nada de novo, e o WebGPU não depende de shader-f16.
  for (const candidate of force ? [force] : gpuReady ? ['webgpu', 'wasm'] : ['wasm']) {
    try {
      model = await lib.AutoModelForImageToImage.from_pretrained(id, {
        revision, device: candidate, dtype: 'fp32',
        progress_callback: event => {
          if (event.status === 'progress' && event.total && /\.onnx$/.test(event.file || '')) {
            post({ type: 'progress', phase: 'download', percent: Math.round(event.loaded / event.total * 100) });
          }
        },
      });
      device = candidate; return;
    } catch (err) { error = err; model = null; }
  }
  throw error;
}

// Divide um eixo em blocos. Imagem menor que um bloco: um bloco só, arredondado para
// múltiplo de 8 (o que passar da borda é espelhado).
function spans(length) {
  if (length <= TILE) return [{ start: 0, size: Math.ceil(length / 8) * 8, core0: 0, core1: length }];
  const list = [];
  for (let core = 0; core < length; core += CORE) {
    const start = Math.min(Math.max(core - PAD, 0), length - TILE);
    list.push({ start, size: TILE, core0: core, core1: Math.min(core + CORE, length) });
  }
  return list;
}
const reflect = (i, length) => Math.max(0, i < length ? i : 2 * length - 2 - i);

async function runTile(rgba, width, height, xs, ys) {
  // Entrada: [1, 3, h, w] em 0–1. A média RGB do Swin2SR já está dentro do modelo.
  const w = xs.size, h = ys.size, plane = w * h, input = new Float32Array(plane * 3);
  for (let y = 0; y < h; y++) {
    const row = reflect(ys.start + y, height) * width;
    for (let x = 0; x < w; x++) {
      const p = (row + reflect(xs.start + x, width)) * 4, o = y * w + x;
      input[o] = rgba[p] / 255; input[o + plane] = rgba[p + 1] / 255; input[o + plane * 2] = rgba[p + 2] / 255;
    }
  }
  const tensor = new lib.Tensor('float32', input, [1, 3, h, w]);
  let output;
  try {
    output = await model({ pixel_values: tensor });
    let result = output.reconstruction;
    if (result.type !== 'float32') result = result.to('float32');
    const outWidth = result.dims[3], outPlane = result.dims[2] * outWidth, data = result.data;
    // Recorta só o miolo do bloco. O modelo 4× é reduzido aqui para 2× (média de 2 × 2 pixels).
    const own = MODELS[current].scale, step = own / SCALE, area = step * step;
    const ox = (xs.core0 - xs.start) * own, oy = (ys.core0 - ys.start) * own;
    const tw = (xs.core1 - xs.core0) * SCALE, th = (ys.core1 - ys.core0) * SCALE;
    const pixels = new Uint8ClampedArray(tw * th * 4);
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        let r = 0, g = 0, b = 0;
        for (let dy = 0; dy < step; dy++) {
          for (let dx = 0; dx < step; dx++) {
            const s = (oy + y * step + dy) * outWidth + ox + x * step + dx;
            r += data[s]; g += data[s + outPlane]; b += data[s + outPlane * 2];
          }
        }
        // Falha numérica na placa de vídeo viraria preto sem aviso: melhor refazer no WASM.
        if (Number.isNaN(r + g + b)) throw new Error('Resultado inválido no bloco.');
        const p = (y * tw + x) * 4;
        pixels[p] = r / area * 255; pixels[p + 1] = g / area * 255; pixels[p + 2] = b / area * 255; pixels[p + 3] = 255;
      }
    }
    return { pixels, width: tw, height: th };
  } finally {
    tensor.dispose?.();
    if (output) Object.values(output).forEach(t => t?.dispose?.());
  }
}

// Pixels totalmente transparentes chegam com RGB preto (o canvas guarda cor pré-multiplicada).
// A IA olharia esse preto e escureceria as bordas do objeto: antes, cada pixel transparente
// vizinho de um visível recebe a média das cores ao redor, algumas camadas para fora.
function bleed(rgba, width, height, passes = 8) {
  const n = width * height, known = new Uint8Array(n);
  let missing = 0;
  for (let i = 0; i < n; i++) { if (rgba[i * 4 + 3] > 0) known[i] = 1; else missing++; }
  if (!missing || missing === n) return;
  const next = new Uint8Array(n);
  for (let pass = 0; pass < passes; pass++) {
    next.set(known);
    let changed = false;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (known[i]) continue;
        let r = 0, g = 0, b = 0, count = 0;
        const add = (j) => { if (known[j]) { r += rgba[j * 4]; g += rgba[j * 4 + 1]; b += rgba[j * 4 + 2]; count++; } };
        if (x > 0) add(i - 1);
        if (x < width - 1) add(i + 1);
        if (y > 0) add(i - width);
        if (y < height - 1) add(i + width);
        if (!count) continue;
        rgba[i * 4] = r / count; rgba[i * 4 + 1] = g / count; rgba[i * 4 + 2] = b / count;
        next[i] = 1; changed = true;
      }
    }
    known.set(next);
    if (!changed) break;
  }
}

// O bloco inteiro (miolo + contexto) é transparente? Então o miolo ampliado também é: o alfa
// vem da ampliação comum, que não alcança pixels a 16 px de distância. Dá para pular a IA.
function isEmpty(rgba, width, height, xs, ys) {
  const x1 = Math.min(width, xs.start + xs.size), y1 = Math.min(height, ys.start + ys.size);
  for (let y = ys.start; y < y1; y++) {
    for (let x = xs.start, p = (y * width + x) * 4 + 3; x < x1; x++, p += 4) if (rgba[p]) return false;
  }
  return true;
}

// `skipEmpty`: a página avisa que recoloca a transparência por conta própria; só então os
// blocos totalmente transparentes voltam vazios, sem passar pelo modelo (recortes e logos
// com muito fundo vazio ficam prontos bem mais rápido).
async function upscale({ pixels, width, height, model: wanted, scale, skipEmpty }) {
  const key = MODELS[wanted] ? wanted : 'fast';
  SCALE = scale === 4 && MODELS[key].scale === 4 ? 4 : 2;
  // Trocou de modo: solta o modelo anterior antes de carregar o outro.
  if (model && current !== key) { try { await model.dispose?.(); } catch {} model = null; }
  if (!model) await loadModel(key);
  const rgba = new Uint8ClampedArray(pixels);
  bleed(rgba, width, height);
  const xs = spans(width), ys = spans(height), total = xs.length * ys.length;
  post({ type: 'start', device, total, scale: SCALE });
  let done = 0;
  for (const y of ys) {
    for (const x of xs) {
      let tile;
      if (skipEmpty && isEmpty(rgba, width, height, x, y)) {
        const tw = (x.core1 - x.core0) * SCALE, th = (y.core1 - y.core0) * SCALE;
        tile = { pixels: new Uint8ClampedArray(tw * th * 4), width: tw, height: th };
      } else try { tile = await runTile(rgba, width, height, x, y); }
      catch (err) {
        if (device !== 'webgpu') throw err;
        // A placa de vídeo falhou (memória, driver, fp16): continua no processador a
        // partir deste bloco, sem perder os que já ficaram prontos.
        console.warn('WebGPU falhou; usando WASM.', err);
        try { await model.dispose?.(); } catch {}
        model = null; await loadModel(current, 'wasm');
        post({ type: 'device', device });
        tile = await runTile(rgba, width, height, x, y);
      }
      done++;
      post({ type: 'tile', x: x.core0 * SCALE, y: y.core0 * SCALE, width: tile.width, height: tile.height, pixels: tile.pixels.buffer, done, total }, [tile.pixels.buffer]);
    }
  }
  post({ type: 'done', device });
}

async function handle(data) {
  if (data.type === 'warm') {
    // A página adianta o modelo enquanto a pessoa escolhe os ajustes. Se falhar aqui, fica
    // calado: o pedido de verdade tenta de novo e é ele que avisa.
    try { if (!model) await loadModel(MODELS[data.model] ? data.model : 'fast'); }
    catch (err) { console.warn(err); }
    return;
  }
  const loading = !model;
  try { await upscale(data); }
  catch (err) {
    console.error(err);
    // `fatal`: o modelo nem carregou, então não adianta a página tentar as próximas fotos da fila.
    const fatal = loading && !model;
    post({ type: 'error', fatal, message: fatal
      ? 'Não foi possível carregar o modelo de IA. Verifique a conexão e tente novamente.'
      : 'Não foi possível melhorar a imagem. Tente novamente ou use uma imagem menor.' });
  }
}

// Um pedido por vez, na ordem: o clique em Melhorar pode chegar com o adiantamento em curso.
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  if (data?.type !== 'upscale' && data?.type !== 'warm') return;
  queue = queue.then(() => handle(data));
};
