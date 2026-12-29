/* Leitura de vídeo no navegador (mediabunny, MPL-2.0, baixado só quando chega um vídeo), usada pelo
 * Comprimir vídeo, pelo Melhorar vídeo (video-tool.js) e pela Figurinha (gif-tools.js).
 *  - kompres.videoFile.isVideo(file);
 *  - library(): a biblioteca já carregada;
 *  - open(file): { input, video, sound, seconds, width, height, hdr }; quem abre chama input.dispose();
 *  - flattenHdr(medida): passa cada quadro HDR por um canvas comum;
 *  - friendly(mensagem): erro com texto pronto para mostrar. */
(() => {
  const MEDIABUNNY = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.8/dist/bundles/mediabunny.min.mjs';
  const library = () => import(MEDIABUNNY);
  const friendly = (message) => Object.assign(new Error(message), { friendly: message });

  async function open(file) {
    const { Input, BlobSource, MP4, QTFF, WEBM } = await library();
    const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM] });
    try {
      const video = await input.getPrimaryVideoTrack();
      if (!video) throw friendly('Este arquivo não tem imagem, só som.');
      if (!(await video.canDecode())) {
        throw friendly((await video.getCodec()) === 'hevc'
          ? 'Este vídeo está em HEVC (H.265), o formato do iPhone, e este navegador não consegue abri-lo. Tente em outro navegador ou no próprio iPhone, pelo Safari.'
          : 'Este navegador não consegue ler a imagem deste vídeo. Tente em outro navegador.');
      }
      const sound = await input.getPrimaryAudioTrack();
      const seconds = await video.computeDuration();
      if (!(seconds > 0)) throw friendly('Este vídeo não tem duração, então não dá para usá-lo.');
      return {
        input, video, sound, seconds,
        width: await video.getDisplayWidth(), height: await video.getDisplayHeight(),
        hdr: await video.hasHighDynamicRange(),
      };
    } catch (err) { input.dispose(); throw err; }
  }

  // Sem isto as cores de um vídeo HDR sairiam lavadas num MP4 sem HDR.
  function flattenHdr({ width, height }) {
    const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d');
    return (sample) => { sample.draw(ctx, 0, 0, width, height); return canvas; };
  }

  kompres.videoFile = {
    library, friendly, open, flattenHdr,
    isVideo: (file) => /^video\//.test(file.type) || /\.(mp4|m4v|mov|webm)$/i.test(file.name),
  };
})();
