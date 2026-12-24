/* Melhorar vídeo (/melhorar-video/): cada quadro passa por uma rede de super-resolução do WebSR
 * (MIT, baixada só na hora), em WebGPU, ou em WebGL2 onde não há WebGPU. O resto está em video-tool.js. */
kompres.register('video-enhance', (signal, document) => {
  const { formatBytes } = kompres;
  const CDN = 'https://cdn.jsdelivr.net', WEIGHTS = `${CDN}/gh/sb2702/websr@v0.2.0/weights/`;
  const WEBGPU = `${CDN}/npm/@websr/websr@0.2.0/dist/websr.js`, WEBGL = `${CDN}/npm/@websr/webgl@0.1.0/dist/websr-webgl.js`;
  // cnn-s: 35 KB, rápida e estável. gan-s: 17 MB, contornos mais limpos, mas pesada e só em WebGPU.
  const NETWORKS = { light: 'websr/cnn-s', max: 'websr/gan-s' };
  const MAX_SIDE = 1920;                                   // maior lado aceito
  const KEEP_FROM = 1280;                                  // acima disto, começa em "Manter"
  const MAX_PIXELS = 410e3, MAX_SECONDS = 30, MAX_FPS = 30; // limites da Máxima: até 480p
  const DENSITY = 0.12;                                    // bits por ponto de cada quadro

  const $ = (id) => document.getElementById(id);
  const compare = kompres.videoCompare({ signal, box: $('vcCompare') });
  const originalBox = $('vcBeforeBox');
  const weights = {};
  let sizePicked = false; // a pessoa já escolheu Dobrar ou Manter: vale para os próximos vídeos

  const tool = kompres.videoTool({
    signal, document, makePlan, create, openFrames,
    words: {
      running: 'Melhorando', canceled: 'Melhoria cancelada.',
      unsupported: 'Este navegador não consegue melhorar vídeo. Use uma versão recente do Chrome, do Edge, do Safari ou do Firefox.',
      failed: 'Não deu para melhorar este vídeo até o fim. Tente um trecho mais curto ou a melhoria Leve.',
      offline: 'Não foi possível carregar a IA. Verifique a conexão e tente de novo.',
    },
    onOpen({ width, height }) {
      const longest = Math.max(width, height);
      if (longest > MAX_SIDE) throw tool.friendly(`Este vídeo já tem ${width}\u00a0×\u00a0${height}\u00a0px. A melhoria é para vídeos de até ${kompres.formatNumber(MAX_SIDE, 0)}\u00a0px no maior lado.`);
      if (!sizePicked) document.querySelector(`input[name="vcSize"][value="${longest > KEEP_FROM ? 'keep' : 'double'}"]`).checked = true;
    },
    onShow(result) { originalBox.hidden = $('vcAfterBox').hidden = true; compare.open(result); },
    onHide() { originalBox.hidden = false; compare.close(); },
    playClip() { if (compare.shown) compare.toggle(); return compare.shown; },
  });

  document.querySelectorAll('input[name="vcSize"]').forEach((input) => input.addEventListener('change', () => { sizePicked = true; }, { signal }));

  function makePlan(source, seconds) {
    const { checked, even } = tool, level = checked('vcLevel');
    if (level === 'max') {
      if (!navigator.gpu) return { problem: 'A Máxima não funciona neste navegador. Use a Leve ou abra no Chrome ou no Edge.' };
      if (source.width * source.height > MAX_PIXELS) return { problem: 'A Máxima vale para vídeos de até 480p. Neste, use a Leve.' };
      if (seconds > MAX_SECONDS) return { problem: `A Máxima vale para até ${MAX_SECONDS}\u00a0segundos. Corte o vídeo ou use a Leve.` };
    }
    const scale = checked('vcSize') === 'double' ? 2 : 1, fps = level === 'max' ? Math.min(source.fps, MAX_FPS) : source.fps;
    const width = even(source.width * scale), height = even(source.height * scale);
    // Acima de 30 por segundo, os quadros mudam pouco de um para o outro: metade do peso.
    const videoRate = Math.round(DENSITY * width * height * (Math.min(fps, 30) + Math.max(0, fps - 30) / 2));
    return {
      width, height, videoRate, side: Math.max(width, height), soundRate: source.soundRate,
      network: NETWORKS[level], fps: source.fps > fps + 1 ? fps : 0,
      bytes: ((videoRate + source.soundRate) * seconds) / 8,
    };
  }

  /* ---------- a rede ---------- */

  async function loadWeights(network) {
    if (!weights[network]) {
      const response = await fetch(`${WEIGHTS}${network}.bin`);
      if (!response.ok) throw new Error(`Failed to fetch ${network}: ${response.status}`);
      weights[network] = await response.arrayBuffer();
    }
    return weights[network];
  }

  /** As duas bibliotecas são scripts comuns: criam window.WebSR e window.WebSRWebGL. */
  const loadScript = (src) => new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = () => { script.remove(); resolve(); };
    script.onerror = () => { script.remove(); reject(new Error(`Failed to fetch ${src}`)); };
    document.head.append(script);
  });

  /** Prepara a rede para { width, height } de saída. `lost()` diz se a placa de vídeo parou no meio. */
  async function openNetwork({ network, width, height }) {
    const file = await loadWeights(network), canvas = new OffscreenCanvas(width, height);
    const options = { network_name: network, canvas, outputResolution: { width, height } };
    if (navigator.gpu) {
      if (!window.WebSR) await loadScript(WEBGPU);
      const gpu = await window.WebSR.initWebGPU();
      if (gpu) {
        let lost = false;
        gpu.lost.then(() => { lost = true; });
        const engine = new window.WebSR({ ...options, gpu, weights: window.WebSR.parseBinaryWeights(file) });
        return { canvas, engine, lost: () => lost, close() { engine.destroy(); gpu.destroy(); } };
      }
    }
    if (network !== NETWORKS.light) throw tool.friendly('A Máxima não funciona neste aparelho. Use a Leve.');
    if (!window.WebSRWebGL) await loadScript(WEBGL);
    const gl = window.WebSRWebGL.initWebGL(canvas);
    if (!gl) throw tool.friendly('A placa de vídeo deste aparelho não dá conta da melhoria. Tente em outro aparelho.');
    const engine = new window.WebSRWebGL({ ...options, gl, weights: window.WebSRWebGL.parseBinaryWeights(file) });
    return { canvas, engine, lost: () => gl.isContextLost(), close: () => engine.destroy() };
  }

  /** A Máxima se ajusta ao vídeo olhando três quadros dele. */
  async function calibrate(engine, source, library) {
    const sink = new library.CanvasSink(await source.input.getPrimaryVideoTrack()), frames = [];
    for (const at of [0.15, 0.5, 0.85]) {
      const wrapped = await sink.getCanvas(source.seconds * at);
      if (wrapped) frames.push(await createImageBitmap(wrapped.canvas));
    }
    if (frames.length) await engine.calibrate(frames);
    frames.forEach((frame) => frame.close());
  }

  async function openFrames(plan, source, library) {
    const { engine, canvas, lost, close } = await openNetwork(plan);
    try {
      if (plan.network === NETWORKS.max) await calibrate(engine, source, library);
    } catch (err) { close(); throw err; }
    // O quadro passa por um canvas comum: chega já girado e sem HDR.
    const width = tool.even(source.width), height = tool.even(source.height);
    const input = new OffscreenCanvas(width, height), ctx = input.getContext('2d');
    return {
      width, height,
      async process(sample) {
        sample.draw(ctx, 0, 0, width, height);
        const frame = new VideoFrame(input, { timestamp: 0 });
        try { await engine.render(frame); } finally { frame.close(); }
        if (lost()) throw tool.friendly('A placa de vídeo parou no meio da melhoria. Tente de novo com um trecho mais curto ou com a melhoria Leve.');
        return canvas;
      },
      close,
    };
  }

  async function create(mine, trim) {
    const made = await tool.encode(tool.plan(), mine, trim);
    if (!made || !tool.current(mine)) return;
    const { blob, width, height, lostSound } = made;
    tool.showResult(made, 'Depois', tool.clip.length, tool.clip.start);
    tool.deliver(blob, 'melhorado');
    tool.setStatus(`${trim ? 'Trecho melhorado' : 'Vídeo melhorado'}: ${width}\u00a0×\u00a0${height}\u00a0px, ${formatBytes(blob.size)}. O download começou.${lostSound ? tool.LOST_SOUND : ''}`, lostSound);
  }
});
