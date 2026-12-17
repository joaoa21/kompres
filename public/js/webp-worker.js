/* Codificador WebP de reserva (worker em módulo, criado só quando o navegador não gera WebP).
 * O Safari (iPhone, iPad e Mac) abre WebP, mas o canvas dele não codifica: pede WebP e devolve PNG.
 * Aqui usamos o codificador do jSquash (libwebp em WebAssembly). A imagem chega em pixels e não
 * sai do aparelho: da rede vem só o codificador. */
const CODEC = 'https://cdn.jsdelivr.net/npm/@jsquash/webp@1.5.0/codec/enc/webp_enc.js';

// O codec exige todos os campos (padrões do libwebp, como no jSquash); a qualidade vem do pedido.
const OPTIONS = {
  quality: 75, target_size: 0, target_PSNR: 0, method: 4, sns_strength: 50, filter_strength: 60,
  filter_sharpness: 0, filter_type: 1, partitions: 0, segments: 4, pass: 1, show_compressed: 0,
  preprocessing: 0, autofilter: 0, partition_limit: 0, alpha_compression: 1, alpha_filtering: 1,
  alpha_quality: 100, lossless: 0, exact: 0, image_hint: 0, emulate_jpeg_size: 0, thread_level: 0,
  low_memory: 0, near_lossless: 100, use_delta_palette: 0, use_sharp_yuv: 0,
};

let ready = null;
const load = () => (ready ||= import(CODEC).then(({ default: factory }) => factory({ noInitialRun: true })));

self.onmessage = async ({ data }) => {
  const { id, buffer, width, height, quality } = data;

  let codec;
  try { codec = await load(); }
  catch { ready = null; self.postMessage({ id, error: 'webp-load' }); return; }

  try {
    // Fotos grandes (12 a 48 MP do iPhone) usam um método mais rápido; a diferença de tamanho é pequena.
    const method = width * height > 4000000 ? 2 : 4;
    const output = codec.encode(new Uint8Array(buffer), width, height, { ...OPTIONS, quality, method });
    if (!output || !output.length) throw new Error('Sem saída');
    const result = output.slice().buffer;
    self.postMessage({ id, buffer: result }, [result]);
  } catch {
    self.postMessage({ id, error: 'encode' });
  }
};
