/* PNG otimizado a partir de um canvas, compartilhado pelo compressor e pelo redimensionador.
 * A otimização roda em um Web Worker (png-worker.js + png-engine.js), sem upload.
 * quality 1 = sem perdas; targetBytes busca a maior qualidade que cabe no limite. */
kompres.pngFromCanvas = async (canvas, quality = 1, targetBytes = null) => {
  const native = await new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error('Não foi possível gerar o PNG.'));
  }, 'image/png'));
  const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const optimized = await optimizePNG(pixels, quality, targetBytes);
  if (optimized.buffer.byteLength >= native.size) return native;
  return new Blob([optimized.buffer], { type: 'image/png' });
};

function optimizePNG(pixels, quality, targetBytes = null) {
  return new Promise((resolve, reject) => {
    let worker;
    let timer;
    const finish = (error, result) => {
      clearTimeout(timer);
      if (worker) worker.terminate();
      if (error) reject(error); else resolve(result);
    };
    try {
      worker = new Worker('/js/png-worker.js?v=png-target-2');
      timer = setTimeout(() => finish(new Error('O PNG demorou demais para processar.')), 120000);
      worker.onmessage = ({ data }) => data.error ? finish(new Error(data.error)) : finish(null, data);
      worker.onerror = () => finish(new Error('Não foi possível carregar o otimizador PNG.'));
      worker.postMessage({ buffer: pixels.data.buffer, width: pixels.width, height: pixels.height, quality, targetBytes }, [pixels.data.buffer]);
    } catch (error) { finish(error); }
  });
}

/* WebP a partir de um canvas. Usa o codificador do navegador; onde ele não existe (Safari, que
 * pede WebP e devolve PNG), cai para o libwebp em WebAssembly (webp-worker.js), sem upload.
 * quality de 0 a 1, como no canvas.toBlob. */
kompres.webpFromCanvas = async (canvas, quality = 0.8) => {
  const native = await new Promise((resolve) => {
    try { canvas.toBlob(resolve, 'image/webp', quality); } catch { resolve(null); }
  });
  if (native && native.type === 'image/webp') return native;
  if (!native) throw new Error('size'); // sem arquivo: canvas acima do limite do navegador
  let pixels;
  try { pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height); }
  catch { throw new Error('size'); }
  return encodeWebpWasm(pixels, Math.round(quality * 100));
};

let webpWorker = null;
let webpSeq = 0;
let webpQueue = Promise.resolve();

function encodeWebpWasm(pixels, quality) {
  // Um de cada vez: o worker é um só e cada foto grande ocupa bastante memória.
  const job = webpQueue.then(() => new Promise((resolve, reject) => {
    try { webpWorker ||= new Worker('/js/webp-worker.js?v=1', { type: 'module' }); }
    catch { reject(new Error('webp-load')); return; }
    const worker = webpWorker;
    const id = ++webpSeq;
    const finish = (error, blob) => {
      clearTimeout(timer);
      worker.onmessage = null;
      if (!error) { resolve(blob); return; }
      worker.terminate(); // depois de um erro o próximo começa limpo
      if (webpWorker === worker) webpWorker = null;
      reject(error);
    };
    const timer = setTimeout(() => finish(new Error('encode')), 180000);
    worker.onmessage = ({ data }) => {
      if (data.id !== id) return;
      if (data.error) finish(new Error(data.error));
      else finish(null, new Blob([data.buffer], { type: 'image/webp' }));
    };
    worker.onerror = () => finish(new Error('webp-load'));
    worker.postMessage({ id, buffer: pixels.data.buffer, width: pixels.width, height: pixels.height, quality }, [pixels.data.buffer]);
  }));
  webpQueue = job.catch(() => {});
  return job;
}

/* HEIC (fotos do iPhone). O Safari abre direto; nos outros navegadores usamos a heic2any,
 * baixada só quando chega o primeiro HEIC (~1 MB) e compartilhada entre as ferramentas. */
kompres.isHeic = (file) => /^image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);

let heic2anyPromise = null;
kompres.loadHeic2any = () => {
  if (window.heic2any) return Promise.resolve(window.heic2any);
  heic2anyPromise ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js';
    script.async = true;
    script.onload = () => (window.heic2any ? resolve(window.heic2any) : reject(new Error('heic2any ausente')));
    script.onerror = () => reject(new Error('Falha ao baixar o conversor'));
    document.head.append(script);
  }).catch((error) => { heic2anyPromise = null; throw error; }); // permite tentar de novo
  return heic2anyPromise;
};

/** Devolve um Blob que o navegador sabe desenhar: o próprio arquivo, se ele abre HEIC, ou um PNG
 * (sem perdas) feito pela heic2any. HEIC com várias imagens: fica a primeira. Erros: 'heic-load'
 * (sem conexão para baixar o conversor) ou 'heic-decode' (arquivo que não abre). */
kompres.heicToBlob = async (file) => {
  try { (await createImageBitmap(file)).close(); return { blob: file, frames: 1 }; } catch { /* sem suporte nativo */ }
  let heic2any;
  try { heic2any = await kompres.loadHeic2any(); } catch { throw new Error('heic-load'); }
  let output;
  try { output = await heic2any({ blob: file, toType: 'image/png', multiple: true }); } catch { throw new Error('heic-decode'); }
  const blobs = Array.isArray(output) ? output : [output];
  if (!blobs[0]) throw new Error('heic-decode');
  return { blob: blobs[0], frames: blobs.length };
};
