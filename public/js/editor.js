/* Editor de imagens (beta): várias edições na mesma imagem, sem mudar de página.
 * Montado a cada exibição da página (src/scripts/app.ts); `document` é restrito à página
 * e `signal` é abortado quando o usuário navega para outra ferramenta.
 *
 * Como funciona:
 * - O documento é uma camada (canvas em resolução cheia, com transparência) + um fundo
 *   (nenhum, cor, degradê ou imagem) pintado atrás dela. Assim o fundo pode ser trocado
 *   depois de remover o fundo, e recortes ou giros valem para os dois.
 * - Cada edição cria uma camada nova e entra no histórico (desfazer/refazer). Camadas nunca
 *   são alteradas depois de entrar no histórico; trocar só o fundo reaproveita a camada.
 * - A tela mostra uma cópia reduzida da camada (prévia), redesenhada no máximo uma vez por quadro. */
kompres.register('editor', (signal, document) => {
  const $ = (id) => document.getElementById(id);
  const section = $('edSection'), rail = $('edRail'), panels = $('edPanels'), toolbar = $('edToolbar');
  const fileInput = $('edFile'), dropZone = $('edDrop'), stage = $('edStage'), statusLine = $('edStatus');
  const viewport = $('edViewport'), wrap = $('edWrap'), view = $('edCanvas');
  const busyBox = $('edBusy'), busyText = $('edBusyText');
  const undoBtn = $('edUndo'), redoBtn = $('edRedo'), compareBtn = $('edCompare'), downloadBtn = $('edDownload');
  const tabs = [...rail.querySelectorAll('[data-tool]')];

  const MAX_FILE = 40 * 1024 * 1024;       // tamanho do arquivo de entrada
  const MAX_PIXELS = 24e6;                 // imagem de trabalho
  const MAX_STEPS = 15;                    // passos de desfazer
  const MAX_BYTES = 256 * 1024 * 1024;     // memória do histórico (camadas em RGBA)
  const MIN_SIDE = 16;
  const AI_MAX_PIXELS = 12e6, AI_MAX_SIDE = 8192; // limites do worker de remover fundo
  const BG_IMAGE_MAX = 3200;               // maior lado guardado da imagem de fundo
  const NO_BG = Object.freeze({ type: 'none', color: '#ffffff', a: '#ffd7a8', b: '#ff8a5c', dir: 'vertical', image: null, name: '' });
  const RATIOS = { '1:1': 1, '4:5': 4 / 5, '16:9': 16 / 9, '9:16': 9 / 16, '3:4': 3 / 4 };

  let aborted = false, busy = false;
  let file = null, baseName = 'imagem', pendingFile = null;
  let original = null;                     // { canvas (reduzido), w, h } da imagem de partida, para "Ver original"
  const hist = { entries: [], index: -1 }; // entradas: { layer, bg }
  const tools = {};
  let active = null;                       // ferramenta aberta
  let zoom = 'fit', scale = 1, viewW = 1, viewH = 1, comparing = false, frame = 0;
  let version = 0;                         // muda a cada estado novo; invalida o arquivo já codificado

  /* ---------- utilidades ---------- */

  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const pause = () => new Promise((resolve) => setTimeout(resolve, 0));
  const cur = () => hist.entries[hist.index] || null;
  const small = () => matchMedia('(max-width: 900px)').matches;

  function setStatus(message = '', error = false) {
    statusLine.textContent = message; statusLine.hidden = !message; statusLine.classList.toggle('error', error);
  }
  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  function makeCanvas(w, h) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w)); canvas.height = Math.max(1, Math.round(h));
    return canvas;
  }
  // Zerar o tamanho devolve a memória do canvas na hora, sem esperar o coletor de lixo.
  function freeCanvas(canvas) { if (canvas) canvas.width = canvas.height = 0; }
  function toBlob(canvas, type, quality) {
    return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Não foi possível gerar a imagem.')), type, quality));
  }
  function copyCanvas(source) {
    const canvas = makeCanvas(source.width, source.height);
    canvas.getContext('2d').drawImage(source, 0, 0);
    return canvas;
  }
  // Redução em etapas de metade: fica mais nítida que um salto só, em qualquer navegador.
  function scaled(source, w, h) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    let from = source, fw = source.width, fh = source.height, temp = null;
    while (fw / 2 > w && fh / 2 > h) {
      const half = makeCanvas(Math.ceil(fw / 2), Math.ceil(fh / 2)), x = half.getContext('2d');
      x.imageSmoothingQuality = 'high'; x.drawImage(from, 0, 0, half.width, half.height);
      freeCanvas(temp); temp = from = half; fw = half.width; fh = half.height;
    }
    const out = makeCanvas(w, h), x = out.getContext('2d');
    x.imageSmoothingQuality = 'high'; x.drawImage(from, 0, 0, w, h);
    freeCanvas(temp);
    return out;
  }
  // Alguns aparelhos (iPhone, principalmente) aceitam criar um canvas grande demais e depois
  // não desenham nada nele. Testa de verdade antes de confiar no tamanho.
  function canvasWorks(w, h) {
    let canvas;
    try {
      canvas = makeCanvas(w, h);
      const x = canvas.getContext('2d');
      if (!x) return false;
      x.fillStyle = '#000'; x.fillRect(w - 1, h - 1, 1, 1);
      return x.getImageData(w - 1, h - 1, 1, 1).data[3] === 255;
    } catch { return false; } finally { freeCanvas(canvas); }
  }
  function setPressed(root, key, value) {
    root.querySelectorAll('.fmt-btn').forEach((button) => {
      const on = button.dataset[key] === value;
      button.classList.toggle('active', on); button.setAttribute('aria-pressed', String(on));
    });
  }

  /* ---------- ocupado ---------- */

  // `keepPanel`: o painel segue clicável (o Cancelar da remoção de fundo fica nele).
  function setBusy(on, text = '', keepPanel = false) {
    busy = on;
    rail.inert = on; toolbar.inert = on; panels.inert = on && !keepPanel;
    busyBox.hidden = !on || !text; busyText.textContent = text;
    updateUI();
  }

  /* ---------- histórico ---------- */

  function newLayer(canvas) { return { canvas, w: canvas.width, h: canvas.height, preview: null, cap: 0, alpha: null }; }
  function freePreview(layer) {
    if (layer.preview && layer.preview !== layer.canvas) freeCanvas(layer.preview);
    layer.preview = null; layer.cap = 0;
  }
  function freeLayer(layer) { freePreview(layer); freeCanvas(layer.canvas); layer.canvas = null; }
  function historyBytes() {
    const seen = new Set(); let total = 0;
    for (const entry of hist.entries) if (!seen.has(entry.layer)) { seen.add(entry.layer); total += entry.layer.w * entry.layer.h * 4; }
    return total;
  }
  // Libera as camadas das entradas removidas que nenhuma outra entrada usa.
  function dropEntries(removed) {
    const live = new Set(hist.entries.map((entry) => entry.layer));
    for (const entry of removed) if (!live.has(entry.layer) && entry.layer.canvas) freeLayer(entry.layer);
    sweepBgImages();
  }
  function commit(layer, bg) {
    if (aborted) { if (!hist.entries.some((entry) => entry.layer === layer)) freeLayer(layer); return; }
    const removed = hist.entries.splice(hist.index + 1); // um passo novo descarta o que dava para refazer
    hist.entries.push({ layer, bg });
    hist.index = hist.entries.length - 1;
    // Sempre sobra o estado atual e um passo para desfazer, mesmo em imagens enormes.
    while (hist.entries.length > 2 && (hist.entries.length > MAX_STEPS + 1 || historyBytes() > MAX_BYTES)) {
      removed.push(hist.entries.shift()); hist.index--;
    }
    dropEntries(removed);
    stateChanged();
  }
  function stateChanged() {
    version++; exp.cache = null;
    const entry = cur();
    // Só a camada atual precisa de prévia.
    for (const other of hist.entries) if (!entry || other.layer !== entry.layer) freePreview(other.layer);
    tools[active]?.sync?.();
    updateUI();
    requestRender();
    scheduleEstimate();
  }
  async function flush() { await tools[active]?.flush?.(); }
  async function step(delta) {
    if (busy || !cur()) return;
    await flush(); // ajustes, textos e fundo pendentes viram um passo antes de andar no histórico
    if (aborted || busy) return;
    const next = hist.index + delta;
    if (next < 0 || next >= hist.entries.length) return;
    hist.index = next;
    stateChanged();
  }

  /* ---------- prévia na tela ---------- */

  // "Ajustar" usa uma cópia menor; em 100% a cópia cresce para o zoom não ficar borrado
  // (acima desse teto, 100% mostra a imagem um pouco suavizada, e só na tela).
  function previewCap() { return zoom === 'actual' ? (small() ? 2560 : 4096) : (small() ? 1600 : 2048); }
  function layerPreview(layer) {
    const cap = previewCap();
    if (!layer.preview || layer.cap !== cap) {
      freePreview(layer);
      const factor = Math.min(1, cap / Math.max(layer.w, layer.h));
      layer.preview = factor === 1 ? layer.canvas : scaled(layer.canvas, layer.w * factor, layer.h * factor);
      layer.cap = cap;
    }
    return layer.preview;
  }
  // Existe transparência? Amostra pequena: basta para decidir se o painel Fundo faz sentido.
  function layerHasAlpha(layer) {
    if (layer.alpha === null) {
      const factor = Math.min(1, 256 / Math.max(layer.w, layer.h));
      const sample = makeCanvas(layer.w * factor, layer.h * factor), x = sample.getContext('2d', { willReadFrequently: true });
      x.drawImage(layer.canvas, 0, 0, sample.width, sample.height);
      const data = x.getImageData(0, 0, sample.width, sample.height).data;
      layer.alpha = false;
      for (let i = 3; i < data.length; i += 4) if (data[i] < 250) { layer.alpha = true; break; }
      freeCanvas(sample);
    }
    return layer.alpha;
  }

  const bgPaints = (bg) => bg.type === 'color' || bg.type === 'gradient' || (bg.type === 'image' && !!bg.image);
  function paintBackground(x, bg, w, h) {
    if (!bgPaints(bg)) return;
    if (bg.type === 'image') {
      // Preenche o quadro (como "cover"): o que sobra para os lados é cortado.
      const k = Math.max(w / bg.image.width, h / bg.image.height), dw = bg.image.width * k, dh = bg.image.height * k;
      x.imageSmoothingQuality = 'high';
      x.drawImage(bg.image, (w - dw) / 2, (h - dh) / 2, dw, dh);
      return;
    }
    if (bg.type === 'gradient') {
      const fill = bg.dir === 'horizontal' ? x.createLinearGradient(0, 0, w, 0) : bg.dir === 'diagonal' ? x.createLinearGradient(0, 0, w, h) : x.createLinearGradient(0, 0, 0, h);
      fill.addColorStop(0, bg.a); fill.addColorStop(1, bg.b); x.fillStyle = fill;
    } else { x.fillStyle = bg.color; }
    x.fillRect(0, 0, w, h);
  }

  function requestRender() { if (!frame && !aborted) frame = requestAnimationFrame(render); }
  function sizeView(w, h) { if (view.width !== w || view.height !== h) { view.width = w; view.height = h; } }
  function render() {
    cancelAnimationFrame(frame); frame = 0;
    const entry = cur();
    if (!entry || aborted) return;
    const x = view.getContext('2d');
    if (comparing && original) {
      sizeView(original.canvas.width, original.canvas.height);
      x.clearRect(0, 0, view.width, view.height);
      x.drawImage(original.canvas, 0, 0);
      viewW = original.w; viewH = original.h;
      layoutView();
      return;
    }
    const layer = entry.layer, source = layerPreview(layer), k = source.width / layer.w;
    const angle = active === 'rotate' ? rot.angle : 0;
    let outW = source.width, outH = source.height;
    viewW = layer.w; viewH = layer.h;
    if (angle) {
      ({ w: outW, h: outH } = straightenSize(source.width, source.height, angle));
      ({ w: viewW, h: viewH } = straightenSize(layer.w, layer.h, angle));
    }
    sizeView(outW, outH);
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, outW, outH);
    paintBackground(x, active === 'background' && bgt.pending ? bgt.pending : entry.bg, outW, outH);
    const subject = active === 'adjust' && !adjustNeutral() ? adjustedPreview(source, adjustParams()) : source;
    if (angle) {
      x.save(); x.imageSmoothingQuality = 'high';
      x.translate(outW / 2, outH / 2); x.rotate(angle * Math.PI / 180);
      x.drawImage(subject, -source.width / 2, -source.height / 2);
      x.restore();
    } else { x.drawImage(subject, 0, 0); }
    if (active === 'text') for (const box of txt.boxes) drawText(x, box, k);
    layoutView();
  }
  // Tamanho da imagem na tela. Imagens pequenas são ampliadas até ~480 px para dar para trabalhar.
  function layoutView() {
    const availW = Math.max(80, viewport.clientWidth - 32), availH = Math.max(80, viewport.clientHeight - 32);
    const fit = Math.min(availW / viewW, availH / viewH, Math.max(1, 480 / Math.max(viewW, viewH)));
    scale = zoom === 'actual' && !comparing ? 1 : fit;
    wrap.style.width = `${viewW * scale}px`; wrap.style.height = `${viewH * scale}px`;
    wrap.classList.toggle('comparing', comparing);
    tools[active]?.layout?.();
  }
  const observer = new ResizeObserver(() => { if (cur()) layoutView(); });
  observer.observe(viewport);
  window.addEventListener('resize', () => { if (cur()) requestRender(); }, { signal });

  /* ---------- 1. Recortar ---------- */

  const shade = $('edShade'), cropBox = $('edCrop'), cropInfo = $('edCropInfo');
  const crop = { rect: null, ratio: 0, drag: null };
  const dims = () => cur().layer;

  // Maior caixa possível na proporção escolhida (ou a imagem inteira), centralizada.
  function resetCrop() {
    if (!cur()) return;
    const { w: iw, h: ih } = dims();
    let w = iw, h = ih;
    if (crop.ratio) { if (w / h > crop.ratio) w = Math.round(h * crop.ratio); else h = Math.round(w / crop.ratio); }
    setCrop({ x: (iw - w) / 2, y: (ih - h) / 2, w, h });
  }
  function setCrop(next) {
    const { w: iw, h: ih } = dims();
    const min = Math.min(MIN_SIDE, iw, ih);
    const w = clamp(Math.round(next.w), min, iw), h = clamp(Math.round(next.h), min, ih);
    crop.rect = { w, h, x: clamp(Math.round(next.x), 0, iw - w), y: clamp(Math.round(next.y), 0, ih - h) };
    paintCrop();
  }
  function paintCrop() {
    const r = crop.rect;
    if (!r || active !== 'crop') return;
    const x = r.x * scale, y = r.y * scale, w = r.w * scale, h = r.h * scale;
    cropBox.style.transform = `translate(${x}px, ${y}px)`;
    cropBox.style.width = `${w}px`; cropBox.style.height = `${h}px`;
    // Polígono evenodd: o retângulo externo menos o buraco da seleção.
    shade.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x}px ${y}px, ${x}px ${y + h}px, ${x + w}px ${y + h}px, ${x + w}px ${y}px, ${x}px ${y}px)`;
    cropInfo.textContent = `Recorte de ${r.w} × ${r.h} px. Arraste a caixa ou puxe as alças.`;
  }
  /* Redimensiona a partir de uma alça (dx/dy em px da imagem). Em proporção fixa, o lado que
   * mais cresceu manda; nas alças de lado, o outro eixo cresce a partir do centro. */
  function resizeCrop(start, handle, dx, dy) {
    const { w: iw, h: ih } = dims(), r = crop.ratio, min = Math.min(MIN_SIDE, iw, ih);
    const left = handle.includes('w'), right = handle.includes('e'), top = handle.includes('n'), bottom = handle.includes('s');
    const anchorX = left ? start.x + start.w : start.x, anchorY = top ? start.y + start.h : start.y;
    let w = start.w + (right ? dx : left ? -dx : 0), h = start.h + (bottom ? dy : top ? -dy : 0);
    const maxW = left ? anchorX : iw - anchorX, maxH = top ? anchorY : ih - anchorY;
    if (!r) {
      w = clamp(w, min, maxW); h = clamp(h, min, maxH);
      return { x: left ? anchorX - w : anchorX, y: top ? anchorY - h : anchorY, w, h };
    }
    const minW = Math.max(min, min * r);
    if ((left || right) && (top || bottom)) {
      w = Math.max(w, h * r);
      w = clamp(w, Math.min(minW, maxW), Math.min(maxW, maxH * r)); h = w / r;
      return { x: left ? anchorX - w : anchorX, y: top ? anchorY - h : anchorY, w, h };
    }
    if (left || right) {
      w = clamp(w, Math.min(minW, maxW), Math.min(maxW, ih * r)); h = w / r;
      const cy = start.y + start.h / 2;
      return { x: left ? anchorX - w : anchorX, y: clamp(cy - h / 2, 0, ih - h), w, h };
    }
    h = clamp(h, Math.min(Math.max(min, min / r), maxH), Math.min(maxH, iw / r)); w = h * r;
    const cx = start.x + start.w / 2;
    return { x: clamp(cx - w / 2, 0, iw - w), y: top ? anchorY - h : anchorY, w, h };
  }
  cropBox.addEventListener('pointerdown', (event) => {
    if (!crop.rect || busy || crop.drag || event.button !== 0) return;
    event.preventDefault();
    cropBox.focus({ preventScroll: true });
    try { cropBox.setPointerCapture(event.pointerId); } catch { /* segue sem captura */ }
    crop.drag = { id: event.pointerId, handle: event.target.closest('[data-handle]')?.dataset.handle || 'move', x: event.clientX, y: event.clientY, start: { ...crop.rect } };
    cropBox.classList.add('dragging');
  });
  cropBox.addEventListener('pointermove', (event) => {
    const drag = crop.drag;
    if (!drag || event.pointerId !== drag.id) return;
    const dx = (event.clientX - drag.x) / scale, dy = (event.clientY - drag.y) / scale;
    if (drag.handle === 'move') setCrop({ ...drag.start, x: drag.start.x + dx, y: drag.start.y + dy });
    else setCrop(resizeCrop(drag.start, drag.handle, dx, dy));
  });
  const endCropDrag = (event) => {
    if (!crop.drag || (event && event.pointerId !== crop.drag.id)) return;
    crop.drag = null; cropBox.classList.remove('dragging');
  };
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((type) => cropBox.addEventListener(type, endCropDrag));
  cropBox.addEventListener('keydown', (event) => {
    if (!crop.rect || busy) return;
    const stepSize = event.shiftKey ? 10 : 1;
    const move = { ArrowLeft: [-stepSize, 0], ArrowRight: [stepSize, 0], ArrowUp: [0, -stepSize], ArrowDown: [0, stepSize] }[event.key];
    if (!move) return;
    event.preventDefault();
    setCrop({ ...crop.rect, x: crop.rect.x + move[0], y: crop.rect.y + move[1] });
  });
  $('edRatios').addEventListener('click', (event) => {
    const button = event.target.closest('[data-ratio]');
    if (!button || busy) return;
    crop.ratio = RATIOS[button.dataset.ratio] || 0;
    setPressed($('edRatios'), 'ratio', button.dataset.ratio);
    resetCrop();
  });
  $('edCropCancel').addEventListener('click', () => { if (!busy) resetCrop(); });
  $('edCropApply').addEventListener('click', () => {
    if (busy || !crop.rect) return;
    const entry = cur(), r = crop.rect;
    if (r.w === entry.layer.w && r.h === entry.layer.h) { setStatus('A caixa cobre a imagem inteira. Diminua a caixa ou escolha uma proporção para recortar.'); return; }
    const out = makeCanvas(r.w, r.h);
    out.getContext('2d').drawImage(entry.layer.canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    setStatus();
    commit(newLayer(out), entry.bg);
  });
  tools.crop = {
    enter() { shade.hidden = cropBox.hidden = false; resetCrop(); },
    leave() { shade.hidden = cropBox.hidden = true; crop.drag = null; },
    sync: resetCrop,
    layout: paintCrop,
  };

  /* ---------- 2. Girar, espelhar e endireitar ---------- */

  const straighten = $('edStraighten'), guides = $('edGuides');
  const rot = { angle: 0 };
  /* Maior retângulo na mesma proporção que cabe dentro da imagem girada: é o que sobra
   * depois de cortar os cantos vazios. */
  function straightenSize(w, h, degrees) {
    const rad = Math.abs(degrees) * Math.PI / 180;
    const k = Math.cos(rad) + Math.sin(rad) * Math.max(w / h, h / w);
    return { w: Math.max(1, Math.floor(w / k)), h: Math.max(1, Math.floor(h / k)) };
  }
  function showStraighten() {
    const value = rot.angle;
    $('edStraightenVal').textContent = `${value > 0 ? '+' : ''}${String(value).replace('.', ',')}°`;
    guides.hidden = !value || active !== 'rotate';
    $('edStraightenApply').disabled = $('edStraightenCancel').disabled = !value;
  }
  function resetStraighten() {
    rot.angle = 0; straighten.value = '0';
    showStraighten(); window.updateAllRangeFills?.(); requestRender();
  }
  straighten.addEventListener('input', () => { rot.angle = Number(straighten.value) || 0; showStraighten(); requestRender(); });
  $('edStraightenCancel').addEventListener('click', () => { if (!busy) resetStraighten(); });
  $('edStraightenApply').addEventListener('click', () => {
    if (busy || !rot.angle) return;
    const entry = cur(), source = entry.layer.canvas;
    const size = straightenSize(entry.layer.w, entry.layer.h, rot.angle);
    const out = makeCanvas(size.w, size.h), x = out.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.translate(size.w / 2, size.h / 2); x.rotate(rot.angle * Math.PI / 180);
    x.drawImage(source, -source.width / 2, -source.height / 2);
    rot.angle = 0;
    commit(newLayer(out), entry.bg);
  });
  $('edPanel-rotate').addEventListener('click', (event) => {
    const kind = event.target.closest('[data-turn]')?.dataset.turn;
    if (!kind || busy) return;
    const entry = cur(), source = entry.layer.canvas, quarter = kind === 'left' || kind === 'right';
    const out = quarter ? makeCanvas(source.height, source.width) : makeCanvas(source.width, source.height);
    const x = out.getContext('2d');
    if (quarter) { x.translate(out.width / 2, out.height / 2); x.rotate(kind === 'right' ? Math.PI / 2 : -Math.PI / 2); x.drawImage(source, -source.width / 2, -source.height / 2); }
    else if (kind === 'flipH') { x.translate(out.width, 0); x.scale(-1, 1); x.drawImage(source, 0, 0); }
    else { x.translate(0, out.height); x.scale(1, -1); x.drawImage(source, 0, 0); }
    rot.angle = 0;
    commit(newLayer(out), entry.bg);
  });
  tools.rotate = { enter: resetStraighten, leave: resetStraighten, sync: resetStraighten, flush: resetStraighten };

  /* ---------- 3. Redimensionar ---------- */

  const widthInput = $('edWidth'), heightInput = $('edHeight'), percentInput = $('edPercent'), lockBtn = $('edLock'), resizeInfo = $('edResizeInfo');
  let locked = true;
  function showResizeInfo() {
    const layer = cur()?.layer;
    if (!layer) return;
    const w = Math.round(Number(widthInput.value)), h = Math.round(Number(heightInput.value));
    resizeInfo.textContent = w > 0 && h > 0 && (w !== layer.w || h !== layer.h)
      ? `De ${layer.w} × ${layer.h} px para ${w} × ${h} px.` : `Tamanho atual: ${layer.w} × ${layer.h} px.`;
  }
  function syncResize() {
    const layer = cur()?.layer;
    if (!layer) return;
    widthInput.value = layer.w; heightInput.value = layer.h; percentInput.value = 100;
    showResizeInfo();
  }
  widthInput.addEventListener('input', () => {
    const layer = dims(), w = Number(widthInput.value);
    if (w > 0) { if (locked) heightInput.value = Math.max(1, Math.round(w * layer.h / layer.w)); percentInput.value = Math.round(w / layer.w * 100); }
    showResizeInfo();
  });
  heightInput.addEventListener('input', () => {
    const layer = dims(), h = Number(heightInput.value);
    if (h > 0 && locked) { widthInput.value = Math.max(1, Math.round(h * layer.w / layer.h)); percentInput.value = Math.round(h / layer.h * 100); }
    showResizeInfo();
  });
  percentInput.addEventListener('input', () => {
    const layer = dims(), p = Number(percentInput.value);
    if (p > 0) { widthInput.value = Math.max(1, Math.round(layer.w * p / 100)); heightInput.value = Math.max(1, Math.round(layer.h * p / 100)); }
    showResizeInfo();
  });
  lockBtn.addEventListener('click', () => {
    locked = !locked;
    lockBtn.setAttribute('aria-pressed', String(locked));
    if (locked && cur()) { const layer = dims(), w = Number(widthInput.value); if (w > 0) heightInput.value = Math.max(1, Math.round(w * layer.h / layer.w)); showResizeInfo(); }
  });
  function applyResize() {
    if (busy || !cur()) return;
    const entry = cur(), layer = entry.layer;
    const w = Math.round(Number(widthInput.value)), h = Math.round(Number(heightInput.value));
    if (!(w >= MIN_SIDE && h >= MIN_SIDE)) { setStatus(`Use pelo menos ${MIN_SIDE} px em cada lado.`, true); return; }
    if (w === layer.w && h === layer.h) { setStatus('A imagem já está nesse tamanho.'); return; }
    if (w * h > MAX_PIXELS || Math.max(w, h) > 16384 || !canvasWorks(w, h)) { setStatus('Esse tamanho é grande demais para o editor. O limite é de 24 megapixels (por exemplo, 6000 × 4000 px).', true); return; }
    setStatus();
    commit(newLayer(scaled(layer.canvas, w, h)), entry.bg);
  }
  $('edResizeApply').addEventListener('click', applyResize);
  $('edResizeCancel').addEventListener('click', () => { if (!busy) { syncResize(); setStatus(); } });
  [widthInput, heightInput, percentInput].forEach((input) => input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); applyResize(); } }));
  tools.resize = { enter: syncResize, sync: syncResize };

  /* ---------- 4. Ajustes ---------- */

  const adjustInputs = [...document.querySelectorAll('[data-adjust]')];
  const adj = { brightness: 0, contrast: 0, saturation: 0, temperature: 0, sharpness: 0 };
  let scratch = null; // canvas reaproveitado pela prévia dos ajustes
  // ctx.filter não existe em Safari antigo: lá os ajustes são feitos pixel a pixel.
  const FILTER_OK = (() => {
    try { const x = document.createElement('canvas').getContext('2d'); if (!('filter' in x)) return false; x.filter = 'brightness(2)'; return x.filter === 'brightness(2)'; } catch { return false; }
  })();
  const adjustNeutral = () => Object.values(adj).every((value) => value === 0);
  // Mesmas contas do CSS (brightness, contrast, saturate), para os dois caminhos darem o mesmo resultado.
  function adjustParams() {
    return { b: 1 + adj.brightness / 200, c: 1 + adj.contrast / 200, s: 1 + adj.saturation / 100, t: adj.temperature / 100, sharp: adj.sharpness / 100 * 0.7 };
  }
  const cssFilter = (p) => `brightness(${p.b}) contrast(${p.c}) saturate(${p.s})`;
  const bcsNeutral = (p) => p.b === 1 && p.c === 1 && p.s === 1;
  /* Cor pixel a pixel. `bcs`: também brilho, contraste e saturação (quando não há ctx.filter).
   * Temperatura: mais vermelho e menos azul (quente) ou o contrário (frio). */
  function colorPass(data, p, bcs) {
    bcs = bcs && !bcsNeutral(p);
    if (!bcs && p.t === 0) return;
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) lut[v] = bcs ? (Math.min(255, v * p.b) - 127.5) * p.c + 127.5 : v;
    const sat = bcs && p.s !== 1, s = p.s, redGain = 1 + 0.14 * p.t, blueGain = 1 - 0.14 * p.t;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      let r = lut[data[i]], g = lut[data[i + 1]], b = lut[data[i + 2]];
      if (sat) {
        const luma = 0.213 * r + 0.715 * g + 0.072 * b;
        r = clamp(luma + (r - luma) * s, 0, 255); g = clamp(luma + (g - luma) * s, 0, 255); b = clamp(luma + (b - luma) * s, 0, 255);
      }
      data[i] = r * redGain; data[i + 1] = g; data[i + 2] = b * blueGain;
    }
  }
  /* Nitidez leve (núcleo 3 × 3 em cruz). `data` tem `h` linhas; devolve as linhas [from, from + count).
   * Perto de transparência o pixel é copiado, para não criar halo na borda de recortes. */
  function sharpenRows(data, w, h, amount, from, count) {
    const out = new Uint8ClampedArray(w * count * 4), center = 1 + 4 * amount, row = w * 4;
    for (let y = from; y < from + count; y++) {
      for (let px = 0; px < w; px++) {
        const i = y * row + px * 4, o = (y - from) * row + px * 4;
        const up = y > 0 ? i - row : i, down = y < h - 1 ? i + row : i, left = px > 0 ? i - 4 : i, right = px < w - 1 ? i + 4 : i;
        if (data[i + 3] < 255 || data[up + 3] < 255 || data[down + 3] < 255 || data[left + 3] < 255 || data[right + 3] < 255) {
          out[o] = data[i]; out[o + 1] = data[i + 1]; out[o + 2] = data[i + 2]; out[o + 3] = data[i + 3];
          continue;
        }
        for (let c = 0; c < 3; c++) out[o + c] = center * data[i + c] - amount * (data[up + c] + data[down + c] + data[left + c] + data[right + c]);
        out[o + 3] = 255;
      }
    }
    return out;
  }
  const needsPixels = (p) => p.t !== 0 || p.sharp > 0 || (!FILTER_OK && !bcsNeutral(p));
  function paintFiltered(x, source, p) {
    if (FILTER_OK && !bcsNeutral(p)) { x.filter = cssFilter(p); x.drawImage(source, 0, 0); x.filter = 'none'; }
    else x.drawImage(source, 0, 0);
  }
  function adjustedPreview(source, p) {
    scratch ||= document.createElement('canvas');
    const w = source.width, h = source.height;
    if (scratch.width !== w || scratch.height !== h) { scratch.width = w; scratch.height = h; }
    const x = scratch.getContext('2d', { willReadFrequently: true });
    x.clearRect(0, 0, w, h);
    paintFiltered(x, source, p);
    if (needsPixels(p)) {
      const image = x.getImageData(0, 0, w, h);
      colorPass(image.data, p, !FILTER_OK);
      x.putImageData(p.sharp > 0 ? new ImageData(sharpenRows(image.data, w, h, p.sharp, 0, h), w, h) : image, 0, 0);
    }
    return scratch;
  }
  /* Ajustes na resolução cheia. A parte por pixels anda em faixas, para não dobrar a memória
   * de uma foto grande nem travar a página. Cada faixa é lida antes de a anterior ser gravada:
   * a nitidez precisa das linhas vizinhas ainda sem alteração. */
  async function adjustFull(source, p) {
    const w = source.width, h = source.height, out = makeCanvas(w, h), x = out.getContext('2d');
    paintFiltered(x, source, p);
    if (!needsPixels(p)) return out;
    const rows = Math.max(16, Math.floor(1e6 / w));
    const read = (y0) => {
      const top = Math.max(0, y0 - 1), bottom = Math.min(h, y0 + rows + 1);
      return { top, image: x.getImageData(0, top, w, bottom - top) };
    };
    let band = read(0);
    for (let y0 = 0; y0 < h; y0 += rows) {
      const next = y0 + rows < h ? read(y0 + rows) : null, count = Math.min(rows, h - y0), { top, image } = band;
      colorPass(image.data, p, !FILTER_OK);
      if (p.sharp > 0) x.putImageData(new ImageData(sharpenRows(image.data, w, image.height, p.sharp, y0 - top, count), w, count), 0, y0);
      else x.putImageData(image, 0, top, 0, y0 - top, w, count);
      band = next;
      await pause();
      if (aborted) break;
    }
    return out;
  }
  function showAdjust() {
    for (const input of adjustInputs) {
      const value = adj[input.dataset.adjust];
      input.value = String(value);
      $(`${input.id}Val`).textContent = value > 0 && input.min !== '0' ? `+${value}` : String(value);
    }
    $('edAdjustReset').disabled = adjustNeutral();
    window.updateAllRangeFills?.();
  }
  function resetAdjust() { for (const key of Object.keys(adj)) adj[key] = 0; showAdjust(); requestRender(); }
  adjustInputs.forEach((input) => input.addEventListener('input', () => {
    adj[input.dataset.adjust] = Number(input.value) || 0;
    showAdjust(); updateUI(); requestRender();
  }));
  $('edAdjustReset').addEventListener('click', () => { if (!busy) { resetAdjust(); updateUI(); } });
  async function commitAdjust() {
    if (adjustNeutral() || busy || !cur()) return;
    const entry = cur(), p = adjustParams();
    setBusy(true, 'Aplicando os ajustes…');
    try {
      const canvas = await adjustFull(entry.layer.canvas, p);
      for (const key of Object.keys(adj)) adj[key] = 0;
      commit(newLayer(canvas), entry.bg);
    } catch {
      resetAdjust();
      setStatus('Não foi possível aplicar os ajustes. Tente com uma imagem menor.', true);
    } finally { setBusy(false); }
  }
  tools.adjust = { enter: showAdjust, leave: resetAdjust, sync: resetAdjust, flush: commitAdjust, pending: () => !adjustNeutral() };

  /* ---------- 5. Texto ---------- */

  const textsLayer = $('edTexts'), textValue = $('edTextValue'), textSize = $('edTextSize');
  const FONTS = {
    inter: { family: 'Inter, system-ui, sans-serif', weight: 700 },
    syne: { family: 'Syne, system-ui, sans-serif', weight: 700 },
    impact: { family: 'Impact, Haettenschweiler, "Arial Narrow Bold", sans-serif', weight: 400 },
    georgia: { family: 'Georgia, "Times New Roman", serif', weight: 700 },
  };
  const txt = { boxes: [], selected: null, drag: null, uid: 0, els: new Map() };
  const measureCtx = document.createElement('canvas').getContext('2d');
  const fontOf = (box, px) => `${FONTS[box.font].weight} ${px}px ${FONTS[box.font].family}`;
  const outlineWidth = (box) => box.outline ? box.size * 0.14 : 0;
  // Caixa do texto em px da imagem (mede em 100 px e escala, para não depender do tamanho).
  function measureText(box) {
    const lines = (box.text || ' ').split('\n');
    measureCtx.font = fontOf(box, 100);
    const widest = Math.max(...lines.map((line) => measureCtx.measureText(line).width)) * box.size / 100;
    const pad = outlineWidth(box) + box.size * 0.1;
    return { w: Math.max(widest, box.size * 0.5) + pad, h: lines.length * box.size * 1.2 + pad };
  }
  // O mesmo desenho serve à prévia (k < 1) e ao arquivo final (k = 1): o que se vê é o que sai.
  function drawText(x, box, k) {
    if (!box.text.trim()) return;
    const size = box.size * k, lines = box.text.split('\n'), lineHeight = size * 1.2;
    x.save();
    x.font = fontOf(box, size); x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineJoin = 'round';
    lines.forEach((line, index) => {
      const y = box.y * k + (index - (lines.length - 1) / 2) * lineHeight;
      if (box.outline) { x.lineWidth = outlineWidth(box) * k; x.strokeStyle = box.outlineColor; x.strokeText(line, box.x * k, y); }
      x.fillStyle = box.color; x.fillText(line, box.x * k, y);
    });
    x.restore();
  }
  function layoutTexts() {
    const keep = new Set();
    for (const box of txt.boxes) {
      let el = txt.els.get(box.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'ed-text'; el.tabIndex = 0; el.dataset.id = String(box.id);
        el.setAttribute('role', 'button'); el.setAttribute('data-ah-label', 'Caixa de texto');
        el.setAttribute('aria-label', 'Caixa de texto. Arraste para mover; as setas também movem e Delete remove.');
        textsLayer.append(el); txt.els.set(box.id, el);
      }
      const size = measureText(box);
      el.style.width = `${size.w * scale}px`; el.style.height = `${size.h * scale}px`;
      el.style.transform = `translate(${(box.x - size.w / 2) * scale}px, ${(box.y - size.h / 2) * scale}px)`;
      el.classList.toggle('selected', box === txt.selected);
      keep.add(box.id);
    }
    for (const [id, el] of txt.els) if (!keep.has(id)) { el.remove(); txt.els.delete(id); }
  }
  function syncTextPanel() {
    const box = txt.selected, any = txt.boxes.length > 0;
    $('edTextFields').hidden = !box;
    $('edTextHint').hidden = any;
    $('edTextRemove').disabled = !box;
    $('edTextApply').disabled = $('edTextCancel').disabled = !any;
    if (!box) return;
    if (textValue.value !== box.text) textValue.value = box.text;
    setPressed($('edFonts'), 'font', box.font);
    textSize.value = String(box.size); $('edTextSizeVal').textContent = `${box.size} px`;
    $('edTextColor').value = box.color; $('edTextOutline').checked = box.outline; $('edTextOutlineColor').value = box.outlineColor;
    $('edTextOutlineColor').disabled = !box.outline;
    window.updateAllRangeFills?.();
  }
  function textChanged() { layoutTexts(); syncTextPanel(); updateUI(); requestRender(); }
  function selectText(box) { txt.selected = box; textChanged(); }
  function clearTexts() { txt.boxes = []; txt.selected = null; txt.drag = null; textChanged(); }
  function sizeTextRange() {
    const layer = cur()?.layer;
    if (layer) { textSize.min = '8'; textSize.max = String(Math.max(16, Math.round(Math.min(layer.w, layer.h) * 0.5))); }
  }
  $('edTextAdd').addEventListener('click', () => {
    if (busy || !cur()) return;
    const layer = dims(), last = txt.selected || txt.boxes[txt.boxes.length - 1];
    const size = last ? last.size : clamp(Math.round(Math.min(layer.w, layer.h) * 0.08), 8, Number(textSize.max));
    // Cada caixa nova nasce um pouco abaixo da anterior, para não ficarem empilhadas.
    const y = clamp(layer.h / 2 + txt.boxes.length * size * 1.4, size, layer.h - size / 2);
    const box = { id: ++txt.uid, text: 'Seu texto', font: last?.font || 'inter', size, color: last?.color || '#ffffff', outline: last ? last.outline : true, outlineColor: last?.outlineColor || '#000000', x: layer.w / 2, y };
    txt.boxes.push(box);
    selectText(box);
    textValue.focus(); textValue.select();
  });
  $('edTextRemove').addEventListener('click', () => removeText(txt.selected));
  function removeText(box) {
    if (!box || busy) return;
    txt.boxes = txt.boxes.filter((item) => item !== box);
    selectText(txt.boxes[txt.boxes.length - 1] || null);
  }
  const editText = (change) => { if (txt.selected) { change(txt.selected); textChanged(); } };
  textValue.addEventListener('input', () => editText((box) => { box.text = textValue.value; }));
  $('edFonts').addEventListener('click', (event) => { const font = event.target.closest('[data-font]')?.dataset.font; if (font) editText((box) => { box.font = font; }); });
  textSize.addEventListener('input', () => editText((box) => { box.size = Number(textSize.value) || box.size; }));
  $('edTextColor').addEventListener('input', () => editText((box) => { box.color = $('edTextColor').value; }));
  $('edTextOutline').addEventListener('change', () => editText((box) => { box.outline = $('edTextOutline').checked; }));
  $('edTextOutlineColor').addEventListener('input', () => editText((box) => { box.outlineColor = $('edTextOutlineColor').value; }));
  const boxOf = (target) => txt.boxes.find((box) => String(box.id) === target.closest?.('.ed-text')?.dataset.id);
  function moveText(box, x, y) {
    const layer = dims();
    box.x = clamp(x, 0, layer.w); box.y = clamp(y, 0, layer.h);
    layoutTexts(); requestRender();
  }
  textsLayer.addEventListener('pointerdown', (event) => {
    const box = boxOf(event.target);
    if (!box || busy || txt.drag || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    const el = txt.els.get(box.id);
    el.focus({ preventScroll: true });
    try { el.setPointerCapture(event.pointerId); } catch { /* segue sem captura */ }
    txt.drag = { id: event.pointerId, box, x: event.clientX, y: event.clientY, startX: box.x, startY: box.y };
    if (txt.selected !== box) selectText(box);
  });
  textsLayer.addEventListener('pointermove', (event) => {
    const drag = txt.drag;
    if (!drag || event.pointerId !== drag.id) return;
    moveText(drag.box, drag.startX + (event.clientX - drag.x) / scale, drag.startY + (event.clientY - drag.y) / scale);
  });
  const endTextDrag = (event) => { if (txt.drag && (!event || event.pointerId === txt.drag.id)) txt.drag = null; };
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((type) => textsLayer.addEventListener(type, endTextDrag));
  textsLayer.addEventListener('focusin', (event) => { const box = boxOf(event.target); if (box && box !== txt.selected && !txt.drag) selectText(box); });
  textsLayer.addEventListener('keydown', (event) => {
    const box = boxOf(event.target);
    if (!box || busy) return;
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); removeText(box); return; }
    // Um toque anda cerca de 1 px da tela (10 com Shift), seja qual for o zoom.
    const stepSize = (event.shiftKey ? 10 : 1) / scale;
    const move = { ArrowLeft: [-stepSize, 0], ArrowRight: [stepSize, 0], ArrowUp: [0, -stepSize], ArrowDown: [0, stepSize] }[event.key];
    if (!move) return;
    event.preventDefault();
    moveText(box, box.x + move[0], box.y + move[1]);
  });
  // Garante as fontes do site carregadas antes de medir e desenhar; sem isso o canvas usaria a substituta.
  function loadFonts() {
    if (!document.fonts?.load) return Promise.resolve();
    return Promise.all(['700 40px Inter', '700 40px Syne'].map((font) => document.fonts.load(font).catch(() => {})));
  }
  async function commitText() {
    const boxes = txt.boxes.filter((box) => box.text.trim());
    if (!boxes.length || busy || !cur()) { if (txt.boxes.length) clearTexts(); return; }
    const entry = cur();
    setBusy(true, 'Aplicando o texto…');
    try {
      await loadFonts();
      const out = copyCanvas(entry.layer.canvas), x = out.getContext('2d');
      for (const box of boxes) drawText(x, box, 1);
      txt.boxes = []; txt.selected = null;
      commit(newLayer(out), entry.bg);
    } catch { setStatus('Não foi possível aplicar o texto.', true); }
    finally { setBusy(false); }
  }
  $('edTextApply').addEventListener('click', () => { if (!busy) commitText(); });
  $('edTextCancel').addEventListener('click', () => { if (!busy) clearTexts(); });
  tools.text = {
    enter() { sizeTextRange(); textChanged(); loadFonts().then(() => { if (active === 'text' && !aborted) textChanged(); }); },
    leave: clearTexts,
    sync() { sizeTextRange(); clearTexts(); },
    flush: commitText,
    layout: layoutTexts,
    pending: () => txt.boxes.length > 0,
  };

  /* ---------- 6. Remover fundo (IA) ---------- */

  const aiRun = $('edAiRun'), aiCancel = $('edAiCancel'), aiLine = $('edAiStatus');
  let worker = null, aiReject = null, aiCancelled = false, aiQuality = 'fast';
  function aiStatus(message = '') { aiLine.textContent = message; aiLine.hidden = !message; }
  function askWorker(blob) {
    return new Promise((resolve, reject) => {
      worker ||= new Worker('/js/background-worker.js?v=2', { type: 'module' });
      aiReject = reject;
      worker.onmessage = ({ data }) => {
        if (data.type === 'progress') { aiStatus(data.message); return; }
        aiReject = null;
        if (data.type === 'done') resolve(data); else reject(new Error(data.message || 'Não foi possível remover o fundo.'));
      };
      worker.onerror = () => {
        worker?.terminate(); worker = null; aiReject = null;
        reject(new Error('Não foi possível iniciar a remoção. Verifique a conexão e tente novamente.'));
      };
      worker.postMessage({ type: 'remove', file: blob, quality: aiQuality });
    });
  }
  $('edAiQuality').addEventListener('click', (event) => {
    const quality = event.target.closest('[data-quality]')?.dataset.quality;
    if (!quality || busy) return;
    aiQuality = quality; setPressed($('edAiQuality'), 'quality', quality);
  });
  aiRun.addEventListener('click', async () => {
    if (busy || !cur()) return;
    const entry = cur(), layer = entry.layer;
    let done = false;
    aiCancelled = false;
    setBusy(true, 'Removendo o fundo…', true);
    aiRun.disabled = true; aiCancel.hidden = false; setStatus();
    aiStatus('Preparando a imagem…');
    try {
      // A IA recebe uma cópia de até 12 megapixels sobre branco; a máscara que volta é
      // esticada e aplicada na camada em resolução cheia.
      const factor = Math.min(1, Math.sqrt(AI_MAX_PIXELS / (layer.w * layer.h)), AI_MAX_SIDE / Math.max(layer.w, layer.h));
      const send = makeCanvas(Math.floor(layer.w * factor), Math.floor(layer.h * factor)), sx = send.getContext('2d');
      sx.fillStyle = '#fff'; sx.fillRect(0, 0, send.width, send.height);
      sx.imageSmoothingQuality = 'high'; sx.drawImage(layer.canvas, 0, 0, send.width, send.height);
      let blob;
      try { blob = await toBlob(send, 'image/jpeg', 0.95); } finally { freeCanvas(send); }
      if (aiCancelled) throw new Error('cancelado');
      const result = await askWorker(blob);
      const mask = await createImageBitmap(result.maskBlob);
      if (aborted) { mask.close(); return; }
      const out = copyCanvas(layer.canvas), x = out.getContext('2d');
      x.globalCompositeOperation = 'destination-in'; x.imageSmoothingQuality = 'high';
      x.drawImage(mask, 0, 0, layer.w, layer.h);
      mask.close();
      commit(newLayer(out), entry.bg);
      // JPG não guarda transparência: se a pessoa ainda não escolheu o formato, passa para PNG.
      if (!exp.touched && exp.format === 'jpg') setFormat('png');
      done = true;
    } catch (error) {
      if (aborted) return;
      if (aiCancelled) setStatus('Remoção de fundo cancelada.');
      else setStatus(error?.message || 'Não foi possível remover o fundo. Tente novamente ou use uma imagem menor.', true);
    } finally {
      aiReject = null;
      if (!aborted) { aiStatus(); aiRun.disabled = false; aiCancel.hidden = true; setBusy(false); }
    }
    if (done) {
      activate('background');
      setStatus('Fundo removido. Escolha um fundo novo ou baixe em PNG ou WebP para manter a transparência.');
    }
  });
  // Cancelar encerra o worker: é o único jeito de parar a IA no meio. O modelo volta do cache na próxima.
  aiCancel.addEventListener('click', () => {
    if (!busy || aiRun.disabled === false) return;
    aiCancelled = true;
    worker?.terminate(); worker = null;
    const reject = aiReject; aiReject = null;
    reject?.(new Error('cancelado'));
  });
  tools.remove = {};

  /* ---------- 7. Fundo ---------- */

  const bgt = { pending: null };
  const bgImages = new Set(); // canvases das imagens de fundo abertas nesta sessão
  // Fecha as imagens de fundo que nenhum passo do histórico (nem a escolha pendente) usa mais.
  function sweepBgImages() {
    const live = new Set(hist.entries.map((entry) => entry.bg.image));
    if (bgt.pending) live.add(bgt.pending.image);
    for (const image of bgImages) if (!live.has(image)) { freeCanvas(image); bgImages.delete(image); }
  }
  function sameBg(a, b) {
    if (!bgPaints(a) && !bgPaints(b)) return true; // nenhum dos dois desenha nada (ex.: "Imagem" sem imagem)
    if (a.type !== b.type) return false;
    if (a.type === 'color') return a.color === b.color;
    if (a.type === 'gradient') return a.a === b.a && a.b === b.b && a.dir === b.dir;
    if (a.type === 'image') return a.image === b.image;
    return true;
  }
  function syncBackground() {
    const entry = cur();
    if (!entry) return;
    const bg = bgt.pending || entry.bg;
    // Sem transparência não há onde o fundo aparecer: o painel aponta para Remover fundo.
    const lockedOut = bg.type === 'none' && !layerHasAlpha(entry.layer);
    $('edBgLocked').hidden = $('edBgGoRow').hidden = !lockedOut;
    $('edBgFields').hidden = lockedOut;
    setPressed($('edBgType'), 'type', bg.type);
    setPressed($('edBgDir'), 'dir', bg.dir);
    $('edBgColorGroup').hidden = bg.type !== 'color';
    $('edBgGradientGroup').hidden = bg.type !== 'gradient';
    $('edBgImageGroup').hidden = bg.type !== 'image';
    $('edBgColor').value = bg.color; $('edBgGradA').value = bg.a; $('edBgGradB').value = bg.b;
    document.querySelectorAll('.ed-swatch').forEach((swatch) => swatch.setAttribute('aria-pressed', String(bg.type === 'color' && swatch.dataset.color === bg.color)));
    $('edBgFileName').textContent = bg.name || 'A imagem preenche o quadro inteiro. O que sobrar dos lados é cortado.';
  }
  function setBg(change) {
    if (busy || !cur()) return;
    bgt.pending = { ...(bgt.pending || cur().bg), ...change };
    sweepBgImages();
    syncBackground(); updateUI(); requestRender();
  }
  $('edBgType').addEventListener('click', (event) => { const type = event.target.closest('[data-type]')?.dataset.type; if (type) setBg({ type }); });
  $('edBgDir').addEventListener('click', (event) => { const dir = event.target.closest('[data-dir]')?.dataset.dir; if (dir) setBg({ dir }); });
  $('edBgColor').addEventListener('input', () => setBg({ color: $('edBgColor').value }));
  $('edBgGradA').addEventListener('input', () => setBg({ a: $('edBgGradA').value }));
  $('edBgGradB').addEventListener('input', () => setBg({ b: $('edBgGradB').value }));
  document.querySelectorAll('.ed-swatch').forEach((swatch) => swatch.addEventListener('click', () => setBg({ type: 'color', color: swatch.dataset.color })));
  $('edBgPick').addEventListener('click', () => { if (!busy) $('edBgFile').click(); });
  $('edBgGo').addEventListener('click', () => selectTool('remove'));
  $('edBgFile').addEventListener('change', async () => {
    const picked = $('edBgFile').files[0]; $('edBgFile').value = '';
    if (!picked || busy || !cur()) return;
    try {
      const bitmap = await createImageBitmap(picked, { imageOrientation: 'from-image' });
      // Guardada reduzida: como fundo ela não precisa da resolução inteira.
      const factor = Math.min(1, BG_IMAGE_MAX / Math.max(bitmap.width, bitmap.height));
      const image = scaled(bitmap, bitmap.width * factor, bitmap.height * factor);
      bitmap.close();
      if (aborted || active !== 'background') { freeCanvas(image); return; }
      bgImages.add(image);
      setStatus();
      setBg({ type: 'image', image, name: picked.name });
    } catch { setStatus('Não foi possível abrir a imagem de fundo. Use PNG, JPG ou WebP.', true); }
  });
  const bgPending = () => !!bgt.pending && !!cur() && !sameBg(bgt.pending, cur().bg);
  tools.background = {
    enter() { bgt.pending = cur().bg; syncBackground(); },
    leave() { bgt.pending = null; sweepBgImages(); },
    sync() { bgt.pending = cur()?.bg || null; syncBackground(); },
    flush() { if (bgPending()) commit(cur().layer, bgt.pending); },
    pending: bgPending,
  };

  /* ---------- Exportar ---------- */

  const exp = { format: 'jpg', quality: 90, touched: false, cache: null, timer: 0 };
  const outBytes = $('edOutBytes');
  function setFormat(format) { exp.format = format; exp.cache = null; syncExport(); scheduleEstimate(); }
  function syncExport() {
    const entry = cur();
    setPressed($('edFormat'), 'format', exp.format);
    $('edQualityGroup').hidden = exp.format === 'png';
    $('edQualityVal').textContent = `${exp.quality}%`;
    if (!entry) return;
    $('edOutDims').textContent = `${entry.layer.w} × ${entry.layer.h} px`;
    const see = !bgPaints(entry.bg) && layerHasAlpha(entry.layer); // há transparência à vista
    $('edFormatHint').textContent = exp.format === 'jpg'
      ? (see ? 'JPG não guarda transparência: as áreas transparentes ficam brancas. Para manter, use PNG ou WebP.' : 'JPG gera arquivos leves, bons para fotos.')
      : exp.format === 'png' ? 'PNG não perde qualidade e mantém a transparência. O arquivo costuma ser maior.'
      : 'WebP gera arquivos menores e mantém a transparência.';
  }
  // Fundo + camada num canvas só. Sem fundo (e fora do JPG) a própria camada serve, sem cópia.
  function composite(entry, format) {
    const layer = entry.layer;
    if (!bgPaints(entry.bg) && format !== 'jpg') return { canvas: layer.canvas, temp: false };
    const canvas = makeCanvas(layer.w, layer.h), x = canvas.getContext('2d');
    if (format === 'jpg') { x.fillStyle = '#fff'; x.fillRect(0, 0, layer.w, layer.h); } // JPEG não tem transparência
    paintBackground(x, entry.bg, layer.w, layer.h);
    x.drawImage(layer.canvas, 0, 0);
    return { canvas, temp: true };
  }
  /* Codifica o estado atual. O resultado fica guardado: o tamanho mostrado no painel é o do
   * arquivo de verdade, e o Baixar reaproveita o que já foi calculado. */
  async function encode() {
    const entry = cur(), key = `${version}|${exp.format}|${exp.quality}`;
    if (exp.cache?.key === key) return exp.cache;
    const { canvas, temp } = composite(entry, exp.format);
    let blob, ext = exp.format;
    try {
      if (exp.format === 'png') {
        // O otimizador sem perdas copia todos os pixels: só vale em imagens até 8 megapixels.
        if (canvas.width * canvas.height <= 8e6) { try { blob = await kompres.pngFromCanvas(canvas, 1); } catch { /* cai no PNG do navegador */ } }
        blob ||= await toBlob(canvas, 'image/png');
      } else {
        const mime = exp.format === 'jpg' ? 'image/jpeg' : 'image/webp';
        blob = await toBlob(canvas, mime, exp.quality / 100);
        // Navegador sem WebP no canvas (Safari antigo) devolve PNG: avisa em vez de enganar na extensão.
        if (blob.type !== mime) { blob = await toBlob(canvas, 'image/png'); ext = 'png'; }
      }
    } finally { if (temp) freeCanvas(canvas); }
    const result = { key, blob, ext, w: entry.layer.w, h: entry.layer.h };
    if (key === `${version}|${exp.format}|${exp.quality}`) exp.cache = result;
    return result;
  }
  function scheduleEstimate() {
    clearTimeout(exp.timer);
    if (active !== 'export' || !cur()) return;
    syncExport();
    if (exp.cache) { showEstimate(exp.cache); return; }
    outBytes.textContent = 'Calculando…';
    exp.timer = setTimeout(async () => {
      const asked = version;
      try { const result = await encode(); if (asked === version && active === 'export' && !aborted) showEstimate(result); }
      catch { if (asked === version && !aborted) outBytes.textContent = 'Não foi possível calcular'; }
    }, 350);
  }
  function showEstimate(result) {
    if (result.key !== `${version}|${exp.format}|${exp.quality}`) return;
    outBytes.textContent = formatBytes(result.blob.size) + (result.ext !== exp.format ? ' (em PNG: este navegador não gera WebP)' : '');
  }
  $('edFormat').addEventListener('click', (event) => {
    const format = event.target.closest('[data-format]')?.dataset.format;
    if (!format || busy) return;
    exp.touched = true; setFormat(format);
  });
  $('edQuality').addEventListener('input', () => { exp.quality = Number($('edQuality').value) || 90; exp.cache = null; scheduleEstimate(); });
  tools.export = { enter: scheduleEstimate, sync: syncExport, leave() { clearTimeout(exp.timer); } };

  downloadBtn.addEventListener('click', async () => {
    if (busy || !cur()) return;
    await flush(); // o que está pendente (ajustes, texto, fundo) entra no arquivo
    if (busy || aborted || !cur()) return;
    setBusy(true, 'Preparando o arquivo…');
    try {
      const result = await encode();
      await kompres.downloads.saveFiles([{ name: `${baseName}-editado.${result.ext}`, blob: result.blob }]);
      setStatus(`Imagem salva em ${result.ext.toUpperCase()}: ${result.w} × ${result.h} px, ${formatBytes(result.blob.size)}.${result.ext !== exp.format ? ' Este navegador não gera WebP, então o arquivo saiu em PNG.' : ''}`);
    } catch { setStatus('Não foi possível gerar o arquivo. Tente outro formato ou uma imagem menor.', true); }
    finally { setBusy(false); }
  });

  /* ---------- trilho de ferramentas ---------- */

  // Troca de ferramenta sem checagens: quem chama garante que nada está pendente.
  function activate(name) {
    if (aborted || !cur()) return;
    tools[active]?.leave?.();
    active = name;
    for (const tab of tabs) {
      const on = tab.dataset.tool === name;
      tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1;
      $(`edPanel-${tab.dataset.tool}`).hidden = !on;
      if (on && small()) tab.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
    tools[name].enter?.();
    updateUI();
    render();
    window.updateAllRangeFills?.(); // controles que estavam ocultos não tinham largura para pintar
  }
  async function selectTool(name) {
    if (busy || !cur() || name === active || !tools[name]) return;
    await flush();
    if (busy || aborted) return;
    activate(name);
  }
  rail.addEventListener('click', (event) => { const name = event.target.closest('[data-tool]')?.dataset.tool; if (name) selectTool(name); });
  // Setas andam pelas abas, como manda o padrão de tablist.
  rail.addEventListener('keydown', (event) => {
    const dir = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    const index = tabs.indexOf(event.target.closest('[data-tool]'));
    if (!dir || index < 0) return;
    event.preventDefault();
    const next = tabs[(index + dir + tabs.length) % tabs.length];
    next.focus(); selectTool(next.dataset.tool);
  });

  /* ---------- barra de cima ---------- */

  undoBtn.addEventListener('click', () => step(-1));
  redoBtn.addEventListener('click', () => step(1));
  document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || !cur()) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    // Em campos de texto e número, Ctrl+Z continua sendo o desfazer da digitação.
    const target = event.target;
    if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !['range', 'color', 'checkbox', 'file'].includes(target.type))) return;
    if (document.querySelector('dialog[open]')) return;
    event.preventDefault();
    step(key === 'y' || event.shiftKey ? 1 : -1);
  }, { signal });

  // Ver original: vale enquanto o botão estiver pressionado (mouse, toque, Espaço ou Enter).
  function setComparing(on) {
    if (comparing === on || (on && (busy || !original))) return;
    comparing = on;
    compareBtn.classList.toggle('active', on);
    render();
  }
  compareBtn.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    try { compareBtn.setPointerCapture(event.pointerId); } catch { /* segue sem captura */ }
    setComparing(true);
  });
  ['pointerup', 'pointercancel', 'lostpointercapture', 'blur'].forEach((type) => compareBtn.addEventListener(type, () => setComparing(false)));
  compareBtn.addEventListener('keydown', (event) => { if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) { event.preventDefault(); setComparing(true); } });
  compareBtn.addEventListener('keyup', (event) => { if (event.key === ' ' || event.key === 'Enter') setComparing(false); });
  compareBtn.addEventListener('contextmenu', (event) => event.preventDefault()); // toque longo no celular

  toolbar.addEventListener('click', (event) => {
    const mode = event.target.closest('[data-zoom]')?.dataset.zoom;
    if (!mode || busy || !cur() || mode === zoom) return;
    zoom = mode;
    toolbar.querySelectorAll('[data-zoom]').forEach((button) => {
      const on = button.dataset.zoom === zoom;
      button.classList.toggle('active', on); button.setAttribute('aria-pressed', String(on));
    });
    render();
    // Em 100% a imagem costuma passar da área visível: começa pelo meio.
    viewport.scrollLeft = Math.max(0, (viewport.scrollWidth - viewport.clientWidth) / 2);
    viewport.scrollTop = Math.max(0, (viewport.scrollHeight - viewport.clientHeight) / 2);
  });
  $('edNew').addEventListener('click', () => { if (!busy) fileInput.click(); });

  function updateUI() {
    const entry = cur(), pending = !!tools[active]?.pending?.();
    undoBtn.disabled = busy || !entry || !(hist.index > 0 || pending);
    redoBtn.disabled = busy || !entry || hist.index >= hist.entries.length - 1;
    compareBtn.disabled = busy || !entry;
    downloadBtn.disabled = busy || !entry;
    fileInput.disabled = busy;
    if (!entry) return;
    $('edDims').textContent = `${entry.layer.w} × ${entry.layer.h} px`;
    $('edSteps').textContent = hist.index > 0 ? `${hist.index} ${hist.index === 1 ? 'edição' : 'edições'}` : '';
  }

  /* ---------- abrir imagem ---------- */

  // Maior tamanho de trabalho que cabe no limite do editor e que este aparelho consegue desenhar.
  function workingSize(w, h) {
    for (const cap of [MAX_PIXELS, 16e6, 8e6, 4e6]) {
      const factor = Math.min(1, Math.sqrt(cap / (w * h)));
      const tw = Math.max(1, Math.floor(w * factor)), th = Math.max(1, Math.floor(h * factor));
      if (canvasWorks(tw, th)) return { w: tw, h: th, reduced: factor < 1 };
    }
    return null;
  }
  function resetDocument() {
    tools[active]?.leave?.();
    active = null;
    hist.index = -1;
    dropEntries(hist.entries.splice(0));
    freeCanvas(original?.canvas); original = null;
    exp.cache = null; clearTimeout(exp.timer);
    comparing = false;
  }
  function hideOffer() { pendingFile = null; $('edOffer').hidden = true; }
  async function openFile(picked, reduce = false) {
    if (!picked) return;
    if (busy) { setStatus('Espere a operação atual terminar para abrir outra imagem.'); return; }
    hideOffer();
    if (!/^image\/(png|jpeg|webp)$/.test(picked.type)) { setStatus('Use uma imagem PNG, JPG ou WebP.', true); return; }
    if (picked.size > MAX_FILE) { setStatus(`Este arquivo tem ${formatBytes(picked.size)}. O editor abre imagens de até 40 MB.`, true); return; }
    if (cur() && (hist.entries.length > 1 || tools[active]?.pending?.()) && !window.confirm('Abrir outra imagem descarta as edições desta. Continuar?')) return;
    let opened = false;
    setBusy(true, 'Abrindo a imagem…'); setStatus('Abrindo a imagem…');
    try {
      // from-image: respeita a orientação EXIF das fotos de celular.
      const bitmap = await createImageBitmap(picked, { imageOrientation: 'from-image' });
      try {
        if (aborted) return;
        const w = bitmap.width, h = bitmap.height;
        if (w < MIN_SIDE || h < MIN_SIDE) throw new Error(`A imagem precisa ter pelo menos ${MIN_SIDE} × ${MIN_SIDE} px.`);
        const size = workingSize(w, h);
        if (!size) throw new Error('A imagem é grande demais para a memória deste aparelho.');
        if (size.reduced && !reduce) {
          pendingFile = picked;
          const megapixels = (w * h / 1e6).toFixed(1).replace('.', ',');
          $('edOfferText').textContent = w * h > MAX_PIXELS
            ? `Esta imagem tem ${w} × ${h} px (${megapixels} megapixels), acima do limite de 24 megapixels do editor. Dá para abrir uma cópia reduzida para ${size.w} × ${size.h} px.`
            : `Esta imagem tem ${w} × ${h} px (${megapixels} megapixels), mais do que este aparelho consegue editar. Dá para abrir uma cópia reduzida para ${size.w} × ${size.h} px.`;
          $('edOffer').hidden = false;
          setStatus();
          return;
        }
        const canvas = size.reduced ? scaled(bitmap, size.w, size.h) : makeCanvas(w, h);
        if (!size.reduced) canvas.getContext('2d').drawImage(bitmap, 0, 0);
        resetDocument();
        file = picked;
        baseName = picked.name.replace(/\.[^.]+$/, '').replace(/[\\/\x00-\x1f<>:"|?*]/g, '_').slice(0, 140) || 'imagem';
        const factor = Math.min(1, 2048 / Math.max(canvas.width, canvas.height));
        original = { canvas: scaled(canvas, canvas.width * factor, canvas.height * factor), w: canvas.width, h: canvas.height };
        exp.touched = false;
        exp.format = picked.type === 'image/png' ? 'png' : picked.type === 'image/webp' ? 'webp' : 'jpg';
        $('edName').textContent = picked.name;
        dropZone.classList.add('hidden'); stage.hidden = false; section.classList.add('has-image');
        $('edEmpty').hidden = true;
        tabs.forEach((tab) => { tab.disabled = false; });
        commit(newLayer(canvas), NO_BG);
        opened = true;
        setStatus(size.reduced ? `Imagem aberta em ${size.w} × ${size.h} px (reduzida de ${w} × ${h} px).` : '');
      } finally { bitmap.close(); }
    } catch (error) {
      if (!aborted) setStatus(error?.message?.startsWith('A imagem') ? error.message : 'Não foi possível abrir a imagem. Verifique se o arquivo não está corrompido.', true);
    } finally { if (!aborted) setBusy(false); }
    if (opened && !aborted) { activate('adjust'); layoutView(); }
  }
  fileInput.addEventListener('change', () => { const picked = fileInput.files[0]; fileInput.value = ''; openFile(picked); });
  kompres.fileDrop({ signal, document, zone: dropZone, onFiles: (files) => openFile(files[0]) });
  $('edOfferYes').addEventListener('click', () => { const picked = pendingFile; if (picked) openFile(picked, true); });
  $('edOfferNo').addEventListener('click', hideOffer);

  updateUI();

  // Saiu da página: para a IA e devolve a memória das camadas, prévias e imagens de fundo.
  signal.addEventListener('abort', () => {
    aborted = true;
    cancelAnimationFrame(frame); frame = 0;
    clearTimeout(exp.timer);
    observer.disconnect();
    worker?.terminate(); worker = null;
    const reject = aiReject; aiReject = null; reject?.(new Error('abort'));
    bgt.pending = null;
    resetDocument();
    freeCanvas(scratch); scratch = null;
    freeCanvas(view);
    file = pendingFile = null;
  });
});
