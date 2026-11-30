/* Texto em imagem: várias caixas de texto sobre uma foto, cada uma com estilo, posição,
 * tamanho e giro próprios. A prévia é um canvas desenhado com o mesmo código do arquivo
 * final; posições e tamanhos ficam em frações da imagem, então as duas saem iguais.
 * Montado a cada exibição da página (src/scripts/app.ts); `document` é restrito à página
 * e `signal` é abortado quando o usuário navega para outra ferramenta. */
kompres.register('text-image', (signal, document) => {
  const $ = (id) => document.getElementById(id);
  const fileInput = $('tiFile');
  const dropZone = $('tiDrop');
  const statusLine = $('tiStatus');
  const stage = $('tiStage');
  const previewWrap = $('tiPreview');
  const canvas = $('tiCanvas');
  const layer = $('tiLayer');
  const nameEl = $('tiName');
  const dimsEl = $('tiDims');
  const selHint = $('tiSelHint');
  const panel = $('tiPanel');
  const downloadBtn = $('tiDownload');
  const clearBtn = $('tiClear');

  const ui = {
    text: $('tiText'), font: $('tiFont'), bold: $('tiBold'), upper: $('tiUpper'), size: $('tiSize'),
    color: $('tiColor'), strokeColor: $('tiStrokeColor'), stroke: $('tiStroke'),
    shadow: $('tiShadow'), bandColor: $('tiBandColor'), band: $('tiBand'),
  };
  const out = { size: $('tiSizeVal'), stroke: $('tiStrokeVal'), band: $('tiBandVal') };
  const alignRadios = [...document.querySelectorAll('input[name="tiAlign"]')];
  const swatches = [...document.querySelectorAll('.ti-swatch')];
  const presetButtons = [...document.querySelectorAll('.ti-preset')];
  const actButtons = (name) => [...document.querySelectorAll(`[data-act="${name}"]`)];

  const ACCEPTED = ['image/png', 'image/jpeg', 'image/webp'];
  const PREVIEW_MAX = 1600; // maior lado da prévia, em px
  const SIZE_MIN = Number(ui.size.min) / 100; // tamanho da letra, em fração da largura da imagem
  const SIZE_MAX = Number(ui.size.max) / 100;
  const MAX_BOXES = 30;
  const MAX_HISTORY = 50;

  // `web`: fonte do site (precisa estar carregada antes de medir e desenhar no canvas).
  const FONTS = {
    inter: { family: 'Inter', stack: 'Inter, system-ui, sans-serif', web: true },
    syne: { family: 'Syne', stack: 'Syne, system-ui, sans-serif', web: true },
    instrument: { family: 'Instrument Sans', stack: '"Instrument Sans", system-ui, sans-serif', web: true },
    mono: { family: 'DM Mono', stack: '"DM Mono", ui-monospace, monospace', web: true },
    hand: { family: 'Mrs Saint Delafield', stack: '"Mrs Saint Delafield", cursive', web: true },
    arial: { family: 'Arial', stack: 'Arial, Helvetica, sans-serif' },
    georgia: { family: 'Georgia', stack: 'Georgia, "Times New Roman", serif' },
    impact: { family: 'Impact', stack: 'Impact, Haettenschweiler, "Arial Narrow Bold", "Arial Black", sans-serif' },
  };

  const DEFAULTS = {
    text: 'Seu texto aqui', font: 'inter', size: 0.07, bold: true, upper: false, align: 'center',
    color: '#ffffff', strokeColor: '#000000', stroke: 0, // contorno: % do tamanho da letra
    shadow: true, bandColor: '#000000', band: 0,          // faixa: opacidade em %
    x: 0.5, y: 0.5, rot: 0,                               // centro em frações da imagem; giro em graus
  };

  // Estilos prontos. `edge` encosta a caixa em cima ou embaixo da imagem.
  const PRESETS = {
    title: { style: { font: 'syne', size: 0.1, bold: true, upper: false, color: '#ffffff', strokeColor: '#000000', stroke: 6, shadow: false, band: 0 } },
    caption: { edge: 'bottom', style: { font: 'inter', size: 0.045, bold: false, upper: false, align: 'center', color: '#ffffff', stroke: 0, shadow: false, bandColor: '#000000', band: 70, x: 0.5, rot: 0 } },
    meme: { edge: 'top', style: { font: 'impact', size: 0.1, bold: false, upper: true, align: 'center', color: '#ffffff', strokeColor: '#000000', stroke: 5, shadow: false, band: 0, x: 0.5, rot: 0 } },
  };

  let image = null;      // { file, source, width, height, base (canvas reduzido), pw, ph }
  let boxes = [];
  let selectedId = null;
  let nextId = 1;
  let history = [];      // estados anteriores (JSON), o mais recente no fim
  let lastKey = '';      // junta ações seguidas do mesmo tipo (digitar, deslizar) num passo só
  let lastTime = 0;
  let syncing = false;   // preenchendo o painel por código: os eventos não são edições
  let busy = false;
  let loadToken = 0;
  let frame = 0;
  let gesture = null;
  const els = new Map(); // id da caixa → elemento arrastável sobre a prévia

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const current = () => boxes.find((box) => box.id === selectedId) || null;

  function setStatus(message = '', error = false) {
    statusLine.textContent = message; statusLine.hidden = !message; statusLine.classList.toggle('error', error);
  }

  /* ── Entrada ── */

  fileInput.addEventListener('change', (event) => handleFiles([...event.target.files]));
  kompres.fileDrop({ signal, document, zone: dropZone, onFiles: handleFiles });

  async function handleFiles(files) {
    fileInput.value = '';
    const valid = files.filter((file) => ACCEPTED.includes(file.type));
    if (!valid.length) { if (files.length) setStatus('Arquivo não suportado: use PNG, JPG ou WebP.', true); return; }
    const file = valid[0];
    const token = ++loadToken;
    let source;
    try { source = await decode(file); }
    catch { if (token === loadToken) setStatus('Não foi possível abrir esta imagem.', true); return; }
    if (token !== loadToken || signal.aborted) { source.close?.(); return; }

    releaseImage();
    const width = source.width;
    const height = source.height;
    const scale = Math.min(1, PREVIEW_MAX / Math.max(width, height));
    const pw = Math.max(1, Math.round(width * scale));
    const ph = Math.max(1, Math.round(height * scale));
    const base = document.createElement('canvas');
    base.width = pw;
    base.height = ph;
    const context = base.getContext('2d');
    // JPEG não tem transparência: fundo branco, como no arquivo final.
    if (file.type === 'image/jpeg') { context.fillStyle = '#fff'; context.fillRect(0, 0, pw, ph); }
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, pw, ph);
    image = { file, source, width, height, base, pw, ph };

    canvas.width = pw;
    canvas.height = ph;
    previewWrap.style.setProperty('--ar', String(pw / ph));
    nameEl.textContent = file.name;
    dimsEl.textContent = `${width} × ${height} px`;
    stage.hidden = false;
    setStatus(valid.length > 1 ? 'Esta ferramenta edita uma imagem por vez: a primeira foi aberta.' : '');

    // Trocar a imagem mantém os textos já escritos; sem nenhum, entra o de exemplo.
    if (!boxes.length) {
      const box = makeBox();
      boxes.push(box);
      selectedId = box.id;
      history = [];
    }
    syncAll();
    await Promise.all(boxes.map(ensureFont));
    refresh();
  }

  /** Decodifica a imagem já na orientação certa (EXIF); cai para <img> se o navegador não aceitar a opção. */
  async function decode(file) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* tenta abaixo */ }
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Imagem inválida.')); };
      img.src = url;
    });
  }

  function releaseImage() {
    if (!image) return;
    image.source.close?.();
    image.base.width = image.base.height = 0;
    image = null;
  }

  /* ── Fontes ── */

  const fontLoads = new Map();
  /** Espera a fonte da caixa carregar; sem isso o canvas mediria e desenharia com a substituta. */
  function ensureFont(box) {
    const font = FONTS[box.font] || FONTS.inter;
    if (!font.web || !document.fonts?.load) return Promise.resolve();
    const spec = `${box.bold ? 700 : 400} 48px "${font.family}"`;
    if (!fontLoads.has(spec)) fontLoads.set(spec, document.fonts.load(spec, 'Aáç').catch(() => {}));
    return fontLoads.get(spec);
  }

  /* ── Desenho (prévia e arquivo final usam as mesmas funções) ── */

  /** Medidas da caixa para uma imagem de largura W: tudo proporcional ao tamanho da letra. */
  function layout(context, box, W) {
    const font = FONTS[box.font] || FONTS.inter;
    const px = Math.max(1, box.size * W);
    const fontSpec = `${box.bold ? 700 : 400} ${px}px ${font.stack}`;
    const text = box.upper ? box.text.toLocaleUpperCase('pt-BR') : box.text;
    const lines = text.split('\n');
    context.font = fontSpec;
    const blockW = Math.max(px * 0.5, ...lines.map((line) => context.measureText(line).width));
    const lineH = px * 1.18;
    const blockH = lineH * lines.length;
    // Folga em volta do texto: é o tamanho da faixa de fundo e da caixa que se arrasta.
    const padX = px * 0.4;
    const padY = px * 0.16;
    return { px, fontSpec, lines, blockW, blockH, lineH, outerW: blockW + padX * 2, outerH: blockH + padY * 2 };
  }

  /** Cor clara? Decide a cor da sombra (escura para texto claro e o contrário). */
  function isLight(hex) {
    const n = parseInt(hex.slice(1), 16);
    return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 > 140;
  }

  function drawBox(context, box, W, H) {
    const L = layout(context, box, W);
    if (!box.text.trim()) return L;
    const { px } = L;
    context.save();
    context.translate(box.x * W, box.y * H);
    context.rotate((box.rot * Math.PI) / 180);

    if (box.band > 0) {
      context.globalAlpha = box.band / 100;
      context.fillStyle = box.bandColor;
      context.fillRect(-L.outerW / 2, -L.outerH / 2, L.outerW, L.outerH);
      context.globalAlpha = 1;
    }

    context.font = L.fontSpec;
    context.textBaseline = 'middle';
    context.textAlign = box.align;
    context.lineJoin = 'round';
    context.fillStyle = box.color;
    context.strokeStyle = box.strokeColor;
    // O traço fica centrado na borda da letra: metade some sob o preenchimento.
    const strokeW = (px * box.stroke * 2) / 100;
    context.lineWidth = strokeW;
    const ax = box.align === 'left' ? -L.blockW / 2 : box.align === 'right' ? L.blockW / 2 : 0;
    const each = (fn) => L.lines.forEach((line, i) => fn(line, ax, -L.blockH / 2 + L.lineH * (i + 0.5)));

    if (box.shadow) {
      context.shadowColor = isLight(box.color) || strokeW > 0 ? 'rgba(0,0,0,.6)' : 'rgba(255,255,255,.6)';
      context.shadowBlur = px * 0.1;
      context.shadowOffsetX = px * 0.03;
      context.shadowOffsetY = px * 0.04;
    }
    // Primeira passada leva a sombra (no contorno, se houver); a segunda cobre com as letras limpas.
    if (strokeW > 0) {
      each((line, x, y) => context.strokeText(line, x, y));
      context.shadowColor = 'transparent';
      each((line, x, y) => context.fillText(line, x, y));
    } else {
      each((line, x, y) => context.fillText(line, x, y));
    }
    context.restore();
    return L;
  }

  // Um redesenho por quadro, por mais eventos que cheguem (arrastar, deslizar, digitar).
  function refresh() {
    if (image && !frame) frame = requestAnimationFrame(draw);
  }

  function draw() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!image) return;
    const { base, pw, ph } = image;
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, pw, ph);
    context.drawImage(base, 0, 0);
    for (const box of boxes) {
      const L = drawBox(context, box, pw, ph);
      const el = els.get(box.id);
      if (!el) continue;
      el.style.left = `${box.x * 100}%`;
      el.style.top = `${box.y * 100}%`;
      el.style.width = `${(L.outerW / pw) * 100}%`;
      el.style.height = `${(L.outerH / ph) * 100}%`;
      el.style.transform = `translate(-50%, -50%) rotate(${box.rot}deg)`;
    }
  }

  /* ── Caixas ── */

  function makeBox(extra = {}) {
    return { ...DEFAULTS, ...extra, id: nextId++ };
  }

  const ICON_X = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

  /** Elementos sobre a prévia: um por caixa, na ordem do desenho. O texto em si está no canvas. */
  function syncLayer() {
    const ids = new Set(boxes.map((box) => box.id));
    for (const [id, el] of els) if (!ids.has(id)) { el.remove(); els.delete(id); }
    boxes.forEach((box, index) => {
      let el = els.get(box.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'ti-box';
        el.tabIndex = 0;
        el.dataset.id = String(box.id);
        el.setAttribute('role', 'group');
        el.setAttribute('data-ah-label', 'Texto na imagem');
        el.innerHTML = '<span class="ti-handle ti-rotate" data-kind="rotate" aria-hidden="true"></span>'
          + '<span class="ti-handle ti-resize" data-kind="resize" aria-hidden="true"></span>'
          + `<button type="button" class="ti-handle ti-delete" data-kind="delete" tabindex="-1" aria-label="Excluir este texto">${ICON_X}</button>`;
        els.set(box.id, el);
      }
      // Rótulo sem o texto digitado: ele não deve aparecer no analytics.
      el.setAttribute('aria-label', `Texto ${index + 1} de ${boxes.length}. Arraste para mover; setas movem, mais e menos mudam o tamanho, Delete exclui.`);
      el.classList.toggle('selected', box.id === selectedId);
      if (layer.children[index] !== el) layer.insertBefore(el, layer.children[index] || null);
    });
  }

  /** Preenche o painel com a caixa selecionada (ou o padrão, sem seleção). */
  function syncPanel() {
    const box = current() || DEFAULTS;
    syncing = true;
    if (ui.text.value !== (current() ? box.text : '')) ui.text.value = current() ? box.text : '';
    ui.font.value = box.font;
    ui.font.dispatchEvent(new Event('kompres:sync'));
    ui.bold.checked = box.bold;
    ui.upper.checked = box.upper;
    ui.shadow.checked = box.shadow;
    ui.color.value = box.color;
    ui.strokeColor.value = box.strokeColor;
    ui.bandColor.value = box.bandColor;
    alignRadios.forEach((radio) => { radio.checked = radio.value === box.align; });
    ui.size.value = String(Math.round(box.size * 200) / 2);
    ui.stroke.value = String(box.stroke);
    ui.band.value = String(box.band);
    // O evento input atualiza o preenchimento verde dos controles deslizantes (theme.js).
    [ui.size, ui.stroke, ui.band].forEach((range) => range.dispatchEvent(new Event('input', { bubbles: true })));
    syncing = false;
    showValues(box);
  }

  function showValues(box) {
    out.size.textContent = `${String(Math.round(box.size * 1000) / 10).replace('.', ',')}%`;
    out.stroke.textContent = box.stroke ? `${box.stroke}%` : 'sem';
    out.band.textContent = box.band ? `${box.band}%` : 'sem';
  }

  function updateUI() {
    const has = !!image;
    const box = current();
    downloadBtn.disabled = !has || busy;
    downloadBtn.textContent = busy ? 'Gerando…' : 'Baixar imagem';
    clearBtn.disabled = !has;
    actButtons('add').forEach((button) => { button.disabled = !has || boxes.length >= MAX_BOXES; });
    actButtons('undo').forEach((button) => { button.disabled = !history.length; });
    actButtons('delete').forEach((button) => { button.disabled = !box; });
    presetButtons.forEach((button) => { button.disabled = !has; });
    [...Object.values(ui), ...alignRadios, ...swatches].forEach((control) => { control.disabled = !box; });
    const hint = !has ? 'Envie uma imagem para começar.'
      : box ? 'Use Enter para quebrar a linha.'
      : boxes.length ? 'Toque em um texto na imagem para editar.'
      : 'Nenhum texto na imagem. Use Adicionar texto.';
    if (selHint.textContent !== hint) selHint.textContent = hint;
  }

  function syncAll() {
    syncLayer();
    syncPanel();
    updateUI();
    refresh();
  }

  function select(id) {
    if (selectedId === id) return;
    selectedId = id;
    lastKey = '';
    syncLayer();
    syncPanel();
    updateUI();
  }

  /* ── Desfazer ── */

  /** Guarda o estado atual antes de uma mudança. Com `key`, mudanças seguidas iguais viram um passo só. */
  function commit(key = '') {
    const now = Date.now();
    if (key && key === lastKey && now - lastTime < 1000) { lastTime = now; return; }
    lastKey = key;
    lastTime = now;
    history.push(JSON.stringify({ boxes, selectedId }));
    if (history.length > MAX_HISTORY) history.shift();
    actButtons('undo').forEach((button) => { button.disabled = false; });
  }

  function undo() {
    if (!image || !history.length || gesture) return;
    const state = JSON.parse(history.pop());
    boxes = state.boxes;
    selectedId = state.selectedId;
    lastKey = '';
    syncAll();
    Promise.all(boxes.map(ensureFont)).then(refresh);
  }

  /* ── Ações ── */

  function addBox() {
    if (!image || boxes.length >= MAX_BOXES) return;
    commit();
    // Cada texto novo entra um pouco abaixo do anterior, para não cobrir o que já existe.
    const box = makeBox({ y: 0.3 + ((boxes.length * 0.12) % 0.5) });
    boxes.push(box);
    selectedId = box.id;
    syncAll();
    ensureFont(box).then(refresh);
  }

  function removeBox(id) {
    if (!boxes.some((box) => box.id === id)) return;
    commit();
    boxes = boxes.filter((box) => box.id !== id);
    if (selectedId === id) selectedId = null;
    syncAll();
  }

  async function applyPreset(name) {
    const preset = PRESETS[name];
    if (!image || !preset) return;
    commit();
    let box = current();
    if (!box) {
      if (boxes.length >= MAX_BOXES) return;
      box = makeBox();
      boxes.push(box);
      selectedId = box.id;
    }
    Object.assign(box, preset.style);
    await ensureFont(box);
    if (!image) return;
    if (preset.edge) {
      // Encosta em cima ou embaixo, com 4% de margem, já com a altura medida na fonte certa.
      const L = layout(canvas.getContext('2d'), box, image.pw);
      const half = L.outerH / 2 / image.ph;
      box.y = preset.edge === 'top' ? Math.min(0.5, 0.04 + half) : Math.max(0.5, 0.96 - half);
    }
    syncAll();
  }

  /** Edição vinda do painel, aplicada à caixa selecionada. */
  function edit(key, change) {
    if (syncing) return;
    const box = current();
    if (!box) return;
    commit(key ? `${key}:${box.id}` : ''); // sem chave (botões de ligar e desligar): cada toque é um passo
    change(box);
    showValues(box);
    refresh();
  }

  ui.text.addEventListener('input', () => edit('text', (box) => { box.text = ui.text.value; }));
  ui.font.addEventListener('change', () => edit('font', (box) => { box.font = ui.font.value; ensureFont(box).then(refresh); }));
  ui.bold.addEventListener('change', () => edit('', (box) => { box.bold = ui.bold.checked; ensureFont(box).then(refresh); }));
  ui.upper.addEventListener('change', () => edit('', (box) => { box.upper = ui.upper.checked; }));
  ui.shadow.addEventListener('change', () => edit('', (box) => { box.shadow = ui.shadow.checked; }));
  ui.size.addEventListener('input', () => edit('size', (box) => { box.size = clamp(Number(ui.size.value) / 100, SIZE_MIN, SIZE_MAX); }));
  ui.stroke.addEventListener('input', () => edit('stroke', (box) => { box.stroke = Number(ui.stroke.value); }));
  ui.band.addEventListener('input', () => edit('band', (box) => { box.band = Number(ui.band.value); }));
  ui.color.addEventListener('input', () => edit('color', (box) => { box.color = ui.color.value; }));
  ui.strokeColor.addEventListener('input', () => edit('strokeColor', (box) => { box.strokeColor = ui.strokeColor.value; }));
  ui.bandColor.addEventListener('input', () => edit('bandColor', (box) => { box.bandColor = ui.bandColor.value; }));
  alignRadios.forEach((radio) => radio.addEventListener('change', () => edit('', (box) => { box.align = radio.value; })));
  swatches.forEach((button) => button.addEventListener('click', () => edit('', (box) => { box.color = button.dataset.color; ui.color.value = box.color; })));
  presetButtons.forEach((button) => button.addEventListener('click', () => applyPreset(button.dataset.preset)));

  actButtons('add').forEach((button) => button.addEventListener('click', addBox));
  actButtons('undo').forEach((button) => button.addEventListener('click', undo));
  actButtons('delete').forEach((button) => button.addEventListener('click', () => { if (selectedId !== null) removeBox(selectedId); }));
  downloadBtn.addEventListener('click', download);
  clearBtn.addEventListener('click', clearAll);

  /* ── Mover, redimensionar e girar (Pointer Events: mouse, caneta e toque) ── */

  layer.addEventListener('pointerdown', (event) => {
    if (gesture || !image) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const el = event.target.closest('.ti-box');
    if (!el) { select(null); return; } // toque fora dos textos: tira a seleção
    const box = boxes.find((item) => item.id === Number(el.dataset.id));
    if (!box) return;
    const kind = event.target.closest('[data-kind]')?.dataset.kind || 'move';
    if (kind === 'delete') return; // o clique cuida disso
    event.preventDefault();
    select(box.id);
    el.focus({ preventScroll: true });
    const rect = layer.getBoundingClientRect();
    const cx = rect.left + box.x * rect.width;
    const cy = rect.top + box.y * rect.height;
    gesture = {
      pointerId: event.pointerId, kind, box, rect, cx, cy,
      startX: event.clientX, startY: event.clientY,
      start: { x: box.x, y: box.y, size: box.size, rot: box.rot },
      startDist: Math.max(1, Math.hypot(event.clientX - cx, event.clientY - cy)),
      startAngle: Math.atan2(event.clientY - cy, event.clientX - cx),
      moved: false,
    };
    try { layer.setPointerCapture(event.pointerId); } catch { /* segue sem captura */ }
    el.classList.add('dragging');
  });

  layer.addEventListener('pointermove', (event) => {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const { box, rect, cx, cy, start } = gesture;
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    // Um toque sem arrastar só seleciona.
    if (!gesture.moved) {
      if (Math.hypot(dx, dy) < 3) return;
      gesture.moved = true;
      commit();
    }
    if (gesture.kind === 'move') {
      box.x = clamp(start.x + dx / rect.width, 0, 1);
      box.y = clamp(start.y + dy / rect.height, 0, 1);
    } else if (gesture.kind === 'resize') {
      // Distância do ponteiro ao centro: funciona igual com a caixa girada.
      const dist = Math.hypot(event.clientX - cx, event.clientY - cy);
      box.size = clamp(start.size * (dist / gesture.startDist), SIZE_MIN, SIZE_MAX);
      syncPanel();
    } else {
      const angle = Math.atan2(event.clientY - cy, event.clientX - cx);
      let rot = start.rot + ((angle - gesture.startAngle) * 180) / Math.PI;
      rot = ((((rot + 180) % 360) + 360) % 360) - 180;
      // Prende nos ângulos retos e diagonais quando chega perto.
      const snap = Math.round(rot / 45) * 45;
      box.rot = Math.abs(rot - snap) < 3 ? snap : Math.round(rot * 10) / 10;
    }
    refresh();
  });

  function endGesture(event) {
    if (!gesture || (event && event.pointerId !== gesture.pointerId)) return;
    try { layer.releasePointerCapture(gesture.pointerId); } catch { /* já solto */ }
    els.get(gesture.box.id)?.classList.remove('dragging');
    gesture = null;
    lastKey = '';
  }
  layer.addEventListener('pointerup', endGesture);
  layer.addEventListener('pointercancel', endGesture);

  layer.addEventListener('click', (event) => {
    const button = event.target.closest('[data-kind="delete"]');
    if (button) removeBox(Number(button.closest('.ti-box').dataset.id));
  });

  // Foco pelo teclado (Tab) também seleciona.
  layer.addEventListener('focusin', (event) => {
    const el = event.target.closest('.ti-box');
    if (el && !gesture) select(Number(el.dataset.id));
  });

  // Com o texto em foco: setas movem 1% (Shift: 5%), + e − mudam o tamanho, Delete exclui.
  layer.addEventListener('keydown', (event) => {
    if (!event.target.classList?.contains('ti-box')) return;
    const box = current();
    if (!box || event.ctrlKey || event.metaKey || event.altKey) return;
    const step = event.shiftKey ? 0.05 : 0.01;
    let change;
    switch (event.key) {
      case 'ArrowLeft': change = () => { box.x = clamp(box.x - step, 0, 1); }; break;
      case 'ArrowRight': change = () => { box.x = clamp(box.x + step, 0, 1); }; break;
      case 'ArrowUp': change = () => { box.y = clamp(box.y - step, 0, 1); }; break;
      case 'ArrowDown': change = () => { box.y = clamp(box.y + step, 0, 1); }; break;
      case '+': case '=': change = () => { box.size = clamp(box.size + 0.005, SIZE_MIN, SIZE_MAX); }; break;
      case '-': case '_': change = () => { box.size = clamp(box.size - 0.005, SIZE_MIN, SIZE_MAX); }; break;
      case 'Delete': case 'Backspace': event.preventDefault(); removeBox(box.id); return;
      default: return;
    }
    event.preventDefault();
    commit(`key:${box.id}`);
    change();
    syncPanel();
    refresh();
  });

  // Ctrl+Z (ou Cmd+Z) desfaz a última ação da ferramenta; campos de outras partes da página ficam com o desfazer deles.
  window.addEventListener('keydown', (event) => {
    if (!image || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z') return;
    const target = event.target;
    const field = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    if (field && !panel.contains(target)) return;
    if (document.querySelector('dialog[open]')) return;
    event.preventDefault();
    undo();
  }, { signal });

  /* ── Saída ── */

  /** PNG passa pelo otimizador sem perdas; JPEG e WebP saem com qualidade .92.
   *  Navegador sem WebP no canvas (Safari antigo) recebe PNG para não perder o arquivo. */
  async function encode(source, mimeType) {
    if (mimeType === 'image/png') return { blob: await kompres.pngFromCanvas(source, 1), extension: 'png' };
    const blob = await new Promise((resolve, reject) => source.toBlob((result) => (result ? resolve(result) : reject(new Error('Erro ao gerar imagem.'))), mimeType, 0.92));
    if (blob.type !== mimeType) return { blob: await kompres.pngFromCanvas(source, 1), extension: 'png' };
    return { blob, extension: mimeType === 'image/jpeg' ? 'jpg' : 'webp' };
  }

  /** Redesenha tudo na resolução original e entrega no formato de entrada. */
  async function download() {
    if (!image || busy) return;
    busy = true;
    updateUI();
    const { file, source, width, height } = image;
    const full = document.createElement('canvas');
    try {
      await Promise.all(boxes.map(ensureFont));
      full.width = width;
      full.height = height;
      const context = full.getContext('2d');
      if (file.type === 'image/jpeg') { context.fillStyle = '#fff'; context.fillRect(0, 0, width, height); }
      context.drawImage(source, 0, 0);
      boxes.forEach((box) => drawBox(context, box, width, height));
      const { blob, extension } = await encode(full, file.type);
      const baseName = file.name.replace(/\.[^/.]+$/, '') || 'imagem';
      await kompres.downloads.saveFiles([{ name: `${baseName}-com-texto.${extension}`, blob }]);
      setStatus(file.type === 'image/webp' && extension === 'png' ? 'Este navegador não salva em WebP: a imagem foi baixada em PNG.' : '');
    } catch {
      setStatus('Não foi possível gerar a imagem. Se ela for muito grande, reduza as medidas antes e tente de novo.', true);
    } finally {
      full.width = full.height = 0; // devolve a memória do canvas grande
      busy = false;
      updateUI();
    }
  }

  function clearAll() {
    loadToken++;
    cancelAnimationFrame(frame);
    frame = 0;
    gesture = null;
    releaseImage();
    boxes = [];
    history = [];
    selectedId = null;
    lastKey = '';
    stage.hidden = true;
    canvas.width = canvas.height = 1;
    nameEl.textContent = '';
    dimsEl.textContent = '';
    fileInput.value = '';
    setStatus('');
    syncLayer();
    syncPanel();
    updateUI();
  }

  syncPanel();
  updateUI();

  // Saiu da página: libera o bitmap da imagem e os canvases.
  signal.addEventListener('abort', () => {
    loadToken++;
    cancelAnimationFrame(frame);
    frame = 0;
    gesture = null;
    releaseImage();
    boxes = [];
    history = [];
  });
});
