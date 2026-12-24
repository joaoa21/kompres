/* Melhorar imagem com IA: amplia 2× ou 4× com o Swin2SR ou o Real-ESRGAN compacto
 * (public/js/upscale-worker.js).
 * Montado a cada exibição da página (src/scripts/app.ts); `document` é restrito à página
 * e `signal` é abortado ao navegar para outra ferramenta.
 * Aceita até 10 fotos: elas entram numa fila e são processadas uma por vez, com o mesmo modo
 * e a mesma ampliação. O visor (antes/depois, zoom 100%) mostra a foto selecionada na lista.
 * O worker devolve um bloco por vez; cada bloco é pintado sobre a ampliação comum num canvas
 * de trabalho, e a transparência é recolocada a partir do canal alfa ampliado pelo canvas
 * (a IA só trata o RGB). O resultado pronto fica guardado como PNG sem perdas (Blob), que
 * ocupa bem menos memória do que um canvas por foto. A intensidade mistura esse resultado com
 * a ampliação comum no visor e no arquivo baixado, sem rodar a IA de novo. */
kompres.register('upscale', (signal, document) => {
  const { formatBytes, canvasToBlob } = kompres;
  const $ = (id) => document.getElementById(id);
  const fileInput = $('upFile'), dropZone = $('upDrop'), stage = $('upStage'), statusLine = $('upStatus');
  const setStatus = kompres.statusOf(statusLine);
  const runBtn = $('upRun'), cancelBtn = $('upCancel'), clearBtn = $('upClear'), downloadBtn = $('upDownload');
  const zoomBtn = $('upZoom'), addBtn = $('upAdd');
  const frame = $('upFrame'), viewer = $('upViewer'), scrollBox = $('upScroll'), compare = $('upCompare'), handle = $('upHandle');
  const before = $('upBefore'), after = $('upAfter');
  const progress = $('upProgress'), progressBar = $('upProgressBar');
  const batch = $('upBatch'), list = $('upList');
  const strengthInput = $('upStrength');

  const MAX_ITEMS = 10;
  // Ampliação: 2× (padrão) ou 4× (só nos modos de foto). O resultado sai com até 2560 px no
  // maior lado; com placa de vídeo (WebGPU) e memória de sobra, até 3840 px (4K), ou 7680 px
  // (8K) no Foto real, cujo modelo compacto dá conta desse tamanho em segundos. Os 8K só valem
  // em computador que informa a memória (Chrome e Edge): um canvas desse tamanho pode passar do
  // limite do Safari no iPhone. O limite da entrada vem daí, e as imagens são reabertas quando
  // ele muda (escala ou modo).
  let SCALE = 2;
  let gpu = false, roomy = false, huge = false;
  const sideLimit = (scale, model = checked('upModel')) => (huge && model === 'compact' ? 7680 : roomy ? 3840 : 2560) / scale;
  const maxSide = () => sideLimit(SCALE);
  let limit = 1280;      // limite de entrada em vigor (maxSide() da última vez que as fotos foram abertas)
  function paintScaleHint() {
    const real = huge ? ` No Mais fiel, até ${sideLimit(4, 'real')} px.` : '';
    $('upScaleHint').textContent = `4x usa um modo de foto: o Foto real aceita imagens de até ${fmt(sideLimit(4, 'compact'))} px no maior lado.${real}`;
  }
  // Resolvido antes de abrir a primeira imagem (prepare espera por ele).
  const deviceReady = (async () => {
    try { gpu = !!await navigator.gpu?.requestAdapter(); } catch { /* sem WebGPU */ }
    roomy = gpu && (navigator.deviceMemory ?? 8) >= 8;
    huge = roomy && navigator.deviceMemory >= 8 && !navigator.userAgentData?.mobile;
    if (signal.aborted) return;
    limit = maxSide();
    paintScaleHint();
    // Sem placa de vídeo o Mais fiel leva dezenas de minutos por foto: aí ele nem aparece.
    $('upModelFaithful').hidden = !gpu;
  })();
  // Modo de melhoria: "fast" (Swin2SR leve), "compact" (Real-ESRGAN compacto, o Foto real
  // da página) ou "real" (Swin2SR maior, o Mais fiel, só com placa de vídeo).
  const MODEL_INFO = {
    fast: { size: 'cerca de 8 MB', hint: 'Modelo leve (8 MB). Bom para ilustrações, prints e fotos já limpas.' },
    compact: { size: 'cerca de 5 MB', hint: 'Modelo para fotos com ruído e compressão (5 MB). Deixa a foto mais nítida e é o mais rápido dos modos.' },
    real: { size: 'cerca de 50 MB', hint: 'Modelo maior (50 MB). Resultado mais suave e mais fiel ao original, mas bem mais lento.' },
  };
  const PHOTO_MODES = ['compact', 'real'];
  const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
  const FORMAT_OF = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

  // Cada foto: { id, file, source (canvas na resolução de trabalho), width, height, origWidth,
  // origHeight, reduced, hasAlpha, kind, face (tem rosto: true, false ou ainda não visto), state ('queued' | 'working' | 'done' | 'error'),
  // pct, note, error, blob (resultado em PNG), out (arquivo já gerado no formato escolhido),
  // outScale, seconds, device, ui (elementos do cartão) }
  let items = [];
  let current = null;    // foto mostrada no visor
  let worker = null;
  let loaded = null;     // modelo que o worker carregou ou está carregando
  let job = null;        // foto em processamento: { item, canvas, alpha, start, device, done, total, scale }
  let running = false;   // fila em andamento
  let stats = null;      // contagem da rodada: { finished, failed, started }
  let follow = true;     // o visor acompanha a foto em processamento até a pessoa escolher outra
  let saving = false;
  let adding = false;    // abrindo arquivos (ou reabrindo depois de trocar a ampliação)
  let chain = Promise.resolve();
  let nextId = 1;
  let viewRun = 0;
  let zoom = false;
  let pos = 50;          // posição da linha de comparação, em %
  let strength = 100;    // quanto do resultado da IA entra na imagem final, em %
  let viewAi = null;     // resultado da foto do visor, já decodificado: mexer na intensidade não reabre o PNG
  let tipDismissed = false;
  let drag = null;

  const fmt = (n) => n.toLocaleString('pt-BR');
  const checked = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
  function formatTime(seconds) {
    if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1).replace('.', ',') : Math.round(seconds)} s`;
    const m = Math.floor(seconds / 60), s = Math.round(seconds % 60);
    return `${m} min${s ? ` ${s} s` : ''}`;
  }
  // Medida presa à unidade: a linha nunca quebra entre o número e o "px".
  const sizeText = (width, height) => `${fmt(width)}\u00a0×\u00a0${fmt(height)}\u00a0px`;
  const deviceWhere = (device) => device === 'webgpu' ? 'na placa de vídeo' : 'no processador';
  const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;

  function canvas(width, height) {
    const c = document.createElement('canvas'); c.width = width; c.height = height; return c;
  }
  // Zerar o tamanho devolve a memória do canvas na hora, sem esperar o coletor de lixo.
  function free(c) { if (c) c.width = c.height = 0; }
  function drawScaled(source, target) {
    const ctx = target.getContext('2d');
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, target.width, target.height);
    return target;
  }
  // Reduções grandes num passo só serrilham; metade por vez preserva os detalhes.
  function resample(source, width, height) {
    let step = source, w = source.width, h = source.height;
    while (w / 2 >= width && h / 2 >= height) {
      w = Math.round(w / 2); h = Math.round(h / 2);
      const next = drawScaled(step, canvas(w, h));
      if (step !== source) free(step);
      step = next;
    }
    const out = drawScaled(step, canvas(width, height));
    if (step !== source) free(step);
    return out;
  }

  const runnable = (item) => item.state === 'queued';
  const doneItems = () => items.filter((item) => item.state === 'done');
  // Mesma divisão em blocos do worker (miolo de 160 px, ou de 224 px no modelo compacto, mais
  // 16 px de contexto de cada lado): serve para estimar o tempo.
  function tileCount(width, height) {
    const core = checked('upModel') === 'compact' ? 224 : 160;
    const n = (length) => (length <= core + 32 ? 1 : Math.ceil(length / core));
    return n(width) * n(height);
  }

  /* ---------- entrada ---------- */

  // As aberturas entram em fila: soltar arquivos duas vezes seguidas não embaralha a lista.
  const enqueue = (task) => { chain = chain.then(task).catch((error) => console.error(error)); };
  fileInput.addEventListener('change', () => { const files = Array.from(fileInput.files); fileInput.value = ''; enqueue(() => addFiles(files)); });
  kompres.fileDrop({ signal, document, zone: dropZone, onFiles: (files) => enqueue(() => addFiles(files)) });
  addBtn.addEventListener('click', () => fileInput.click());

  // Abre o arquivo e devolve a cópia na resolução de trabalho. Erros saem com uma frase curta.
  async function prepare(file) {
    await deviceReady;
    let bitmap;
    try {
      // from-image: respeita a orientação EXIF das fotos de celular.
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      throw new Error('não foi possível abrir (o arquivo pode estar corrompido).');
    }
    let source;
    try {
      const ow = bitmap.width, oh = bitmap.height;
      if (ow * oh > 60e6) throw new Error('grande');
      const fit = Math.min(1, maxSide() / Math.max(ow, oh));
      const width = Math.max(1, Math.round(ow * fit)), height = Math.max(1, Math.round(oh * fit));
      // Foto maior que o limite é reduzida aqui mesmo, sem pedir confirmação: o tamanho final
      // aparece sob o botão principal e a medida usada fica ao lado do nome do arquivo.
      source = fit < 1 ? resample(bitmap, width, height) : drawScaled(bitmap, canvas(width, height));
      let hasAlpha = false;
      if (file.type !== 'image/jpeg') {
        const data = source.getContext('2d').getImageData(0, 0, width, height).data;
        for (let i = 3; i < data.length; i += 4) if (data[i] < 255) { hasAlpha = true; break; }
      }
      // Medido no arquivo em tamanho real: a cópia reduzida já teria as bordas suavizadas.
      let kind = null;
      try { kind = kompres.imageKind(bitmap); } catch { /* sem palpite */ }
      return { source, width, height, origWidth: ow, origHeight: oh, reduced: fit < 1, hasAlpha, kind };
    } catch {
      free(source);
      throw new Error('grande demais para abrir no navegador; reduza antes no redimensionador de imagens.');
    } finally {
      bitmap.close();
    }
  }

  async function addFiles(files) {
    files = Array.from(files || []).filter(Boolean);
    if (!files.length || signal.aborted) return;
    if (saving) { setStatus('Aguarde o download terminar antes de adicionar fotos.', true); return; }
    const room = MAX_ITEMS - items.length;
    if (room <= 0) { setStatus(`A lista já tem ${MAX_ITEMS} fotos, o máximo por vez. Remova alguma ou baixe as prontas e limpe a lista.`, true); return; }
    const errors = [];
    let accepted = [];
    for (const file of files) {
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) errors.push(`${file.name}: use uma imagem PNG, JPG ou WebP.`);
      else if (file.size > 50 * 1024 * 1024) errors.push(`${file.name}: use uma imagem de até 50 MB.`);
      else accepted.push(file);
    }
    const extra = Math.max(0, accepted.length - room);
    accepted = accepted.slice(0, room);
    if (accepted.length) {
      adding = true; refresh();
      if (!running) setStatus(accepted.length > 1 ? 'Abrindo imagens…' : 'Abrindo imagem…');
      for (const file of accepted) {
        let data;
        try { data = await prepare(file); }
        catch (error) { errors.push(`${file.name}: ${error.message}`); continue; }
        if (signal.aborted) { free(data.source); return; }
        const item = { id: nextId++, file, ...data, state: 'queued', pct: 0, note: '', error: '', blob: null, out: null, outScale: SCALE, seconds: 0, device: null, ui: null };
        // O formato de saída começa no da primeira imagem enviada.
        if (!items.length) document.querySelectorAll('input[name="upFormat"]').forEach((input) => { input.checked = input.value === FORMAT_OF[file.type]; });
        items.push(item);
        buildCard(item);
        // Cada foto aparece assim que abre, sem esperar as outras.
        stage.hidden = false;
        if (!current) show(item);
        refresh();
      }
      adding = false;
    }
    if (extra) errors.push(`Só cabem ${MAX_ITEMS} fotos por vez: ${plural(extra, 'ficou', 'ficaram')} de fora.`);
    if (errors.length) setStatus(errors.join(' '), true);
    else if (!running) setStatus();
    refresh();
    warm();
    checkFaces();
  }

  /* ---------- lista de fotos (cartões) ---------- */

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function buildCard(item) {
    const li = element('li', 'up-item');
    const main = element('button', 'up-item-main');
    main.type = 'button';
    main.setAttribute('data-ah-label', 'Ver foto da lista');
    const thumb = canvas(1, 1);
    thumb.className = 'up-item-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    const text = element('span', 'up-item-text');
    const name = element('strong', 'up-item-name', item.file.name);
    const state = element('span', 'up-item-state');
    const bar = element('span', 'up-item-bar');
    const fill = element('span');
    bar.append(fill);
    text.append(name, state, bar);
    main.append(thumb, text);
    const actions = element('span', 'up-item-actions');
    const save = element('button', 'up-item-btn up-item-save dl-ico', 'Baixar');
    save.type = 'button';
    save.setAttribute('data-ah-label', 'Baixar resultado');
    save.setAttribute('aria-label', `Baixar ${item.file.name}`);
    const del = element('button', 'up-item-btn up-item-remove');
    del.type = 'button';
    del.setAttribute('data-ah-label', 'Remover foto');
    del.setAttribute('aria-label', `Remover ${item.file.name}`);
    del.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
    actions.append(save, del);
    li.append(main, actions);
    main.addEventListener('click', () => { if (running) follow = false; show(item); }, { signal });
    save.addEventListener('click', () => saveItems([item]), { signal });
    del.addEventListener('click', () => remove(item), { signal });
    item.ui = { li, main, thumb, state, bar, fill, save, del };
    paintThumb(item, item.source);
    list.append(li);
    paintCard(item);
  }

  // Miniatura de até 112 px (56 px na tela, com folga para telas de alta densidade).
  function paintThumb(item, source) {
    const thumb = item.ui?.thumb;
    if (!thumb || !source.width || !source.height) return;
    const fit = Math.min(1, 112 / Math.max(source.width, source.height));
    const small = resample(source, Math.max(1, Math.round(source.width * fit)), Math.max(1, Math.round(source.height * fit)));
    thumb.width = small.width; thumb.height = small.height;
    thumb.getContext('2d').drawImage(small, 0, 0);
    free(small);
  }

  function stateText(item) {
    const out = `${fmt(item.width * SCALE)} × ${fmt(item.height * SCALE)} px`;
    if (item.state === 'working') return item.note || 'Preparando…';
    if (item.state === 'done') return `Pronta · ${out} · ${formatTime(item.seconds)}`;
    if (item.state === 'error') return item.error || 'Não deu certo. Tente de novo.';
    return `Na fila · sai com ${out}`;
  }

  function paintCard(item) {
    const ui = item.ui;
    if (!ui) return;
    ui.li.dataset.state = item.state;
    ui.li.classList.toggle('is-current', item === current);
    if (item === current) ui.main.setAttribute('aria-current', 'true'); else ui.main.removeAttribute('aria-current');
    ui.state.textContent = stateText(item);
    ui.bar.hidden = item.state !== 'working';
    ui.fill.style.width = `${item.pct}%`;
    ui.save.hidden = item.state !== 'done';
    ui.save.disabled = saving;
    ui.del.disabled = saving || adding;
  }

  function disposeItem(item) {
    free(item.source);
    free(item.ui?.thumb);
    item.ui?.li.remove();
    item.ui = null; item.blob = null; item.out = null;
  }

  function remove(item) {
    if (saving || adding) return;
    const index = items.indexOf(item);
    if (index < 0) return;
    // Remover a foto em processamento interrompe só ela; a fila segue com a próxima.
    const wasJob = job?.item === item;
    if (wasJob) { stopWorker(); free(job.canvas); job = null; }
    items.splice(index, 1);
    disposeItem(item);
    if (!items.length) { reset(); return; }
    const neighbor = items[Math.min(index, items.length - 1)];
    if (current === item) { current = null; show(neighbor); }
    if (wasJob && running) step();
    refresh();
    if (items.length > 1) neighbor.ui?.main.focus(); else clearBtn.focus();
  }

  // Lista vazia: volta ao estado inicial, com a área de arrastar grande.
  function reset() {
    if (job) { stopWorker(); free(job.canvas); job = null; }
    running = false; stats = null;
    items.forEach(disposeItem);
    items = []; current = null; viewRun++;
    dropAi(); tipDismissed = false;
    before.width = before.height = after.width = after.height = 1;
    progress.hidden = true;
    setWorking(false);
    setCompare(false);
    stage.hidden = true;
    setStatus();
    refresh();
  }

  /* ---------- processamento (fila) ---------- */

  runBtn.addEventListener('click', () => {
    if (running || saving || adding) return;
    // Quem deu erro na rodada anterior entra de novo na fila.
    items.forEach((item) => { if (item.state === 'error') { item.state = 'queued'; item.error = ''; item.pct = 0; } });
    if (!items.some(runnable)) { refresh(); return; }
    running = true; follow = true;
    stats = { finished: 0, failed: 0, started: performance.now() };
    step();
  });

  function step() {
    const item = items.find(runnable);
    if (!item) { finishRun(); return; }
    begin(item);
  }

  function begin(item) {
    const scale = SCALE, width = item.width * scale, height = item.height * scale;
    let target = null, alpha = null, pixels;
    try {
      // O resultado começa igual à ampliação comum; cada bloco pronto substitui o seu pedaço.
      target = drawScaled(item.source, canvas(width, height));
      // Transparência: alfa da ampliação comum, que é suave e não tem artefatos.
      if (item.hasAlpha) alpha = target.getContext('2d').getImageData(0, 0, width, height).data;
      pixels = item.source.getContext('2d').getImageData(0, 0, item.width, item.height).data;
    } catch {
      free(target);
      item.state = 'error'; item.error = 'Faltou memória para esta foto. Feche outras abas e tente de novo.';
      stats.failed++;
      paintCard(item);
      step();
      return;
    }
    job = { item, canvas: target, alpha, start: 0, device: null, done: 0, total: 0, scale, finishing: false };
    item.state = 'working'; item.pct = 0; item.note = 'Preparando…'; item.blob = null; item.out = null;
    if (follow || current === item) show(item);
    setStatus('Preparando a IA…');
    setProgress(overall(0));
    refresh();

    // O worker (e o modelo já carregado) é o mesmo para todas as fotos da fila.
    loaded = checked('upModel');
    startWorker().postMessage({ type: 'upscale', model: loaded, scale, pixels: pixels.buffer, width: item.width, height: item.height, skipEmpty: item.hasAlpha }, [pixels.buffer]);
  }

  function startWorker() {
    if (!worker) {
      const created = new Worker('/js/upscale-worker.js?v=7', { type: 'module' });
      created.onerror = () => { if (worker !== created) return; if (job) fatal('Não foi possível iniciar a IA. Verifique a conexão e tente novamente.'); else stopWorker(); };
      created.onmessage = ({ data }) => { if (worker === created) onMessage(data); };
      worker = created;
    }
    return worker;
  }

  // Adianta os modelos leves (8 MB e 5 MB) assim que há foto na lista: o clique em Melhorar já
  // os encontra prontos. O de 50 MB só desce quando a pessoa pede, e nada é adiantado com
  // economia de dados.
  function warm() {
    if (worker || running || !items.length || signal.aborted) return;
    const model = checked('upModel');
    if (model === 'real' || navigator.connection?.saveData) return;
    loaded = model;
    startWorker().postMessage({ type: 'warm', model });
  }

  // Posição da foto atual na rodada ("foto 2 de 5").
  function position() {
    const index = (stats ? stats.finished + stats.failed : 0) + 1;
    return { index, total: index + items.filter(runnable).length };
  }
  const overall = (pct) => { const { index, total } = position(); return (index - 1 + pct / 100) / total * 100; };

  function report(extra = '') {
    const item = job.item, { index, total } = position();
    // Estimativa só depois de alguns blocos, quando o ritmo já é representativo; conta
    // também as fotos que ainda estão na fila.
    let left = 0;
    if (job.done >= 3 && job.total) {
      const perTile = (performance.now() - job.start) / 1000 / job.done;
      const waiting = items.filter(runnable).reduce((sum, other) => sum + tileCount(other.width, other.height), 0);
      left = perTile * (job.total - job.done + waiting);
    }
    item.note = `Melhorando… ${item.pct}%`;
    setStatus(`${total > 1 ? `Melhorando foto ${index} de ${total}` : 'Melhorando'}… ${item.pct}%${extra}${left > 5 ? ` · cerca de ${formatTime(left)} restantes` : ''}`);
    setProgress(overall(item.pct));
    paintCard(item);
    paintWorking();
  }

  function onMessage(data) {
    if (!job || job.finishing) return;
    const item = job.item;
    if (data.type === 'progress') {
      if (data.phase === 'download' && data.percent < 100) {
        setStatus(`Baixando o modelo de IA (${MODEL_INFO[checked('upModel')].size}, só na primeira vez)… ${data.percent}%. Sem placa de vídeo compatível, o processamento pode levar alguns minutos.`);
        item.note = `Baixando a IA… ${data.percent}%`;
      } else {
        setStatus('Carregando o modelo de IA…');
        item.note = 'Carregando a IA…';
      }
      paintCard(item);
      paintWorking();
    } else if (data.type === 'start' || data.type === 'device') {
      if (data.type === 'start') { job.start = performance.now(); job.total = data.total; }
      job.device = data.device;
      report(` (${deviceWhere(data.device)})`);
    } else if (data.type === 'tile') {
      paintTile(data);
      job.done = data.done;
      item.pct = Math.floor(data.done / data.total * 100);
      report();
    } else if (data.type === 'done') {
      finishItem();
    } else if (data.type === 'error') {
      if (data.fatal) fatal(data.message); else failItem(data.message);
    }
  }

  function paintTile({ x, y, width, height, pixels }) {
    const data = new Uint8ClampedArray(pixels);
    if (job.alpha) {
      const full = job.canvas.width;
      for (let row = 0; row < height; row++) {
        let s = ((y + row) * full + x) * 4 + 3, d = row * width * 4 + 3;
        for (let col = 0; col < width; col++, s += 4, d += 4) data[d] = job.alpha[s];
      }
    }
    job.canvas.getContext('2d').putImageData(new ImageData(data, width, height), x, y);
  }

  async function finishItem() {
    const finished = job, item = finished.item;
    finished.finishing = true;
    const seconds = (performance.now() - finished.start) / 1000;
    let blob = null;
    try { blob = await canvasToBlob(finished.canvas, 'image/png'); } catch { /* tratado abaixo */ }
    // Cancelaram, removeram a foto ou saíram da página enquanto o PNG era gerado.
    if (signal.aborted || job !== finished) { free(finished.canvas); return; }
    job = null;
    if (blob) {
      item.blob = blob; item.out = null; item.outScale = finished.scale;
      item.state = 'done'; item.pct = 100; item.seconds = seconds; item.device = finished.device;
      stats.finished++;
      paintThumb(item, finished.canvas);
      if (current === item) show(item, finished.canvas);
    } else {
      item.state = 'error'; item.error = 'Não foi possível guardar o resultado. Tente de novo.';
      stats.failed++;
      paintWorking();
    }
    free(finished.canvas);
    paintCard(item);
    step();
  }

  function stopWorker() { worker?.terminate(); worker = null; loaded = null; }

  // Erro numa foto: ela fica marcada e a fila segue. O worker é recriado por segurança
  // (depois de uma falha de memória, por exemplo, ele pode não estar em bom estado).
  function failItem(message) {
    const item = job.item;
    stopWorker();
    free(job.canvas);
    job = null;
    item.state = 'error'; item.error = message; item.pct = 0;
    stats.failed++;
    paintWorking();
    paintCard(item);
    paintInfo();
    step();
  }

  // Erro que vale para todas (a IA não carregou): para a fila e devolve a foto a ela.
  function fatal(message) {
    const item = job.item;
    stopWorker();
    free(job.canvas);
    job = null; running = false;
    item.state = 'queued'; item.pct = 0;
    progress.hidden = true;
    paintWorking();
    setStatus(message, true);
    refresh();
  }

  function finishRun() {
    running = false;
    progress.hidden = true;
    const { finished, failed, started } = stats;
    const time = formatTime((performance.now() - started) / 1000);
    const retry = ' Clique em Melhorar para tentar de novo.';
    if (!finished && failed) {
      const only = items.length === 1 ? items[0].error : `${failed === 1 ? 'A foto não pôde ser melhorada' : 'As fotos não puderam ser melhoradas'}. Tente imagens menores.`;
      setStatus(`${only}${items.length === 1 ? '' : retry}`, true);
    } else if (finished === 1 && !failed && items.length === 1) {
      setStatus(`Pronto em ${time}. Arraste a linha sobre a imagem para comparar e use Ver em 100% para ver os detalhes.`);
    } else if (finished) {
      setStatus(`${plural(finished, 'foto pronta', 'fotos prontas')} em ${time}.${failed ? ` ${plural(failed, 'não deu certo', 'não deram certo')}.${retry}` : ''} Clique numa foto da lista para comparar o antes e o depois.`, false);
    } else {
      setStatus();
    }
    paintWorking();
    refresh();
  }

  cancelBtn.addEventListener('click', () => {
    if (!running) return;
    // Encerrar o worker é o único jeito de parar a inferência no meio de um bloco.
    stopWorker();
    if (job) {
      const item = job.item;
      free(job.canvas);
      job = null;
      item.state = 'queued'; item.pct = 0;
    }
    running = false;
    progress.hidden = true;
    const ready = doneItems().length;
    setStatus(ready ? `Processamento cancelado. ${ready === 1 ? 'A foto pronta continua' : `As ${ready} fotos prontas continuam`} na lista.` : 'Processamento cancelado.');
    paintWorking();
    refresh();
    (runBtn.hidden ? downloadBtn : runBtn).focus();
  });

  clearBtn.addEventListener('click', () => {
    if (saving || adding) return;
    reset();
  });

  // Trocar o modo ou a ampliação descarta os resultados prontos (a fila toda usa o mesmo
  // ajuste). 4× só existe nos modos de foto: escolher 4× no Rápido liga o Foto real, e voltar
  // para o Rápido volta para 2×.
  const pick = (name, value) => document.querySelectorAll(`input[name="${name}"]`).forEach((input) => { input.checked = input.value === value; });
  function settingsChanged(source) {
    if (source === 'scale' && checked('upScale') === '4' && !PHOTO_MODES.includes(checked('upModel'))) pick('upModel', 'compact');
    if (source === 'model' && checked('upModel') === 'fast') pick('upScale', '2');
    $('upModelHint').textContent = MODEL_INFO[checked('upModel')].hint;
    if (running || saving || adding) return;
    // O modelo adiantado era o do modo anterior: troca pelo do modo novo, em vez de deixar o
    // pedido de verdade esperar um carregamento que não serve mais.
    if (worker && loaded !== checked('upModel')) stopWorker();
    warm();
    checkFaces();
    const hadResults = items.some((item) => item.state === 'done');
    items.forEach((item) => {
      if (item.state === 'queued') return;
      item.state = 'queued'; item.pct = 0; item.error = ''; item.blob = null; item.out = null;
      paintThumb(item, item.source);
    });
    // O limite de tamanho depende da escala e do modo: se mudou, reabre as imagens com a regra nova.
    const previous = limit;
    SCALE = Number(checked('upScale'));
    limit = maxSide();
    if (limit !== previous && items.length) { enqueue(() => reloadAll(previous, hadResults)); refresh(); return; }
    if (current) show(current);
    setStatus(hadResults ? 'O ajuste mudou e os resultados prontos foram descartados. Clique em Melhorar para refazer.' : '');
    refresh();
  }
  document.querySelectorAll('input[name="upModel"]').forEach((input) => input.addEventListener('change', () => settingsChanged('model'), { signal }));
  document.querySelectorAll('input[name="upScale"]').forEach((input) => input.addEventListener('change', () => settingsChanged('scale'), { signal }));

  async function reloadAll(previous, hadResults) {
    if (signal.aborted) return;
    adding = true; refresh();
    setStatus('Ajustando as imagens ao novo ajuste…');
    const errors = [];
    // Imagem que cabe nos dois limites não muda: não precisa ser aberta de novo.
    const same = Math.min(previous, maxSide());
    for (const item of [...items]) {
      if (Math.max(item.origWidth, item.origHeight) <= same) continue;
      let data;
      try { data = await prepare(item.file); }
      catch (error) { data = null; errors.push(`${item.file.name}: ${error.message}`); }
      if (signal.aborted) { free(data?.source); return; }
      if (!items.includes(item)) { free(data?.source); continue; }
      if (!data) { items.splice(items.indexOf(item), 1); if (current === item) current = null; disposeItem(item); continue; }
      free(item.source);
      Object.assign(item, data);
      paintThumb(item, item.source);
    }
    adding = false;
    if (!items.length) { reset(); if (errors.length) setStatus(errors.join(' '), true); return; }
    show(current || items[0]);
    if (errors.length) setStatus(errors.join(' '), true);
    else setStatus(hadResults ? 'O ajuste mudou e os resultados prontos foram descartados. Clique em Melhorar para refazer.' : '');
    refresh();
  }

  function setProgress(pct) {
    progress.hidden = false;
    progressBar.style.width = `${pct}%`;
  }

  /* ---------- download ---------- */

  const fileName = (item, format) => `${item.file.name.replace(/\.[^.]+$/, '').replace(/[\\/\x00-\x1f<>:"|?*]/g, '_').slice(0, 140) || 'imagem'}-${item.outScale}x-kompres.${format}`;

  // Gera o arquivo no formato escolhido. Fica guardado na foto: baixar de novo não refaz o trabalho.
  async function encode(item, format) {
    const amount = strength;
    if (item.out?.format === format && item.out.strength === amount) return item.out.blob;
    const source = item.blob;
    const bitmap = await createImageBitmap(source);
    let out = null, common = null, blob;
    try {
      out = canvas(bitmap.width, bitmap.height);
      const ctx = out.getContext('2d');
      if (amount < 100) common = drawScaled(item.source, canvas(bitmap.width, bitmap.height));
      mix(ctx, bitmap, common, amount);
      if (format === 'jpg') {
        // JPG não tem transparência: fundo branco em vez de preto.
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out.width, out.height);
        ctx.globalCompositeOperation = 'source-over';
      }
      if (format === 'png') {
        // PNG otimizado; se o otimizador falhar, serve o PNG sem perdas (o já guardado, quando
        // a intensidade está no máximo).
        try { blob = await kompres.pngFromCanvas(out, 1); }
        catch { blob = amount === 100 ? source : await canvasToBlob(out, 'image/png'); }
      } else {
        blob = await canvasToBlob(out, MIME[format], 0.92);
        // Navegador sem suporte ao formato devolve PNG: melhor avisar do que trocar a extensão.
        if (blob.type !== MIME[format]) throw new Error('formato');
      }
    } finally {
      bitmap.close();
      free(out); free(common);
    }
    // A foto pode ter sido refeita enquanto o arquivo era gerado.
    if (item.blob === source) item.out = { format, strength: amount, blob };
    return blob;
  }

  async function saveItems(selection) {
    const ready = selection.filter((item) => item.state === 'done' && item.blob);
    if (saving || !ready.length) return;
    saving = true; refresh();
    const format = checked('upFormat');
    // Durante a fila, a linha de status mostra o andamento: o download não a ocupa.
    const say = (message, error = false) => { if (!running || error) setStatus(message, error); };
    try {
      const files = [];
      for (let i = 0; i < ready.length; i++) {
        say(ready.length > 1 ? `Preparando os arquivos… ${i + 1} de ${ready.length}` : format === 'png' ? 'Otimizando o PNG…' : 'Preparando o arquivo…');
        const blob = await encode(ready[i], format);
        if (signal.aborted) return;
        files.push({ name: fileName(ready[i], format), blob });
      }
      const result = await kompres.downloads.saveFiles(files, { zipName: 'fotos-melhoradas-kompres.zip', store: true });
      if (result === 'cancelled') say('');
      else if (result === 'folder') say(`${files.length} imagens salvas na pasta escolhida.`);
      else if (files.length === 1) say(`Baixado: ${fmt(ready[0].width * ready[0].outScale)} × ${fmt(ready[0].height * ready[0].outScale)} px · ${formatBytes(files[0].blob.size)}.`);
      else say(result === 'zip' ? `ZIP baixado com ${files.length} imagens.` : `${files.length} imagens baixadas.`);
    } catch (error) {
      // "Salvar numa pasta" exige um clique recente; gerar os arquivos pode ter demorado mais
      // do que o navegador tolera. Eles ficam guardados: o segundo clique é imediato.
      if (error?.name === 'SecurityError' || error?.name === 'NotAllowedError') say('Os arquivos já estão prontos. Clique de novo no botão de baixar para escolher a pasta.', true);
      else say(`Não foi possível gerar o arquivo. Tente outro formato${ready.length > 1 ? ' ou outra forma de baixar na setinha ao lado do botão' : ''}.`, true);
    } finally {
      saving = false; refresh();
    }
  }

  // "Baixar todas": separadas, numa pasta ou em ZIP (setinha ao lado do botão).
  downloadBtn.addEventListener('click', () => saveItems(doneItems()), { signal });
  const dl = kompres.downloads.attach({ signal, button: downloadBtn, onPick: () => saveItems(doneItems()) });

  /* ---------- visor: foto selecionada, comparação antes/depois ---------- */

  function dimsText(item) {
    if (item.reduced) return `${fmt(item.width)} × ${fmt(item.height)} px (reduzida de ${fmt(item.origWidth)} × ${fmt(item.origHeight)} px)`;
    return `${fmt(item.origWidth)} × ${fmt(item.origHeight)} px · ${formatBytes(item.file.size)}`;
  }

  // Mostra a foto no visor. `ready` é o canvas do resultado quando ele acabou de ficar pronto
  // (poupa decodificar o PNG guardado).
  function show(item, ready) {
    const run = ++viewRun;
    const changed = item !== current;
    const previous = current;
    current = item;
    if (previous && previous !== item) paintCard(previous);
    paintCard(item);
    $('upName').textContent = item.file.name;
    $('upDims').textContent = dimsText(item);
    // "Antes": ampliação comum (bicúbica do canvas), do mesmo tamanho do resultado.
    before.width = item.width * SCALE; before.height = item.height * SCALE;
    drawScaled(item.source, before);
    after.width = before.width; after.height = before.height;
    setCompare(false);
    dropAi();
    paintWorking();
    if (changed && zoom) setZoom(false); else layout();
    if (item.state === 'done' && item.blob) {
      if (ready) { paintAfter(ready); setCompare(true); }
      // O resultado decodificado fica guardado enquanto a foto está no visor.
      createImageBitmap(item.blob).then((bitmap) => {
        if (run !== viewRun || signal.aborted) { bitmap.close(); return; }
        viewAi = bitmap;
        paintAfter(bitmap);
        if (!ready) setCompare(true);
      }).catch(() => {});
    }
    paintInfo();
  }

  /* ---------- intensidade: mistura a IA com a ampliação comum, sem processar de novo ---------- */

  // Desenha a IA e, por cima, a ampliação comum na proporção que falta. "source-atop" mantém a
  // transparência do resultado, que já é a da ampliação comum.
  function mix(ctx, ai, common, amount) {
    ctx.globalCompositeOperation = 'copy'; ctx.globalAlpha = 1;
    ctx.drawImage(ai, 0, 0);
    if (common && amount < 100) {
      ctx.globalCompositeOperation = 'source-atop'; ctx.globalAlpha = 1 - amount / 100;
      ctx.drawImage(common, 0, 0);
    }
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  }
  // No visor, o "antes" já é a ampliação comum no tamanho do resultado.
  const paintAfter = (ai) => mix(after.getContext('2d'), ai, before, strength);
  function dropAi() { viewAi?.close(); viewAi = null; }

  strengthInput.addEventListener('input', () => {
    strength = Number(strengthInput.value);
    $('upStrengthVal').textContent = `${strength}%`;
    if (viewAi && current?.state === 'done') paintAfter(viewAi);
  }, { signal });

  /* ---------- sugestão de modo pelo tipo de imagem (mesmo aviso do compressor) ---------- */

  const modeTip = document.createElement('div');
  modeTip.className = 'format-tip'; modeTip.hidden = true; modeTip.setAttribute('role', 'status');
  statusLine.before(modeTip);
  function paintTip() {
    const photos = items.filter((item) => item.kind === 'photo').length;
    const graphics = items.filter((item) => item.kind === 'graphic').length;
    const faces = items.filter((item) => item.face === true).length;
    const one = items.length === 1;
    let text = '', target = '';
    // Só antes de processar: depois, trocar o modo descartaria os resultados prontos.
    if (!tipDismissed && !running && !adding && items.length && items.every((item) => item.state === 'queued')) {
      // O Foto real é leve e rápido também no processador: a sugestão vale em qualquer aparelho.
      if (checked('upModel') === 'fast' && photos) {
        target = 'compact';
        text = `${photos === 1 ? (one ? 'Esta imagem é foto' : '1 imagem é foto') : `${photos} imagens são fotos`}. O modo Foto real recupera mais detalhe em fotos e baixa um modelo de 5 MB na primeira vez.`;
      } else if (PHOTO_MODES.includes(checked('upModel')) && SCALE === 2 && graphics && !photos) {
        target = 'fast';
        text = `${graphics === 1 ? (one ? 'Esta imagem parece' : '1 imagem parece') : `${graphics} imagens parecem`} print, logo ou desenho. O modo Rápido preserva melhor o texto e os traços.`;
      } else if (checked('upModel') === 'compact' && gpu && faces) {
        // No lote, basta uma foto com rosto: o modo vale para a fila inteira.
        target = 'real';
        text = `${faces === 1 ? (one ? 'Esta foto tem rosto' : '1 foto tem rosto') : `${faces} fotos têm rosto`}. O modo Mais fiel deixa rostos mais naturais, mas é mais lento e baixa 50 MB na primeira vez.`;
      }
    }
    modeTip.hidden = !text;
    if (!text) { modeTip.replaceChildren(); delete modeTip.dataset.text; return; }
    if (modeTip.dataset.text === text) return;
    modeTip.dataset.text = text;
    const message = document.createElement('span'); message.textContent = text;
    const use = document.createElement('button'); use.type = 'button'; use.className = 'format-tip-use';
    const name = { fast: 'Rápido', compact: 'Foto real', real: 'Mais fiel' }[target];
    use.textContent = `Usar ${name}`;
    use.setAttribute('data-ah-label', `Sugestão de modo: ${name}`);
    use.addEventListener('click', () => { pick('upModel', target); settingsChanged('model'); });
    const skip = document.createElement('button'); skip.type = 'button'; skip.className = 'format-tip-skip'; skip.textContent = 'Agora não';
    skip.addEventListener('click', () => { tipDismissed = true; paintTip(); });
    modeTip.replaceChildren(message, use, skip);
  }

  /* ---------- rosto na foto: sugere o Mais fiel ----------
   * Mesmo detector do Desfocar (blur.js): a API do navegador quando existe, senão o BlazeFace
   * do MediaPipe com o modelo de public/models, guardado no mesmo `kompresFaceCache`. Só roda
   * com placa de vídeo (sem ela o Mais fiel não aparece), no modo Foto real e fora da economia
   * de dados; se falhar, a página segue sem a sugestão. */
  const FACE_LIB = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
  const faceCache = (window.kompresFaceCache ||= { detector: null });
  let facing = false;
  function loadFaceDetector() {
    if (!faceCache.detector) {
      faceCache.detector = (async () => {
        const vision = await import(`${FACE_LIB}/vision_bundle.mjs`);
        const files = await vision.FilesetResolver.forVisionTasks(`${FACE_LIB}/wasm`);
        return vision.FaceDetector.createFromOptions(files, {
          baseOptions: { modelAssetPath: '/models/blaze_face_short_range.tflite' }, runningMode: 'IMAGE', minDetectionConfidence: 0.5,
        });
      })().catch((error) => { faceCache.detector = null; throw error; });
    }
    return faceCache.detector;
  }
  async function hasFace(source) {
    // Cópia de até 1024 px com fundo branco: transparência viraria preto para o detector.
    const fit = Math.min(1, 1024 / Math.max(source.width, source.height));
    const probe = canvas(Math.max(1, Math.round(source.width * fit)), Math.max(1, Math.round(source.height * fit)));
    try {
      const ctx = probe.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, probe.width, probe.height);
      ctx.drawImage(source, 0, 0, probe.width, probe.height);
      if ('FaceDetector' in window) {
        try { return (await new window.FaceDetector({ fastMode: true, maxDetectedFaces: 1 }).detect(probe)).length > 0; }
        catch { /* a API existe, mas não funciona neste sistema: segue para o MediaPipe */ }
      }
      // Confiança de 0,8: focinho de cachorro passa dos 0,5 do detector (0,63 a 0,66 nas fotos de
      // exemplo), e rosto de gente fica em 0,96.
      return ((await loadFaceDetector()).detect(probe)?.detections || []).some((found) => (found.categories?.[0]?.score ?? 0) >= 0.8);
    } finally { free(probe); }
  }
  async function checkFaces() {
    await deviceReady;
    if (facing || signal.aborted || !gpu || tipDismissed || navigator.connection?.saveData) return;
    facing = true;
    try {
      // A lista pode mudar enquanto o detector carrega: a cada volta, pega a próxima foto sem resposta.
      for (;;) {
        if (signal.aborted || running || checked('upModel') !== 'compact') break;
        const item = items.find((entry) => entry.face === undefined && entry.kind !== 'graphic' && entry.source?.width);
        if (!item) break;
        const face = await hasFace(item.source);
        if (items.includes(item)) item.face = face;
      }
    } catch (error) { console.warn(error); }
    facing = false;
    if (!signal.aborted) paintTip();
  }

  // Carregamento: a prévia fica desfocada, com um círculo girando e o andamento por cima.
  function setWorking(on, text = '') {
    viewer.classList.toggle('is-working', on);
    viewer.setAttribute('aria-busy', String(on));
    if (text) $('upLoadingText').textContent = text;
  }
  function paintWorking() {
    const on = !!job && !!current && job.item === current && current.state === 'working';
    setWorking(on, on ? current.note : '');
    if (on) { $('upInfoTime').textContent = 'em andamento'; $('upInfoTimeRow').hidden = false; $('upInfoGroup').hidden = false; }
  }

  function setCompare(on) {
    viewer.classList.toggle('is-compare', on);
    $('upHelp').hidden = !on;
    if (on) setPos(50);
  }
  function setPos(value) {
    pos = Math.min(100, Math.max(0, value));
    compare.style.setProperty('--pos', `${pos}%`);
    const p = Math.round(pos);
    handle.setAttribute('aria-valuenow', String(p));
    handle.setAttribute('aria-valuetext', `${p}% antes, ${100 - p}% depois`);
  }
  const posFromEvent = (event) => {
    const rect = compare.getBoundingClientRect();
    return (event.clientX - rect.left) / rect.width * 100;
  };

  compare.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !current) return;
    const comparing = viewer.classList.contains('is-compare');
    const onHandle = !!event.target.closest('.up-handle');
    if (comparing && (onHandle || !zoom)) {
      drag = { type: 'slider' };
      setPos(posFromEvent(event));
    } else if (zoom && event.pointerType === 'mouse') {
      // Em 100%, arrastar fora da linha move a imagem (no toque, a rolagem é a nativa).
      drag = { type: 'pan', x: event.clientX, y: event.clientY, left: scrollBox.scrollLeft, top: scrollBox.scrollTop };
      compare.classList.add('is-panning');
    } else return;
    event.preventDefault();
    compare.setPointerCapture(event.pointerId);
  }, { signal });
  compare.addEventListener('pointermove', (event) => {
    if (!drag) return;
    if (drag.type === 'slider') setPos(posFromEvent(event));
    else { scrollBox.scrollLeft = drag.left - (event.clientX - drag.x); scrollBox.scrollTop = drag.top - (event.clientY - drag.y); }
  }, { signal });
  const endDrag = () => { drag = null; compare.classList.remove('is-panning'); };
  compare.addEventListener('pointerup', endDrag, { signal });
  compare.addEventListener('pointercancel', endDrag, { signal });
  compare.addEventListener('lostpointercapture', endDrag, { signal });

  handle.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 10 : 2;
    const next = { ArrowLeft: pos - step, ArrowDown: pos - step, ArrowRight: pos + step, ArrowUp: pos + step, Home: 0, End: 100 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setPos(next);
  }, { signal });

  /* ---------- tamanho da prévia e zoom 100% ---------- */

  zoomBtn.addEventListener('click', () => setZoom(!zoom), { signal });

  function setZoom(on) {
    zoom = on;
    viewer.classList.toggle('is-zoom', on);
    zoomBtn.setAttribute('aria-pressed', String(on));
    zoomBtn.textContent = on ? 'Ajustar à tela' : 'Ver em 100%';
    layout();
    if (on) {
      // Centraliza na linha de comparação, onde está a diferença.
      scrollBox.scrollLeft = before.width * pos / 100 - scrollBox.clientWidth / 2;
      scrollBox.scrollTop = (before.height - scrollBox.clientHeight) / 2;
    }
  }

  // Em "ajustar", a imagem cabe na largura do palco e em 70% da altura da janela; em 100%,
  // um pixel da imagem é um pixel CSS e a área rola.
  function layout() {
    if (!current || stage.hidden) return;
    const w = before.width, h = before.height;
    let scale = 1;
    if (!zoom) {
      const maxH = Math.max(260, window.innerHeight * 0.7);
      scale = Math.min(1, frame.clientWidth / w, maxH / h);
    }
    compare.style.width = `${Math.max(1, Math.round(w * scale))}px`;
    compare.style.height = `${Math.max(1, Math.round(h * scale))}px`;
  }
  const resizeObserver = new ResizeObserver(() => { if (!zoom) layout(); });
  resizeObserver.observe(frame);
  window.addEventListener('resize', layout, { signal });

  /* ---------- estado ---------- */

  function paintInfo() {
    // O tamanho final acompanha o botão principal, sempre à vista.
    $('upFinalRow').hidden = !current;
    if (current) $('upFinal').textContent = sizeText(current.width * SCALE, current.height * SCALE);
    const time = !current ? ''
      : current.state === 'working' ? 'em andamento'
      : current.state === 'done' ? formatTime(current.seconds).replace(/ /g, '\u00a0')
      : '';
    $('upInfoTime').textContent = time;
    $('upInfoTimeRow').hidden = !time;
    // O quadro Resultado só aparece quando tem o que mostrar: tempo ou contagem do lote.
    $('upInfoGroup').hidden = !time && items.length < 2;
    const finished = current?.state === 'done';
    $('upInfoDeviceRow').hidden = !finished;
    if (finished) $('upInfoDevice').textContent = deviceWhere(current.device);
    zoomBtn.disabled = !current;
  }

  function paintNotice() {
    // Só avisa quando o resultado não fica maior que o original: aí a pessoa precisa saber antes.
    const capped = items.filter((item) => item.reduced && Math.max(item.width, item.height) * SCALE <= Math.max(item.origWidth, item.origHeight));
    $('upNotice').hidden = !capped.length;
    if (!capped.length) return;
    const most = `${fmt(maxSide() * SCALE)}\u00a0px`;
    if (capped.length === 1) {
      const item = capped[0];
      $('upNoticeText').textContent = `${items.length > 1 ? 'Uma das fotos' : 'Esta imagem'} já tem ${sizeText(item.origWidth, item.origHeight)}, e o maior resultado neste aparelho tem ${most} no maior lado. Ela sai com ${sizeText(item.width * SCALE, item.height * SCALE)}, sem ficar maior que o original.`;
    } else {
      $('upNoticeText').textContent = `${capped.length} fotos já são maiores que o maior resultado neste aparelho (${most} no maior lado). Elas saem com esse tamanho, sem ficar maiores que o original.`;
    }
  }

  function refresh() {
    const ready = doneItems().length;
    const todo = items.filter((item) => runnable(item) || item.state === 'error').length;
    // Nada mais a processar: o botão de baixar assume o lugar do botão principal. No
    // computador ele já fica no cabeçalho da ferramenta (journey.js), sempre em destaque.
    const lifted = !!downloadBtn.closest('.tool-topbar-actions');
    const allDone = ready > 0 && !running && !adding && ready === items.length;
    if (!lifted) {
      [downloadBtn, downloadBtn.parentElement?.querySelector('.dl-caret')].forEach((button) => {
        if (!button) return;
        button.classList.toggle('btn-primary', allDone);
        button.classList.toggle('btn-outline', !allDone);
      });
    }
    runBtn.hidden = allDone && !lifted;
    runBtn.disabled = !todo || running || saving || adding;
    if (running) {
      const { index, total } = position();
      runBtn.textContent = total > 1 ? `Melhorando ${index} de ${total}…` : 'Melhorando…';
    } else {
      runBtn.textContent = todo > 1 ? `Melhorar ${todo} fotos` : 'Melhorar imagem';
    }
    cancelBtn.hidden = !running;
    clearBtn.disabled = !items.length || saving || adding;
    dl.update(ready);
    if (saving) downloadBtn.textContent = ready > 1 ? kompres.downloads.busyLabel() : 'Preparando…';
    downloadBtn.disabled = !ready || saving;
    addBtn.disabled = saving;
    addBtn.hidden = items.length >= MAX_ITEMS;
    strengthInput.disabled = saving;
    document.querySelectorAll('input[name="upModel"], input[name="upScale"]').forEach((input) => { input.disabled = running || saving || adding; });

    // A lista só aparece com mais de uma foto; com uma só, a tela é a de sempre.
    batch.hidden = items.length < 2;
    $('upListHead').textContent = `${items.length} de ${MAX_ITEMS} fotos${ready ? ` · ${plural(ready, 'pronta', 'prontas')}` : ''}`;
    $('upInfoBatchRow').hidden = items.length < 2;
    $('upInfoBatch').textContent = `${ready} de ${items.length} prontas`;
    items.forEach(paintCard);
    paintNotice();
    paintInfo();
    paintTip();
  }

  refresh();

  // Saiu da página: encerra a IA e libera a memória dos canvas e dos resultados.
  signal.addEventListener('abort', () => {
    resizeObserver.disconnect();
    stopWorker();
    if (job) { free(job.canvas); job = null; }
    running = false;
    items.forEach(disposeItem);
    items = []; current = null; viewRun++;
    dropAi();
    before.width = before.height = after.width = after.height = 1;
  });
});
