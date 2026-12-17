/* Dividir imagem em partes iguais (carrossel ou grade).
 * Montado a cada exibição da página (src/scripts/app.ts); `document` é restrito à página
 * e `signal` é abortado quando o usuário navega para outra ferramenta.
 * Tudo é calculado em pixels inteiros da imagem original: as bordas das partes são
 * compartilhadas (o fim de uma é o começo da outra), então nada se perde nem se repete. */
kompres.register('split-image', (signal, document) => {
  const $ = (id) => document.getElementById(id);
  const fileInput = $('splitFile'), dropZone = $('splitDrop'), stage = $('splitStage');
  const view = $('splitView'), canvas = $('splitCanvas'), shade = $('splitShade'), frame = $('splitFrame');
  const countInput = $('splitCount'), colsInput = $('splitCols'), rowsInput = $('splitRows');
  const carouselBox = $('splitCarouselBox'), gridBox = $('splitGridBox');
  const fixedBox = $('splitFixed'), fixedRow = $('splitFixedRow');
  const info = $('splitInfo'), help = $('splitHelp');
  const partsGrid = $('splitParts'), partsTitle = $('splitPartsTitle');
  const downloadBtn = $('splitDownload'), clearBtn = $('splitClear'), statusLine = $('splitStatus');
  const countButtons = [...document.querySelectorAll('[data-count]')];
  const gridButtons = [...document.querySelectorAll('[data-grid]')];

  const MAX = 10;          // máximo de colunas e de linhas
  const OUT_WIDTH = 1080;  // largura de cada parte na opção de largura fixa
  const DEBOUNCE_MS = 250;
  const SHAPES = { '1:1': [1, 1], '4:5': [4, 5], '3:4': [3, 4] }; // largura : altura de cada parte
  const MIME = { png: 'image/png', jpg: 'image/jpeg' };
  const INFO_DEFAULT = info.textContent;
  const HELP_DEFAULT = help.textContent;

  let image = null;            // { file, bitmap, width, height }
  let mode = 'carousel';
  let count = 3;               // partes no modo carrossel
  let grid = { cols: 3, rows: 3 };
  let focus = { x: 0.5, y: 0.5 }; // enquadramento, como fração da sobra (0 = começo, 1 = fim)
  let plan = null;             // geometria atual (ver makePlan)
  let scale = 1;               // px de tela por px da imagem
  let drag = null;
  let cellsKey = '';           // evita recriar as células da prévia a cada movimento
  let version = 0;             // muda a cada ajuste: resultados de versões antigas são descartados
  let runTimer = null;
  let pending = false;         // há partes a gerar
  let loading = false, saving = false;
  let results = [];            // { name, blob, url, width, height }

  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const checked = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
  const cols = () => (mode === 'carousel' ? count : grid.cols);
  const rows = () => (mode === 'carousel' ? 1 : grid.rows);

  function setStatus(message = '', error = false) {
    statusLine.textContent = message; statusLine.hidden = !message; statusLine.classList.toggle('error', error);
  }
  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes}\u00a0B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}\u00a0KB`;
    return `${(bytes / (1024 * 1024)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\u00a0MB`;
  }

  /* ---------- entrada ---------- */

  fileInput.addEventListener('change', () => { const file = fileInput.files[0]; fileInput.value = ''; if (file) load(file); });
  kompres.fileDrop({ signal, document, zone: dropZone, onFiles: (files) => load(files[0]) });

  async function load(file) {
    if (loading || !file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { setStatus('Use uma imagem PNG, JPG ou WebP.', true); return; }
    loading = true; setStatus('Abrindo imagem…');
    try {
      // from-image: respeita a orientação EXIF, para os cortes caírem onde a pessoa vê.
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (signal.aborted) { bitmap.close(); return; }
      dispose();
      image = { file, bitmap, width: bitmap.width, height: bitmap.height };
      focus = { x: 0.5, y: 0.5 };
      drawPreview();
      $('splitName').textContent = file.name;
      $('splitDims').textContent = `${image.width} × ${image.height} px · ${formatBytes(file.size)}`;
      stage.hidden = false;
      layout(); // a escala depende da largura do palco, que acabou de aparecer
      setStatus();
      refresh();
    } catch {
      setStatus('Não foi possível abrir a imagem. Verifique se o arquivo não está corrompido.', true);
    } finally { loading = false; updateUI(); }
  }

  // Cópia reduzida para a tela: evita um canvas gigante só para a prévia.
  function drawPreview() {
    const cap = 2560, factor = Math.min(1, cap / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * factor));
    canvas.height = Math.max(1, Math.round(image.height * factor));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image.bitmap, 0, 0, canvas.width, canvas.height);
  }

  function clearResults() {
    results.forEach((item) => URL.revokeObjectURL(item.url));
    results = [];
    partsGrid.replaceChildren();
    partsTitle.hidden = true;
  }

  function dispose() {
    version++;
    clearTimeout(runTimer); runTimer = null;
    image?.bitmap.close();
    image = null; plan = null; drag = null; pending = false; cellsKey = '';
    clearResults();
    frame.replaceChildren();
    canvas.width = canvas.height = 1;
  }

  /* ---------- geometria ---------- */

  // Bordas inteiras de `n` faixas num total de `total` px. Cada borda é usada como fim de uma
  // faixa e começo da seguinte, então as larguras somam exatamente o total (diferem em até 1 px).
  function edges(start, total, n) {
    return Array.from({ length: n + 1 }, (_, i) => start + Math.round((i * total) / n));
  }

  /**
   * Calcula a área usada e as partes, em px da imagem original.
   * "Como está": a imagem inteira. Formato fixo: cada parte mede k·rw × k·rh, com o maior k
   * inteiro que cabe, o que deixa todas as partes idênticas e na proporção exata.
   * Devolve null quando a imagem é pequena demais para o número de partes.
   */
  function makePlan() {
    const W = image.width, H = image.height, c = cols(), r = rows();
    const shape = SHAPES[checked('splitShape')];
    let region, out = null;
    if (!shape) {
      if (W < c || H < r) return null;
      region = { x: 0, y: 0, w: W, h: H };
    } else {
      const [rw, rh] = shape;
      const k = Math.floor(Math.min(W / (c * rw), H / (r * rh)));
      if (k < 1) return null;
      const w = k * rw * c, h = k * rh * r;
      region = { x: Math.round(focus.x * (W - w)), y: Math.round(focus.y * (H - h)), w, h };
      if (fixedBox.checked) out = { width: OUT_WIDTH, height: (OUT_WIDTH * rh) / rw }; // 1080, 1350 ou 1440: sempre inteiro
    }
    const xs = edges(region.x, region.w, c), ys = edges(region.y, region.h, r);
    const colSizes = xs.slice(1).map((x, i) => x - xs[i]), rowSizes = ys.slice(1).map((y, i) => y - ys[i]);
    const parts = [];
    // Ordem de postagem: da esquerda para a direita, de cima para baixo.
    for (let j = 0; j < r; j++) for (let i = 0; i < c; i++) {
      const sw = colSizes[i], sh = rowSizes[j];
      parts.push({ sx: xs[i], sy: ys[j], sw, sh, width: out ? out.width : sw, height: out ? out.height : sh });
    }
    return { region, colSizes, rowSizes, parts, out, fixed: !!shape, movable: region.w < W || region.h < H };
  }

  // Ajuste mudou: recalcula, redesenha a prévia e agenda a geração das partes.
  function refresh() {
    version++;
    clearTimeout(runTimer); runTimer = null;
    if (!image) { plan = null; pending = false; updateUI(); return; }
    plan = makePlan();
    if (!plan) {
      pending = false; clearResults(); cellsKey = '';
      frame.hidden = true; shade.hidden = true; view.classList.remove('movable');
      info.textContent = INFO_DEFAULT; help.textContent = HELP_DEFAULT;
      setStatus('A imagem é pequena demais para tantas partes. Diminua o número de partes ou use uma imagem maior.', true);
      updateUI();
      return;
    }
    setStatus();
    render();
    describe();
    pending = true;
    runTimer = setTimeout(run, DEBOUNCE_MS);
    updateUI();
  }

  // Posiciona a área usada, a sombra de fora e as linhas de corte numeradas.
  function render() {
    if (!plan) return;
    const { region, colSizes, rowSizes } = plan;
    const x = region.x * scale, y = region.y * scale, w = region.w * scale, h = region.h * scale;
    frame.hidden = false; shade.hidden = !plan.movable;
    frame.style.transform = `translate(${x}px, ${y}px)`;
    frame.style.width = `${w}px`; frame.style.height = `${h}px`;
    // Polígono evenodd: o retângulo externo menos o buraco da área usada.
    shade.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x}px ${y}px, ${x}px ${y + h}px, ${x + w}px ${y + h}px, ${x + w}px ${y}px, ${x}px ${y}px)`;
    view.classList.toggle('movable', plan.movable);
    help.textContent = plan.movable
      ? 'A parte clara é a área usada. Arraste para escolher o enquadramento; com a prévia em foco, as setas movem 1 px (10 px com Shift).'
      : HELP_DEFAULT;

    const key = `${colSizes.join()}|${rowSizes.join()}`;
    if (key === cellsKey) return;
    cellsKey = key;
    // Faixas proporcionais às medidas reais: as linhas da prévia caem onde o corte acontece.
    frame.style.gridTemplateColumns = colSizes.map((size) => `minmax(0, ${size}fr)`).join(' ');
    frame.style.gridTemplateRows = rowSizes.map((size) => `minmax(0, ${size}fr)`).join(' ');
    const total = colSizes.length * rowSizes.length;
    frame.classList.toggle('dense', total > 30);
    frame.replaceChildren(...Array.from({ length: total }, (_, i) => {
      const cell = document.createElement('div');
      cell.className = 'split-cell';
      const number = document.createElement('span');
      number.textContent = i + 1;
      cell.append(number);
      return cell;
    }));
  }

  // Resumo abaixo de "Formato de cada parte": quantas partes e de que tamanho.
  function describe() {
    const { parts, out, colSizes, rowSizes, fixed } = plan;
    const n = parts.length, word = n === 1 ? 'parte' : 'partes';
    const even = new Set(colSizes).size === 1 && new Set(rowSizes).size === 1;
    let text = `${n} ${word} de ${even ? '' : 'cerca de '}${parts[0].width} × ${parts[0].height} px.`;
    if (!even) text += ' A diferença entre elas é de 1 px, para não sobrar nem faltar nada.';
    if (out && colSizes[0] < out.width) text += ` Na imagem original cada parte tem ${colSizes[0]} px de largura: ao sair com ${out.width} px ela é ampliada e pode ficar menos nítida.`;
    else if (fixed && plan.movable) text += ' O que fica fora da área clara da prévia é cortado.';
    info.textContent = text;
  }

  // Escala da prévia: cabe na largura disponível e em ~55% da altura da janela.
  function layout() {
    if (!image) return;
    const wrap = view.parentElement, pad = parseFloat(getComputedStyle(wrap).paddingLeft) || 0;
    const availW = Math.max(120, wrap.clientWidth - pad * 2), availH = Math.max(200, window.innerHeight * 0.55);
    scale = Math.min(availW / image.width, availH / image.height, Math.max(1, 480 / Math.max(image.width, image.height)));
    canvas.style.width = `${image.width * scale}px`;
    canvas.style.height = `${image.height * scale}px`;
    render();
  }
  window.addEventListener('resize', layout, { signal });

  /* ---------- enquadramento: mouse, toque e teclado ---------- */

  // Move a área usada para (x, y) em px da imagem, sem sair dela.
  function moveTo(x, y) {
    if (!plan?.movable) return;
    const freeX = image.width - plan.region.w, freeY = image.height - plan.region.h;
    focus = { x: freeX ? clamp(x, 0, freeX) / freeX : 0.5, y: freeY ? clamp(y, 0, freeY) / freeY : 0.5 };
    refresh();
  }

  view.addEventListener('pointerdown', (event) => {
    if (!plan?.movable || drag || event.button !== 0) return;
    event.preventDefault(); // sem seleção de texto nem arraste da imagem
    view.focus({ preventScroll: true });
    view.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: plan.region.x, y: plan.region.y };
    view.classList.add('dragging');
  });
  view.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    moveTo(drag.x + (event.clientX - drag.startX) / scale, drag.y + (event.clientY - drag.startY) / scale);
  });
  const endDrag = (event) => {
    if (!drag || (event && event.pointerId !== drag.id)) return;
    drag = null; view.classList.remove('dragging');
  };
  view.addEventListener('pointerup', endDrag);
  view.addEventListener('pointercancel', endDrag);
  view.addEventListener('lostpointercapture', endDrag);

  view.addEventListener('keydown', (event) => {
    if (!plan?.movable) return;
    const step = event.shiftKey ? 10 : 1;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!move) return;
    event.preventDefault();
    moveTo(plan.region.x + move[0], plan.region.y + move[1]);
  });

  /* ---------- controles ---------- */

  // Campos e atalhos refletem o estado; o campo em edição não é reescrito enquanto a pessoa digita.
  function syncCounts() {
    const active = document.activeElement;
    if (active !== countInput) countInput.value = count;
    if (active !== colsInput) colsInput.value = grid.cols;
    if (active !== rowsInput) rowsInput.value = grid.rows;
    countButtons.forEach((button) => {
      const on = Number(button.dataset.count) === count;
      button.classList.toggle('active', on); button.setAttribute('aria-pressed', String(on));
    });
    gridButtons.forEach((button) => {
      const on = button.dataset.grid === `${grid.cols}x${grid.rows}`;
      button.classList.toggle('active', on); button.setAttribute('aria-pressed', String(on));
    });
  }

  document.querySelectorAll('input[name="splitMode"], input[name="splitShape"], input[name="splitFormat"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      document.querySelectorAll(`input[name="${radio.name}"]`).forEach((input) => input.closest('.fmt-btn')?.classList.toggle('active', input.checked));
      if (radio.name === 'splitMode') {
        mode = checked('splitMode');
        carouselBox.hidden = mode !== 'carousel'; gridBox.hidden = mode !== 'grid';
      }
      // A largura fixa só existe nos formatos fixos.
      if (radio.name === 'splitShape') fixedRow.hidden = checked('splitShape') === 'asis';
      refresh();
    });
  });
  fixedBox.addEventListener('change', refresh);

  countButtons.forEach((button) => button.addEventListener('click', () => { count = Number(button.dataset.count); syncCounts(); refresh(); }));
  gridButtons.forEach((button) => button.addEventListener('click', () => {
    const [c, r] = button.dataset.grid.split('x').map(Number);
    grid = { cols: c, rows: r }; syncCounts(); refresh();
  }));

  // Campo numérico: aplica enquanto o valor digitado é válido; ao sair, corrige para o intervalo.
  function bindNumber(input, min, read, write) {
    input.addEventListener('input', () => {
      const value = Number(input.value);
      if (input.value === '' || !Number.isInteger(value) || value < min || value > MAX || value === read()) return;
      write(value); syncCounts(); refresh();
    });
    input.addEventListener('change', () => {
      const value = Math.round(Number(input.value));
      const next = input.value !== '' && Number.isFinite(value) ? clamp(value, min, MAX) : read();
      input.value = next;
      if (next !== read()) { write(next); refresh(); }
      syncCounts();
    });
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur(); });
  }
  bindNumber(countInput, 2, () => count, (value) => { count = value; });
  bindNumber(colsInput, 1, () => grid.cols, (value) => { grid.cols = value; });
  bindNumber(rowsInput, 1, () => grid.rows, (value) => { grid.rows = value; });

  clearBtn.addEventListener('click', clearAll);
  downloadBtn.addEventListener('click', downloadAll);
  // Várias partes: separadas, numa pasta ou em ZIP (setinha ao lado do botão).
  const dl = kompres.downloads.attach({ signal, button: downloadBtn, onPick: () => downloadAll() });

  function clearAll() {
    dispose();
    stage.hidden = true; frame.hidden = true;
    $('splitName').textContent = ''; $('splitDims').textContent = '';
    info.textContent = INFO_DEFAULT; help.textContent = HELP_DEFAULT;
    setStatus(); updateUI();
  }

  /* ---------- saída ---------- */

  function outputMime() {
    const choice = checked('splitFormat');
    return choice === 'same' ? image.file.type : MIME[choice];
  }

  /** Recorta uma parte do original em resolução cheia e codifica.
   *  PNG passa pelo otimizador sem perdas; JPG e WebP saem com qualidade .92.
   *  Navegador sem WebP no canvas (Safari antigo) recebe PNG para não perder o arquivo. */
  async function encodePart(bitmap, part, mime) {
    const out = document.createElement('canvas');
    out.width = part.width; out.height = part.height;
    const ctx = out.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    // JPEG não tem transparência: fundo branco por baixo, como no compressor.
    if (mime === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, part.width, part.height); }
    ctx.drawImage(bitmap, part.sx, part.sy, part.sw, part.sh, 0, 0, part.width, part.height);
    try {
      if (mime === 'image/png') return { blob: await kompres.pngFromCanvas(out, 1), ext: 'png' };
      const blob = await new Promise((resolve, reject) => out.toBlob((result) => (result ? resolve(result) : reject(new Error('Erro ao gerar imagem.'))), mime, 0.92));
      if (blob.type !== mime) return { blob: await kompres.pngFromCanvas(out, 1), ext: 'png' };
      return { blob, ext: mime === 'image/jpeg' ? 'jpg' : 'webp' };
    } finally { out.width = out.height = 0; } // devolve a memória do canvas logo
  }

  async function run() {
    runTimer = null;
    const current = version, source = image, geometry = plan;
    if (!source || !geometry) return;
    const mime = outputMime();
    const base = source.file.name.replace(/\.[^.]+$/, '').replace(/[\\/\x00-\x1f<>:"|?*]/g, '_').slice(0, 140) || 'imagem';
    const made = [];
    try {
      for (let i = 0; i < geometry.parts.length; i++) {
        const part = geometry.parts[i];
        const { blob, ext } = await encodePart(source.bitmap, part, mime);
        if (current !== version) return; // ajuste mudou no meio: outra rodada já foi agendada
        made.push({ name: `${base}-${i + 1}.${ext}`, blob, width: part.width, height: part.height });
      }
    } catch {
      if (current !== version) return;
      pending = false; clearResults();
      setStatus('Não foi possível gerar as partes. Tente menos partes ou outro formato de saída.', true);
      updateUI();
      return;
    }
    clearResults();
    results = made.map((item) => ({ ...item, url: URL.createObjectURL(item.blob) }));
    pending = false;
    renderParts();
    updateUI();
  }

  // Miniaturas embaixo da prévia, com o download de cada parte.
  function renderParts() {
    partsTitle.hidden = !results.length;
    partsGrid.replaceChildren(...results.map((item, i) => {
      const card = document.createElement('div');
      card.className = 'image-card split-card';
      const wrap = document.createElement('div');
      wrap.className = 'card-thumb-wrap';
      const thumb = document.createElement('img');
      thumb.className = 'card-thumb'; thumb.src = item.url; thumb.alt = `Parte ${i + 1}`; thumb.loading = 'lazy'; thumb.draggable = false;
      const badge = document.createElement('span');
      badge.className = 'split-badge'; badge.textContent = i + 1;
      wrap.append(thumb, badge);
      const body = document.createElement('div');
      body.className = 'card-body';
      const name = document.createElement('div');
      name.className = 'card-name'; name.textContent = item.name; name.title = item.name;
      const meta = document.createElement('small');
      meta.className = 'card-meta'; meta.textContent = `${item.width} × ${item.height} px · ${formatBytes(item.blob.size)}`;
      const link = document.createElement('a');
      link.className = 'card-download dl-ico'; link.href = item.url; link.download = item.name;
      link.setAttribute('data-ah-label', 'Baixar parte'); link.setAttribute('aria-label', `Baixar a parte ${i + 1}`);
      link.textContent = 'baixar';
      body.append(name, meta, link);
      card.append(wrap, body);
      return card;
    }));
  }

  // Uma parte só sai direto; várias, na forma escolhida na setinha.
  async function downloadAll() {
    if (!results.length || pending || saving) return;
    const files = results.map((item) => ({ name: item.name, blob: item.blob }));
    const zipName = `${files[0].name.replace(/-1\.[^.]+$/, '')}-partes-kompres.zip`;
    saving = true; updateUI();
    if (files.length > 1) downloadBtn.textContent = kompres.downloads.busyLabel();
    try {
      // Imagens já são comprimidas: o ZIP sem recompressão sai mais rápido e do mesmo tamanho.
      const result = await kompres.downloads.saveFiles(files, { zipName, store: true });
      if (result === 'folder') setStatus(`${files.length} partes salvas na pasta escolhida.`);
    } catch { setStatus('Não foi possível salvar os arquivos. Tente outra forma de baixar na setinha ao lado do botão.', true); }
    finally { saving = false; updateUI(); }
  }

  function updateUI() {
    clearBtn.disabled = !image;
    downloadBtn.disabled = saving || pending || !results.length;
    dl.update(results.length);
    if (pending) downloadBtn.textContent = 'Preparando partes…';
    else if (!results.length) downloadBtn.textContent = 'Baixar partes';
    // Enquanto as partes novas não ficam prontas, as antigas não podem ser baixadas por engano.
    partsGrid.classList.toggle('stale', pending);
    partsGrid.inert = pending;
  }

  syncCounts();
  updateUI();

  // Saiu da página: cancela a geração agendada e libera o bitmap e os object URLs.
  signal.addEventListener('abort', dispose);
});
