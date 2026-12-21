/* Criar GIF (/criar-gif/) e Vídeo para GIF (/converter/video-para-gif/, data-mode="video"): imagens, um trecho de vídeo ou um GIF pronto viram os quadros de um GIF animado.
 * Montado a cada exibição da página (src/scripts/app.ts); `document` é restrito à página
 * e `signal` é abortado quando o usuário navega para outra ferramenta.
 * A prévia toca os quadros num canvas; o GIF é codificado com gifenc num Web Worker
 * (gif-worker.js), carregado só quando o usuário pede para criar o arquivo. */
kompres.register('gif-maker', (signal, document) => {
  const $ = (id) => document.getElementById(id);
  const fileInput = $('gifFile'), dropZone = $('gifDrop'), stage = $('gifStage'), body = $('gifBody');
  const canvas = $('gifCanvas'), playBtn = $('gifPlay'), counter = $('gifCounter'), info = $('gifInfo');
  const queue = $('gifQueue'), indicator = $('gifIndicator');
  const delayInput = $('gifDelay'), delayNum = $('gifDelayNum'), delayHint = $('gifDelayHint'), delayReset = $('gifDelayReset');
  const widthSelect = $('gifWidth'), sizeHint = $('gifSizeHint'), bgInput = $('gifBg'), bgHex = $('gifBgHex');
  const bgModes = $('gifBgModes'), colorRow = $('gifColorRow'), bgHint = $('gifBgHint');
  const fitNote = $('gifFitNote'), fitText = $('gifFitText'), fitToggle = $('gifFitToggle');
  const runBtn = $('gifRun'), clearBtn = $('gifClear'), statusLine = $('gifStatus');
  // Painel de trecho do vídeo.
  const vPanel = $('gifVideo'), vEl = $('gifVideoEl'), vMeta = $('gifVideoMeta'), vHint = $('gifVideoHint');
  const vStart = $('gifVideoStart'), vEnd = $('gifVideoEnd'), vStartNum = $('gifVideoStartNum'), vEndNum = $('gifVideoEndNum');
  const vOk = $('gifVideoOk'), vPlay = $('gifVideoPlay'), vCancel = $('gifVideoCancel');
  // Texto sobre o GIF, velocidade e sentido.
  const textInput = $('gifText'), textColor = $('gifTextColor'), textChips = $('gifTextChips'), tapIcon = $('gifTap');
  // Depois de criar: compartilhar e baixar de novo.
  const doneBox = $('gifDone'), shareBtn = $('gifShare'), againBtn = $('gifAgain'), doneText = $('gifDoneText');

  // Página Vídeo para GIF: só vídeo, e quadros suficientes para 15 s a 10 por segundo.
  const videoOnly = document.querySelector('.gif-tool').dataset.mode === 'video';
  const MAX_FRAMES = videoOnly ? 150 : 60;
  const FIRST_CLIP_SECONDS = videoOnly ? 5 : 15; // trecho já marcado ao abrir: curto, para o GIF não nascer pesado
  // Memória dos quadros de vídeo: 60 quadros verticais de 800 px. Com mais quadros, cada um é guardado menor.
  const CLIP_PIXELS = 6.8e7, MIN_FRAME_PIXELS = 2.5e5;
  const MAX_SOURCE_PIXELS = 1.5e6;  // cada foto é guardada reduzida: 60 fotos de 12 MP não cabem na memória
  const MAX_VIDEO_WIDTH = 800;      // maior largura de saída: quadro de vídeo maior que isso só gastaria memória
  const MAX_CLIP_SECONDS = 15;
  const MIN_CLIP_SECONDS = 0.2;
  const MIN_DELAY = 20, MAX_DELAY = 10000; // ms; abaixo de 20 ms os navegadores tocam o quadro em 100 ms
  const SAMPLE_PIXELS = 400000;     // pixels amostrados de todos os quadros para montar a paleta
  const WORKER_URL = '/js/gif-worker.js?v=2';
  const FILE_NAME = 'kompres-animado.gif';
  const BG_HINT = bgHint.textContent;

  let frames = [];      // { id, name, bitmap, width, height, thumbUrl, el, delay (ms ou null = geral), alpha }
  let nextId = 1;
  let current = 0;      // quadro exibido na prévia
  let generalDelay = Number(delayInput.value); // ms; o campo digitado vai além do fim do controle deslizante
  let playing = true;
  let timer = 0;
  let busy = false;     // criando o GIF
  let jobId = 0;        // invalida uma criação em andamento (Limpar, sair da página)
  let encoder = null;   // codificador da criação em andamento
  let loading = Promise.resolve();
  let epoch = 0;        // muda no Limpar: leituras em andamento param de acrescentar quadros
  let clip = null;      // painel de trecho aberto, esperando a escolha: { duration, room, resolve }
  let extracting = null; // extração de quadros do vídeo em andamento: { cancelled }
  const ctx = canvas.getContext('2d');

  /* ---------- utilidades ---------- */

  function setStatus(message = '', error = false) {
    statusLine.textContent = message; statusLine.hidden = !message; statusLine.classList.toggle('error', error);
  }
  const checked = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
  const num = (value, digits = 1) => value.toLocaleString('pt-BR', { maximumFractionDigits: digits });
  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes}\u00a0B`;
    if (bytes < 1024 * 1024) return `${num(bytes / 1024)}\u00a0KB`;
    return `${num(bytes / (1024 * 1024), 2)}\u00a0MB`;
  }
  const settings = () => ({
    delay: generalDelay,
    width: Number(widthSelect.value),
    fit: checked('gifFit'),
    bg: bgInput.value,
    // Só vale enquanto algum quadro tiver transparência; sem isso a opção nem aparece.
    transparent: frames.some((frame) => frame.alpha) && checked('gifBgMode') === 'transparent',
    repeat: checked('gifRepeat') === 'once' ? -1 : 0, // gifenc: 0 = sempre, -1 = sem bloco de repetição (toca uma vez)
    colors: Number(checked('gifColors')),
    speed: Number(checked('gifSpeed')),       // multiplica o tempo de todos os quadros (2 = mais lenta)
    direction: checked('gifDirection'),       // forward, reverse ou bounce (vai e volta)
    text: textInput.value.trim(),
    textPos: checked('gifTextPos'),
    textSize: checked('gifTextSize'),
    textColor: textColor.value,
  });
  const backdrop = (s) => (s.transparent ? null : s.bg);

  // Ordem em que os quadros tocam: normal, de trás pra frente ou vai e volta (sem repetir as pontas).
  function sequence(count, direction) {
    const forward = Array.from({ length: count }, (_, i) => i);
    if (direction === 'reverse') return forward.reverse();
    if (direction === 'bounce' && count > 2) return [...forward, ...forward.slice(1, -1).reverse()];
    return forward;
  }
  // Tempo que o quadro fica na tela, já com a velocidade escolhida.
  const playDelay = (frame, s) => roundDelay(frameDelay(frame, s.delay) * s.speed);

  /* Texto sobre o GIF: letra grossa com contorno, para ler sobre qualquer foto. */
  const TEXT_SIZES = { s: 0.075, m: 0.105, l: 0.145 };
  function contrastOf(hex) {
    const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? '#111111' : '#ffffff';
  }
  function wrapLines(context, text, maxWidth) {
    const lines = [];
    for (const paragraph of text.split(/\n/)) {
      let line = '';
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (line && context.measureText(next).width > maxWidth) { lines.push(line); line = word; } else line = next;
      }
      if (line) lines.push(line);
    }
    return lines.slice(0, 4);
  }
  function drawText(context, width, height, s) {
    if (!s.text) return;
    let size = Math.round(Math.min(width, height * 1.3) * TEXT_SIZES[s.textSize]);
    const pad = Math.round(Math.min(width, height) * 0.05);
    context.save();
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.lineJoin = 'round';
    let lines;
    // Diminui a letra até o texto caber em até 4 linhas.
    for (;;) {
      context.font = `800 ${size}px Inter, "Segoe UI", Arial, sans-serif`;
      lines = wrapLines(context, s.text, width - pad * 2);
      const widest = Math.max(...lines.map((line) => context.measureText(line).width));
      if ((widest <= width - pad * 2 && lines.length * size * 1.15 <= height * 0.45) || size <= 12) break;
      size = Math.max(12, Math.round(size * 0.9));
    }
    const lineHeight = size * 1.15, block = lineHeight * lines.length;
    const top = s.textPos === 'top' ? pad : s.textPos === 'middle' ? (height - block) / 2 : height - pad - block;
    context.lineWidth = Math.max(2, size * 0.18);
    context.strokeStyle = contrastOf(s.textColor);
    context.fillStyle = s.textColor;
    lines.forEach((line, i) => {
      const y = top + lineHeight * (i + 0.5);
      context.strokeText(line, width / 2, y);
      context.fillText(line, width / 2, y);
    });
    context.restore();
  }
  // Quadro como vai para o GIF: foto, fundo e texto.
  function drawComposite(context, frame, width, height, s) {
    drawFrame(context, frame, width, height, s.fit, backdrop(s));
    drawText(context, width, height, s);
  }

  // O GIF guarda o tempo em centésimos de segundo: arredonda para 10 ms, como o arquivo vai ficar.
  const roundDelay = (ms) => Math.min(MAX_DELAY, Math.max(MIN_DELAY, Math.round(ms / 10) * 10));
  // Tempo de um quadro: o dele, se tiver; senão o geral.
  const frameDelay = (frame, general = generalDelay) => frame.delay ?? general;

  // Muda o tempo geral e leva o controle deslizante junto (ele para no próprio máximo).
  function setGeneralDelay(ms) {
    generalDelay = roundDelay(ms);
    delayInput.value = generalDelay;
    delayNum.value = generalDelay;
    window.updateAllRangeFills?.();
  }

  // Campo de tempo digitado: vale ao sair do campo ou com Enter. `apply` recebe o número, ou null se
  // o texto não serve, e deve reescrever o campo com o valor que ficou.
  function numberField(input, parse, apply) {
    input.addEventListener('focus', () => input.select(), { signal });
    input.addEventListener('change', () => {
      const value = parse(input.value.trim());
      apply(Number.isFinite(value) && value >= 0 ? value : null);
    }, { signal });
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur(); }, { signal });
  }
  const parseSeconds = (text) => parseFloat(text.replace(',', '.'));
  const parseMs = (text) => parseFloat(text.replace(/[.\s](?=\d{3}$)/, '').replace(',', '.')); // "1.500" = 1500
  const plain = (value) => value.toLocaleString('pt-BR', { maximumFractionDigits: 2, useGrouping: false });

  // Largura escolhida; altura pela proporção do primeiro quadro.
  function outputSize() {
    const width = Number(widthSelect.value), first = frames[0];
    if (!first) return { width, height: Math.round(width * 0.75) };
    return { width, height: Math.min(2000, Math.max(16, Math.round(width * first.height / first.width))) };
  }

  // Desenha um quadro no tamanho do GIF: "fit" cabe inteiro sobre o fundo, "fill" cobre e corta as sobras.
  // No "fill", frame.focus diz que parte fica visível (0 = borda esquerda/topo, 0,5 = centro, 1 = direita/base).
  // `bg` nulo deixa o fundo transparente; com cor, ela também cobre as áreas transparentes do quadro.
  function drawFrame(context, frame, width, height, fit, bg) {
    if (bg) { context.fillStyle = bg; context.fillRect(0, 0, width, height); }
    else context.clearRect(0, 0, width, height);
    const scale = fit === 'fill'
      ? Math.max(width / frame.width, height / frame.height)
      : Math.min(width / frame.width, height / frame.height);
    const w = frame.width * scale, h = frame.height * scale;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    const fx = fit === 'fill' ? frame.focus.x : 0.5, fy = fit === 'fill' ? frame.focus.y : 0.5;
    context.drawImage(frame.bitmap, (width - w) * fx, (height - h) * fy, w, h);
  }

  function disposeFrame(frame) {
    frame.bitmap.close();
  }

  /* ---------- entrada ---------- */

  const isImage = (file) => /^image\/(png|jpeg|webp)$/.test(file.type);
  const isGif = (file) => file.type === 'image/gif' || (!file.type && /\.gif$/i.test(file.name));
  // Alguns sistemas entregam .mov sem tipo: a extensão também vale.
  const isVideo = (file) => /^video\//.test(file.type) || (!file.type && /\.(mp4|m4v|webm|mov)$/i.test(file.name));

  fileInput.addEventListener('change', () => { const files = Array.from(fileInput.files); fileInput.value = ''; addFiles(files); }, { signal });
  kompres.fileDrop({ signal, document, zone: dropZone, onFiles: (files) => addFiles(files) });

  // Fila: arquivos soltos durante a leitura entram depois, na ordem.
  function addFiles(files) {
    loading = loading.then(() => loadFiles(files)).catch(() => {});
  }

  async function loadFiles(files) {
    if (signal.aborted || !files.length) return;
    const mine = epoch;
    const stale = () => signal.aborted || mine !== epoch;
    const usable = files.filter((file) => isVideo(file) || (!videoOnly && (isImage(file) || isGif(file))));
    const rejected = files.length - usable.length;
    const infos = [], notes = [];
    if (rejected && videoOnly) notes.push('Esta página recebe vídeo (MP4, MOV ou WebM). Para fotos e GIF pronto, use a página Criar GIF.');
    else if (rejected) notes.push(rejected === 1 ? '1 arquivo não é imagem, GIF nem vídeo e foi ignorado.' : `${rejected} arquivos não são imagem, GIF nem vídeo e foram ignorados.`);

    let failed = 0;
    for (let i = 0; i < usable.length; i++) {
      if (stale()) return;
      const file = usable[i];
      if (frames.length >= MAX_FRAMES) {
        const left = usable.length - i;
        notes.push(`O GIF aceita até ${MAX_FRAMES} quadros: ${left === 1 ? '1 arquivo ficou' : `${left} arquivos ficaram`} de fora.`);
        break;
      }
      try {
        if (isVideo(file)) await addVideo(file, infos, notes, stale);
        else if (isGif(file)) await addGif(file, notes, stale);
        else {
          if (usable.length > 1) setStatus(`Abrindo imagem ${i + 1} de ${usable.length}…`);
          const frame = await openImage(file);
          if (stale()) { disposeFrame(frame); return; }
          addFrame(frame);
        }
      } catch (err) {
        if (stale()) return;
        console.error(err);
        if (isVideo(file)) notes.push('O navegador não conseguiu abrir este vídeo. Isso acontece com formatos que ele não toca (alguns MOV e MP4 gravados em HEVC, por exemplo). Tente em outro navegador ou converta o vídeo para MP4 comum (H.264).');
        else failed++;
      }
    }
    if (stale()) return;
    if (failed) notes.push(failed === 1 ? '1 imagem não pôde ser aberta (arquivo corrompido?).' : `${failed} imagens não puderam ser abertas (arquivos corrompidos?).`);
    setStatus([...infos, ...notes].join(' '), notes.length > 0);
  }

  function addFrame(frame) {
    frames.push(frame);
    queue.append(frame.el);
    // Com o segundo quadro já existe animação: a prévia começa a tocar sozinha.
    if (frames.length === 2) playing = true;
    refresh();
  }

  // Decodifica respeitando o EXIF e guarda como quadro.
  async function openImage(file) {
    const source = await createImageBitmap(file, { imageOrientation: 'from-image' });
    try { return await makeFrame(source, source.width, source.height, file.name); }
    finally { source.close(); }
  }

  // Guarda uma cópia reduzida da fonte (imagem, quadro de GIF ou de vídeo) e gera a miniatura e o cartão.
  async function makeFrame(source, sourceWidth, sourceHeight, name, { maxWidth = Infinity, maxPixels = MAX_SOURCE_PIXELS, checkAlpha = true } = {}) {
    const factor = Math.min(1, Math.sqrt(maxPixels / (sourceWidth * sourceHeight)), maxWidth / sourceWidth);
    const width = Math.max(1, Math.round(sourceWidth * factor)), height = Math.max(1, Math.round(sourceHeight * factor));
    let bitmap;
    if (factor < 1 || !(source instanceof ImageBitmap)) {
      const work = document.createElement('canvas');
      work.width = width; work.height = height;
      const c = work.getContext('2d');
      c.imageSmoothingQuality = 'high';
      c.drawImage(source, 0, 0, width, height);
      bitmap = await createImageBitmap(work);
      work.width = work.height = 0;
    } else {
      bitmap = await createImageBitmap(source);
    }
    try {
      const thumbUrl = thumbnail(bitmap);
      const frame = { id: nextId++, name, bitmap, width, height, thumbUrl, el: null, delay: null, focus: { x: 0.5, y: 0.5 }, alpha: checkAlpha && hasTransparency(bitmap) };
      frame.el = buildCard(frame);
      return frame;
    } catch (err) { bitmap.close(); throw err; }
  }

  // Procura pixels transparentes numa cópia pequena: basta para decidir se a opção "Fundo transparente" aparece.
  function hasTransparency(bitmap) {
    const side = 96, factor = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const probe = document.createElement('canvas');
    probe.width = Math.max(1, Math.round(bitmap.width * factor));
    probe.height = Math.max(1, Math.round(bitmap.height * factor));
    const c = probe.getContext('2d', { willReadFrequently: true });
    c.drawImage(bitmap, 0, 0, probe.width, probe.height);
    const data = c.getImageData(0, 0, probe.width, probe.height).data;
    probe.width = probe.height = 0;
    for (let a = 3; a < data.length; a += 4) if (data[a] < 250) return true;
    return false;
  }

  // Miniatura pequena em JPEG: um <img> com a foto original decodificaria a imagem inteira.
  function thumbnail(bitmap) {
    const side = 220, factor = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const thumb = document.createElement('canvas');
    thumb.width = Math.max(1, Math.round(bitmap.width * factor));
    thumb.height = Math.max(1, Math.round(bitmap.height * factor));
    const c = thumb.getContext('2d');
    c.fillStyle = '#fff'; c.fillRect(0, 0, thumb.width, thumb.height);
    c.drawImage(bitmap, 0, 0, thumb.width, thumb.height);
    // toDataURL, e não toBlob: o Chrome deixa o toBlob para quando está ocioso e cada quadro podia esperar 1 s.
    const url = thumb.toDataURL('image/jpeg', 0.8);
    thumb.width = thumb.height = 0;
    return url;
  }

  function buildCard(frame) {
    const li = document.createElement('li');
    li.className = 'gif-frame';
    li.dataset.id = frame.id;
    li.innerHTML = `
      <div class="gif-frame-thumb"><img alt="" draggable="false"><span class="gif-frame-num"></span></div>
      <button type="button" class="gif-frame-remove" data-act="remove"><span class="ico i-x" aria-hidden="true"></span></button>
      <div class="gif-frame-tools">
        <button type="button" class="gif-frame-btn" data-act="left"><span class="ico i-chevron-left" aria-hidden="true"></span></button>
        <span class="gif-grip" title="Arraste para mudar a ordem" aria-hidden="true"><span class="ico i-grip" aria-hidden="true"></span></span>
        <button type="button" class="gif-frame-btn" data-act="right"><span class="ico i-chevron-right" aria-hidden="true"></span></button>
      </div>
      <label class="gif-frame-time" title="Tempo deste quadro, em segundos. Vazio usa o tempo geral.">
        <input type="text" inputmode="decimal" autocomplete="off" maxlength="5" data-act="time" data-ah-label="Tempo do quadro">
        <span aria-hidden="true">s</span>
      </label>`;
    const img = li.querySelector('img');
    img.src = frame.thumbUrl;
    img.alt = frame.name;
    li.querySelector('.gif-frame-thumb').title = frame.name;
    return li;
  }

  // Mostra no cartão o tempo próprio do quadro (vazio = usa o geral).
  function syncTime(frame) {
    frame.el.querySelector('.gif-frame-time input').value = frame.delay == null ? '' : num(frame.delay / 1000, 2);
  }

  // Tempo dos quadros que vieram de um vídeo ou GIF. Com a lista vazia e um ritmo só, ele vira o
  // tempo geral (o controle continua mandando em tudo); senão cada quadro guarda o seu.
  function applyTiming(list, delays, wasEmpty) {
    const kept = list.map((frame, i) => ({ frame, delay: delays[i] })).filter(({ frame }) => frames.includes(frame));
    if (!kept.length) return;
    const first = kept[0].delay;
    const single = kept.every(({ delay }) => delay === first);
    if (wasEmpty && single && kept.length === frames.length) {
      setGeneralDelay(first);
    } else {
      kept.forEach(({ frame, delay }) => { frame.delay = delay; syncTime(frame); });
    }
    refresh();
  }

  /* ---------- GIF pronto como entrada ---------- */

  async function addGif(file, notes, stale) {
    const room = MAX_FRAMES - frames.length, wasEmpty = !frames.length;
    let supported = typeof ImageDecoder === 'function';
    if (supported) { try { supported = await ImageDecoder.isTypeSupported('image/gif'); } catch { supported = false; } }
    if (!supported) {
      // Sem ImageDecoder o navegador só entrega o primeiro quadro do GIF.
      const frame = await openImage(file);
      if (stale()) { disposeFrame(frame); return; }
      addFrame(frame);
      notes.push('Este navegador não permite abrir GIF animado: só o primeiro quadro entrou. Para editar todos os quadros, use uma versão recente do Chrome ou do Edge.');
      return;
    }
    const decoder = new ImageDecoder({ data: await file.arrayBuffer(), type: 'image/gif' });
    const added = [], delays = [];
    try {
      await decoder.tracks.ready;
      await decoder.completed;
      const total = decoder.tracks.selectedTrack.frameCount;
      const count = Math.min(total, room);
      for (let i = 0; i < count; i++) {
        if (stale()) return;
        if (count > 1) setStatus(`Abrindo quadro ${i + 1} de ${count} do GIF…`);
        const { image } = await decoder.decode({ frameIndex: i });
        try {
          const frame = await makeFrame(image, image.displayWidth, image.displayHeight, `${file.name} · quadro ${i + 1}`);
          if (stale()) { disposeFrame(frame); return; }
          // Duração em microssegundos; GIF sem tempo (ou abaixo de 20 ms) toca a 100 ms nos navegadores.
          const ms = (image.duration || 0) / 1000;
          delays.push(ms >= MIN_DELAY ? roundDelay(ms) : 100);
          added.push(frame);
          addFrame(frame);
        } finally { image.close(); }
      }
      if (total > count) notes.push(`O GIF aberto tem ${total} quadros e só ${count === 1 ? 'o primeiro coube' : `os ${count} primeiros couberam`}: o limite é de ${MAX_FRAMES} quadros.`);
    } finally {
      decoder.close();
      applyTiming(added, delays, wasEmpty);
    }
  }

  /* ---------- vídeo: escolher o trecho e extrair os quadros ---------- */

  // Carrega o vídeo até conhecer tamanho e duração; rejeita se o navegador não consegue tocá-lo.
  async function openVideo(video, url) {
    await new Promise((resolve, reject) => {
      const ac = new AbortController();
      const finish = (ok) => { clearTimeout(guard); ac.abort(); ok ? resolve() : reject(new Error('video')); };
      const guard = setTimeout(() => finish(false), 15000);
      // Vídeo com codec que o navegador não conhece pode abrir só o som: largura zero.
      video.addEventListener('loadedmetadata', () => finish(video.videoWidth > 0 && video.videoHeight > 0), { signal: ac.signal });
      video.addEventListener('error', () => finish(false), { signal: ac.signal });
      video.muted = true; video.playsInline = true; video.preload = 'auto';
      video.src = url;
      video.load();
    });
    if (!Number.isFinite(video.duration)) {
      // Gravações de tela em WebM chegam sem duração: ir para o fim faz o navegador descobri-la.
      await new Promise((resolve) => {
        const ac = new AbortController();
        const done = () => { clearTimeout(guard); ac.abort(); resolve(); };
        const guard = setTimeout(done, 4000);
        video.addEventListener('durationchange', () => { if (Number.isFinite(video.duration)) done(); }, { signal: ac.signal });
        video.currentTime = 1e7;
      });
      if (Number.isFinite(video.duration)) video.currentTime = 0;
    }
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('video');
  }

  const clipFps = () => Number(checked('gifVideoFps'));

  // O que será extraído com as escolhas atuais do painel.
  function clipValues() {
    const fps = clipFps(), start = Number(vStart.value), end = Number(vEnd.value);
    const wanted = Math.max(1, Math.round((end - start) * fps));
    const count = Math.min(wanted, clip.room);
    return { fps, start, end, wanted, count };
  }

  // Mantém o trecho válido (fim depois do início, até 15 s) e atualiza textos e a prévia.
  function updateClip(moved) {
    if (!clip) return;
    const max = Number(vEnd.max), min = Math.min(MIN_CLIP_SECONDS, max);
    let start = Number(vStart.value), end = Number(vEnd.value);
    if (moved === 'end') {
      start = Math.max(0, Math.min(start, end - min), end - MAX_CLIP_SECONDS);
      if (end - start < min) end = start + min;
    } else {
      end = Math.min(max, Math.max(end, start + min), start + MAX_CLIP_SECONDS);
      if (end - start < min) start = Math.max(0, end - min);
    }
    vStart.value = start.toFixed(2); vEnd.value = end.toFixed(2);
    window.updateAllRangeFills?.();
    vStartNum.value = plain(Number(vStart.value));
    vEndNum.value = plain(Number(vEnd.value));
    const v = clipValues();
    const reduced = v.wanted > v.count;
    vHint.classList.toggle('warn', reduced);
    vHint.textContent = reduced
      ? `Só cabem ${v.count === 1 ? '1 quadro' : `${v.count} quadros`} (o limite é ${MAX_FRAMES}${frames.length ? ` e a lista já tem ${frames.length}` : ''}): o trecho será reduzido para ${num(v.count / v.fps, 1)} s, contados do início. Para manter o trecho todo, encurte-o ou use menos quadros por segundo.`
      : `${v.count === 1 ? '1 quadro' : `${v.count} quadros`} · ${num(v.end - v.start, 2)} s de vídeo. O trecho pode ter até ${MAX_CLIP_SECONDS} s.`;
    if (moved === 'start' || moved === 'end') {
      // A prévia mostra o quadro do ponto que a pessoa está ajustando.
      vEl.pause();
      vEl.currentTime = moved === 'end' ? Math.max(0, end - 0.05) : start;
    }
  }

  // Abre o painel e espera a escolha: devolve { fps, start, end, wanted, count } ou null (cancelado).
  function askClip(file, duration, room) {
    return new Promise((resolve) => {
      clip = { duration, room, resolve };
      const max = Math.max(0.1, Math.floor(duration * 100) / 100);
      vStart.max = vEnd.max = max;
      vStart.value = 0;
      // Começa com um trecho que cabe inteiro no limite de quadros, para não abrir já com aviso.
      vEnd.value = Math.min(max, FIRST_CLIP_SECONDS, Math.max(MIN_CLIP_SECONDS, room / clipFps())).toFixed(2);
      vMeta.textContent = `${file.name} · ${num(duration, 1)} s`;
      setPanelLocked(false);
      vPanel.hidden = false;
      refresh();
      updateClip();
      setStatus();
      vPanel.scrollIntoView?.({ block: 'nearest' });
    });
  }

  function finishClip(value) {
    const pending = clip;
    if (!pending) return;
    clip = null;
    vEl.pause();
    pending.resolve(value);
  }

  // Durante a extração só o Cancelar fica ativo.
  function setPanelLocked(locked) {
    [vStart, vEnd, vStartNum, vEndNum, vOk, vPlay, ...document.querySelectorAll('input[name="gifVideoFps"]')].forEach((el) => { el.disabled = locked; });
    vOk.textContent = locked ? 'Extraindo quadros…' : 'Usar este trecho';
  }

  function closePanel() {
    vEl.pause();
    vEl.removeAttribute('src');
    vEl.load();
    vPanel.hidden = true;
    setPanelLocked(false);
    refresh();
  }

  vStart.addEventListener('input', () => updateClip('start'), { signal });
  vEnd.addEventListener('input', () => updateClip('end'), { signal });
  [[vStartNum, vStart, 'start'], [vEndNum, vEnd, 'end']].forEach(([field, range, side]) => {
    numberField(field, parseSeconds, (seconds) => {
      if (seconds != null) range.value = seconds;
      updateClip(seconds == null ? undefined : side);
    });
  });
  document.querySelectorAll('input[name="gifVideoFps"]').forEach((input) => input.addEventListener('change', () => updateClip('fps'), { signal }));
  vOk.addEventListener('click', () => { if (clip) finishClip(clipValues()); }, { signal });
  vCancel.addEventListener('click', () => {
    if (clip) finishClip(null);
    else if (extracting) extracting.cancelled = true;
  }, { signal });
  // "Ver trecho": toca do início ao fim escolhidos, para conferir antes de extrair.
  vPlay.addEventListener('click', () => {
    if (!clip) return;
    if (!vEl.paused) { vEl.pause(); return; }
    vEl.currentTime = Number(vStart.value);
    vEl.play().catch(() => {});
  }, { signal });
  vEl.addEventListener('timeupdate', () => { if (clip && !vEl.paused && vEl.currentTime >= Number(vEnd.value)) vEl.pause(); }, { signal });
  vEl.addEventListener('play', () => { vPlay.textContent = 'Parar'; }, { signal });
  vEl.addEventListener('pause', () => { vPlay.textContent = 'Ver trecho'; }, { signal });

  // Leva o vídeo até `time` e espera o quadro estar pronto para ser copiado. Com
  // requestVideoFrameCallback, espera também o quadro ser apresentado (em alguns navegadores o
  // `seeked` chega antes da imagem nova); sem ele, vale só o `seeked`.
  // Devolve se o quadro foi confirmado pelo callback.
  function seekTo(video, time, useCallback) {
    return new Promise((resolve, reject) => {
      const ac = new AbortController();
      let seeked = false, presented = false, wait = 0;
      const finish = (error) => { clearTimeout(wait); clearTimeout(guard); ac.abort(); error ? reject(error) : resolve(presented); };
      const guard = setTimeout(() => finish(new Error('video')), 10000);
      if (useCallback) video.requestVideoFrameCallback(() => { presented = true; if (seeked) finish(); });
      const onSeeked = () => {
        if (seeked) return;
        seeked = true;
        if (!useCallback || presented) finish();
        // O callback pode não vir (vídeo fora da tela, quadro igual ao anterior): não espera para sempre.
        else wait = setTimeout(() => finish(), 250);
      };
      video.addEventListener('seeked', onSeeked, { signal: ac.signal });
      // Logo depois de abrir, o primeiro quadro pode chegar sem `seeked` (o vídeo já estava no ponto).
      video.addEventListener('loadeddata', () => { if (!video.seeking) onSeeked(); }, { signal: ac.signal });
      video.addEventListener('error', () => finish(new Error('video')), { signal: ac.signal });
      if (Math.abs(video.currentTime - time) < 0.001 && !video.seeking && video.readyState >= 2) {
        // Já está no ponto e com imagem: não haverá `seeked`.
        presented = true; finish();
        return;
      }
      video.currentTime = time;
    });
  }

  // Extrai os quadros com um <video> fora da tela, um ponto do tempo por vez.
  async function extractFrames(file, url, choice, stale, added) {
    const video = document.createElement('video');
    video.className = 'gif-offscreen';
    video.setAttribute('aria-hidden', 'true');
    video.tabIndex = -1;
    stage.append(video);
    try {
      await openVideo(video, url);
      let useCallback = typeof video.requestVideoFrameCallback === 'function', misses = 0;
      const last = Math.max(0, video.duration - 0.01);
      const used = frames.reduce((sum, frame) => sum + frame.width * frame.height, 0);
      const maxPixels = Math.min(MAX_SOURCE_PIXELS, Math.max(MIN_FRAME_PIXELS, (CLIP_PIXELS - used) / choice.count));
      for (let i = 0; i < choice.count; i++) {
        if (stale() || extracting.cancelled) return;
        setStatus(`Extraindo quadro ${i + 1} de ${choice.count} do vídeo…`);
        const time = Math.min(choice.start + i / choice.fps, last);
        const confirmed = await seekTo(video, time, useCallback);
        // Se o callback não veio duas vezes, este navegador não o dispara aqui: segue só com o `seeked`.
        if (useCallback && !confirmed && ++misses >= 2) useCallback = false;
        const frame = await makeFrame(video, video.videoWidth, video.videoHeight, `${file.name} · ${num(time, 1)} s`, { maxWidth: MAX_VIDEO_WIDTH, maxPixels, checkAlpha: false });
        if (stale()) { disposeFrame(frame); return; }
        added.push(frame);
        addFrame(frame);
      }
    } finally {
      video.removeAttribute('src');
      video.load();
      video.remove();
    }
  }

  async function addVideo(file, infos, notes, stale) {
    const room = MAX_FRAMES - frames.length, wasEmpty = !frames.length;
    const url = URL.createObjectURL(file);
    const added = [];
    let choice = null;
    try {
      setStatus('Abrindo o vídeo…');
      await openVideo(vEl, url);
      if (stale()) return;
      choice = await askClip(file, vEl.duration, room);
      if (!choice || stale()) return;
      extracting = { cancelled: false };
      setPanelLocked(true);
      await extractFrames(file, url, choice, stale, added);
    } finally {
      extracting = null;
      clip = null;
      closePanel();
      URL.revokeObjectURL(url);
      // Quadros já extraídos ficam, mesmo se a extração parou no meio, no ritmo do vídeo.
      if (choice) applyTiming(added, added.map(() => roundDelay(1000 / choice.fps)), wasEmpty);
    }
    if (!added.length || stale()) return;
    infos.push(`${added.length === 1 ? '1 quadro extraído' : `${added.length} quadros extraídos`} do vídeo, a ${choice.fps} quadros por segundo.`);
    if (choice.wanted > choice.count && added.length === choice.count) {
      notes.push(`O trecho foi reduzido para ${num(choice.count / choice.fps, 1)} s para caber no limite de ${MAX_FRAMES} quadros.`);
    }
  }

  /* ---------- fila de quadros ---------- */

  // Reordena os cartões no DOM conforme `frames` e atualiza números, rótulos e estados.
  function renderQueue() {
    const focused = document.activeElement?.closest?.('.gif-frame') ? {
      id: document.activeElement.closest('.gif-frame').dataset.id,
      act: document.activeElement.dataset.act,
    } : null;
    const general = num(generalDelay / 1000, 2);
    frames.forEach((frame, i) => {
      if (queue.children[i] !== frame.el) queue.insertBefore(frame.el, queue.children[i] || null);
      const n = i + 1, el = frame.el;
      el.querySelector('.gif-frame-num').textContent = n;
      el.classList.toggle('current', i === current);
      el.classList.toggle('has-time', frame.delay != null);
      const [left, right] = el.querySelectorAll('.gif-frame-btn');
      const remove = el.querySelector('.gif-frame-remove');
      const time = el.querySelector('.gif-frame-time input');
      left.setAttribute('aria-label', `Mover quadro ${n} para a esquerda`);
      right.setAttribute('aria-label', `Mover quadro ${n} para a direita`);
      remove.setAttribute('aria-label', `Remover quadro ${n}`);
      time.setAttribute('aria-label', `Tempo do quadro ${n} em segundos (vazio usa o tempo geral)`);
      time.placeholder = general; // mostra o tempo geral, que vale enquanto o campo estiver vazio
      left.disabled = busy || i === 0;
      right.disabled = busy || i === frames.length - 1;
      remove.disabled = busy;
      time.disabled = busy;
    });
    // Mover um elemento no DOM tira o foco dele; devolve ao mesmo botão do mesmo quadro.
    if (focused && document.activeElement === document.body) {
      const el = queue.querySelector(`.gif-frame[data-id="${focused.id}"]`);
      let target = el?.querySelector(`[data-act="${focused.act}"]`);
      if (target?.disabled) target = el.querySelector('[data-act]:not(:disabled)');
      target?.focus();
    }
  }

  function moveFrame(from, to) {
    if (from === to || to < 0 || to >= frames.length) return;
    const shown = frames[current];
    const [frame] = frames.splice(from, 1);
    frames.splice(to, 0, frame);
    current = Math.max(0, frames.indexOf(shown));
    refresh();
  }

  function removeFrame(index) {
    const shown = frames[current];
    const [frame] = frames.splice(index, 1);
    // Quem removeu pelo teclado continua na fila: o foco vai para o quadro que ocupou o lugar.
    const hadFocus = frame.el.contains(document.activeElement);
    frame.el.remove();
    disposeFrame(frame);
    current = frames.includes(shown) ? frames.indexOf(shown) : Math.min(index, frames.length - 1);
    current = Math.max(0, current);
    if (!frames.length) setStatus();
    refresh();
    if (hadFocus) (frames[Math.min(index, frames.length - 1)]?.el.querySelector('.gif-frame-remove') || fileInput).focus();
  }

  let suppressClick = false;
  queue.addEventListener('click', (event) => {
    const card = event.target.closest('.gif-frame');
    if (!card || busy) return;
    const index = frames.findIndex((frame) => String(frame.id) === card.dataset.id);
    if (index < 0) return;
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (act === 'left') moveFrame(index, index - 1);
    else if (act === 'right') moveFrame(index, index + 1);
    else if (act === 'remove') removeFrame(index);
    else if (event.target.closest('.gif-frame-thumb') && !suppressClick) {
      // Clique na miniatura: pausa e mostra esse quadro na prévia.
      playing = false; current = index; refresh();
    }
  }, { signal });

  // Tempo próprio de um quadro, em segundos (aceita vírgula). Vazio ou inválido volta ao tempo geral.
  queue.addEventListener('change', (event) => {
    const input = event.target.closest('.gif-frame-time input');
    if (!input) return;
    const frame = frames.find((item) => String(item.id) === input.closest('.gif-frame').dataset.id);
    if (!frame) return;
    const seconds = parseFloat(input.value.replace(',', '.'));
    frame.delay = Number.isFinite(seconds) && seconds > 0 ? roundDelay(seconds * 1000) : null;
    syncTime(frame);
    refresh();
  }, { signal });
  queue.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.closest('.gif-frame-time input')) event.target.blur();
  }, { signal });

  delayReset.addEventListener('click', () => {
    frames.forEach((frame) => { frame.delay = null; syncTime(frame); });
    refresh();
    delayInput.focus();
  }, { signal });

  /* Arrastar para reordenar (Pointer Events). Mouse e caneta arrastam pela miniatura;
     no toque só pela alça ⠿, para o dedo continuar rolando a página sobre as miniaturas. */
  let drag = null; // { pointerId, el, index, startX, startY, x, y, active, ghost, target, raf }

  queue.addEventListener('pointerdown', (event) => {
    if (busy || drag || event.button !== 0 || event.target.closest('button, input')) return;
    const card = event.target.closest('.gif-frame');
    if (!card) return;
    const onGrip = !!event.target.closest('.gif-grip');
    if (!onGrip && (event.pointerType === 'touch' || !event.target.closest('.gif-frame-thumb'))) return;
    if (onGrip) event.preventDefault();
    drag = {
      pointerId: event.pointerId, el: card, index: frames.findIndex((frame) => String(frame.id) === card.dataset.id),
      startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, active: false, ghost: null, target: null, raf: 0,
    };
    try { card.setPointerCapture(event.pointerId); } catch { /* sem captura: o window ainda recebe os eventos */ }
  }, { signal });

  window.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.x = event.clientX; drag.y = event.clientY;
    if (!drag.active) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 6) return;
      startDrag();
    }
    event.preventDefault();
    drag.ghost.style.transform = `translate(${drag.x - drag.startX}px, ${drag.y - drag.startY}px)`;
    findTarget();
  }, { signal, passive: false });

  window.addEventListener('pointerup', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { active, target, index } = drag;
    endDrag();
    if (!active) return;
    // O clique que vem logo depois do arraste não deve selecionar o quadro.
    suppressClick = true; setTimeout(() => { suppressClick = false; }, 0);
    if (target) {
      let to = target.before ? target.position : target.position + 1;
      if (index < to) to--;
      moveFrame(index, to);
    }
  }, { signal });
  window.addEventListener('pointercancel', (event) => { if (drag && event.pointerId === drag.pointerId) endDrag(); }, { signal });

  function startDrag() {
    drag.active = true;
    const rect = drag.el.getBoundingClientRect();
    const ghost = drag.el.cloneNode(true);
    ghost.classList.add('gif-ghost');
    ghost.classList.remove('current');
    ghost.removeAttribute('data-id');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.querySelectorAll('button, input').forEach((control) => { control.tabIndex = -1; });
    Object.assign(ghost.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    queue.parentElement.append(ghost);
    drag.ghost = ghost;
    drag.el.classList.add('dragging');
    queue.classList.add('is-dragging');
    drag.raf = requestAnimationFrame(autoScroll);
  }

  // Perto da borda da janela, rola a página para alcançar quadros fora da tela.
  function autoScroll() {
    if (!drag?.active) return;
    const edge = 60, max = 14;
    let dy = 0;
    if (drag.y < edge) dy = -max * (1 - Math.max(0, drag.y) / edge);
    else if (drag.y > window.innerHeight - edge) dy = max * (1 - Math.max(0, window.innerHeight - drag.y) / edge);
    if (dy) { window.scrollBy(0, dy); findTarget(); }
    drag.raf = requestAnimationFrame(autoScroll);
  }

  // Encontra o cartão mais próximo do ponteiro na mesma linha e mostra a barra de inserção.
  function findTarget() {
    const cards = frames.map((frame) => frame.el);
    let target = null, best = Infinity;
    cards.forEach((card, position) => {
      if (card === drag.el) return;
      const rect = card.getBoundingClientRect();
      if (drag.y < rect.top - 8 || drag.y > rect.bottom + 8) return;
      const center = rect.left + rect.width / 2, distance = Math.abs(drag.x - center);
      if (distance < best) { best = distance; target = { position, before: drag.x < center, rect }; }
    });
    if (!target) {
      const others = cards.filter((card) => card !== drag.el);
      if (others.length) {
        const first = others[0], last = others[others.length - 1];
        if (drag.y < first.getBoundingClientRect().top) target = { position: cards.indexOf(first), before: true, rect: first.getBoundingClientRect() };
        else if (drag.y > last.getBoundingClientRect().bottom) target = { position: cards.indexOf(last), before: false, rect: last.getBoundingClientRect() };
      }
    }
    drag.target = target;
    if (!target) { indicator.hidden = true; return; }
    const wrap = queue.parentElement.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(queue).columnGap) || 0;
    const x = (target.before ? target.rect.left - gap / 2 : target.rect.right + gap / 2) - wrap.left;
    Object.assign(indicator.style, { left: `${x - 1.5}px`, top: `${target.rect.top - wrap.top}px`, height: `${target.rect.height}px` });
    indicator.hidden = false;
  }

  function endDrag() {
    if (!drag) return;
    cancelAnimationFrame(drag.raf);
    drag.ghost?.remove();
    drag.el.classList.remove('dragging');
    try { drag.el.releasePointerCapture(drag.pointerId); } catch { /* já liberado */ }
    queue.classList.remove('is-dragging');
    indicator.hidden = true;
    drag = null;
  }

  /* ---------- prévia animada ---------- */

  // Mostra na prévia a transparência como o GIF vai guardar: cada pixel some ou fica inteiro.
  function hardenAlpha(context, width, height) {
    const image = context.getImageData(0, 0, width, height), data = image.data;
    for (let a = 3; a < data.length; a += 4) data[a] = data[a] < 128 ? 0 : 255;
    context.putImageData(image, 0, 0);
  }

  function refresh() {
    // O palco aparece com quadros na lista ou com o painel de trecho do vídeo aberto.
    stage.hidden = !frames.length && vPanel.hidden;
    body.hidden = !frames.length;
    if (current >= frames.length) current = 0;
    const { width, height } = outputSize();
    const s = settings();
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    if (frames.length) {
      drawComposite(ctx, frames[current], width, height, s);
      if (s.transparent) hardenAlpha(ctx, width, height);
    }
    canvas.classList.toggle('is-transparent', s.transparent);
    canvas.classList.toggle('can-tap', frames.length > 0);
    counter.textContent = frames.length ? `Quadro ${current + 1} de ${frames.length}` : '';
    const loop = sequence(frames.length, s.direction).reduce((sum, i) => sum + playDelay(frames[i], s), 0) / 1000;
    info.textContent = frames.length ? `${width} × ${height} px · ${num(loop, 2)} s por volta` : '';
    sizeHint.textContent = frames.length
      ? `Altura: ${height} px, pela proporção do primeiro quadro.`
      : 'A altura segue a proporção do primeiro quadro.';
    updateFitNote(width, height, s.fit);
    updatePan();
    const own = frames.filter((frame) => frame.delay != null).length;
    delayHint.textContent = `${num(1000 / roundDelay(s.delay * s.speed), 1)} quadros por segundo. Menos tempo deixa a animação mais rápida.`
      + (own ? ` ${own === 1 ? '1 quadro tem' : `${own} quadros têm`} tempo próprio e não ${own === 1 ? 'segue' : 'seguem'} este controle.` : '');
    delayReset.hidden = !own;
    bgHex.textContent = s.bg.toUpperCase();
    // "Fundo transparente" só aparece quando algum quadro tem transparência.
    const alpha = frames.some((frame) => frame.alpha);
    bgModes.hidden = !alpha;
    colorRow.hidden = s.transparent;
    bgHint.textContent = s.transparent
      ? 'O GIF só tem transparência de tudo ou nada: bordas suaves e sombras ficam serrilhadas, como na prévia. Se incomodar, volte para a cor sólida.'
      : BG_HINT;
    if (frames.length < 2) playing = false;
    renderQueue();
    updatePlayer();
    updateUI();
    schedule();
  }

  // Avisa, ao lado da prévia, quando há fotos de outro formato, e troca entre com e sem bordas.
  function updateFitNote(width, height, fit) {
    const odd = frames.filter((frame) => {
      const scale = Math.min(width / frame.width, height / frame.height);
      return Math.max(width - frame.width * scale, height - frame.height * scale) >= 2;
    }).length;
    fitNote.hidden = !odd;
    if (!odd) return;
    const one = odd === 1, fill = fit === 'fill';
    const text = fill
      ? `Sem bordas: ${one ? '1 quadro de outro formato é cortado' : `${odd} quadros de outro formato são cortados`} para preencher o GIF. Arraste a foto na prévia para escolher a parte que aparece.`
      : `${one ? '1 quadro tem' : `${odd} quadros têm`} outro formato e ${one ? 'fica' : 'ficam'} com bordas.`;
    if (fitText.textContent !== text) fitText.textContent = text; // refresh roda a cada quadro da prévia
    const label = fill ? 'Mostrar foto inteira' : 'Tirar as bordas';
    if (fitToggle.textContent !== label) fitToggle.textContent = label;
    fitToggle.disabled = busy;
  }
  /* Sem bordas: arrastar a foto na prévia escolhe a parte que fica no quadro (só do quadro exibido).
     Teclado: setas movem, Home volta ao centro. Duplo clique também centraliza. */
  // Quanto da foto do quadro exibido sobra para fora do GIF, em pixels do GIF.
  function overflow() {
    const frame = frames[current];
    if (!frame || checked('gifFit') !== 'fill') return null;
    const { width, height } = outputSize();
    const scale = Math.max(width / frame.width, height / frame.height);
    const x = frame.width * scale - width, y = frame.height * scale - height;
    return x >= 2 || y >= 2 ? { frame, x: x >= 2 ? x : 0, y: y >= 2 ? y : 0 } : null;
  }
  const clamp01 = (value) => Math.min(1, Math.max(0, value));
  function updatePan() {
    const can = !busy && !!overflow();
    canvas.classList.toggle('can-pan', can);
    canvas.tabIndex = frames.length ? 0 : -1;
    const tap = frames.length < 2 ? 'Toque para adicionar mais fotos' : `Toque para ${playing ? 'pausar' : 'tocar'}`;
    canvas.title = tap;
    canvas.setAttribute('aria-label', can
      ? `Prévia do GIF. ${tap}. Arraste ou use as setas para escolher a parte da foto do quadro ${current + 1} que aparece`
      : `Prévia animada do GIF. ${tap}`);
  }
  function moveFocus(over, dx, dy) {
    // Arrastar a foto para a direita mostra mais da esquerda: o foco anda ao contrário do gesto.
    if (over.x) over.frame.focus.x = clamp01(over.frame.focus.x - dx / over.x);
    if (over.y) over.frame.focus.y = clamp01(over.frame.focus.y - dy / over.y);
  }
  /* Toque na prévia: toca ou pausa (com um quadro só, abre a escolha de mais fotos).
     No modo Sem bordas, arrastar escolhe o corte; um toque sem arrastar continua tocando ou pausando. */
  let pan = null; // { pointerId, over, x, y, startX, startY, moved }
  canvas.addEventListener('pointerdown', (event) => {
    if (busy || event.button !== 0 || !frames.length) return;
    const over = overflow();
    if (over) event.preventDefault();
    pan = { pointerId: event.pointerId, over, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, moved: false };
    try { canvas.setPointerCapture(event.pointerId); } catch { /* segue pelos eventos do próprio canvas */ }
  }, { signal });
  canvas.addEventListener('pointermove', (event) => {
    if (!pan || event.pointerId !== pan.pointerId || !pan.over) return;
    if (!pan.moved) {
      if (Math.hypot(event.clientX - pan.startX, event.clientY - pan.startY) < 6) return;
      pan.moved = true; playing = false;
      canvas.classList.add('panning');
    }
    const ratio = canvas.width / canvas.getBoundingClientRect().width; // a prévia pode estar reduzida na tela
    moveFocus(pan.over, (event.clientX - pan.x) * ratio, (event.clientY - pan.y) * ratio);
    pan.x = event.clientX; pan.y = event.clientY;
    refresh();
  }, { signal });
  const endPan = (event) => {
    if (!pan || event.pointerId !== pan.pointerId) return;
    const tapped = event.type === 'pointerup' && !pan.moved && Math.hypot(event.clientX - pan.startX, event.clientY - pan.startY) < 10;
    pan = null;
    canvas.classList.remove('panning');
    if (tapped) tapPreview();
  };
  canvas.addEventListener('pointerup', endPan, { signal });
  canvas.addEventListener('pointercancel', endPan, { signal });

  function tapPreview() {
    if (frames.length < 2) { fileInput.click(); return; }
    togglePlay();
    // Sinal rápido no meio da prévia de que o toque funcionou.
    tapIcon.classList.toggle('is-playing', playing);
    tapIcon.classList.remove('show');
    void tapIcon.offsetWidth;
    tapIcon.classList.add('show');
  }
  canvas.addEventListener('dblclick', () => {
    const over = overflow();
    if (!over || busy) return;
    over.frame.focus = { x: 0.5, y: 0.5 };
    refresh();
  }, { signal });
  canvas.addEventListener('keydown', (event) => {
    if ((event.key === ' ' || event.key === 'Enter') && frames.length && !busy) { event.preventDefault(); tapPreview(); return; }
    const over = overflow();
    if (!over || busy) return;
    const step = event.shiftKey ? 0.25 : 0.05;
    const keys = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (event.key === 'Home') over.frame.focus = { x: 0.5, y: 0.5 };
    else if (keys[event.key]) {
      // Seta para a direita mostra mais da direita da foto.
      const [kx, ky] = keys[event.key];
      over.frame.focus.x = clamp01(over.frame.focus.x + kx * step);
      over.frame.focus.y = clamp01(over.frame.focus.y + ky * step);
    } else return;
    event.preventDefault();
    playing = false;
    refresh();
  }, { signal });

  fitToggle.addEventListener('click', () => {
    const next = checked('gifFit') === 'fill' ? 'fit' : 'fill';
    document.querySelector(`input[name="gifFit"][value="${next}"]`).click();
  }, { signal });

  function updatePlayer() {
    playBtn.disabled = frames.length < 2;
    playBtn.classList.toggle('is-playing', playing);
    playBtn.setAttribute('aria-label', playing ? 'Pausar prévia' : 'Tocar prévia');
  }

  // A prévia anda pela mesma sequência que o GIF vai ter (normal, ao contrário ou vai e volta).
  let seqPos = 0;
  function schedule() {
    clearTimeout(timer);
    if (!playing || frames.length < 2) return;
    timer = setTimeout(step, playDelay(frames[current], settings())); // cada quadro fica o seu tempo
  }

  function step() {
    const s = settings(), seq = sequence(frames.length, s.direction);
    const at = seq[seqPos] === current ? seqPos : Math.max(0, seq.indexOf(current));
    // "Uma vez": a prévia para no último quadro da sequência, como o GIF vai fazer.
    if (checked('gifRepeat') === 'once' && at === seq.length - 1) { playing = false; refresh(); return; }
    seqPos = (at + 1) % seq.length;
    current = seq[seqPos];
    refresh();
  }

  function togglePlay() {
    if (frames.length < 2) return;
    playing = !playing;
    if (playing && checked('gifRepeat') === 'once') {
      const seq = sequence(frames.length, checked('gifDirection'));
      if (current === seq[seq.length - 1]) { seqPos = 0; current = seq[0]; }
    }
    refresh();
  }
  playBtn.addEventListener('click', togglePlay, { signal });

  // Ajustes atualizam a prévia na hora.
  delayInput.addEventListener('input', () => { setGeneralDelay(Number(delayInput.value)); refresh(); }, { signal });
  numberField(delayNum, parseMs, (ms) => { setGeneralDelay(ms || generalDelay); refresh(); });
  bgInput.addEventListener('input', refresh, { signal });
  widthSelect.addEventListener('change', refresh, { signal });
  document.querySelectorAll('input[name="gifFit"], input[name="gifRepeat"], input[name="gifColors"], input[name="gifBgMode"], input[name="gifSpeed"], input[name="gifDirection"], input[name="gifTextPos"], input[name="gifTextSize"]')
    .forEach((input) => input.addEventListener('change', refresh, { signal }));
  textInput.addEventListener('input', refresh, { signal });
  textColor.addEventListener('input', refresh, { signal });

  // Modelos de texto: a data mais próxima vem primeiro.
  const TEMPLATES = [
    { text: 'Feliz Natal', month: 12, day: 25 },
    { text: 'Feliz Ano Novo', month: 1, day: 1 },
    { text: 'Feliz Dia das Mães', month: 5, day: 10 },
    { text: 'Feliz Dia dos Pais', month: 8, day: 9 },
    { text: 'Feliz Dia dos Namorados', month: 6, day: 12 },
    { text: 'Feliz aniversário' },
    { text: 'Bom dia' },
    { text: 'Parabéns' },
  ];
  function daysUntil({ month, day }) {
    const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let date = new Date(now.getFullYear(), month - 1, day);
    if (date < today) date = new Date(now.getFullYear() + 1, month - 1, day);
    return (date - today) / 864e5;
  }
  const dated = TEMPLATES.filter((t) => t.month).sort((a, b) => daysUntil(a) - daysUntil(b));
  [...dated.slice(0, 3), ...TEMPLATES.filter((t) => !t.month)].forEach(({ text }) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'gif-chip';
    chip.textContent = text;
    chip.setAttribute('data-ah-label', `Modelo de texto: ${text}`);
    chip.addEventListener('click', () => { textInput.value = text; refresh(); }, { signal });
    textChips.append(chip);
  });

  /* ---------- criar o GIF ---------- */

  // Abre o worker module; se o navegador não aceitar, a mesma lógica roda na página.
  function workerEncoder() {
    const worker = new Worker(WORKER_URL, { type: 'module' });
    let pending = null, broken = false;
    worker.onmessage = ({ data }) => {
      const p = pending; pending = null;
      if (!p) return;
      if (data.type === 'error') p.reject(new Error(data.message)); else p.resolve(data);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      broken = true;
      const p = pending; pending = null;
      p?.reject(Object.assign(new Error('worker'), { workerFailed: true }));
    };
    return {
      send(message, transfer = []) {
        if (broken) return Promise.reject(Object.assign(new Error('worker'), { workerFailed: true }));
        return new Promise((resolve, reject) => { pending = { resolve, reject }; worker.postMessage(message, transfer); });
      },
      close() { worker.terminate(); },
    };
  }

  async function localEncoder() {
    const { handle } = await import(WORKER_URL);
    return {
      async send(message) {
        await new Promise((resolve) => setTimeout(resolve)); // deixa a página atualizar o progresso
        return (await handle(message)).reply;
      },
      close() {},
    };
  }

  // Amostra pixels de todos os quadros (com passo fixo) para a paleta global.
  function collectSamples(list, width, height, s, work) {
    const total = width * height, step = Math.max(1, Math.ceil(total * list.length / SAMPLE_PIXELS));
    const samples = new Uint8Array(Math.ceil(total / step) * list.length * 4);
    let o = 0;
    list.forEach((frame, i) => {
      drawComposite(work, frame, width, height, s);
      const data = work.getImageData(0, 0, width, height).data;
      // Começa cada quadro num deslocamento diferente para não amostrar sempre as mesmas colunas.
      for (let p = i % step; p < total; p += step) {
        const k = p * 4;
        if (s.transparent && data[k + 3] < 128) continue; // pixel que vai sumir não gasta cor da paleta
        samples[o] = data[k]; samples[o + 1] = data[k + 1]; samples[o + 2] = data[k + 2]; samples[o + 3] = 255;
        o += 4;
      }
    });
    // Tudo transparente: a paleta ainda precisa de uma cor (os 4 bytes já estão zerados, só falta a opacidade).
    if (!o) { samples[3] = 255; o = 4; }
    return samples.slice(0, o);
  }

  async function createGif() {
    if (busy || !frames.length) return;
    const job = ++jobId;
    const s = settings(), { width, height } = outputSize();
    // Quadros na ordem em que tocam (vai e volta repete os do meio) e o tempo de cada um, fixados
    // agora: mudar um campo durante a criação não bagunça o arquivo.
    const unique = frames.slice();
    const list = sequence(unique.length, s.direction).map((i) => unique[i]);
    const delays = list.map((frame) => playDelay(frame, s));
    hideDone();
    busy = true; refresh();
    const work = document.createElement('canvas');
    work.width = width; work.height = height;
    const wctx = work.getContext('2d', { willReadFrequently: true });
    try {
      setStatus('Preparando as cores…');
      await new Promise((resolve) => setTimeout(resolve)); // mostra o status antes do trabalho síncrono
      const samples = collectSamples(unique, width, height, s, wctx);
      if (job !== jobId) return;
      const start = { type: 'start', samples, colors: s.colors, repeat: s.repeat, transparent: s.transparent };
      encoder = null;
      try {
        encoder = workerEncoder();
        await encoder.send(start);
      } catch (err) {
        // Sem worker module (navegador antigo, bloqueio): codifica na própria página.
        if (encoder && !err.workerFailed) throw err;
        encoder?.close();
        encoder = await localEncoder();
        await encoder.send(start);
      }
      for (let i = 0; i < list.length; i++) {
        if (job !== jobId) return;
        setStatus(`Criando GIF: quadro ${i + 1} de ${list.length}…`);
        drawComposite(wctx, list[i], width, height, s);
        const pixels = wctx.getImageData(0, 0, width, height).data;
        await encoder.send({ type: 'frame', pixels, width, height, delay: delays[i] }, [pixels.buffer]);
      }
      if (job !== jobId) return;
      const { bytes } = await encoder.send({ type: 'finish' });
      if (job !== jobId) return;
      const blob = new Blob([bytes], { type: 'image/gif' });
      download(blob, FILE_NAME);
      setStatus(`GIF criado: ${formatBytes(blob.size)} · ${list.length} ${list.length === 1 ? 'quadro' : 'quadros'} · ${width} × ${height} px. O download começou.`);
      showDone(blob);
      kompres.recentGifs?.save(blob, { width, height, frames: list.length });
    } catch (err) {
      if (job !== jobId) return;
      console.error(err);
      const network = /fetch|import|module|network/i.test(String(err?.message));
      setStatus(network
        ? 'Não foi possível carregar o codificador de GIF. Verifique a conexão e tente de novo.'
        : 'Não foi possível criar o GIF. Tente com menos quadros ou uma largura menor.', true);
    } finally {
      work.width = work.height = 0;
      if (job === jobId) {
        encoder?.close(); encoder = null;
        busy = false; refresh();
      }
    }
  }

  /* Depois de criar: enviar direto (WhatsApp, Instagram, e-mail) pelo menu de compartilhar do
     aparelho, quando o navegador aceita compartilhar arquivos, ou baixar de novo. */
  let lastBlob = null;
  const canShareFile = (file) => { try { return !!navigator.canShare?.({ files: [file] }); } catch { return false; } };
  function showDone(blob) {
    lastBlob = blob;
    const file = new File([blob], FILE_NAME, { type: 'image/gif' });
    shareBtn.hidden = !canShareFile(file);
    doneText.textContent = shareBtn.hidden
      ? 'O GIF foi para a pasta de downloads. Para mandar no WhatsApp, anexe o arquivo na conversa.'
      : 'O GIF foi para a pasta de downloads. Também dá para mandar direto para uma conversa.';
    doneBox.hidden = false;
  }
  function hideDone() { doneBox.hidden = true; }
  shareBtn.addEventListener('click', async () => {
    if (!lastBlob) return;
    const file = new File([lastBlob], FILE_NAME, { type: 'image/gif' });
    try { await navigator.share({ files: [file] }); }
    catch (err) { if (err?.name !== 'AbortError') setStatus('Não deu para abrir o compartilhamento. O GIF já está na pasta de downloads.', true); }
  }, { signal });
  againBtn.addEventListener('click', () => { if (lastBlob) download(lastBlob, FILE_NAME); }, { signal });

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = name; link.setAttribute('data-ah-label', 'Arquivo baixado'); document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function cancelJob() {
    jobId++;
    encoder?.close(); encoder = null;
    busy = false;
  }

  // Para o que estiver lendo arquivos: fecha o painel de trecho e interrompe a extração do vídeo.
  function cancelLoading() {
    epoch++;
    if (extracting) extracting.cancelled = true;
    finishClip(null);
  }

  function clearAll() {
    cancelJob();
    cancelLoading();
    endDrag();
    frames.forEach(disposeFrame);
    frames = [];
    queue.replaceChildren();
    current = 0; seqPos = 0; lastBlob = null; hideDone(); playing = true;
    clearTimeout(timer);
    setStatus();
    refresh();
  }

  function updateUI() {
    runBtn.disabled = busy || !!extracting || !frames.length; // durante a extração o GIF sairia incompleto
    runBtn.textContent = busy ? 'Criando GIF…' : 'Criar e baixar GIF';
    clearBtn.disabled = !frames.length;
    stage.classList.toggle('is-busy', busy);
  }

  runBtn.addEventListener('click', createGif, { signal });
  clearBtn.addEventListener('click', clearAll, { signal });

  signal.addEventListener('abort', () => {
    cancelJob();
    cancelLoading();
    clearTimeout(timer);
    vEl.pause();
    if (drag) { cancelAnimationFrame(drag.raf); drag.ghost?.remove(); drag = null; }
    frames.forEach(disposeFrame);
    frames = [];
  });

  refresh();
});
