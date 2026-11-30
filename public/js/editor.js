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
  // zoom: 'fit' (cabe na área), 'actual' (100%) ou 'custom' (valor livre em zoomScale).
  let zoom = 'fit', zoomScale = 1, fitScale = 1, scale = 1, viewW = 1, viewH = 1, comparing = false, frame = 0;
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
  // `texts`: lista (imutável) dos textos deste estado; sem ela, o passo novo herda a do estado atual.
  function commit(layer, bg, texts = cur()?.texts || []) {
    if (aborted) { if (!hist.entries.some((entry) => entry.layer === layer)) freeLayer(layer); return; }
    const removed = hist.entries.splice(hist.index + 1); // um passo novo descarta o que dava para refazer
    hist.entries.push({ layer, bg, texts });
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
  function previewCap() { return zoom === 'actual' || (zoom === 'custom' && zoomScale > fitScale) ? (small() ? 2560 : 4096) : (small() ? 1600 : 2048); }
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
    const layer = entry.layer, source = layerPreview(layer);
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
    const look = active === 'adjust' && !adjustNeutral() ? adjustParams() : active === 'filters' && filterOn() ? filterParams() : null;
    const subject = look ? adjustedPreview(source, look) : active === 'retouch' && rtOn() ? retouchPreview(source) : source;
    // Os textos são uma camada viva: desenhados por cima a cada quadro, nunca gravados na camada.
    const texts = active === 'text' ? txt.boxes : entry.texts;
    if (angle) {
      // Endireitar gira imagem e textos juntos (ao aplicar, eles são fixados na imagem).
      x.save(); x.imageSmoothingQuality = 'high';
      x.translate(outW / 2, outH / 2); x.rotate(angle * Math.PI / 180);
      x.translate(-source.width / 2, -source.height / 2);
      x.drawImage(subject, 0, 0);
      drawTexts(x, texts, source.width, source.height);
      x.restore();
    } else {
      x.drawImage(subject, 0, 0);
      paintStroke(x, source.width / layer.w);
      drawTexts(x, texts, outW, outH);
    }
    layoutView();
  }
  // Tamanho da imagem na tela. Imagens pequenas são ampliadas até ~480 px para dar para trabalhar.
  function layoutView() {
    const availW = Math.max(80, viewport.clientWidth - 32), availH = Math.max(80, viewport.clientHeight - 32);
    const fit = Math.min(availW / viewW, availH / viewH, Math.max(1, 480 / Math.max(viewW, viewH)));
    fitScale = fit;
    scale = comparing || zoom === 'fit' ? fit : zoom === 'actual' ? 1 : zoomScale;
    wrap.style.width = `${viewW * scale}px`; wrap.style.height = `${viewH * scale}px`;
    syncZoomUI();
    wrap.classList.toggle('comparing', comparing);
    tools[active]?.layout?.();
  }
  // Zoom livre: de 10% a 800% (sem deixar a imagem passar de ~16000 px na tela).
  const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
  const zoomMax = () => Math.max(1, Math.min(8, 16000 / Math.max(viewW, viewH)));
  const zoomMin = () => Math.min(0.1, fitScale);
  function syncZoomUI() {
    const label = document.getElementById('edZoomVal');
    if (label) label.textContent = `${Math.round(scale * 100)}%`;
    document.querySelectorAll('.ed-zoom [data-zoom]').forEach((button) => {
      const on = button.dataset.zoom === 'fit' ? zoom === 'fit' : zoom === 'actual' || (zoom === 'custom' && Math.abs(zoomScale - 1) < 0.001);
      button.classList.toggle('active', on); button.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('.ed-zoom [data-zoom-step]').forEach((button) => {
      button.disabled = !cur() || (button.dataset.zoomStep === '1' ? scale >= zoomMax() - 0.001 : scale <= zoomMin() + 0.001);
    });
  }
  // Muda o zoom mantendo sob o cursor (ou no centro da área) o mesmo ponto da imagem.
  function zoomTo(next, clientX, clientY) {
    if (!cur() || busy) return;
    next = clamp(next, zoomMin(), zoomMax());
    if (Math.abs(next - scale) < 0.0005 && zoom !== 'fit') return;
    const area = viewport.getBoundingClientRect();
    const cx = clientX ?? area.left + area.width / 2, cy = clientY ?? area.top + area.height / 2;
    const before = wrap.getBoundingClientRect();
    const fx = (cx - before.left) / before.width, fy = (cy - before.top) / before.height;
    const capBefore = previewCap();
    zoom = 'custom'; zoomScale = next;
    layoutView();
    const after = wrap.getBoundingClientRect();
    viewport.scrollLeft += after.left + fx * after.width - cx;
    viewport.scrollTop += after.top + fy * after.height - cy;
    // Passou do tamanho em que a cópia da tela fica borrada: refaz a prévia com mais pixels.
    if (previewCap() !== capBefore) requestRender();
  }
  function zoomStep(direction, clientX, clientY) {
    const next = direction > 0
      ? ZOOM_STEPS.find((value) => value > scale + 0.001) ?? zoomMax()
      : [...ZOOM_STEPS].reverse().find((value) => value < scale - 0.001) ?? zoomMin();
    zoomTo(next, clientX, clientY);
  }
  // Ctrl + roda (e o gesto de pinça do trackpad, que chega como Ctrl + roda): zoom no ponto do cursor.
  viewport.addEventListener('wheel', (event) => {
    if (!cur() || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    zoomTo(scale * Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0025)), event.clientX, event.clientY);
  }, { passive: false, signal });
  // Pinça com dois dedos no celular.
  let pinch = null;
  const touchGap = (touches) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  viewport.addEventListener('touchstart', (event) => {
    if (event.touches.length === 2 && cur()) { pinch = { gap: touchGap(event.touches), scale }; event.preventDefault(); }
  }, { passive: false, capture: true, signal });
  viewport.addEventListener('touchmove', (event) => {
    if (!pinch || event.touches.length !== 2) return;
    event.preventDefault(); event.stopPropagation();
    const midX = (event.touches[0].clientX + event.touches[1].clientX) / 2, midY = (event.touches[0].clientY + event.touches[1].clientY) / 2;
    zoomTo(pinch.scale * touchGap(event.touches) / pinch.gap, midX, midY);
  }, { passive: false, capture: true, signal });
  ['touchend', 'touchcancel'].forEach((type) => viewport.addEventListener(type, (event) => { if (event.touches.length < 2) pinch = null; }, { capture: true, signal }));
  // Arrastar a imagem pela área: com o clique quando há zoom, segurando Espaço, ou com o botão do meio.
  let spaceDown = false, pan = null;
  const typing = (target) => !!target?.closest?.('input, textarea, select, [contenteditable]');
  document.addEventListener('keydown', (event) => {
    if (event.code !== 'Space' || typing(event.target) || !cur()) return;
    if (viewport.matches(':hover') || pan) { event.preventDefault(); spaceDown = true; viewport.classList.add('can-pan'); }
  }, { signal });
  document.addEventListener('keyup', (event) => { if (event.code === 'Space') { spaceDown = false; viewport.classList.remove('can-pan'); } }, { signal });
  // Com zoom, o clique comum do mouse também arrasta, fora das caixas de recorte, texto e retoque
  // (essas têm o seu próprio arrastar). No toque, o dedo já rola a área.
  const overflowing = () => viewport.scrollWidth > viewport.clientWidth + 1 || viewport.scrollHeight > viewport.clientHeight + 1;
  const plainDrag = (event) => event.pointerType === 'mouse' && event.button === 0 && overflowing() && !event.target.closest('.ed-crop, .ed-text, .ed-spot, button');
  viewport.addEventListener('pointerdown', (event) => {
    if (!cur()) return;
    const forced = event.button === 1 || (event.button === 0 && spaceDown);
    if (!forced && !plainDrag(event)) return;
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop, moved: forced };
    if (!forced) return;
    event.preventDefault(); event.stopPropagation();
    viewport.setPointerCapture(event.pointerId); viewport.classList.add('panning');
  }, { capture: true, signal });
  viewport.addEventListener('pointermove', (event) => {
    if (!pan) viewport.classList.toggle('can-drag', !!cur() && overflowing());
    if (!pan || event.pointerId !== pan.id) return;
    if (!pan.moved) {
      if (Math.hypot(event.clientX - pan.x, event.clientY - pan.y) < 4) return;
      pan.moved = true;
      try { viewport.setPointerCapture(event.pointerId); } catch { /* segue sem captura */ }
      viewport.classList.add('panning');
    }
    viewport.scrollLeft = pan.left - (event.clientX - pan.x); viewport.scrollTop = pan.top - (event.clientY - pan.y);
  }, { signal });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((type) => viewport.addEventListener(type, () => { pan = null; viewport.classList.remove('panning'); }, { signal }));
  // Ctrl + (mais), Ctrl - (menos) e Ctrl 0 (ajustar), quando o foco não está num campo.
  document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || typing(event.target) || !cur() || !viewport.matches(':hover')) return;
    if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomStep(1); }
    else if (event.key === '-') { event.preventDefault(); zoomStep(-1); }
    else if (event.key === '0') { event.preventDefault(); zoom = 'fit'; render(); }
  }, { signal });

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
    commit(newLayer(out), entry.bg, cropTexts(entry.texts, entry.layer.w, entry.layer.h, r));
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
    $('edStraightenWarn').hidden = !cur()?.texts.length;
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
    x.translate(-source.width / 2, -source.height / 2);
    x.drawImage(source, 0, 0);
    // Num ângulo livre os textos não têm como acompanhar o corte dos cantos: ficam fixados na imagem.
    drawTexts(x, entry.texts, source.width, source.height);
    rot.angle = 0;
    commit(newLayer(out), entry.bg, []);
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
    commit(newLayer(out), entry.bg, turnTexts(entry.texts, kind));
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
  // Um "visual" (ajustes ou filtro pronto) são sempre estes números; neutro não muda nada.
  const NEUTRAL = { b: 1, c: 1, s: 1, t: 0, sharp: 0, sepia: 0 };
  function adjustParams() {
    return { ...NEUTRAL, b: 1 + adj.brightness / 200, c: 1 + adj.contrast / 200, s: 1 + adj.saturation / 100, t: adj.temperature / 100, sharp: adj.sharpness / 100 * 0.7 };
  }
  const cssFilter = (p) => `brightness(${p.b}) contrast(${p.c}) saturate(${p.s}) sepia(${p.sepia})`;
  const bcsNeutral = (p) => p.b === 1 && p.c === 1 && p.s === 1 && p.sepia === 0;
  /* Cor pixel a pixel. `bcs`: também brilho, contraste e saturação (quando não há ctx.filter).
   * Temperatura: mais vermelho e menos azul (quente) ou o contrário (frio). */
  function colorPass(data, p, bcs) {
    bcs = bcs && !bcsNeutral(p);
    if (!bcs && p.t === 0) return;
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) lut[v] = bcs ? (Math.min(255, v * p.b) - 127.5) * p.c + 127.5 : v;
    const sat = bcs && p.s !== 1, s = p.s, redGain = 1 + 0.14 * p.t, blueGain = 1 - 0.14 * p.t;
    const sepia = bcs && p.sepia > 0, keep = 1 - p.sepia;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      let r = lut[data[i]], g = lut[data[i + 1]], b = lut[data[i + 2]];
      if (sat) {
        const luma = 0.213 * r + 0.715 * g + 0.072 * b;
        r = clamp(luma + (r - luma) * s, 0, 255); g = clamp(luma + (g - luma) * s, 0, 255); b = clamp(luma + (b - luma) * s, 0, 255);
      }
      if (sepia) {
        // Matriz do sepia() do CSS, misturada com a cor original conforme a intensidade.
        const nr = (0.393 + 0.607 * keep) * r + (0.769 - 0.769 * keep) * g + (0.189 - 0.189 * keep) * b;
        const ng = (0.349 - 0.349 * keep) * r + (0.686 + 0.314 * keep) * g + (0.168 - 0.168 * keep) * b;
        const nb = (0.272 - 0.272 * keep) * r + (0.534 - 0.534 * keep) * g + (0.131 + 0.869 * keep) * b;
        r = Math.min(255, nr); g = Math.min(255, ng); b = Math.min(255, nb);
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
    return lookInto(scratch, source, p);
  }
  // Desenha `source` com o visual `p` em `target` (prévia dos ajustes e miniaturas dos filtros).
  function lookInto(target, source, p) {
    const w = source.width, h = source.height;
    if (target.width !== w || target.height !== h) { target.width = w; target.height = h; }
    const x = target.getContext('2d', { willReadFrequently: true });
    x.clearRect(0, 0, w, h);
    paintFiltered(x, source, p);
    if (needsPixels(p)) {
      const image = x.getImageData(0, 0, w, h);
      colorPass(image.data, p, !FILTER_OK);
      x.putImageData(p.sharp > 0 ? new ImageData(sharpenRows(image.data, w, h, p.sharp, 0, h), w, h) : image, 0, 0);
    }
    return target;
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
  // Aplica um visual na resolução cheia como um passo do histórico. `clear` zera os controles de quem pediu.
  async function commitLook(p, message, clear) {
    const entry = cur();
    setBusy(true, message);
    try {
      const canvas = await adjustFull(entry.layer.canvas, p);
      clear();
      commit(newLayer(canvas), entry.bg);
    } catch {
      clear(); requestRender();
      setStatus('Não foi possível aplicar. Tente com uma imagem menor.', true);
    } finally { setBusy(false); }
  }
  async function commitAdjust() {
    if (adjustNeutral() || busy || !cur()) return;
    await commitLook(adjustParams(), 'Aplicando os ajustes…', () => { for (const key of Object.keys(adj)) adj[key] = 0; });
  }
  tools.adjust = { enter: showAdjust, leave: resetAdjust, sync: resetAdjust, flush: commitAdjust, pending: () => !adjustNeutral() };

  /* ---------- Filtros prontos (mesmo mecanismo dos ajustes) ---------- */

  const filterButtons = [...document.querySelectorAll('[data-filter]')], filterAmount = $('edFilterAmount');
  // Cada filtro diz o que muda em relação ao neutro, na intensidade k (0 a 1).
  const FILTERS = {
    none: () => ({}),
    bw: (k) => ({ s: 1 - k }),
    sepia: (k) => ({ sepia: k }),
    vivid: (k) => ({ s: 1 + 0.5 * k, c: 1 + 0.15 * k }),
    cold: (k) => ({ t: -0.8 * k, s: 1 + 0.05 * k }),
    warm: (k) => ({ t: 0.8 * k }),
    faded: (k) => ({ c: 1 - 0.22 * k, s: 1 - 0.35 * k, b: 1 + 0.08 * k }),
    contrast: (k) => ({ c: 1 + 0.45 * k }),
  };
  const fx = { preset: 'none', amount: 100 };
  const filterOn = () => fx.preset !== 'none' && fx.amount > 0;
  const filterParams = (preset = fx.preset, k = fx.amount / 100) => ({ ...NEUTRAL, ...FILTERS[preset](k) });
  function showFilters() {
    for (const button of filterButtons) {
      const on = button.dataset.filter === fx.preset;
      button.classList.toggle('active', on); button.setAttribute('aria-pressed', String(on));
    }
    filterAmount.value = String(fx.amount); $('edFilterAmountVal').textContent = `${fx.amount}%`;
    $('edFilterAmountGroup').hidden = fx.preset === 'none';
    $('edFilterApply').disabled = $('edFilterCancel').disabled = fx.preset === 'none';
    window.updateAllRangeFills?.();
  }
  // Miniaturas: um quadradinho da imagem atual com cada filtro no máximo.
  function buildFilterThumbs() {
    const layer = cur()?.layer;
    if (!layer) return;
    const source = layerPreview(layer), side = Math.min(source.width, source.height), base = makeCanvas(72, 72), x = base.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(source, (source.width - side) / 2, (source.height - side) / 2, side, side, 0, 0, 72, 72);
    for (const button of filterButtons) lookInto(button.querySelector('canvas'), base, filterParams(button.dataset.filter, 1));
    freeCanvas(base);
  }
  function resetFilter() { fx.preset = 'none'; showFilters(); requestRender(); }
  $('edFilters').addEventListener('click', (event) => {
    const preset = event.target.closest('[data-filter]')?.dataset.filter;
    if (!preset || busy) return;
    fx.preset = preset;
    showFilters(); updateUI(); requestRender();
  });
  filterAmount.addEventListener('input', () => { fx.amount = Number(filterAmount.value) || 0; showFilters(); updateUI(); requestRender(); });
  async function commitFilter() {
    if (!filterOn() || busy || !cur()) { fx.preset = 'none'; showFilters(); return; }
    await commitLook(filterParams(), 'Aplicando o filtro…', () => { fx.preset = 'none'; });
  }
  $('edFilterApply').addEventListener('click', () => { if (!busy) commitFilter(); });
  $('edFilterCancel').addEventListener('click', () => { if (!busy) { resetFilter(); updateUI(); } });
  tools.filters = {
    enter() { showFilters(); buildFilterThumbs(); },
    leave: resetFilter,
    sync() { resetFilter(); buildFilterThumbs(); },
    flush: commitFilter,
    pending: filterOn,
  };

  /* ---------- Retoque: suavizar pele, clarear dentes e remover mancha ----------
   * Pele e dentes dependem dos pontos do rosto (Face Landmarker do MediaPipe, carregado só ao
   * abrir a ferramenta; a foto não sai do aparelho). A detecção roda uma vez por camada, numa
   * cópia reduzida, e os pontos ficam em frações da imagem: servem à prévia e à resolução cheia.
   * O pincel de mancha não depende de rosto. */

  const rtStatusLine = $('edRtStatus'), rtAmount = $('edRtAmount'), rtBrush = $('edRtBrush');
  const spotLayer = $('edSpot'), brushDot = $('edBrushDot');
  const VISION = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
  // Anel interno dos lábios: o que aparece dentro dele é a boca aberta (dentes, língua, gengiva).
  const INNER_LIPS = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];
  const rt = { mode: 'skin', amount: 0, brush: 24, state: 'idle', token: 0, cache: null, cacheKey: null, cacheKind: '', stroke: null };
  let vision = null, landmarker = null, landmarkerLoading = null, rtScratch = null;

  function loadLandmarker() {
    if (!landmarkerLoading) {
      landmarkerLoading = (async () => {
        const lib = await import(`${VISION}/vision_bundle.mjs`);
        const files = await lib.FilesetResolver.forVisionTasks(`${VISION}/wasm`);
        const created = await lib.FaceLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath: '/models/face_landmarker.task' }, runningMode: 'IMAGE', numFaces: 5,
        });
        if (aborted) { created.close(); throw new Error('abort'); }
        vision = lib; landmarker = created;
        return created;
      })();
      // Falhou (sem conexão, por exemplo): a próxima abertura tenta de novo.
      landmarkerLoading.catch(() => { landmarkerLoading = null; });
    }
    return landmarkerLoading;
  }
  // Contorno convexo de um grupo de pontos: basta para oval do rosto, olhos, sobrancelhas e lábios.
  function hull(points) {
    const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (sorted.length < 3) return sorted;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = (list) => {
      const out = [];
      for (const p of list) { while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop(); out.push(p); }
      out.pop();
      return out;
    };
    return [...half(sorted), ...half(sorted.reverse())];
  }
  function polyArea(poly) {
    let sum = 0;
    for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; sum += a[0] * b[1] - b[0] * a[1]; }
    return Math.abs(sum) / 2;
  }
  function buildFace(points) {
    const F = vision.FaceLandmarker;
    const group = (connections) => hull([...new Set(connections.flatMap((c) => [c.start, c.end]))].map((i) => [points[i].x, points[i].y]));
    const oval = group(F.FACE_LANDMARKS_FACE_OVAL), mouth = INNER_LIPS.map((i) => [points[i].x, points[i].y]);
    const xs = oval.map((p) => p[0]), ys = oval.map((p) => p[1]);
    const faceArea = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys)) || 1;
    return {
      oval, mouth,
      holes: [F.FACE_LANDMARKS_LEFT_EYE, F.FACE_LANDMARKS_RIGHT_EYE, F.FACE_LANDMARKS_LEFT_EYEBROW, F.FACE_LANDMARKS_RIGHT_EYEBROW, F.FACE_LANDMARKS_LIPS].map(group),
      // Boca fechada: o anel interno dos lábios quase não tem área.
      open: polyArea(mouth) / faceArea > 0.004,
    };
  }
  async function detectFaces() {
    const layer = cur()?.layer;
    if (!layer) return;
    if (layer.faces) { rt.state = layer.faces.length ? 'ready' : 'none'; syncRetouch(); return; }
    const token = ++rt.token;
    rt.state = 'loading'; syncRetouch();
    try {
      const detector = await loadLandmarker();
      if (aborted || token !== rt.token || !layer.canvas) return;
      // Cópia reduzida sobre branco: é o bastante para achar os pontos e bem mais rápido.
      const factor = Math.min(1, 1024 / Math.max(layer.w, layer.h));
      const small = makeCanvas(layer.w * factor, layer.h * factor), x = small.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, small.width, small.height);
      x.imageSmoothingQuality = 'high'; x.drawImage(layer.canvas, 0, 0, small.width, small.height);
      let result;
      try { result = detector.detect(small); } finally { freeCanvas(small); }
      layer.faces = (result.faceLandmarks || []).map(buildFace);
      if (cur()?.layer !== layer) return;
      rt.state = layer.faces.length ? 'ready' : 'none';
    } catch (error) {
      console.error(error);
      if (aborted || token !== rt.token) return;
      rt.state = 'error';
    }
    syncRetouch(); requestRender();
  }

  /* Máscaras e mistura (valem para a prévia e para a resolução cheia) */
  function tracePoly(x, poly, W, H) {
    x.beginPath();
    poly.forEach(([px, py], index) => { if (index) x.lineTo(px * W, py * H); else x.moveTo(px * W, py * H); });
    x.closePath();
  }
  function polyBox(poly, W, H, pad) {
    const xs = poly.map((p) => p[0] * W), ys = poly.map((p) => p[1] * H);
    const x0 = clamp(Math.floor(Math.min(...xs) - pad), 0, W), y0 = clamp(Math.floor(Math.min(...ys) - pad), 0, H);
    const x1 = clamp(Math.ceil(Math.max(...xs) + pad), 0, W), y1 = clamp(Math.ceil(Math.max(...ys) + pad), 0, H);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  // Desfoque de um canvas: ctx.filter quando existe; senão, reduzir e ampliar de volta.
  function blurred(source, radius) {
    const out = makeCanvas(source.width, source.height), x = out.getContext('2d', { willReadFrequently: true });
    radius = Math.max(0.5, radius);
    if (FILTER_OK) { x.filter = `blur(${radius}px)`; x.drawImage(source, 0, 0); x.filter = 'none'; return out; }
    const tiny = makeCanvas(source.width / (radius * 1.5), source.height / (radius * 1.5)), tx = tiny.getContext('2d');
    tx.imageSmoothingQuality = 'high'; tx.drawImage(source, 0, 0, tiny.width, tiny.height);
    x.imageSmoothingQuality = 'high'; x.drawImage(tiny, 0, 0, out.width, out.height);
    freeCanvas(tiny);
    return out;
  }
  function alphaOf(canvas) {
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
    freeCanvas(canvas);
    return data;
  }
  /* Prepara um rosto numa imagem W × H: recorte original, máscara esfumada (canal alfa) e, para a
   * pele, a versão desfocada. Pele: oval do rosto menos olhos, sobrancelhas e lábios (com folga).
   * Dentes: só o interior da boca. */
  function facePrep(source, face, kind, W, H) {
    const faceW = polyBox(face.oval, W, H, 0).w;
    const box = kind === 'skin' ? polyBox(face.oval, W, H, faceW * 0.06) : polyBox(face.mouth, W, H, faceW * 0.04);
    if (box.w < 4 || box.h < 4) return null;
    const orig = source.getContext('2d').getImageData(box.x, box.y, box.w, box.h);
    const maskCanvas = makeCanvas(box.w, box.h), mx = maskCanvas.getContext('2d');
    mx.translate(-box.x, -box.y); mx.fillStyle = mx.strokeStyle = '#fff';
    if (kind === 'skin') {
      tracePoly(mx, face.oval, W, H); mx.fill();
      mx.globalCompositeOperation = 'destination-out'; mx.lineJoin = 'round'; mx.lineWidth = faceW * 0.05;
      for (const hole of face.holes) { tracePoly(mx, hole, W, H); mx.fill(); mx.stroke(); }
    } else { tracePoly(mx, face.mouth, W, H); mx.fill(); }
    const mask = alphaOf(blurred(maskCanvas, kind === 'skin' ? faceW * 0.035 : Math.max(1, faceW * 0.008)));
    freeCanvas(maskCanvas);
    let blur = null;
    if (kind === 'skin') {
      const region = makeCanvas(box.w, box.h);
      region.getContext('2d').drawImage(source, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
      blur = alphaOf(blurred(region, Math.max(1.5, faceW * 0.018)));
      freeCanvas(region);
    }
    return { box, orig, mask, blur };
  }
  const ramp = (from, to, value) => value <= from ? 0 : value >= to ? 1 : (value - from) / (to - from);
  /* Pele: tira as variações suaves (manchas, poros marcados) e deixa as bordas fortes como estão.
   * Onde a diferença para o desfoque é pequena, sobra só 25% dela (a textura que evita o ar de
   * plástico); onde é grande (cílios, narinas, fios de cabelo), nada muda.
   * Dentes: só pixels claros e amarelados (não avermelhados): menos saturação e um pouco mais de luz. */
  function blendFace(prep, kind, amount) {
    const o = prep.orig.data, m = prep.mask, b = prep.blur, out = new Uint8ClampedArray(o);
    for (let i = 0; i < o.length; i += 4) {
      const a = m[i + 3] / 255 * amount;
      if (!a) continue;
      const r = o[i], g = o[i + 1], bl = o[i + 2];
      if (kind === 'skin') {
        const dr = r - b[i], dg = g - b[i + 1], db = bl - b[i + 2];
        const keep = 0.25 + 0.75 * ramp(6, 30, Math.abs(0.3 * dr + 0.59 * dg + 0.11 * db));
        const take = (1 - keep) * a;
        out[i] = r - dr * take; out[i + 1] = g - dg * take; out[i + 2] = bl - db * take;
      } else {
        const luma = 0.3 * r + 0.59 * g + 0.11 * bl;
        const tooth = ramp(90, 150, luma) * ramp(0.66, 0.8, g / (r || 1)) * a;
        if (!tooth) continue;
        const sat = 1 - 0.65 * tooth, gain = 1 + 0.16 * tooth;
        out[i] = (luma + (r - luma) * sat) * gain; out[i + 1] = (luma + (g - luma) * sat) * gain; out[i + 2] = (luma + (bl - luma) * sat) * gain;
      }
    }
    return out;
  }
  const rtFaces = () => cur()?.layer.faces || [];
  const rtUsable = (kind = rt.mode) => rt.state === 'ready' && (kind === 'skin' || (kind === 'teeth' && rtFaces().some((face) => face.open)));
  const rtOn = () => rt.mode !== 'spot' && rt.amount > 0 && rtUsable();
  // Prévia ao vivo: o preparo de cada rosto fica guardado; mexer na intensidade só refaz a mistura.
  function retouchPreview(source) {
    rtScratch ||= document.createElement('canvas');
    if (rtScratch.width !== source.width || rtScratch.height !== source.height) { rtScratch.width = source.width; rtScratch.height = source.height; }
    const x = rtScratch.getContext('2d', { willReadFrequently: true });
    x.clearRect(0, 0, source.width, source.height);
    x.drawImage(source, 0, 0);
    if (rt.cacheKey !== source || rt.cacheKind !== rt.mode) {
      rt.cache = rtFaces().map((face) => rt.mode === 'teeth' && !face.open ? null : facePrep(source, face, rt.mode, source.width, source.height));
      rt.cacheKey = source; rt.cacheKind = rt.mode;
    }
    for (const prep of rt.cache) if (prep) x.putImageData(new ImageData(blendFace(prep, rt.mode, rt.amount / 100), prep.box.w, prep.box.h), prep.box.x, prep.box.y);
    return rtScratch;
  }
  function dropRetouchCache() { rt.cache = null; rt.cacheKey = null; }
  async function commitRetouch() {
    if (!rtOn() || busy || !cur()) { rt.amount = 0; return; }
    const entry = cur(), layer = entry.layer, kind = rt.mode, amount = rt.amount / 100;
    let out = null;
    setBusy(true, 'Aplicando…');
    try {
      out = copyCanvas(layer.canvas);
      const x = out.getContext('2d');
      for (const face of layer.faces) {
        if (kind === 'teeth' && !face.open) continue;
        await pause(); // um rosto por vez, cedendo a vez para a página não travar
        const prep = facePrep(out, face, kind, layer.w, layer.h);
        if (!prep) continue;
        await pause();
        if (aborted) return;
        x.putImageData(new ImageData(blendFace(prep, kind, amount), prep.box.w, prep.box.h), prep.box.x, prep.box.y);
      }
      rt.amount = 0;
      const next = newLayer(out); out = null;
      next.faces = layer.faces; // mesma geometria: não precisa procurar os rostos de novo
      commit(next, entry.bg);
    } catch {
      rt.amount = 0; requestRender();
      setStatus('Não foi possível aplicar o retoque. Tente com uma imagem menor.', true);
    } finally { freeCanvas(out); if (!aborted) setBusy(false); }
  }

  /* Remover mancha: cura por clonagem. Procura ao redor o trecho cuja vizinhança mais se parece
   * com a da mancha, copia para cima dela com a cor acertada e a borda esfumada. */
  function heal(layer, points, radius) {
    const W = layer.w, H = layer.h, band = Math.max(3, Math.round(radius * 0.5));
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    const x0 = clamp(Math.floor(Math.min(...xs) - radius - band), 0, W), y0 = clamp(Math.floor(Math.min(...ys) - radius - band), 0, H);
    const x1 = clamp(Math.ceil(Math.max(...xs) + radius + band), 0, W), y1 = clamp(Math.ceil(Math.max(...ys) + radius + band), 0, H);
    const bw = x1 - x0, bh = y1 - y0;
    if (bw < 2 || bh < 2) return null;
    // Candidatos: a mesma caixa deslocada para os lados, sem encostar na área pintada.
    const sx = bw + 2, sy = bh + 2;
    const shifts = [[sx, 0], [-sx, 0], [0, sy], [0, -sy], [sx, sy], [-sx, sy], [sx, -sy], [-sx, -sy], [2 * sx, 0], [-2 * sx, 0], [0, 2 * sy], [0, -2 * sy]]
      .filter(([dx, dy]) => x0 + dx >= 0 && x1 + dx <= W && y0 + dy >= 0 && y1 + dy <= H);
    if (!shifts.length) return null;
    const rx0 = Math.min(x0, ...shifts.map((s) => x0 + s[0])), ry0 = Math.min(y0, ...shifts.map((s) => y0 + s[1]));
    const rx1 = Math.max(x1, ...shifts.map((s) => x1 + s[0])), ry1 = Math.max(y1, ...shifts.map((s) => y1 + s[1]));
    const rw = rx1 - rx0, region = layer.canvas.getContext('2d').getImageData(rx0, ry0, rw, ry1 - ry0).data;
    const at = (x, y) => ((y - ry0) * rw + (x - rx0)) * 4;

    const maskCanvas = makeCanvas(bw, bh), mx = maskCanvas.getContext('2d', { willReadFrequently: true });
    mx.translate(-x0, -y0); mx.strokeStyle = mx.fillStyle = '#fff'; mx.lineCap = mx.lineJoin = 'round'; mx.lineWidth = radius * 2;
    mx.beginPath(); mx.arc(points[0][0], points[0][1], radius, 0, Math.PI * 2); mx.fill();
    mx.beginPath(); points.forEach(([px, py], index) => { if (index) mx.lineTo(px, py); else mx.moveTo(px, py); }); mx.stroke();
    const hard = mx.getImageData(0, 0, bw, bh).data;
    const soft = alphaOf(blurred(maskCanvas, Math.max(1, radius * 0.3)));
    freeCanvas(maskCanvas);

    // Vizinhança da mancha: os pixels da caixa que ficaram fora da pincelada (amostrados).
    const stride = Math.max(1, Math.floor(Math.sqrt(bw * bh / 4000))), samples = [];
    for (let y = 0; y < bh; y += stride) for (let x = 0; x < bw; x += stride) if (hard[(y * bw + x) * 4 + 3] === 0) samples.push([x0 + x, y0 + y]);
    let best = shifts[0], bestScore = Infinity, offset = [0, 0, 0];
    for (const shift of shifts) {
      let score = 0; const sum = [0, 0, 0];
      for (const [x, y] of samples) {
        const d = at(x, y), s = at(x + shift[0], y + shift[1]);
        for (let c = 0; c < 3; c++) { const diff = region[d + c] - region[s + c]; score += diff * diff; sum[c] += diff; }
      }
      if (score < bestScore) { bestScore = score; best = shift; offset = samples.length ? sum.map((v) => clamp(v / samples.length, -40, 40)) : [0, 0, 0]; }
    }
    const patch = new Uint8ClampedArray(bw * bh * 4);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const p = (y * bw + x) * 4, d = at(x0 + x, y0 + y), a = soft[p + 3] / 255;
        if (!a || region[d + 3] === 0) { patch[p] = region[d]; patch[p + 1] = region[d + 1]; patch[p + 2] = region[d + 2]; patch[p + 3] = region[d + 3]; continue; }
        const s = at(x0 + x + best[0], y0 + y + best[1]);
        for (let c = 0; c < 3; c++) patch[p + c] = region[d + c] + (region[s + c] + offset[c] - region[d + c]) * a;
        patch[p + 3] = region[d + 3];
      }
    }
    const out = copyCanvas(layer.canvas);
    out.getContext('2d').putImageData(new ImageData(patch, bw, bh), x0, y0);
    return out;
  }
  const spotPoint = (event) => {
    const area = wrap.getBoundingClientRect(), layer = dims();
    return [clamp((event.clientX - area.left) / scale, 0, layer.w), clamp((event.clientY - area.top) / scale, 0, layer.h)];
  };
  function moveBrush(event) {
    const area = wrap.getBoundingClientRect(), size = rt.brush * 2 * scale;
    brushDot.hidden = false;
    brushDot.style.width = brushDot.style.height = `${size}px`;
    brushDot.style.transform = `translate(${event.clientX - area.left - size / 2}px, ${event.clientY - area.top - size / 2}px)`;
  }
  spotLayer.addEventListener('pointerdown', (event) => {
    if (busy || rt.stroke || !cur() || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    try { spotLayer.setPointerCapture(event.pointerId); } catch { /* segue sem captura */ }
    rt.stroke = { id: event.pointerId, points: [spotPoint(event)] };
    moveBrush(event); requestRender();
  });
  spotLayer.addEventListener('pointermove', (event) => {
    moveBrush(event);
    const stroke = rt.stroke;
    if (!stroke || event.pointerId !== stroke.id) return;
    const point = spotPoint(event), last = stroke.points[stroke.points.length - 1];
    if (Math.hypot(point[0] - last[0], point[1] - last[1]) < rt.brush / 4) return;
    stroke.points.push(point); requestRender();
  });
  spotLayer.addEventListener('pointerup', (event) => {
    const stroke = rt.stroke;
    if (!stroke || event.pointerId !== stroke.id) return;
    rt.stroke = null;
    if (event.pointerType !== 'mouse') brushDot.hidden = true;
    const entry = cur();
    let out = null;
    try { out = heal(entry.layer, stroke.points, rt.brush); } catch { out = null; }
    if (!out) { requestRender(); setStatus('Não deu para corrigir essa área: ela é grande demais para o que há em volta. Tente um pincel menor ou pinceladas curtas.', true); return; }
    setStatus();
    const next = newLayer(out);
    next.faces = entry.layer.faces;
    commit(next, entry.bg); // cada pincelada é um passo de desfazer
  });
  const dropStroke = () => { if (rt.stroke) { rt.stroke = null; requestRender(); } };
  spotLayer.addEventListener('pointercancel', dropStroke);
  spotLayer.addEventListener('lostpointercapture', dropStroke);
  spotLayer.addEventListener('pointerleave', () => { if (!rt.stroke) brushDot.hidden = true; });
  // Pincelada em andamento, por cima da prévia (k: px da prévia por px da imagem).
  function paintStroke(x, k) {
    const stroke = rt.stroke;
    if (!stroke || active !== 'retouch') return;
    x.save();
    x.strokeStyle = x.fillStyle = 'rgba(184, 245, 90, .5)'; x.lineCap = x.lineJoin = 'round'; x.lineWidth = rt.brush * 2 * k;
    x.beginPath();
    if (stroke.points.length === 1) { x.arc(stroke.points[0][0] * k, stroke.points[0][1] * k, rt.brush * k, 0, Math.PI * 2); x.fill(); }
    else { stroke.points.forEach(([px, py], index) => { if (index) x.lineTo(px * k, py * k); else x.moveTo(px * k, py * k); }); x.stroke(); }
    x.restore();
  }

  function syncRetouch() {
    const layer = cur()?.layer;
    if (!layer || active !== 'retouch') return;
    // Sem rosto (ou sem a detecção), só o pincel de mancha faz sentido.
    if (rt.mode !== 'spot' && (rt.state === 'none' || rt.state === 'error')) { rt.mode = 'spot'; rt.amount = 0; }
    const faces = layer.faces?.length || 0, spot = rt.mode === 'spot', usable = rtUsable();
    $('edRtMode').querySelectorAll('[data-mode]').forEach((button) => {
      const on = button.dataset.mode === rt.mode;
      button.classList.toggle('active', on); button.setAttribute('aria-pressed', String(on));
      button.disabled = button.dataset.mode !== 'spot' && (rt.state === 'none' || rt.state === 'error');
    });
    const message = rt.state === 'loading' ? 'Procurando rostos…'
      : rt.state === 'error' ? 'Não foi possível carregar a detecção de rosto. Verifique a conexão e abra o Retoque de novo. O pincel de mancha funciona sem ela.'
      : rt.state === 'none' ? 'Nenhum rosto encontrado nesta foto. O pincel de mancha continua disponível.'
      : rt.state === 'ready' && rt.mode === 'teeth' && !usable ? 'Não achamos dentes à mostra nesta foto.'
      : rt.state === 'ready' ? `${faces} ${faces === 1 ? 'rosto encontrado' : 'rostos encontrados'}.` : '';
    rtStatusLine.textContent = message; rtStatusLine.hidden = !message;
    rtStatusLine.classList.toggle('error', rt.state === 'error');
    $('edRtFace').hidden = spot; $('edRtSpot').hidden = !spot;
    $('edRtAmountLabel').textContent = rt.mode === 'teeth' ? 'Clarear dentes' : 'Suavizar pele';
    $('edRtHint').textContent = rt.mode === 'teeth'
      ? 'Atua só nos dentes à mostra: tira o amarelado e clareia um pouco. Gengiva, língua e lábios não mudam.'
      : 'Só a pele do rosto é suavizada. Olhos, sobrancelhas, boca, cabelo e fundo continuam nítidos.';
    rtAmount.disabled = !usable; rtAmount.value = String(rt.amount); $('edRtAmountVal').textContent = `${rt.amount}%`;
    $('edRtApply').disabled = $('edRtCancel').disabled = !rtOn();
    rtBrush.max = String(Math.max(16, Math.round(Math.min(layer.w, layer.h) * 0.1)));
    rt.brush = clamp(rt.brush, 4, Number(rtBrush.max));
    rtBrush.value = String(rt.brush); $('edRtBrushVal').textContent = `${rt.brush} px`;
    spotLayer.hidden = !spot;
    if (!spot) brushDot.hidden = true;
    window.updateAllRangeFills?.();
  }
  $('edRtMode').addEventListener('click', async (event) => {
    const mode = event.target.closest('[data-mode]')?.dataset.mode;
    if (!mode || busy || mode === rt.mode) return;
    await commitRetouch(); // o que estava em prévia no modo anterior entra como um passo
    if (busy || aborted || active !== 'retouch') return;
    rt.mode = mode; rt.amount = 0; dropRetouchCache();
    syncRetouch(); updateUI(); requestRender();
  });
  rtAmount.addEventListener('input', () => { rt.amount = Number(rtAmount.value) || 0; syncRetouch(); updateUI(); requestRender(); });
  rtBrush.addEventListener('input', () => { rt.brush = Number(rtBrush.value) || 4; syncRetouch(); });
  $('edRtApply').addEventListener('click', () => { if (!busy) commitRetouch(); });
  $('edRtCancel').addEventListener('click', () => { if (!busy) { rt.amount = 0; syncRetouch(); updateUI(); requestRender(); } });
  function resetRetouch() { rt.amount = 0; rt.stroke = null; dropRetouchCache(); }
  tools.retouch = {
    enter() {
      const layer = dims();
      if (rt.state === 'idle') rt.brush = clamp(Math.round(Math.min(layer.w, layer.h) * 0.025), 4, 200); // primeiro uso: pincel proporcional à foto
      resetRetouch(); detectFaces(); // detectFaces atualiza o painel em todos os casos
    },
    leave() { resetRetouch(); rt.token++; spotLayer.hidden = true; brushDot.hidden = true; },
    sync() { resetRetouch(); detectFaces(); },
    flush: commitRetouch,
    pending: rtOn,
  };

  /* ---------- 5. Texto (camada viva) ----------
   * Cada texto é um objeto guardado junto do estado no histórico: posição em frações da imagem,
   * tamanho em fração do lado menor (não muda ao girar 90° nem ao redimensionar) e ângulo em graus.
   * Só é fundido na imagem ao exportar (ou ao endireitar em ângulo livre). Com a ferramenta aberta,
   * `txt.boxes` é uma cópia de trabalho; cada gesto concluído vira um passo do histórico. */

  const textsLayer = $('edTexts'), textValue = $('edTextValue'), textSize = $('edTextSize'), textAngle = $('edTextAngle');
  const FONTS = {
    inter: { family: 'Inter, system-ui, sans-serif', weight: 700 },
    syne: { family: 'Syne, system-ui, sans-serif', weight: 700 },
    impact: { family: 'Impact, Haettenschweiler, "Arial Narrow Bold", sans-serif', weight: 400 },
    georgia: { family: 'Georgia, "Times New Roman", serif', weight: 700 },
  };
  const TEXT_MAX = 0.6; // maior tamanho de letra, em fração do lado menor
  const txt = { boxes: [], selectedId: null, drag: null, uid: 0, els: new Map() };
  const measureCtx = document.createElement('canvas').getContext('2d');
  const fontOf = (box, px) => `${FONTS[box.font].weight} ${px}px ${FONTS[box.font].family}`;
  const selectedText = () => txt.boxes.find((box) => box.id === txt.selectedId) || null;
  const normAngle = (degrees) => { const a = ((degrees + 180) % 360 + 360) % 360 - 180; return a === -180 ? 180 : a; };
  // Caixa do texto em px de uma imagem W × H (mede em 100 px e escala, para não depender do tamanho).
  function textMetrics(box, W, H) {
    const size = box.size * Math.min(W, H), lines = (box.text || ' ').split('\n');
    measureCtx.font = fontOf(box, 100);
    const widest = Math.max(...lines.map((line) => measureCtx.measureText(line).width)) * size / 100;
    const pad = (box.outline ? size * 0.14 : 0) + size * 0.1;
    return { size, w: Math.max(widest, size * 0.5) + pad, h: lines.length * size * 1.2 + pad };
  }
  // O mesmo desenho serve à prévia e ao arquivo final: o que se vê é o que sai.
  function drawText(x, box, W, H) {
    if (!box.text.trim()) return;
    const size = box.size * Math.min(W, H), lines = box.text.split('\n'), lineHeight = size * 1.2;
    x.save();
    x.translate(box.x * W, box.y * H); x.rotate(box.angle * Math.PI / 180);
    x.font = fontOf(box, size); x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineJoin = 'round';
    lines.forEach((line, index) => {
      const y = (index - (lines.length - 1) / 2) * lineHeight;
      if (box.outline) { x.lineWidth = size * 0.14; x.strokeStyle = box.outlineColor; x.strokeText(line, 0, y); }
      x.fillStyle = box.color; x.fillText(line, 0, y);
    });
    x.restore();
  }
  function drawTexts(x, texts, W, H) { for (const box of texts) drawText(x, box, W, H); }

  // Recorte: os textos acompanham a imagem; some o que ficar inteiro fora da área recortada.
  function cropTexts(texts, W, H, r) {
    const k = Math.min(W, H) / Math.min(r.w, r.h);
    return texts.map((box) => {
      const m = textMetrics(box, W, H), cx = box.x * W - r.x, cy = box.y * H - r.y, reach = Math.hypot(m.w, m.h) / 2;
      if (cx + reach < 0 || cy + reach < 0 || cx - reach > r.w || cy - reach > r.h) return null;
      return Object.freeze({ ...box, x: cx / r.w, y: cy / r.h, size: Math.min(TEXT_MAX, box.size * k) });
    }).filter(Boolean);
  }
  // Giro de 90° e espelho: muda a posição e o ângulo, mas a letra continua legível (não é espelhada).
  function turnTexts(texts, kind) {
    return texts.map((box) => Object.freeze(
      kind === 'right' ? { ...box, x: 1 - box.y, y: box.x, angle: normAngle(box.angle + 90) }
      : kind === 'left' ? { ...box, x: box.y, y: 1 - box.x, angle: normAngle(box.angle - 90) }
      : kind === 'flipH' ? { ...box, x: 1 - box.x, angle: normAngle(-box.angle) }
      : { ...box, y: 1 - box.y, angle: normAngle(-box.angle) }));
  }

  /* Cópia de trabalho e histórico */
  function loadTexts() {
    txt.boxes = (cur()?.texts || []).map((box) => ({ ...box }));
    if (!selectedText()) txt.selectedId = null;
  }
  const textSnapshot = () => txt.boxes.filter((box) => box.text.trim()).map((box) => Object.freeze({ ...box }));
  const textsPending = () => active === 'text' && !!cur() && JSON.stringify(textSnapshot()) !== JSON.stringify(cur().texts);
  // Grava a lista atual como um passo (a camada é a mesma: não gasta memória).
  function commitTexts() {
    if (busy || !textsPending()) return;
    const entry = cur();
    commit(entry.layer, entry.bg, textSnapshot());
  }

  function layoutTexts() {
    const layer = cur()?.layer, keep = new Set();
    if (layer && active === 'text') {
      for (const box of txt.boxes) {
        let el = txt.els.get(box.id);
        if (!el) {
          el = document.createElement('div');
          el.className = 'ed-text'; el.tabIndex = 0; el.dataset.id = String(box.id);
          el.setAttribute('role', 'button'); el.setAttribute('data-ah-label', 'Caixa de texto');
          el.setAttribute('aria-label', 'Caixa de texto. Arraste para mover; as setas também movem e Delete exclui.');
          el.innerHTML = '<span class="ed-text-grip ed-text-rotate" data-grip="rotate"></span><span class="ed-text-grip ed-text-scale" data-grip="size"></span>';
          textsLayer.append(el); txt.els.set(box.id, el);
        }
        const m = textMetrics(box, layer.w, layer.h);
        el.style.width = `${m.w * scale}px`; el.style.height = `${m.h * scale}px`;
        el.style.transform = `translate(${(box.x * layer.w - m.w / 2) * scale}px, ${(box.y * layer.h - m.h / 2) * scale}px) rotate(${box.angle}deg)`;
        el.classList.toggle('selected', box.id === txt.selectedId);
        keep.add(box.id);
      }
    }
    for (const [id, el] of txt.els) if (!keep.has(id)) { el.remove(); txt.els.delete(id); }
  }
  function sizeTextRange() {
    const layer = cur()?.layer;
    if (layer) { textSize.min = '8'; textSize.max = String(Math.max(16, Math.round(Math.min(layer.w, layer.h) * TEXT_MAX))); }
  }
  function syncTextPanel() {
    const box = selectedText(), layer = cur()?.layer;
    $('edTextFields').hidden = !box;
    $('edTextHint').textContent = txt.boxes.length
      ? (box ? 'Os textos continuam editáveis: volte aqui quando quiser para mudar ou excluir.' : 'Clique num texto da imagem para editar.')
      : 'Adicione um texto e arraste para o lugar certo. Ele continua editável depois.';
    $('edTextRemove').disabled = !box;
    if (!box || !layer) return;
    if (textValue.value !== box.text) textValue.value = box.text;
    setPressed($('edFonts'), 'font', box.font);
    const px = Math.round(box.size * Math.min(layer.w, layer.h));
    textSize.value = String(px); $('edTextSizeVal').textContent = `${px} px`;
    textAngle.value = String(Math.round(box.angle)); $('edTextAngleVal').textContent = `${Math.round(box.angle)}°`;
    $('edTextColor').value = box.color; $('edTextOutline').checked = box.outline; $('edTextOutlineColor').value = box.outlineColor;
    $('edTextOutlineColor').disabled = !box.outline;
    window.updateAllRangeFills?.();
  }
  function textChanged() { layoutTexts(); syncTextPanel(); updateUI(); requestRender(); }
  function selectText(box) { txt.selectedId = box ? box.id : null; textChanged(); }
  const clampSize = (size) => { const layer = dims(); return clamp(size, Math.min(TEXT_MAX, 8 / Math.min(layer.w, layer.h)), TEXT_MAX); };

  $('edTextAdd').addEventListener('click', () => {
    if (busy || !cur()) return;
    const last = selectedText() || txt.boxes[txt.boxes.length - 1];
    const size = last ? last.size : clampSize(0.08);
    // Cada texto novo nasce um pouco abaixo do anterior, para não ficarem empilhados.
    const box = {
      id: ++txt.uid, text: 'Seu texto', font: last?.font || 'inter', size, color: last?.color || '#ffffff',
      outline: last ? last.outline : true, outlineColor: last?.outlineColor || '#000000',
      x: 0.5, y: clamp(0.5 + txt.boxes.length * size * 1.4, 0.05, 0.95), angle: 0,
    };
    txt.boxes.push(box);
    txt.selectedId = box.id;
    textChanged();
    commitTexts();
    textValue.focus(); textValue.select();
  });
  function removeText(box) {
    if (!box || busy) return;
    txt.boxes = txt.boxes.filter((item) => item !== box);
    txt.selectedId = txt.boxes[txt.boxes.length - 1]?.id ?? null;
    textChanged();
    commitTexts();
  }
  $('edTextRemove').addEventListener('click', () => removeText(selectedText()));
  // Enquanto a pessoa mexe, só a prévia muda; ao soltar (evento change), entra no histórico.
  const editText = (change, done = false) => {
    const box = selectedText();
    if (!box || busy) return;
    change(box); textChanged();
    if (done) commitTexts();
  };
  textValue.addEventListener('input', () => editText((box) => { box.text = textValue.value; }));
  textValue.addEventListener('change', () => commitTexts());
  $('edFonts').addEventListener('click', (event) => { const font = event.target.closest('[data-font]')?.dataset.font; if (font) editText((box) => { box.font = font; }, true); });
  textSize.addEventListener('input', () => editText((box) => { box.size = clampSize((Number(textSize.value) || 8) / Math.min(dims().w, dims().h)); }));
  textSize.addEventListener('change', () => commitTexts());
  textAngle.addEventListener('input', () => editText((box) => { box.angle = normAngle(Number(textAngle.value) || 0); }));
  textAngle.addEventListener('change', () => commitTexts());
  $('edTextColor').addEventListener('input', () => editText((box) => { box.color = $('edTextColor').value; }));
  $('edTextColor').addEventListener('change', () => commitTexts());
  $('edTextOutline').addEventListener('change', () => editText((box) => { box.outline = $('edTextOutline').checked; }, true));
  $('edTextOutlineColor').addEventListener('input', () => editText((box) => { box.outlineColor = $('edTextOutlineColor').value; }));
  $('edTextOutlineColor').addEventListener('change', () => commitTexts());

  /* Arrastar, redimensionar e girar na imagem. Tamanho e giro são medidos a partir do centro
   * do texto, então valem do mesmo jeito com a caixa já girada. */
  const boxOf = (target) => txt.boxes.find((box) => String(box.id) === target.closest?.('.ed-text')?.dataset.id);
  textsLayer.addEventListener('pointerdown', (event) => {
    const box = boxOf(event.target);
    if (!box || busy || txt.drag || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    const el = txt.els.get(box.id), layer = dims(), area = wrap.getBoundingClientRect();
    el.focus({ preventScroll: true });
    try { el.setPointerCapture(event.pointerId); } catch { /* segue sem captura */ }
    const cx = area.left + box.x * layer.w * scale, cy = area.top + box.y * layer.h * scale;
    txt.drag = {
      id: event.pointerId, box, kind: event.target.closest('[data-grip]')?.dataset.grip || 'move', moved: false,
      x: event.clientX, y: event.clientY, cx, cy, startX: box.x, startY: box.y, startSize: box.size, startAngle: box.angle,
      reach: Math.max(1, Math.hypot(event.clientX - cx, event.clientY - cy)), turn: Math.atan2(event.clientY - cy, event.clientX - cx),
    };
    if (txt.selectedId !== box.id) selectText(box);
  });
  textsLayer.addEventListener('pointermove', (event) => {
    const drag = txt.drag;
    if (!drag || event.pointerId !== drag.id) return;
    const layer = dims(), box = drag.box, dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return; // um toque sem arrastar só seleciona
    drag.moved = true;
    if (drag.kind === 'move') {
      box.x = clamp(drag.startX + dx / (scale * layer.w), 0, 1); box.y = clamp(drag.startY + dy / (scale * layer.h), 0, 1);
    } else if (drag.kind === 'size') {
      box.size = clampSize(drag.startSize * Math.hypot(event.clientX - drag.cx, event.clientY - drag.cy) / drag.reach);
    } else {
      let angle = normAngle(drag.startAngle + (Math.atan2(event.clientY - drag.cy, event.clientX - drag.cx) - drag.turn) * 180 / Math.PI);
      const snap = Math.round(angle / 45) * 45; // gruda nos ângulos retos e diagonais
      if (Math.abs(angle - snap) < 3) angle = normAngle(snap);
      box.angle = angle;
    }
    layoutTexts(); syncTextPanel(); requestRender();
  });
  const endTextDrag = (event) => {
    const drag = txt.drag;
    if (!drag || (event && event.pointerId !== drag.id)) return;
    txt.drag = null;
    if (drag.moved) commitTexts();
  };
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((type) => textsLayer.addEventListener(type, endTextDrag));
  textsLayer.addEventListener('focusin', (event) => { const box = boxOf(event.target); if (box && box.id !== txt.selectedId && !txt.drag) selectText(box); });
  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  textsLayer.addEventListener('keydown', (event) => {
    const box = boxOf(event.target);
    if (!box || busy) return;
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); removeText(box); return; }
    const move = ARROWS[event.key];
    if (!move) return;
    event.preventDefault();
    // Um toque anda cerca de 1 px da tela (10 com Shift), seja qual for o zoom.
    const layer = dims(), stepSize = (event.shiftKey ? 10 : 1) / scale;
    box.x = clamp(box.x + move[0] * stepSize / layer.w, 0, 1); box.y = clamp(box.y + move[1] * stepSize / layer.h, 0, 1);
    layoutTexts(); requestRender();
  });
  textsLayer.addEventListener('keyup', (event) => { if (ARROWS[event.key]) commitTexts(); });
  // Garante as fontes do site carregadas antes de medir e desenhar; sem isso o canvas usaria a substituta.
  function loadFonts() {
    if (!document.fonts?.load) return Promise.resolve();
    return Promise.all(['700 40px Inter', '700 40px Syne'].map((font) => document.fonts.load(font).catch(() => {})));
  }
  tools.text = {
    enter() { loadTexts(); sizeTextRange(); textChanged(); loadFonts().then(() => { if (active === 'text' && !aborted) textChanged(); }); },
    leave() { txt.boxes = []; txt.selectedId = null; txt.drag = null; layoutTexts(); },
    sync() { loadTexts(); sizeTextRange(); textChanged(); },
    flush: commitTexts,
    layout: layoutTexts,
    pending: textsPending,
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

  /* ---------- Melhorar (IA): amplia 2× ou 4× com o worker do /melhorar-imagem/ ---------- */

  const upRun = $('edUpRun'), upCancel = $('edUpCancel'), upLine = $('edUpStatus'), upReduce = $('edUpReduce');
  const up = { model: 'fast', scale: 2, worker: null, reject: null, cancelled: false };
  const UP_SIZE = { fast: 'cerca de 8 MB', real: 'cerca de 50 MB' };
  // A IA aceita até 1280 px no maior lado em 2× e 640 px em 4× (o resultado vai até 2560 px).
  const upLimit = () => (up.scale === 4 ? 640 : 1280);
  function upStatus(message = '') { upLine.textContent = message; upLine.hidden = !message; }
  function upFit(layer) {
    const factor = Math.min(1, upLimit() / Math.max(layer.w, layer.h));
    return { over: factor < 1, w: Math.max(1, Math.round(layer.w * factor)), h: Math.max(1, Math.round(layer.h * factor)) };
  }
  function syncUpscale() {
    const layer = cur()?.layer;
    setPressed($('edUpModel'), 'model', up.model);
    setPressed($('edUpScale'), 'scale', String(up.scale));
    $('edUpModelHint').textContent = up.model === 'real'
      ? 'Modelo maior (50 MB), melhor em fotos com ruído ou compressão. É mais lento sem placa de vídeo.'
      : 'Modelo leve (8 MB). Bom para ilustrações, prints e fotos já limpas.';
    if (!layer) return;
    const fit = upFit(layer);
    $('edUpInfo').textContent = fit.over
      ? `A imagem tem ${layer.w} × ${layer.h} px. Em ${up.scale}×, a IA aceita até ${upLimit()} px no maior lado. Reduza antes para ${fit.w} × ${fit.h} px (entra como um passo e dá para desfazer). O resultado sai com ${fit.w * up.scale} × ${fit.h * up.scale} px.`
      : `De ${layer.w} × ${layer.h} px para ${layer.w * up.scale} × ${layer.h * up.scale} px.`;
    upReduce.hidden = !fit.over; upReduce.textContent = `Reduzir para ${fit.w} × ${fit.h} px`;
    upRun.disabled = fit.over || busy;
  }
  // 4× só existe no Foto real: escolher 4× liga o Foto real, e voltar para o Rápido volta para 2×.
  $('edUpModel').addEventListener('click', (event) => {
    const model = event.target.closest('[data-model]')?.dataset.model;
    if (!model || busy) return;
    up.model = model; if (model === 'fast') up.scale = 2;
    syncUpscale();
  });
  $('edUpScale').addEventListener('click', (event) => {
    const value = Number(event.target.closest('[data-scale]')?.dataset.scale);
    if (!value || busy) return;
    up.scale = value; if (value === 4) up.model = 'real';
    syncUpscale();
  });
  upReduce.addEventListener('click', () => {
    if (busy || !cur()) return;
    const entry = cur(), fit = upFit(entry.layer);
    if (fit.over) commit(newLayer(scaled(entry.layer.canvas, fit.w, fit.h)), entry.bg);
  });
  function stopUpscaler() { up.worker?.terminate(); up.worker = null; }
  // Manda os pixels e pinta em `out` cada bloco que volta (já na escala de saída).
  function askUpscaler(layer, out) {
    return new Promise((resolve, reject) => {
      const x = out.getContext('2d');
      const pixels = layer.canvas.getContext('2d').getImageData(0, 0, layer.w, layer.h).data;
      up.worker ||= new Worker('/js/upscale-worker.js?v=3', { type: 'module' });
      up.reject = reject;
      const say = (message) => { upStatus(message); busyText.textContent = message; };
      up.worker.onerror = () => reject(new Error('Não foi possível iniciar a IA. Verifique a conexão e tente novamente.'));
      up.worker.onmessage = ({ data }) => {
        if (data.type === 'progress') {
          say(data.phase === 'download' && data.percent < 100
            ? `Baixando o modelo de IA (${UP_SIZE[up.model]}, só na primeira vez)… ${data.percent}%`
            : 'Carregando o modelo de IA…');
        } else if (data.type === 'start') { say('Melhorando… 0%'); }
        else if (data.type === 'tile') {
          x.putImageData(new ImageData(new Uint8ClampedArray(data.pixels), data.width, data.height), data.x, data.y);
          say(`Melhorando… ${Math.floor(data.done / data.total * 100)}%`);
        } else if (data.type === 'done') { resolve(); }
        else if (data.type === 'error') { reject(new Error(data.message || 'Não foi possível melhorar a imagem.')); }
      };
      up.worker.postMessage({ type: 'upscale', model: up.model, scale: up.scale, pixels: pixels.buffer, width: layer.w, height: layer.h }, [pixels.buffer]);
    });
  }
  upRun.addEventListener('click', async () => {
    if (busy || !cur()) return;
    const entry = cur(), layer = entry.layer;
    if (upFit(layer).over) return;
    let out = null, done = false;
    up.cancelled = false;
    setBusy(true, 'Preparando a IA…', true);
    upRun.disabled = true; upCancel.hidden = false; setStatus(); upStatus('Preparando a IA…');
    try {
      // O resultado começa como a ampliação comum; cada bloco pronto da IA substitui o seu pedaço.
      out = makeCanvas(layer.w * up.scale, layer.h * up.scale);
      const x = out.getContext('2d');
      x.imageSmoothingQuality = 'high'; x.drawImage(layer.canvas, 0, 0, out.width, out.height);
      await askUpscaler(layer, out);
      if (aborted) return;
      if (layerHasAlpha(layer)) {
        // A IA só trata as cores: a transparência volta da ampliação comum, que é suave.
        x.globalCompositeOperation = 'destination-in'; x.drawImage(layer.canvas, 0, 0, out.width, out.height);
        x.globalCompositeOperation = 'source-over';
      }
      commit(newLayer(out), entry.bg);
      out = null; done = true;
    } catch (error) {
      stopUpscaler(); // depois de erro ou cancelamento o worker não é reaproveitado
      if (!aborted) {
        if (up.cancelled) setStatus('Melhoria cancelada. A imagem ficou como estava.');
        else setStatus(error?.message || 'Não foi possível melhorar a imagem.', true);
      }
    } finally {
      up.reject = null; freeCanvas(out);
      if (!aborted) { upStatus(); upCancel.hidden = true; setBusy(false); syncUpscale(); }
    }
    if (done && !aborted) setStatus(`Imagem ampliada para ${cur().layer.w} × ${cur().layer.h} px. Use Ver original para comparar.`);
  });
  // Encerrar o worker é o único jeito de parar a IA no meio de um bloco.
  upCancel.addEventListener('click', () => {
    if (!up.reject) return;
    up.cancelled = true;
    const reject = up.reject; up.reject = null;
    stopUpscaler();
    reject(new Error('cancelado'));
  });
  tools.upscale = { enter: syncUpscale, sync: syncUpscale };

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
    if (!bgPaints(entry.bg) && !entry.texts.length && format !== 'jpg') return { canvas: layer.canvas, temp: false };
    const canvas = makeCanvas(layer.w, layer.h), x = canvas.getContext('2d');
    if (format === 'jpg') { x.fillStyle = '#fff'; x.fillRect(0, 0, layer.w, layer.h); } // JPEG não tem transparência
    paintBackground(x, entry.bg, layer.w, layer.h);
    x.drawImage(layer.canvas, 0, 0);
    drawTexts(x, entry.texts, layer.w, layer.h); // é aqui, e só aqui, que os textos são fundidos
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
    const step = event.target.closest('[data-zoom-step]')?.dataset.zoomStep;
    if (step) { zoomStep(Number(step)); return; }
    const mode = event.target.closest('[data-zoom]')?.dataset.zoom;
    if (!mode || busy || !cur()) return;
    zoom = mode;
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
    stopUpscaler();
    const stop = up.reject; up.reject = null; stop?.(new Error('abort'));
    bgt.pending = null;
    resetDocument();
    freeCanvas(scratch); scratch = null;
    freeCanvas(rtScratch); rtScratch = null; rt.cache = null; rt.token++;
    try { landmarker?.close(); } catch { /* já encerrado */ }
    landmarker = null;
    freeCanvas(view);
    file = pendingFile = null;
  });
});
