/* Comprimir vídeo (/comprimir-video/, VideoTool.astro). Tudo no navegador:
 *  - mediabunny (MPL-2.0, baixado só quando chega um vídeo) lê o arquivo em partes e monta o MP4;
 *  - WebCodecs refaz a imagem em H.264; o som é copiado como está sempre que já é AAC;
 *  - o resultado vai sendo guardado em Blob, então nem o original nem o novo ficam inteiros na memória. */
kompres.register('video-compress', (signal, document) => {
  const { formatNumber, formatBytes } = kompres;
  const $ = (id) => document.getElementById(id);
  const root = document.querySelector('.video-tool');
  const fileInput = $('vcFile'), dropZone = $('vcDrop'), stage = $('vcStage');
  const runBtn = $('vcRun'), previewBtn = $('vcPreview'), clearBtn = $('vcClear'), estimateLine = $('vcEstimate');
  const setStatus = kompres.statusOf($('vcStatus'));
  const progress = $('vcProgress'), progressFill = progress.firstElementChild;
  const before = $('vcBefore'), beforeInfo = $('vcBeforeInfo');
  const afterBox = $('vcAfterBox'), after = $('vcAfter'), afterInfo = $('vcAfterInfo');
  const afterLabel = $('vcAfterLabel');
  const clipHint = $('vcClipHint'), playBtn = $('vcClipPlay'), resetBtn = $('vcClipReset');
  const done = kompres.shareDone({ signal, box: $('vcDone'), onError: () => setStatus('Não deu para abrir o compartilhamento. O arquivo já está na pasta de downloads.', true) });

  const MEDIABUNNY = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.8/dist/bundles/mediabunny.min.mjs';
  // side: maior lado do vídeo; density: bits por ponto de cada quadro; share: teto em relação ao original.
  const LEVELS = {
    light: { side: 1280, density: 0.055, share: 0.45, fps: 30 },
    balanced: { side: 1920, density: 0.07, share: 0.6, fps: 60 },
    high: { side: 3840, density: 0.12, share: 0.8, fps: 60 },
  };
  const SIDES = [3840, 1920, 1280, 854, 640, 426];
  const MIN_DENSITY = 0.03;       // abaixo disto a imagem vira blocos: melhor diminuir a resolução
  const MIN_VIDEO_RATE = 80e3;
  const LOW_SOUND_RATES = [64e3, 96e3, 128e3]; // o Chrome no Windows, por exemplo, só aceita a partir de 96 kbps
  const MIN_CLIP_SECONDS = 0.5, PREVIEW_SECONDS = 3;
  const FIRST_FRAME = '#t=0.01'; // no celular, sem isto o vídeo parado aparece vazio
  const RUN_LABEL = runBtn.textContent;

  let library = null;
  let source = null;       // { file, url, input, width, height, seconds, fps, videoRate, soundRate, lowSoundRate, hdr }
  let hasResult = false, afterUrl = '';
  let playingClip = false; // "Ver trecho" tocando: para no fim escolhido
  let busy = false, job = 0, conversion = null;

  const checked = (name) => root.querySelector(`input[name="${name}"]:checked`).value;
  const friendly = (message) => Object.assign(new Error(message), { friendly: message });
  const even = (value) => Math.max(2, Math.round(value / 2) * 2);
  const baseName = (name) => name.replace(/\.[^.]+$/, '').replace(/[^\w\-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'kompres';
  const duration = (seconds) => {
    if (seconds < 60) return `${formatNumber(seconds, seconds < 10 ? 1 : 0)}\u00a0s`;
    const total = Math.round(seconds), rest = total % 60;
    return `${Math.floor(total / 60)}\u00a0min${rest ? `\u00a0${rest}\u00a0s` : ''}`;
  };

  /* ---------- abrir ---------- */

  const isVideo = (file) => /^video\//.test(file.type) || /\.(mp4|m4v|mov|webm)$/i.test(file.name);
  fileInput.addEventListener('change', () => { const files = [...fileInput.files]; fileInput.value = ''; load(files); }, { signal });
  kompres.fileDrop({ signal, document, zone: dropZone, onFiles: (files) => load(files) });

  async function load(files) {
    const file = files.find(isVideo);
    if (!file) { setStatus('Escolha um vídeo MP4, MOV ou WebM.', true); return; }
    stop();
    const mine = job;
    clearSource();
    update();
    if (typeof VideoEncoder !== 'function' || typeof VideoDecoder !== 'function') {
      setStatus('Este navegador não consegue comprimir vídeo. Use uma versão recente do Chrome, do Edge, do Safari ou do Firefox.', true);
      return;
    }
    setStatus('Abrindo o vídeo…');
    try {
      const opened = await open(file);
      if (mine !== job || signal.aborted) { opened.input.dispose(); return; }
      source = { file, url: URL.createObjectURL(file), ...opened };
      before.src = source.url + FIRST_FRAME;
      kompres.files.metaLine(beforeInfo, [formatBytes(file.size), `${source.width} × ${source.height} px`, duration(source.seconds)]);
      clip.open(source.seconds);
      stage.hidden = false;
      setStatus(files.length > 1 ? 'Um vídeo por vez: só o primeiro foi aberto.' : '');
    } catch (err) {
      if (mine !== job) return;
      fail(err, 'Não deu para abrir este vídeo. Ele pode estar corrompido ou num formato que o navegador não lê.');
    }
    update();
  }

  async function open(file) {
    library ||= await import(MEDIABUNNY);
    const { Input, BlobSource, MP4, QTFF, WEBM } = library;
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
      if (!(seconds > 0)) throw friendly('Este vídeo não tem duração, então não há o que comprimir.');
      const { averagePacketRate: fps } = await video.computePacketStats(200);
      const soundRate = sound ? (await sound.computePacketStats(200)).averageBitrate : 0;
      return {
        input, seconds, soundRate, lowSoundRate: sound ? await lowestSoundRate(sound) : 0,
        fps: Number.isFinite(fps) ? fps : 30,
        width: await video.getDisplayWidth(), height: await video.getDisplayHeight(),
        videoRate: Math.max(MIN_VIDEO_RATE, (file.size * 8) / seconds - soundRate),
        hdr: await video.hasHighDynamicRange(),
      };
    } catch (err) { input.dispose(); throw err; }
  }

  /** Menor taxa de som que este navegador sabe gerar; 0 se não gera AAC (aí o som é só copiado). */
  async function lowestSoundRate(sound) {
    const { canEncodeAudio, Quality } = library;
    const numberOfChannels = await sound.getNumberOfChannels(), sampleRate = await sound.getSampleRate();
    for (const bitrate of LOW_SOUND_RATES) {
      if (await canEncodeAudio('aac', { numberOfChannels, sampleRate, quality: new Quality({ bitrate }) })) return bitrate;
    }
    return 0;
  }

  /* ---------- quanto e em que tamanho ---------- */

  /** Taxa e resolução para os ajustes escolhidos; `null` se não couber no limite nem no menor tamanho. */
  function makePlan(extra = 1) {
    const level = LEVELS[checked('vcLevel')], limit = Number(checked('vcLimit')) * 1e6;
    const longest = Math.max(source.width, source.height), seconds = clip.length;
    // Metade do peso para os quadros acima de 30 por segundo: eles mudam pouco de um para o outro.
    const fps = Math.min(source.fps, level.fps), weight = Math.min(fps, 30) + Math.max(0, fps - 30) / 2;
    const pixels = (side) => source.width * source.height * (side / longest) ** 2;
    let side = Math.min(level.side, longest);
    let videoRate = Math.min(level.density * pixels(side) * weight, source.videoRate * level.share);
    let soundRate = checked('vcSound') === 'keep' ? source.soundRate : 0, lowerSound = false;
    if (limit) {
      const budget = (limit * 8 * 0.95 * extra) / seconds;
      const { lowSoundRate } = source;
      if (lowSoundRate && soundRate > lowSoundRate && soundRate > budget * 0.25) { soundRate = lowSoundRate; lowerSound = true; }
      videoRate = Math.min(videoRate, budget - soundRate);
      for (const next of SIDES) {
        if (videoRate >= MIN_DENSITY * pixels(side) * weight) break;
        if (next < side) side = next;
      }
      if (videoRate < MIN_VIDEO_RATE) return null;
    }
    const scale = side / longest;
    return {
      side, limit, soundRate, lowerSound, videoRate: Math.round(videoRate), fps: source.fps > fps + 1 ? fps : 0,
      width: even(source.width * scale), height: even(source.height * scale),
      bytes: ((videoRate + soundRate) * seconds) / 8,
    };
  }

  function showEstimate() {
    const plan = source && makePlan();
    estimateLine.hidden = !source;
    if (!source) return;
    if (!plan) { estimateLine.textContent = 'Longo demais para esse limite. Corte o vídeo ou escolha um tamanho maior.'; return; }
    const size = document.createElement('b');
    const mb = plan.bytes / 1048576;
    size.textContent = mb < 1 ? `${formatNumber(plan.bytes / 1024, 0)}\u00a0KB` : `${formatNumber(mb, mb < 10 ? 1 : 0)}\u00a0MB`;
    estimateLine.replaceChildren('Deve ficar com cerca de ', size, ` em ${plan.width}\u00a0×\u00a0${plan.height}\u00a0px`);
  }

  /* ---------- trecho ---------- */

  const clip = kompres.clipRange({
    signal, prefix: 'vcClip', min: MIN_CLIP_SECONDS, clock: true,
    onChange(moved) {
      before.pause();
      before.currentTime = moved === 'end' ? Math.max(0, clip.end - 0.05) : clip.start;
      settingsChanged();
    },
  });

  function showClip() {
    if (!source) return;
    const plan = makePlan();
    // O limite obrigou a baixar de 720p: cortar é o que mais ajuda.
    const small = plan?.limit && Math.max(plan.width, plan.height) < Math.min(1280, source.width, source.height);
    clipHint.textContent = `${clip.whole ? `Vídeo inteiro, com ${duration(source.seconds)}. Mude o início ou o fim para ficar só com uma parte.` : `Trecho de ${duration(clip.length)}, de um vídeo de ${duration(source.seconds)}.`}${small ? ` Para caber em ${plan.limit / 1e6}\u00a0MB a imagem cai para ${plan.width}\u00a0×\u00a0${plan.height}\u00a0px: um trecho mais curto sai com mais qualidade.` : ''}`;
    resetBtn.disabled = busy || clip.whole;
  }

  playBtn.addEventListener('click', () => {
    if (playingClip) { before.pause(); return; }
    before.currentTime = clip.start;
    playingClip = true;
    before.play().catch(() => { playingClip = false; });
  }, { signal });
  before.addEventListener('timeupdate', () => { if (playingClip && before.currentTime >= clip.end) before.pause(); }, { signal });
  before.addEventListener('play', () => { if (playingClip) playBtn.textContent = 'Parar'; }, { signal });
  before.addEventListener('pause', () => { playingClip = false; playBtn.textContent = 'Ver trecho'; }, { signal });
  resetBtn.addEventListener('click', () => { clip.open(source.seconds); settingsChanged(); }, { signal });

  /* ---------- comprimir ---------- */

  /** Junta o que a biblioteca grava num Blob, que o navegador pode guardar em disco. */
  function blobTarget() {
    let blob = new Blob([]);
    const writable = new WritableStream({
      write({ data, position }) {
        const end = position + data.length;
        blob = new Blob(position === blob.size ? [blob, data] : [blob.slice(0, position), data, blob.slice(end)]);
      },
    });
    return { target: new library.StreamTarget(writable, { chunked: true, chunkSize: 8 * 1024 * 1024 }), result: () => blob.slice(0, blob.size, 'video/mp4') };
  }

  /** O codificador do aparelho pode não aceitar 4K: desce para a maior medida que ele aceita. */
  async function fitEncoder(plan) {
    const { canEncodeVideo, Quality } = library;
    for (const side of [plan.side, ...SIDES.filter((value) => value < plan.side)]) {
      const width = even((plan.width * side) / plan.side), height = even((plan.height * side) / plan.side);
      if (await canEncodeVideo('avc', { width, height, quality: new Quality({ bitrate: plan.videoRate }) })) return { ...plan, width, height };
    }
    throw friendly('Este navegador não consegue gerar vídeo MP4 (H.264). Tente uma versão recente do Chrome, do Edge ou do Safari.');
  }

  // Vídeo HDR passa por um canvas comum: sem isso as cores sairiam lavadas num MP4 sem HDR.
  function flattenHdr({ width, height }) {
    const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d');
    return (sample) => { sample.draw(ctx, 0, 0, width, height); return canvas; };
  }

  /** `trim`: parte do vídeo a gerar, { start, end } em segundos; sem ele, o vídeo inteiro. */
  async function encode(plan, mine, trim) {
    const { Conversion, Output, Mp4OutputFormat, Quality } = library;
    const { target, result } = blobTarget();
    const { width, height } = plan;
    const current = await Conversion.init({
      input: source.input, tracks: 'primary', showWarnings: false, ...(trim && { trim }),
      output: new Output({ format: new Mp4OutputFormat({ fastStart: 'reserve' }), target }),
      tags: {}, // não leva título, aparelho nem local de gravação para o arquivo novo
      video: {
        codec: 'avc', forceTranscode: true, width, height, fit: 'fill', allowTransformationMetadata: false,
        quality: new Quality({ bitrate: plan.videoRate }), ...(plan.fps && { frameRate: plan.fps }),
        ...(source.hdr && { process: flattenHdr(plan), processedWidth: width, processedHeight: height }),
      },
      audio: checked('vcSound') === 'remove' ? { discard: true }
        : { codec: 'aac', ...(plan.lowerSound && { forceTranscode: true, quality: new Quality({ bitrate: plan.soundRate }) }) },
    });
    if (mine !== job) return null;
    if (!current.isValid) throw friendly('Este navegador não consegue converter este vídeo. Tente em outro navegador.');
    conversion = current;
    const started = performance.now();
    let shown = -1;
    current.onProgress = (value) => {
      const percent = Math.min(99, Math.floor(value * 100));
      if (mine !== job || percent === shown) return;
      shown = percent;
      const elapsed = (performance.now() - started) / 1000, left = (elapsed / value) * (1 - value);
      showProgress(percent);
      setStatus(`Comprimindo: ${percent}%${elapsed > 3 && left > 2 ? `, falta cerca de ${duration(left < 60 ? Math.ceil(left / 5) * 5 : Math.ceil(left / 60) * 60)}` : ''}`);
    };
    try { await current.execute(); } finally { if (conversion === current) conversion = null; }
    const lostSound = source.soundRate > 0 && current.discardedTracks.some(({ track, reason }) => track.type === 'audio' && reason !== 'discarded_by_user');
    return { blob: result(), width, height, lostSound };
  }

  /** Trava a tela, faz o trabalho e cuida de erro e cancelamento. `task` recebe o número do trabalho. */
  async function work(task) {
    if (busy || !source || !makePlan()) return;
    const mine = ++job;
    busy = true; hideResult(); before.pause(); update();
    setStatus('Preparando o vídeo…'); showProgress(0);
    // Celular: sem isto a tela apaga no meio e o navegador para de trabalhar.
    const awake = await navigator.wakeLock?.request('screen').catch(() => null);
    try {
      await task(mine);
    } catch (err) {
      if (mine !== job) return;
      fail(err, 'Não deu para comprimir este vídeo até o fim. Tente de novo ou escolha uma qualidade mais leve.');
    } finally {
      awake?.release().catch(() => {});
      if (mine === job) { busy = false; progress.hidden = true; update(); }
    }
  }

  async function compress(mine) {
    const { file } = source, trim = clip.whole ? null : { start: clip.start, end: clip.end };
    let plan = makePlan();
    let made = await encode(await fitEncoder(plan), mine, trim);
    // Passou do limite (a taxa pedida é uma média): mais uma vez, com a folga que faltou.
    if (made && plan.limit && made.blob.size > plan.limit) {
      plan = makePlan((plan.limit / made.blob.size) * 0.95);
      made = plan && await encode(await fitEncoder(plan), mine, trim);
      if (mine === job && (!made || made.blob.size > plan.limit)) throw friendly('Não deu para chegar nesse tamanho. Escolha um limite maior ou um trecho mais curto.');
    }
    if (!made || mine !== job) return;
    const { blob } = made;
    if (blob.size >= file.size) {
      setStatus(`O resultado (${formatBytes(blob.size)}) não ficou menor que o original (${formatBytes(file.size)}): esse vídeo já estava bem comprimido, então nada foi baixado.`, true);
      return;
    }
    const name = `${baseName(file.name)}${trim ? '-trecho' : ''}-comprimido.mp4`;
    showResult(made, 'Depois', clip.length);
    kompres.downloadBlob(blob, name);
    const summary = trim
      ? `Trecho de ${duration(clip.length)} pronto: ${formatBytes(blob.size)}.`
      : `Vídeo comprimido: ${formatBytes(blob.size)}, ${formatNumber((1 - blob.size / file.size) * 100, 0)}% menor.`;
    setStatus(`${summary} O download começou.${made.lostSound ? ' O navegador não conseguiu converter o som, e o vídeo saiu mudo.' : ''}`, made.lostSound);
    done.show(blob, name, {
      share: 'O vídeo foi para a pasta de downloads. Também dá para mandar direto para uma conversa.',
      noShare: 'O vídeo foi para a pasta de downloads.',
    });
  }

  /** Poucos segundos com os ajustes escolhidos, a partir do ponto em que o vídeo está parado. */
  async function preview(mine) {
    const at = before.currentTime, last = Math.max(clip.start, clip.end - PREVIEW_SECONDS);
    const start = at >= clip.start && at < clip.end ? Math.min(at, last) : clip.start;
    const end = Math.min(clip.end, start + PREVIEW_SECONDS);
    const made = await encode(await fitEncoder(makePlan()), mine, { start, end });
    if (!made || mine !== job) return;
    before.currentTime = start;
    showResult(made, 'Prévia', end - start);
    // No celular o botão fica abaixo do vídeo: leva a pessoa até a comparação.
    afterBox.scrollIntoView({ block: 'nearest' });
    setStatus('Prévia pronta: compare com o original no mesmo ponto. Nada foi baixado.');
  }

  function fail(err, message) {
    if (!err?.friendly) console.error(err);
    const offline = /dynamically imported|module script|import/i.test(String(err?.message));
    setStatus(err?.friendly || (offline ? 'Não foi possível carregar o compressor. Verifique a conexão e tente de novo.' : message), true);
  }

  /** Invalida o trabalho em andamento e para o codificador. */
  function stop() {
    job++;
    conversion?.cancel().catch(() => {});
    conversion = null; busy = false; progress.hidden = true;
  }

  /* ---------- tela ---------- */

  function showProgress(percent) {
    progress.hidden = false;
    progress.setAttribute('aria-valuenow', percent);
    progressFill.style.width = `${percent}%`;
  }

  function showResult({ blob, width, height }, label, seconds) {
    hasResult = true;
    afterLabel.textContent = label;
    afterUrl = URL.createObjectURL(blob);
    after.src = afterUrl + FIRST_FRAME;
    kompres.files.metaLine(afterInfo, [formatBytes(blob.size), `${width} × ${height} px`, duration(seconds)]);
    afterBox.hidden = false;
  }

  function hideResult() {
    if (afterUrl) URL.revokeObjectURL(afterUrl);
    afterUrl = ''; hasResult = false;
    after.removeAttribute('src'); after.load();
    afterBox.hidden = true; done.hide();
  }

  function clearSource() {
    hideResult();
    if (source) { source.input.dispose(); URL.revokeObjectURL(source.url); }
    source = null;
    before.removeAttribute('src'); before.load();
    stage.hidden = true;
  }

  /** Mudou um ajuste ou o trecho: o resultado mostrado deixa de valer. */
  function settingsChanged() {
    if (hasResult) { hideResult(); setStatus(); }
    update();
  }

  function update() {
    showEstimate(); showClip();
    runBtn.disabled = previewBtn.disabled = busy || !source || !makePlan();
    runBtn.textContent = busy ? 'Comprimindo…' : RUN_LABEL;
    clearBtn.disabled = !source;
    clearBtn.textContent = busy ? 'Cancelar' : 'Limpar';
    [...root.querySelectorAll('.controls input'), ...clip.inputs, playBtn].forEach((control) => { control.disabled = busy; });
  }

  runBtn.addEventListener('click', () => work(compress), { signal });
  previewBtn.addEventListener('click', () => work(preview), { signal });
  clearBtn.addEventListener('click', () => {
    const canceled = busy;
    stop();
    if (!canceled) clearSource();
    setStatus(canceled ? 'Compressão cancelada.' : '');
    update();
  }, { signal });
  root.addEventListener('change', (event) => { if (event.target.matches('input[type="radio"]')) settingsChanged(); }, { signal });
  signal.addEventListener('abort', () => { stop(); clearSource(); });
  update();
});
