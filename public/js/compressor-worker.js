/* Codificador AVIF do compressor (worker em módulo, criado só quando alguém escolhe AVIF).
 * O navegador não gera AVIF de forma confiável pelo canvas, então usamos o codificador do
 * jSquash (libavif em WebAssembly). A imagem chega em pixels e não sai do aparelho: da rede
 * vem só o codificador. Importamos direto o módulo do codec: o `encode.js` do pacote depende
 * de um módulo que o CDN não resolve sem empacotador. */
const CODEC = 'https://cdn.jsdelivr.net/npm/@jsquash/avif@2.1.1/codec/enc/avif_enc.js';

// O codec exige todos os campos (são os padrões do jSquash); qualidade e velocidade vêm do pedido.
const OPTIONS = {
  quality: 50,
  qualityAlpha: -1, // transparência com a mesma qualidade da cor
  denoiseLevel: 0,
  tileColsLog2: 0,
  tileRowsLog2: 0,
  speed: 6,
  subsample: 1,
  chromaDeltaQ: false,
  sharpness: 0,
  tune: 0,
  enableSharpYUV: false,
  bitDepth: 8,
  lossless: false,
};

let ready = null;
const load = () => (ready ||= import(CODEC).then(({ default: factory }) => factory({ noInitialRun: true })));

self.onmessage = async ({ data }) => {
  const { id, buffer, width, height, quality } = data;

  let codec;
  try { codec = await load(); }
  catch { ready = null; self.postMessage({ id, error: 'avif-load' }); return; }

  try {
    // Fotos grandes usam um ajuste mais rápido: sem threads, o padrão levaria muito tempo.
    const speed = width * height > 4000000 ? 8 : 6;
    const output = codec.encode(new Uint8Array(buffer), width, height, { ...OPTIONS, quality, speed });
    if (!output || !output.length) throw new Error('Sem saída');
    const result = output.slice().buffer;
    self.postMessage({ id, buffer: result }, [result]);
  } catch {
    self.postMessage({ id, error: 'encode' });
  }
};
