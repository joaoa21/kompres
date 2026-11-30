/* Inference and edge refinement run off the UI thread. No image upload. */
// Dois níveis de recorte (a página escolhe em `quality`), com o mesmo modelo (BiRefNet lite, 512 px):
//   fast   -> uma passada na imagem inteira.
//   detail -> a passada inteira e mais quatro em recortes ampliados (2 × 2, com sobreposição).
//             Cada recorte dá à IA o dobro de pixels por lado, o que pega fios de cabelo, pelos e
//             objetos finos; a passada inteira continua decidindo o que é objeto e o que é fundo,
//             e os recortes só refinam a faixa de borda. Custa cinco inferências em vez de uma.
// (O BiRefNet lite de 1024 px do onnx-community foi testado e não roda no WebGPU: passa do
//  limite de 16 buffers por shader.)
const MODEL = 'studioludens/birefnet-lite-512';
const REVISION = '4a3c40c36c94093cc1e724d9ea428b8fa4b57dc7';
let lib, model, processor, device;
const status = message => self.postMessage({ type: 'progress', message });
async function loadModel(force) {
  status('Preparando a remoção de fundo… Na primeira vez, o carregamento pode demorar.');
  lib ||= await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.0/dist/transformers.min.js');
  lib.env.allowLocalModels = false;
  lib.env.backends.onnx.wasm.numThreads = 1;
  let error, gpuReady = false;
  if (!force && navigator.gpu) {
    try { const adapter = await navigator.gpu.requestAdapter(); gpuReady = !!adapter?.features.has('shader-f16'); } catch {}
  }
  for (const candidate of force ? [force] : gpuReady ? ['webgpu', 'wasm'] : ['wasm']) {
    try {
      processor ||= await lib.AutoProcessor.from_pretrained(MODEL, { revision: REVISION });
      model = await lib.AutoModel.from_pretrained(MODEL, {
        revision: REVISION, device: candidate, dtype: candidate === 'webgpu' ? 'fp16' : 'fp32',
        progress_callback: event => { if (event.status === 'progress' && event.total) status(`Preparando a remoção de fundo… ${Math.round(event.loaded / event.total * 100)}%`); }
      });
      device = candidate; return;
    } catch (err) { error = err; model = null; }
  }
  throw error;
}
function floatValue(data, index, type) {
  if (type !== 'float16' || !(data instanceof Uint16Array)) return Number(data[index]);
  const h = data[index], sign = h & 0x8000 ? -1 : 1, exp = h >> 10 & 31, frac = h & 1023;
  return exp === 0 ? sign * 2 ** -14 * frac / 1024 : exp === 31 ? frac ? NaN : sign * Infinity : sign * 2 ** (exp - 15) * (1 + frac / 1024);
}
async function predict(image) {
  const input = await processor(image); let output;
  try {
    output = await model({ input_image: input.pixel_values });
    const tensor = output.logits || Object.values(output)[0];
    const [height, width] = tensor.dims.slice(-2);
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const v = floatValue(tensor.data, i, tensor.type);
      if (Number.isNaN(v)) throw new Error('Máscara inválida.');
      const a = Math.round(255 / (1 + Math.exp(-v)));
      pixels.set([a, a, a, 255], i * 4);
    }
    return { width, height, pixels };
  } finally {
    input.pixel_values?.dispose?.();
    if (output) Object.values(output).forEach(t => t?.dispose?.());
  }
}
async function remove(file, wanted) {
  const detail = wanted === 'detail';
  if (!model) await loadModel();
  status('Removendo fundo…');
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const w = bitmap.width, h = bitmap.height;
  if (w * h > 12000000 || Math.max(w, h) > 8192) { bitmap.close(); throw new Error('Use uma imagem de até 12 megapixels e 8192 px por lado.'); }
  const original = new OffscreenCanvas(w, h), ctx = original.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0); bitmap.close();
  // Composite transparent inputs on white for inference only.
  const inference = new OffscreenCanvas(w, h), ic = inference.getContext('2d');
  ic.fillStyle = '#fff'; ic.fillRect(0, 0, w, h); ic.drawImage(original, 0, 0);
  const rgba = ic.getImageData(0, 0, w, h);
  // Uma inferência, com a troca para o processador se a placa de vídeo falhar no meio.
  const infer = async (data, iw, ih) => {
    const raw = new lib.RawImage(data, iw, ih, 4);
    try { return await predict(raw); }
    catch (err) {
      if (device !== 'webgpu') throw err;
      await model.dispose?.(); model = null; await loadModel('wasm');
      return predict(raw);
    }
  };
  let mask = await infer(rgba.data, w, h);
  if (detail) mask = await refineWithTiles(mask, ic, w, h, infer);
  status('Refinando as bordas…');
  const small = new OffscreenCanvas(mask.width, mask.height);
  small.getContext('2d').putImageData(new ImageData(mask.pixels, mask.width, mask.height), 0, 0);
  // Bound refinement memory independently of original image dimensions.
  const scale = Math.min(1, Math.sqrt(2000000 / (w * h)));
  const rw = Math.max(1, Math.round(w * scale)), rh = Math.max(1, Math.round(h * scale));
  const refined = new OffscreenCanvas(rw, rh), rc = refined.getContext('2d', { willReadFrequently: true });
  rc.drawImage(small, 0, 0, rw, rh);
  const maskData = rc.getImageData(0, 0, rw, rh);
  rc.drawImage(inference, 0, 0, rw, rh);
  const source = rc.getImageData(0, 0, rw, rh).data;
  const n = rw * rh, guide = new Float32Array(n), alpha = new Float32Array(n);
  for (let i = 0; i < n; i++) { guide[i] = (source[i*4]*.299 + source[i*4+1]*.587 + source[i*4+2]*.114)/255; alpha[i] = maskData.data[i*4]/255; }
  const result = guidedFilter(guide, alpha, rw, rh, Math.max(2, Math.min(8, Math.round(Math.max(rw,rh)/512*1.8))), .001);
  for (let i = 0; i < n; i++) { maskData.data[i*4] = maskData.data[i*4+1] = maskData.data[i*4+2] = 255; maskData.data[i*4+3] = Math.round(result[i]*255); }
  // Cor das bordas: um pixel meio transparente ainda carrega a cor do fundo antigo (um halo
  // claro ou escuro em volta do cabelo quando o recorte vai para outro fundo). Estima a cor só do
  // objeto nesses pixels (fusão por desfoque: médias ponderadas pela máscara) e pinta por cima.
  const edge = decontaminate(source, result, rw, rh);
  // Aperta a máscara: o que a IA marcou com menos de ~10% some e a transição fica mais firme
  // (curva suave), o que tira a franja clara em volta de cabelo e roupa.
  for (let i = 0; i < n; i++) {
    const t = Math.min(1, Math.max(0, (result[i] - 0.1) / 0.82));
    maskData.data[i * 4 + 3] = Math.round(t * t * (3 - 2 * t) * 255);
  }
  rc.clearRect(0, 0, rw, rh); rc.putImageData(maskData, 0, 0);
  const full = new OffscreenCanvas(w, h); full.getContext('2d').drawImage(refined, 0, 0, w, h);
  if (edge) {
    const patch = new OffscreenCanvas(rw, rh); patch.getContext('2d').putImageData(edge, 0, 0);
    ctx.globalCompositeOperation = 'source-over'; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(patch, 0, 0, w, h);
  }
  ctx.globalCompositeOperation = 'destination-in'; ctx.drawImage(full, 0, 0);
  const blob = await original.convertToBlob({ type: 'image/png' });
  const maskBlob = await full.convertToBlob({ type: 'image/png' });
  return { blob, maskBlob, width: w, height: h, quality: detail ? 'detail' : 'fast' };
}
let working = false;
self.onmessage = async event => {
  if (working || event.data.type !== 'remove') return;
  working = true;
  try { self.postMessage({ type: 'done', ...await remove(event.data.file, event.data.quality) }); }
  catch (err) { console.error(err); self.postMessage({ type: 'error', message: 'Não foi possível remover o fundo. Tente novamente ou use uma imagem menor.' }); }
  finally { working = false; }
};

    // Modo detalhado: refaz a máscara em recortes ampliados e usa o resultado só perto das bordas
    // da máscara inteira (longe delas, a passada inteira é mais confiável: um recorte sem
    // contexto pode achar que um pedaço de fundo é o objeto).
    //   1ª rodada: 2 × 2 recortes com 60% do lado (máscara com ~850 px no lado maior).
    //   2ª rodada, só em fotos grandes e com placa de vídeo: até 4 × 4 recortes com 34% do lado,
    //   apenas onde há borda. A máscara chega a ~1700 px, o dobro de detalhe em fotos de celular.
    //   Cada resultado fino fica preso a uma faixa em volta da rodada anterior, que tem mais contexto.
    async function refineWithTiles(global, ic, w, h, infer) {
      const side = Math.max(w, h), deep = device === 'webgpu' && side >= 1400;
      const scale = Math.min(1, (deep ? 1706 : 853) / side);
      const mw = Math.max(8, Math.round(w * scale)), mh = Math.max(8, Math.round(h * scale)), n = mw * mh;
      const board = new OffscreenCanvas(mw, mh), bc = board.getContext('2d', { willReadFrequently: true });
      const small = new OffscreenCanvas(global.width, global.height);
      small.getContext('2d').putImageData(new ImageData(global.pixels, global.width, global.height), 0, 0);
      bc.imageSmoothingQuality = 'high'; bc.drawImage(small, 0, 0, mw, mh);
      const g = bc.getImageData(0, 0, mw, mh).data;
      let current = new Float32Array(n);
      for (let i = 0; i < n; i++) current[i] = g[i * 4] / 255;

      // Faixa de borda: onde a máscara inteira, desfocada, não é nem 0 nem 1.
      const band = new Float32Array(n), tmp = new Float32Array(n);
      boxMean(current, band, tmp, mw, mh, Math.max(3, Math.round(Math.max(mw, mh) / 40)));
      for (let i = 0; i < n; i++) band[i] = Math.min(1, band[i] * (1 - band[i]) * 8);

      // Recortes de uma rodada, em coordenadas da foto. Os que não tocam em borda são pulados.
      const tilesOf = (frac, grid, skipEmpty) => {
        const tw = Math.round(w * frac), th = Math.round(h * frac), list = [];
        for (let gy = 0; gy < grid; gy++) for (let gx = 0; gx < grid; gx++) {
          const tx = Math.round((w - tw) * gx / (grid - 1)), ty = Math.round((h - th) * gy / (grid - 1));
          if (skipEmpty) {
            const x0 = Math.round(tx * scale), y0 = Math.round(ty * scale), x1 = Math.min(mw, Math.round((tx + tw) * scale)), y1 = Math.min(mh, Math.round((ty + th) * scale));
            let hits = 0;
            for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) if (band[y * mw + x] > 0.2) hits++;
            if (hits * 4 < (x1 - x0) * (y1 - y0) * 0.004) continue;
          }
          list.push({ tx, ty, tw, th });
        }
        return list;
      };
      const rounds = [tilesOf(0.6, 2, false)];
      if (deep) rounds.push(tilesOf(0.34, 4, true));
      const total = rounds.reduce((sum, list) => sum + list.length, 0);
      let count = 0;

      for (let round = 0; round < rounds.length; round++) {
        const local = new Float32Array(n), weight = new Float32Array(n);
        for (const { tx, ty, tw, th } of rounds[round]) {
          status(`Refinando os detalhes… ${++count} de ${total}`);
          const part = await infer(ic.getImageData(tx, ty, tw, th).data, tw, th);
          const piece = new OffscreenCanvas(part.width, part.height);
          piece.getContext('2d').putImageData(new ImageData(part.pixels, part.width, part.height), 0, 0);
          // Posição do recorte no espaço de trabalho.
          const x0 = Math.round(tx * scale), y0 = Math.round(ty * scale);
          const pw = Math.max(1, Math.min(mw - x0, Math.round(tw * scale))), ph = Math.max(1, Math.min(mh - y0, Math.round(th * scale)));
          const slot = new OffscreenCanvas(pw, ph), sc = slot.getContext('2d', { willReadFrequently: true });
          sc.imageSmoothingQuality = 'high'; sc.drawImage(piece, 0, 0, pw, ph);
          const d = sc.getImageData(0, 0, pw, ph).data;
          // Peso em rampa: cai para zero nas bordas internas do recorte, para as emendas sumirem.
          const ramp = (pos, size, atStart, atEnd) => {
            const edge = Math.max(1, size * 0.25);
            let v = 1;
            if (!atStart) v = Math.min(v, (pos + 0.5) / edge);
            if (!atEnd) v = Math.min(v, (size - pos - 0.5) / edge);
            return v;
          };
          for (let y = 0; y < ph; y++) {
            const wy = ramp(y, ph, ty === 0, ty + th >= h);
            for (let x = 0; x < pw; x++) {
              const k = wy * ramp(x, pw, tx === 0, tx + tw >= w), i = (y0 + y) * mw + x0 + x;
              local[i] += d[(y * pw + x) * 4] / 255 * k; weight[i] += k;
            }
          }
        }
        // Da segunda rodada em diante, o detalhe novo só vale dentro de uma faixa em volta do que
        // a rodada anterior decidiu: afina a borda, mas não cria nem apaga pedaços do objeto.
        let lo = null, hi = null;
        if (round > 0) {
          const reach = Math.max(2, Math.round(Math.max(mw, mh) / 110));
          lo = extreme(current, mw, mh, reach, Math.min); hi = extreme(current, mw, mh, reach, Math.max);
        }
        const merged = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          let fine = weight[i] > 1e-4 ? local[i] / weight[i] : current[i];
          if (lo) fine = fine < lo[i] ? lo[i] : fine > hi[i] ? hi[i] : fine;
          merged[i] = current[i] * (1 - band[i]) + fine * band[i];
        }
        current = merged;
      }
      const out = new Uint8ClampedArray(n * 4);
      for (let i = 0; i < n; i++) {
        const a = Math.round(current[i] * 255);
        out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = a; out[i * 4 + 3] = 255;
      }
      return { width: mw, height: mh, pixels: out };
    }

    // Menor (ou maior) valor numa janela quadrada de raio r: encolhe ou alarga a máscara.
    function extreme(src, w, h, r, pick) {
      const rows = new Float32Array(w * h), out = new Float32Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let v = src[y * w + x];
        for (let k = Math.max(0, x - r), end = Math.min(w - 1, x + r); k <= end; k++) v = pick(v, src[y * w + k]);
        rows[y * w + x] = v;
      }
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let v = rows[y * w + x];
        for (let k = Math.max(0, y - r), end = Math.min(h - 1, y + r); k <= end; k++) v = pick(v, rows[k * w + x]);
        out[y * w + x] = v;
      }
      return out;
    }

    // Devolve um ImageData com a cor estimada do objeto, opaco só na faixa de borda (onde a
    // máscara é parcial); null quando não há borda parcial para tratar.
    function decontaminate(rgba, alpha, w, h) {
      const n = w * h;
      let partial = 0;
      for (let i = 0; i < n; i++) if (alpha[i] > 0.02 && alpha[i] < 0.98) partial++;
      if (!partial) return null;
      const r = Math.max(6, Math.round(Math.max(w, h) / 24));
      const tmp = new Float32Array(n), wf = new Float32Array(n), wb = new Float32Array(n), num = new Float32Array(n);
      // Peso do objeto: só o miolo confiável conta (alfa alto). A própria borda já vem misturada
      // com o fundo antigo e contaminaria a estimativa.
      const sure = new Float32Array(n);
      for (let i = 0; i < n; i++) { const a = alpha[i]; sure[i] = a >= 0.95 ? 1 : a * a * a * a; wf[i] = sure[i]; wb[i] = 1 - a; }
      boxMean(wf, wf, tmp, w, h, r); boxMean(wb, wb, tmp, w, h, r);
      const out = new ImageData(w, h), o = out.data;
      for (let c = 0; c < 3; c++) {
        // Cor média do objeto e do fundo em volta de cada pixel.
        for (let i = 0; i < n; i++) num[i] = rgba[i * 4 + c] * sure[i];
        boxMean(num, num, tmp, w, h, r);
        const fg = new Float32Array(n);
        for (let i = 0; i < n; i++) fg[i] = wf[i] > 1e-4 ? num[i] / wf[i] : rgba[i * 4 + c];
        for (let i = 0; i < n; i++) num[i] = rgba[i * 4 + c] * (1 - alpha[i]);
        boxMean(num, num, tmp, w, h, r);
        for (let i = 0; i < n; i++) {
          const a = alpha[i], bgc = wb[i] > 1e-4 ? num[i] / wb[i] : rgba[i * 4 + c];
          // Corrige a estimativa para que objeto e fundo, misturados pela máscara, deem o pixel real.
          // Na borda bem transparente vale a cor do miolo vizinho; perto do opaco, a correção fina.
          const fine = fg[i] + a * (rgba[i * 4 + c] - a * fg[i] - (1 - a) * bgc);
          const v = a < 0.5 ? fg[i] : fg[i] + (fine - fg[i]) * ((a - 0.5) * 2);
          o[i * 4 + c] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
      }
      // Só a faixa de borda é repintada; o miolo opaco do objeto fica intocado.
      for (let i = 0; i < n; i++) {
        const a = alpha[i];
        o[i * 4 + 3] = a <= 0.004 ? 0 : a >= 0.985 ? 0 : a <= 0.9 ? 255 : Math.round((0.985 - a) / 0.085 * 255);
      }
      return out;
    }

    function guidedFilter(I, p, w, h, r, eps) {
      const n = w * h;
      const meanI = new Float32Array(n);
      const meanP = new Float32Array(n);
      const bufA = new Float32Array(n);
      const bufB = new Float32Array(n);
      const tmp = new Float32Array(n);

      for (let i = 0; i < n; i++) {
        bufA[i] = I[i] * p[i];
        bufB[i] = I[i] * I[i];
      }
      boxMean(I, meanI, tmp, w, h, r);
      boxMean(p, meanP, tmp, w, h, r);
      boxMean(bufA, bufA, tmp, w, h, r);
      boxMean(bufB, bufB, tmp, w, h, r);

      for (let i = 0; i < n; i++) {
        const a = (bufA[i] - meanI[i] * meanP[i]) / (bufB[i] - meanI[i] * meanI[i] + eps);
        bufA[i] = a;
        bufB[i] = meanP[i] - a * meanI[i];
      }
      boxMean(bufA, bufA, tmp, w, h, r);
      boxMean(bufB, bufB, tmp, w, h, r);

      const q = meanP; // reaproveita memória
      for (let i = 0; i < n; i++) {
        const v = bufA[i] * I[i] + bufB[i];
        q[i] = v < 0 ? 0 : v > 1 ? 1 : v;
      }
      return q;
    }

    function boxMean(src, dst, tmp, w, h, r) {
      for (let y = 0; y < h; y++) {
        const row = y * w;
        let sum = 0;
        for (let x = 0; x <= Math.min(r, w - 1); x++) sum += src[row + x];
        for (let x = 0; x < w; x++) {
          const lo = x - r < 0 ? 0 : x - r;
          const hi = x + r > w - 1 ? w - 1 : x + r;
          tmp[row + x] = sum / (hi - lo + 1);
          if (x + r + 1 < w) sum += src[row + x + r + 1];
          if (x - r >= 0) sum -= src[row + x - r];
        }
      }

      const colSum = new Float64Array(w);
      for (let y = 0; y <= Math.min(r, h - 1); y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) colSum[x] += tmp[row + x];
      }
      for (let y = 0; y < h; y++) {
        const lo = y - r < 0 ? 0 : y - r;
        const hi = y + r > h - 1 ? h - 1 : y + r;
        const count = hi - lo + 1;
        const row = y * w;
        for (let x = 0; x < w; x++) dst[row + x] = colSum[x] / count;
        const add = y + r + 1;
        const rem = y - r;
        if (add < h) { const ra = add * w; for (let x = 0; x < w; x++) colSum[x] += tmp[ra + x]; }
        if (rem >= 0) { const rr = rem * w; for (let x = 0; x < w; x++) colSum[x] -= tmp[rr + x]; }
      }
    }

