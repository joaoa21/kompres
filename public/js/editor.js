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
    if (bytes < 1024) return `${bytes}\u00a0B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}\u00a0KB`;
    return `${(bytes / (1024 * 1024)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\u00a0MB`;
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
  // Troca a cor de um campo por código e avisa o seletor de cores (/js/colors.js), que só confere sozinho depois de um clique.
  function setColor(id, value) { const input = $(id); input.value = value; input._kcSync?.(); }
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
    sweepBgImages(); sweepObjImages(); sweepMasks();
  }
  // `texts` e `objs`: listas (imutáveis) dos textos e das formas/imagens por cima deste estado;
  // sem elas, o passo novo herda as do estado atual.
  function commit(layer, bg, texts = cur()?.texts || [], objs = cur()?.objs || []) {
    if (aborted) { if (!hist.entries.some((entry) => entry.layer === layer)) freeLayer(layer); return; }
    const removed = hist.entries.splice(hist.index + 1); // um passo novo descarta o que dava para refazer
    hist.entries.push({ layer, bg, texts, objs });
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
    // Moldura em prévia: a tela cresce com as margens e tudo é desenhado já no lugar novo.
    const framed = active === 'frame' && fr.on ? framePreview(source) : null;
    if (framed) {
      outW = framed.canvas.width; outH = framed.canvas.height;
      viewW = Math.round(outW * layer.w / source.width); viewH = Math.round(outH * layer.h / source.height);
    }
    sizeView(outW, outH);
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, outW, outH);
    paintBackground(x, active === 'background' && bgt.pending ? bgt.pending : entry.bg, outW, outH);
    if (framed) {
      x.drawImage(framed.canvas, 0, 0);
      drawObjs(x, cropObjs(entry.objs, source.width, source.height, framed.area), outW, outH);
      drawTexts(x, cropTexts(entry.texts, source.width, source.height, framed.area), outW, outH);
      layoutView();
      return;
    }
    const look = active === 'adjust' && !adjustNeutral() ? adjustParams() : active === 'filters' && filterOn() ? filterParams() : null;
    // Enquanto um controle é arrastado, o visual é calculado numa cópia menor (rascunho) e esticado.
    const subject = look ? adjustedPreview(lookDraft ? draftOf(source) : source, look) : active === 'retouch' && rtOn() ? retouchPreview(source) : source;
    // Textos, formas e imagens por cima são camadas vivas: desenhados a cada quadro, nunca gravados na camada.
    const texts = active === 'text' ? txt.boxes : entry.texts;
    const objs = obActive() ? ob.items : entry.objs;
    if (angle) {
      // Endireitar gira imagem e textos juntos (ao aplicar, eles são fixados na imagem).
      x.save(); x.imageSmoothingQuality = 'high';
      x.translate(outW / 2, outH / 2); x.rotate(angle * Math.PI / 180);
      x.translate(-source.width / 2, -source.height / 2);
      x.drawImage(subject, 0, 0);
      drawObjs(x, objs, source.width, source.height);
      drawTexts(x, texts, source.width, source.height);
      x.restore();
    } else {
      x.drawImage(subject, 0, 0, source.width, source.height);
      paintStroke(x, source.width / layer.w);
      paintBlurMark(x, source.width / layer.w);
      drawObjs(x, objs, outW, outH);
      paintDrawStroke(x, source.width / layer.w);
      drawTexts(x, texts, outW, outH);
    }
    layoutView();
  }
  // Tamanho da imagem na tela. Imagens pequenas são ampliadas até ~480 px para dar para trabalhar.
  function layoutView() {
    // No celular, com a imagem ajustada, a área encolhe até a altura que a foto ocupa: sem faixas
    // vazias em cima e embaixo, as ferramentas ficam logo depois da imagem.
    const fitted = small() && (comparing || zoom === 'fit');
    const wantH = fitted ? `min(54vh, 460px, ${Math.ceil(Math.max(80, viewport.clientWidth - 32) * viewH / viewW) + 34}px)` : '';
    if (viewport.style.height !== wantH) viewport.style.height = wantH;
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
  // Com zoom, o clique comum do mouse também arrasta, fora das caixas de recorte, texto, formas,
  // retoque e desfoque (essas têm o seu próprio arrastar). No toque, o dedo já rola a área.
  const overflowing = () => viewport.scrollWidth > viewport.clientWidth + 1 || viewport.scrollHeight > viewport.clientHeight + 1;
  const plainDrag = (event) => event.pointerType === 'mouse' && event.button === 0 && overflowing() && !event.target.closest('.ed-crop, .ed-text, .ed-obj, .ed-spot, button');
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
    commit(newLayer(out), entry.bg, cropTexts(entry.texts, entry.layer.w, entry.layer.h, r), cropObjs(entry.objs, entry.layer.w, entry.layer.h, r));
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
    $('edStraightenWarn').hidden = !(cur()?.texts.length || cur()?.objs.length);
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
    // Num ângulo livre os textos, formas e imagens por cima não têm como acompanhar o corte dos
    // cantos: ficam fixados na imagem.
    drawObjs(x, entry.objs, source.width, source.height);
    drawTexts(x, entry.texts, source.width, source.height);
    rot.angle = 0;
    commit(newLayer(out), entry.bg, [], []);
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
    commit(newLayer(out), entry.bg, turnTexts(entry.texts, kind), turnObjs(entry.objs, kind));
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
  const adj = {
    exposure: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0,
    saturation: 0, vibrance: 0, temperature: 0, tint: 0,
    sharpness: 0, soften: 0, vignette: 0, grain: 0,
  };
  let scratch = null; // canvas reaproveitado pela prévia dos ajustes
  // ctx.filter não existe em Safari antigo: lá o desfoque é feito reduzindo e ampliando.
  const FILTER_OK = (() => {
    try { const x = document.createElement('canvas').getContext('2d'); if (!('filter' in x)) return false; x.filter = 'brightness(2)'; return x.filter === 'brightness(2)'; } catch { return false; }
  })();
  const adjustNeutral = () => Object.values(adj).every((value) => value === 0);
  /* Um "visual" (ajustes ou filtro pronto) são sempre estes números; neutro não muda nada.
   * b, c, s: brilho, contraste e saturação (mesmas contas do CSS). ev: exposição em pontos.
   * hi, sh: realces e sombras. t, tint: temperatura e matiz. vib: vibração. lift e gain: piso e
   * ganho por canal (curvas). low e high: cor somada às sombras e às luzes (tons divididos, em
   * níveis de 0 a 255). duo: mistura com um degradê de duas cores (duoA nas sombras, duoB nas luzes).
   * sharp, soft, vig, grain: nitidez, desfoque suave, vinheta e granulado. */
  const NEUTRAL = Object.freeze({
    b: 1, c: 1, s: 1, t: 0, sharp: 0, sepia: 0, ev: 0, hi: 0, sh: 0, tint: 0, vib: 0, vig: 0, grain: 0, soft: 0,
    lift: [0, 0, 0], gain: [1, 1, 1], low: [0, 0, 0], high: [0, 0, 0], duo: 0, duoA: [0, 0, 0], duoB: [255, 255, 255],
  });
  function adjustParams() {
    return {
      ...NEUTRAL, ev: adj.exposure / 100 * 1.2, b: 1 + adj.brightness / 200, c: 1 + adj.contrast / 200, hi: adj.highlights / 100, sh: adj.shadows / 100,
      s: 1 + adj.saturation / 100, vib: adj.vibrance / 100, t: adj.temperature / 100, tint: adj.tint / 100,
      sharp: adj.sharpness / 100 * 0.7, soft: adj.soften / 100, vig: adj.vignette / 100, grain: adj.grain / 100,
    };
  }
  // Nada a fazer pixel a pixel na cor? (nitidez, desfoque suave e vinheta ficam fora desta conta)
  const colorNeutral = (p) => p.b === 1 && p.c === 1 && p.s === 1 && !p.t && !p.sepia && !p.ev && !p.hi && !p.sh && !p.tint && !p.vib && !p.grain && !p.duo
    && p.lift.every((v) => !v) && p.gain.every((v) => v === 1) && p.low.every((v) => !v) && p.high.every((v) => !v);
  let noise = null; // ruído do granulado, sorteado uma vez
  /* Tabelas de um visual, montadas uma vez por passada: uma curva por canal (exposição, brilho,
   * contraste, realces, sombras, piso e ganho) e as cores dos tons divididos e do duotone por
   * luminosidade. `side`: lado menor da imagem tratada; o grão acompanha esse tamanho, para a
   * prévia reduzida e o arquivo final ficarem parecidos. */
  function colorTables(p, side) {
    const gain = 2 ** p.ev * p.b;
    const luts = [0, 1, 2].map((ch) => {
      const lut = new Uint8ClampedArray(256), lift = p.lift[ch];
      for (let v = 0; v < 256; v++) {
        let f = clamp((Math.min(1, v / 255 * gain) - 0.5) * p.c + 0.5, 0, 1);
        // Sombras mexem mais no terço escuro, realces no terço claro; os coeficientes mantêm a curva crescente.
        if (p.sh) f += p.sh * (p.sh > 0 ? 1.5 : 1) * f * (1 - f) ** 2;
        if (p.hi) f += p.hi * (p.hi > 0 ? 1 : 1.5) * f * f * (1 - f);
        lut[v] = (lift + f * (1 - lift)) * p.gain[ch] * 255;
      }
      return lut;
    });
    let tone = null, duo = null;
    if (p.low.some(Boolean) || p.high.some(Boolean)) {
      tone = new Float32Array(768);
      for (let l = 0; l < 256; l++) { const f = l / 255; for (let ch = 0; ch < 3; ch++) tone[l * 3 + ch] = p.low[ch] * (1 - f) ** 2 + p.high[ch] * f * f; }
    }
    if (p.duo > 0) {
      duo = new Float32Array(768);
      for (let l = 0; l < 256; l++) for (let ch = 0; ch < 3; ch++) duo[l * 3 + ch] = p.duoA[ch] + (p.duoB[ch] - p.duoA[ch]) * l / 255;
    }
    if (p.grain > 0 && !noise) { noise = new Int8Array(65536); for (let i = 0; i < noise.length; i++) noise[i] = Math.random() * 254 - 127; }
    return { p, r: luts[0], g: luts[1], b: luts[2], tone, duo, cell: Math.max(1, Math.round(side / 900)), grain: p.grain * 0.38 };
  }
  /* Cor pixel a pixel, numa passada só. `data` são linhas inteiras de largura `w`, a partir da
   * linha `y0` da imagem (o grão depende da posição). Ordem: curvas por canal, saturação e
   * vibração (a vibração pesa mais nas cores apagadas), sépia, duotone e tons divididos, grão e,
   * no fim, temperatura (mais vermelho e menos azul, ou o contrário) e matiz (verde ou magenta). */
  function colorPass(data, tables, w, y0) {
    const p = tables.p, lr = tables.r, lg = tables.g, lb = tables.b, tone = tables.tone, duo = tables.duo, mix = p.duo;
    const s = p.s, vib = p.vib, sat = s !== 1 || vib !== 0, sepia = p.sepia > 0, keep = 1 - p.sepia, toned = !!tone || !!duo;
    const grain = p.grain > 0 ? tables.grain : 0, cell = tables.cell;
    const redGain = 1 + 0.14 * p.t, greenGain = 1 - 0.12 * p.tint, blueGain = 1 - 0.14 * p.t;
    const rows = data.length / (w * 4);
    let i = 0;
    for (let y = 0; y < rows; y++) {
      const rowAt = grain ? (Math.floor((y0 + y) / cell) * 40503) & 65535 : 0;
      for (let px = 0; px < w; px++, i += 4) {
        if (data[i + 3] === 0) continue;
        let r = lr[data[i]], g = lg[data[i + 1]], b = lb[data[i + 2]];
        if (sat) {
          const luma = 0.213 * r + 0.715 * g + 0.072 * b;
          let k = s;
          if (vib) {
            const top = r > g ? (r > b ? r : b) : (g > b ? g : b), low = r < g ? (r < b ? r : b) : (g < b ? g : b);
            k *= 1 + vib * (1 - (top - low) / 255);
          }
          r = luma + (r - luma) * k; g = luma + (g - luma) * k; b = luma + (b - luma) * k;
          r = r < 0 ? 0 : r > 255 ? 255 : r; g = g < 0 ? 0 : g > 255 ? 255 : g; b = b < 0 ? 0 : b > 255 ? 255 : b;
        }
        if (sepia) {
          // Matriz do sepia() do CSS, misturada com a cor original conforme a intensidade.
          const nr = (0.393 + 0.607 * keep) * r + (0.769 - 0.769 * keep) * g + (0.189 - 0.189 * keep) * b;
          const ng = (0.349 - 0.349 * keep) * r + (0.686 + 0.314 * keep) * g + (0.168 - 0.168 * keep) * b;
          const nb = (0.272 - 0.272 * keep) * r + (0.534 - 0.534 * keep) * g + (0.131 + 0.869 * keep) * b;
          r = Math.min(255, nr); g = Math.min(255, ng); b = Math.min(255, nb);
        }
        if (toned) {
          const l = Math.round(0.213 * r + 0.715 * g + 0.072 * b) * 3;
          if (duo) { r += (duo[l] - r) * mix; g += (duo[l + 1] - g) * mix; b += (duo[l + 2] - b) * mix; }
          if (tone) { r += tone[l]; g += tone[l + 1]; b += tone[l + 2]; }
        }
        if (grain) { const n = noise[(rowAt + Math.floor(px / cell)) & 65535] * grain; r += n; g += n; b += n; }
        data[i] = r * redGain; data[i + 1] = g * greenGain; data[i + 2] = b * blueGain;
      }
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
  // A imagem de partida e, por cima, a cópia desfocada (só onde a imagem existe: sem halo em recortes).
  function paintBase(x, source, p) {
    x.drawImage(source, 0, 0);
    if (!(p.soft > 0)) return;
    const radius = Math.max(0.5, p.soft * Math.min(source.width, source.height) * 0.006);
    x.save(); x.globalCompositeOperation = 'source-atop';
    if (FILTER_OK) { x.filter = `blur(${radius}px)`; x.drawImage(source, 0, 0); x.filter = 'none'; }
    else { const soft = blurred(source, radius); x.drawImage(soft, 0, 0); freeCanvas(soft); }
    x.restore();
  }
  // Vinheta: cantos mais escuros (ou mais claros, com valor negativo), só onde a imagem existe.
  function paintVignette(x, w, h, p) {
    if (!p.vig) return;
    const cx = w / 2, cy = h / 2, reach = Math.hypot(cx, cy), fill = x.createRadialGradient(cx, cy, reach * 0.3, cx, cy, reach);
    const rgb = p.vig > 0 ? '0, 0, 0' : '255, 255, 255', a = Math.min(1, Math.abs(p.vig)) * 0.78;
    fill.addColorStop(0, `rgba(${rgb}, 0)`); fill.addColorStop(0.55, `rgba(${rgb}, ${a * 0.3})`); fill.addColorStop(1, `rgba(${rgb}, ${a})`);
    x.save(); x.globalCompositeOperation = 'source-atop'; x.fillStyle = fill; x.fillRect(0, 0, w, h); x.restore();
  }
  /* Rascunho: com o controle em movimento, a prévia usa uma cópia de até 1100 px, para acompanhar
   * o dedo mesmo com vários ajustes ligados; 180 ms depois de parar, volta a prévia inteira. */
  const DRAFT_SIDE = 1100;
  let lookDraft = false, draftTimer = 0, draft = null; // draft: { key (prévia de origem), canvas }
  function draftOf(source) {
    if (Math.max(source.width, source.height) <= DRAFT_SIDE * 1.3) return source;
    if (draft?.key !== source) {
      freeCanvas(draft?.canvas);
      const factor = DRAFT_SIDE / Math.max(source.width, source.height);
      draft = { key: source, canvas: scaled(source, source.width * factor, source.height * factor) };
    }
    return draft.canvas;
  }
  function lookMoving() {
    lookDraft = true;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => { lookDraft = false; if (!aborted) requestRender(); }, 180);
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
    paintBase(x, source, p);
    const color = !colorNeutral(p);
    if (color || p.sharp > 0) {
      const image = x.getImageData(0, 0, w, h);
      if (color) colorPass(image.data, colorTables(p, Math.min(w, h)), w, 0);
      x.putImageData(p.sharp > 0 ? new ImageData(sharpenRows(image.data, w, h, p.sharp, 0, h), w, h) : image, 0, 0);
    }
    paintVignette(x, w, h, p);
    return target;
  }
  /* Visual na resolução cheia. A parte por pixels anda em faixas, para não dobrar a memória
   * de uma foto grande nem travar a página. Cada faixa é lida antes de a anterior ser gravada:
   * a nitidez precisa das linhas vizinhas ainda sem alteração. */
  async function adjustFull(source, p) {
    const w = source.width, h = source.height, out = makeCanvas(w, h), x = out.getContext('2d');
    paintBase(x, source, p);
    const color = !colorNeutral(p);
    if (color || p.sharp > 0) {
      const tables = color ? colorTables(p, Math.min(w, h)) : null;
      const rows = Math.max(16, Math.floor(1e6 / w));
      const read = (y0) => {
        const top = Math.max(0, y0 - 1), bottom = Math.min(h, y0 + rows + 1);
        return { top, image: x.getImageData(0, top, w, bottom - top) };
      };
      let band = read(0);
      for (let y0 = 0; y0 < h; y0 += rows) {
        const next = y0 + rows < h ? read(y0 + rows) : null, count = Math.min(rows, h - y0), { top, image } = band;
        if (color) colorPass(image.data, tables, w, top);
        if (p.sharp > 0) x.putImageData(new ImageData(sharpenRows(image.data, w, image.height, p.sharp, y0 - top, count), w, count), 0, y0);
        else x.putImageData(image, 0, top, 0, y0 - top, w, count);
        band = next;
        await pause();
        if (aborted) break;
      }
    }
    paintVignette(x, w, h, p);
    return out;
  }
  const adjustGroups = [...document.querySelectorAll('.ed-group')];
  function showAdjust() {
    for (const input of adjustInputs) {
      const value = adj[input.dataset.adjust];
      input.value = String(value);
      const box = $(`${input.id}Val`);
      if (document.activeElement !== box) box.value = String(value);   // não atropela quem está digitando
    }
    // Cada grupo mostra quantos ajustes estão mexidos (ajuda a achar o que mudou num grupo fechado).
    for (const group of adjustGroups) {
      const changed = [...group.querySelectorAll('[data-adjust]')].filter((input) => adj[input.dataset.adjust] !== 0).length;
      const badge = group.querySelector('.ed-group-count');
      if (badge) { badge.textContent = changed ? String(changed) : ''; badge.hidden = !changed; }
    }
    $('edAdjustReset').disabled = adjustNeutral();
    window.updateAllRangeFills?.();
  }
  function resetAdjust() { for (const key of Object.keys(adj)) adj[key] = 0; showAdjust(); requestRender(); }
  adjustInputs.forEach((input) => input.addEventListener('input', () => {
    adj[input.dataset.adjust] = Number(input.value) || 0;
    lookMoving();
    showAdjust(); updateUI(); requestRender();
  }));
  // Caixa ao lado do nome: dá para digitar o valor exato.
  document.querySelectorAll('[data-adjust-num]').forEach((box) => {
    const range = adjustInputs.find((input) => input.dataset.adjust === box.dataset.adjustNum);
    const take = () => {
      if (busy || box.value === '' || box.value === '-') return;
      adj[box.dataset.adjustNum] = Math.max(Number(range.min), Math.min(Number(range.max), Math.round(Number(box.value) || 0)));
      lookMoving();
      showAdjust(); updateUI(); requestRender();
    };
    box.addEventListener('input', take, { signal });
    box.addEventListener('blur', () => { box.value = String(adj[box.dataset.adjustNum]); }, { signal });
    box.addEventListener('keydown', (event) => { if (event.key === 'Enter') box.blur(); }, { signal });
  });
  $('edAdjustReset').addEventListener('click', () => { if (!busy) { resetAdjust(); updateUI(); } });
  // Automático: mede a luz e a cor numa cópia pequena da foto e sugere valores moderados.
  // Não é IA; é a mesma conta que um fotógrafo faria olhando o histograma.
  function autoAdjust() {
    const source = cur()?.layer.canvas;
    if (!source) return;
    const k = Math.min(1, 256 / Math.max(source.width, source.height));
    const small = document.createElement('canvas'); small.width = Math.max(1, Math.round(source.width * k)); small.height = Math.max(1, Math.round(source.height * k));
    const sx = small.getContext('2d', { willReadFrequently: true }); sx.drawImage(source, 0, 0, small.width, small.height);
    const data = sx.getImageData(0, 0, small.width, small.height).data, hist = new Uint32Array(256);
    let count = 0, chroma = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;   // área transparente não conta
      const r = data[i], g = data[i + 1], b = data[i + 2];
      hist[Math.round(r * 0.299 + g * 0.587 + b * 0.114)]++; count++;
      chroma += (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    }
    if (!count) return;
    const at = (fraction) => { let sum = 0; for (let v = 0; v < 256; v++) { sum += hist[v]; if (sum >= count * fraction) return v / 255; } return 1; };
    const low = at(0.01), dark = at(0.25), mid = at(0.5), bright = at(0.95), high = at(0.99);
    const clamp = (v, min, max) => Math.round(Math.max(min, Math.min(max, v)));
    for (const key of Object.keys(adj)) adj[key] = 0;
    adj.exposure = clamp((0.48 - mid) * 110, -35, 35);
    adj.contrast = clamp((0.92 - (high - low)) * 90, 0, 30);
    adj.shadows = clamp((0.22 - dark) * 160, 0, 35);
    adj.highlights = clamp((0.88 - bright) * 220, -35, 0);
    adj.vibrance = clamp((0.32 - chroma / count) * 90, 0, 25);
    lookMoving();
    showAdjust(); updateUI(); requestRender();
  }
  $('edAdjustAuto').addEventListener('click', () => { if (!busy) autoAdjust(); }, { signal });
  // Dois cliques no nome (ou no controle) de um ajuste voltam só ele ao zero.
  $('edPanel-adjust').addEventListener('dblclick', (event) => {
    const input = event.target.closest('.ed-slider')?.querySelector('[data-adjust]');
    if (!input || busy || event.target.type === 'number' || !event.target.closest('label, input')) return;
    event.preventDefault();
    adj[input.dataset.adjust] = 0;
    showAdjust(); updateUI(); requestRender();
  }, { signal });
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
  /* Cada filtro é o visual dele no máximo; a intensidade k (0 a 1) leva do neutro até ali.
   * Além de brilho, contraste e saturação, os filtros usam piso e ganho por canal (curvas),
   * tons divididos (uma cor nas sombras, outra nas luzes), vinheta e granulado. */
  const FILTERS = {
    none: {},
    bw: { s: 0 },
    sepia: { sepia: 1 },
    vivid: { s: 1.5, c: 1.15 },
    cold: { t: -0.8, s: 1.05 },
    warm: { t: 0.8 },
    faded: { c: 0.78, s: 0.65, b: 1.08 },
    contrast: { c: 1.45 },
    film: { c: 1.1, s: 0.88, lift: [0.03, 0.04, 0.06], gain: [1.02, 1, 0.97], low: [-4, 6, 14], high: [10, 5, -8], grain: 0.3, vig: 0.15 },
    retro: { c: 0.9, s: 0.72, lift: [0.1, 0.07, 0.05], gain: [1.04, 0.99, 0.86], low: [10, 0, 18], high: [14, 10, -16], vig: 0.3, grain: 0.35 },
    polaroid: { c: 1.12, s: 0.92, b: 1.04, lift: [0.04, 0.06, 0.1], gain: [1.03, 1.01, 0.93], high: [8, 6, -6], vig: 0.22 },
    golden: { t: 0.35, s: 1.15, b: 1.03, gain: [1.05, 1, 0.88], low: [8, 2, -6], high: [20, 12, -14] },
    sunset: { s: 1.2, c: 1.06, gain: [1.08, 0.96, 0.9], low: [22, -8, 24], high: [28, 8, -22], vig: 0.2 },
    cinema: { c: 1.16, s: 0.9, low: [-16, 8, 20], high: [20, 6, -16], vig: 0.32 },
    noir: { s: 0, c: 1.45, b: 0.96, sh: -0.3, vig: 0.5, grain: 0.4 },
    pastel: { c: 0.8, s: 0.78, b: 1.06, lift: [0.13, 0.12, 0.14], high: [6, 0, 8] },
    dramatic: { c: 1.35, s: 0.78, hi: -0.6, sh: -0.5, low: [-4, 0, 6], vig: 0.42 },
    summer: { s: 1.25, vib: 0.4, b: 1.05, t: 0.2, gain: [1.02, 1.02, 0.96], low: [-6, 6, 10], high: [10, 8, -6] },
    winter: { t: -0.45, s: 0.82, b: 1.05, c: 1.05, lift: [0.03, 0.05, 0.09], high: [-6, 2, 12] },
    rosy: { c: 0.96, s: 0.95, lift: [0.07, 0.03, 0.06], gain: [1.05, 0.97, 1], low: [8, -2, 6], high: [16, -4, 8] },
    emerald: { c: 1.08, s: 0.9, gain: [0.96, 1.03, 0.98], lift: [0.02, 0.05, 0.05], low: [-10, 12, 8], high: [8, 8, -6], vig: 0.18 },
    duotone: { duo: 1, duoA: [38, 22, 92], duoB: [255, 178, 128], c: 1.1 },
    duoblue: { duo: 1, duoA: [10, 24, 66], duoB: [150, 236, 255], c: 1.12 },
  };
  const fx = { preset: 'none', amount: 100 };
  const filterOn = () => fx.preset !== 'none' && fx.amount > 0;
  // Do neutro até o filtro: o que multiplica (brilho, contraste, saturação, ganho) parte de 1; o resto, de 0.
  function filterParams(preset = fx.preset, k = fx.amount / 100) {
    const p = { ...NEUTRAL };
    for (const [key, value] of Object.entries(FILTERS[preset])) {
      if (key === 'duoA' || key === 'duoB') p[key] = value;
      else if (key === 'gain') p.gain = value.map((v) => 1 + (v - 1) * k);
      else if (Array.isArray(value)) p[key] = value.map((v) => v * k);
      else p[key] = key === 'b' || key === 'c' || key === 's' ? 1 + (value - 1) * k : value * k;
    }
    return p;
  }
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
  filterAmount.addEventListener('input', () => { fx.amount = Number(filterAmount.value) || 0; lookMoving(); showFilters(); updateUI(); requestRender(); });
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
  const txt = { boxes: [], selectedId: null, drag: null, uid: 0, els: new Map(), edit: null, tap: null };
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
          el.setAttribute('aria-label', 'Caixa de texto. Arraste para mover; as setas também movem, Enter edita o texto e Delete exclui.');
          el.innerHTML = '<span class="ed-text-grip ed-text-rotate" data-grip="rotate"></span><span class="ed-text-grip ed-text-scale" data-grip="size"></span>';
          textsLayer.append(el); txt.els.set(box.id, el);
        }
        const m = textMetrics(box, layer.w, layer.h);
        el.style.width = `${m.w * scale}px`; el.style.height = `${m.h * scale}px`;
        el.style.transform = `translate(${(box.x * layer.w - m.w / 2) * scale}px, ${(box.y * layer.h - m.h / 2) * scale}px) rotate(${box.angle}deg)`;
        el.classList.toggle('selected', box.id === txt.selectedId);
        if (txt.edit?.id === box.id) {
          // O campo de digitar acompanha a letra do canvas: mesma fonte, tamanho e linhas.
          const field = txt.edit.area, lines = (box.text || ' ').split('\n').length;
          field.style.font = `${FONTS[box.font].weight} ${m.size * scale}px/1.2 ${FONTS[box.font].family}`;
          field.style.paddingTop = `${Math.max(0, (m.h - lines * m.size * 1.2) / 2 * scale - 2)}px`;
          field.style.caretColor = box.color;
        }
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
      ? (box ? 'Dois cliques (ou dois toques) no texto para digitar direto na imagem. Os textos continuam editáveis: volte aqui quando quiser.' : 'Clique num texto da imagem para editar.')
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

  /* Digitar direto na imagem: dois cliques (ou dois toques) numa caixa abrem um campo por cima
   * dela. A letra continua sendo desenhada pelo canvas a cada tecla (o que se vê é o que sai);
   * o campo fica com a letra invisível e só mostra o cursor e a seleção. */
  function startInlineEdit(id) {
    const box = txt.boxes.find((item) => item.id === id), el = txt.els.get(id);
    if (!box || !el || busy || txt.edit) return;
    const field = document.createElement('textarea');
    field.className = 'ed-text-edit'; field.maxLength = 300; field.wrap = 'off'; field.spellcheck = false;
    field.setAttribute('aria-label', 'Texto na imagem. Esc ou Ctrl+Enter para concluir.');
    field.setAttribute('data-ah-mask', '');
    field.value = box.text;
    field.addEventListener('input', () => {
      const now = txt.boxes.find((item) => item.id === id);
      if (!now) return;
      now.text = field.value; textChanged(); // o campo do painel acompanha (syncTextPanel)
    }, { signal });
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
        event.preventDefault(); event.stopPropagation();
        endInlineEdit();
        txt.els.get(id)?.focus({ preventScroll: true }); // o teclado segue na caixa (setas, Delete)
      }
    }, { signal });
    field.addEventListener('blur', endInlineEdit, { signal }); // clicar fora conclui
    el.append(field); el.classList.add('editing');
    txt.edit = { id, area: field };
    txt.selectedId = id;
    textChanged();
    field.focus({ preventScroll: true }); field.select();
  }
  function endInlineEdit() {
    const edit = txt.edit;
    if (!edit) return;
    txt.edit = null; // antes de tirar o campo: a remoção pode disparar outro blur
    edit.area.remove();
    txt.els.get(edit.id)?.classList.remove('editing');
    if (active !== 'text') return;
    textChanged();
    commitTexts();
  }

  /* Arrastar, redimensionar e girar na imagem. Tamanho e giro são medidos a partir do centro
   * do texto, então valem do mesmo jeito com a caixa já girada. */
  const boxOf = (target) => txt.boxes.find((box) => String(box.id) === target.closest?.('.ed-text')?.dataset.id);
  const inlineField = (target) => !!target.closest?.('.ed-text-edit');
  textsLayer.addEventListener('pointerdown', (event) => {
    if (inlineField(event.target)) return; // digitando na imagem: o clique só posiciona o cursor
    let box = boxOf(event.target);
    if (!box || busy || txt.drag || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    const el = txt.els.get(box.id), layer = dims(), area = wrap.getBoundingClientRect();
    el.focus({ preventScroll: true });
    // Tirar o foco de um campo pode gravar o que estava pendente e refazer a cópia de trabalho:
    // o arrasto precisa da caixa atual, não da antiga.
    box = txt.boxes.find((item) => item.id === box.id);
    if (!box) return;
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
    if (drag.moved) { txt.tap = null; commitTexts(); return; }
    if (event?.type !== 'pointerup' || drag.kind !== 'move') return;
    // Dois toques seguidos na mesma caixa, sem arrastar: digitar ali mesmo.
    if (txt.tap && txt.tap.id === drag.box.id && event.timeStamp - txt.tap.time < 450) { txt.tap = null; startInlineEdit(drag.box.id); }
    else txt.tap = { id: drag.box.id, time: event.timeStamp };
  };
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((type) => textsLayer.addEventListener(type, endTextDrag));
  textsLayer.addEventListener('focusin', (event) => { const box = boxOf(event.target); if (box && box.id !== txt.selectedId && !txt.drag) selectText(box); });
  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  textsLayer.addEventListener('keydown', (event) => {
    if (inlineField(event.target)) return; // as teclas são do campo de digitar
    const box = boxOf(event.target);
    if (!box || busy) return;
    if (event.key === 'Enter' || event.key === 'F2') { event.preventDefault(); startInlineEdit(box.id); return; }
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); removeText(box); return; }
    const move = ARROWS[event.key];
    if (!move) return;
    event.preventDefault();
    // Um toque anda cerca de 1 px da tela (10 com Shift), seja qual for o zoom.
    const layer = dims(), stepSize = (event.shiftKey ? 10 : 1) / scale;
    box.x = clamp(box.x + move[0] * stepSize / layer.w, 0, 1); box.y = clamp(box.y + move[1] * stepSize / layer.h, 0, 1);
    layoutTexts(); requestRender();
  });
  textsLayer.addEventListener('keyup', (event) => { if (ARROWS[event.key] && !inlineField(event.target)) commitTexts(); });
  // Garante as fontes do site carregadas antes de medir e desenhar; sem isso o canvas usaria a substituta.
  function loadFonts() {
    if (!document.fonts?.load) return Promise.resolve();
    return Promise.all(['700 40px Inter', '700 40px Syne'].map((font) => document.fonts.load(font).catch(() => {})));
  }
  tools.text = {
    enter() { loadTexts(); sizeTextRange(); textChanged(); loadFonts().then(() => { if (active === 'text' && !aborted) textChanged(); }); },
    leave() { txt.edit = null; txt.tap = null; txt.boxes = []; txt.selectedId = null; txt.drag = null; layoutTexts(); },
    sync() { loadTexts(); sizeTextRange(); textChanged(); },
    flush: commitTexts,
    layout: layoutTexts,
    pending: textsPending,
  };

  /* ---------- Desfocar uma área (desfoque ou pixelado) ----------
   * A pessoa marca um retângulo ou pinta com o pincel sobre o que quer esconder; ao soltar, o
   * efeito é gravado na camada como um passo do histórico. Vale para a foto, não para os textos,
   * formas e imagens colocados por cima. */

  const blurArea = $('edBlurArea'), blurDot = $('edBlurDot'), blurAmount = $('edBlurAmount'), blurBrush = $('edBlurBrush');
  const bl = { shape: 'rect', kind: 'blur', amount: 60, brush: 0, stroke: null };

  // Pincelada cheia (para máscaras): um círculo no começo e o traço com pontas redondas.
  function strokePath(x, points, radius) {
    x.lineCap = x.lineJoin = 'round'; x.lineWidth = radius * 2;
    x.beginPath(); x.arc(points[0][0], points[0][1], radius, 0, Math.PI * 2); x.fill();
    x.beginPath(); points.forEach(([px, py], index) => { if (index) x.lineTo(px, py); else x.moveTo(px, py); }); x.stroke();
  }
  /* Cópia reduzida (`f` vezes menor) da caixa `box` com uma folga de `pad` px em volta. Onde a
   * folga passa da borda da foto, a última fileira de pixels é repetida: sem isso, um desfoque
   * feito nela sairia meio transparente na borda e deixaria o original aparecer.
   * `kx` e `ky`: px da cópia por px da foto. */
  function paddedTiny(src, W, H, box, pad, f) {
    const ex = box.x - pad, ey = box.y - pad, ew = box.w + 2 * pad, eh = box.h + 2 * pad;
    const tiny = makeCanvas(Math.ceil(ew / f), Math.ceil(eh / f)), tx = tiny.getContext('2d');
    const tw = tiny.width, th = tiny.height, kx = tw / ew, ky = th / eh;
    const ix0 = Math.max(0, ex), iy0 = Math.max(0, ey), ix1 = Math.min(W, ex + ew), iy1 = Math.min(H, ey + eh);
    const dx0 = (ix0 - ex) * kx, dy0 = (iy0 - ey) * ky, dx1 = (ix1 - ex) * kx, dy1 = (iy1 - ey) * ky;
    tx.imageSmoothingQuality = 'high';
    tx.drawImage(src, ix0, iy0, ix1 - ix0, iy1 - iy0, dx0, dy0, dx1 - dx0, dy1 - dy0);
    const left = clamp(Math.ceil(dx0), 0, tw - 1), right = clamp(Math.floor(dx1), 1, tw);
    if (left > 0) tx.drawImage(tiny, left, 0, 1, th, 0, 0, left, th);
    if (right < tw) tx.drawImage(tiny, right - 1, 0, 1, th, right, 0, tw - right, th);
    const top = clamp(Math.ceil(dy0), 0, th - 1), bottom = clamp(Math.floor(dy1), 1, th);
    if (top > 0) tx.drawImage(tiny, 0, top, tw, 1, 0, 0, tw, top);
    if (bottom < th) tx.drawImage(tiny, 0, bottom - 1, tw, 1, 0, bottom, tw, th - bottom);
    return { tiny, kx, ky };
  }
  // Versão desfocada da caixa `box`: a conta é feita na cópia reduzida (rápida mesmo com raio grande).
  function blurEffect(src, W, H, box, radius) {
    const pad = Math.ceil(radius * 3), f = Math.max(1, radius / 6);
    const { tiny, kx, ky } = paddedTiny(src, W, H, box, pad, f);
    const soft = blurred(tiny, radius / f);
    freeCanvas(tiny);
    const out = makeCanvas(box.w, box.h), x = out.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(soft, pad * kx, pad * ky, box.w * kx, box.h * ky, 0, 0, box.w, box.h);
    freeCanvas(soft);
    return out;
  }
  // Versão pixelada da caixa: reduz para `cols` × `rows` (a média de cada bloco) e amplia sem suavizar.
  function pixelEffect(src, box, cols, rows) {
    const region = makeCanvas(box.w, box.h), x = region.getContext('2d');
    x.drawImage(src, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
    const tiny = scaled(region, cols, rows);
    x.clearRect(0, 0, box.w, box.h);
    x.imageSmoothingEnabled = false;
    x.drawImage(tiny, 0, 0, box.w, box.h);
    freeCanvas(tiny);
    return region;
  }
  /* Devolve uma cópia da camada com a área marcada desfocada ou pixelada (ou null se a área é
   * pequena demais). A intensidade é proporcional à foto, para dar o mesmo efeito em qualquer
   * resolução. No pincel, a troca é feita com uma máscara: borda esfumada no desfoque, blocos
   * inteiros no pixelado. */
  function applyBlur(layer, stroke) {
    const W = layer.w, H = layer.h, M = Math.min(W, H), k = bl.amount / 100, pixel = bl.kind === 'pixel';
    const radius = Math.max(2, M * (0.003 + 0.03 * k)), block = Math.max(2, Math.round(M * (0.005 + 0.045 * k)));
    // No pixelado, um pincel mais fino que o bloco não chegaria a marcar bloco nenhum.
    const brush = stroke.shape === 'brush' ? (pixel ? Math.max(bl.brush, block * 0.6) : bl.brush) : 0;
    const xs = stroke.points.map((p) => p[0]), ys = stroke.points.map((p) => p[1]);
    let x0, y0, x1, y1;
    if (brush) {
      const reach = brush * (pixel ? 1 : 1.75) + 1; // no desfoque, a borda esfumada passa do traço
      x0 = Math.min(...xs) - reach; y0 = Math.min(...ys) - reach; x1 = Math.max(...xs) + reach; y1 = Math.max(...ys) + reach;
    } else {
      x0 = Math.min(xs[0], stroke.to[0]); y0 = Math.min(ys[0], stroke.to[1]); x1 = Math.max(xs[0], stroke.to[0]); y1 = Math.max(ys[0], stroke.to[1]);
    }
    // Blocos sempre na mesma grade da foto: áreas vizinhas pixeladas se encaixam.
    if (pixel) { x0 = Math.floor(x0 / block) * block; y0 = Math.floor(y0 / block) * block; x1 = Math.ceil(x1 / block) * block; y1 = Math.ceil(y1 / block) * block; }
    x0 = clamp(Math.floor(x0), 0, W); y0 = clamp(Math.floor(y0), 0, H); x1 = clamp(Math.ceil(x1), 0, W); y1 = clamp(Math.ceil(y1), 0, H);
    const box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    if (box.w < 2 || box.h < 2) return null;
    const cols = Math.max(1, Math.ceil(box.w / block)), rows = Math.max(1, Math.ceil(box.h / block));
    const effect = pixel ? pixelEffect(layer.canvas, box, cols, rows) : blurEffect(layer.canvas, W, H, box, radius);
    let mask = null;
    if (brush) {
      // Máscara pequena, esticada na hora de usar: no pixelado, um ponto por bloco.
      const ms = Math.min(1, 1024 / Math.max(box.w, box.h));
      const drawn = pixel ? makeCanvas(cols, rows) : makeCanvas(box.w * ms, box.h * ms);
      const mx = drawn.getContext('2d', { willReadFrequently: true });
      mx.scale(drawn.width / box.w, drawn.height / box.h); mx.translate(-box.x, -box.y);
      mx.fillStyle = mx.strokeStyle = '#fff';
      strokePath(mx, stroke.points, brush);
      if (pixel) {
        const image = mx.getImageData(0, 0, drawn.width, drawn.height);
        for (let i = 3; i < image.data.length; i += 4) image.data[i] = image.data[i] > 60 ? 255 : 0;
        mx.putImageData(image, 0, 0);
        mask = drawn;
      } else {
        mask = blurred(drawn, Math.max(1, brush * 0.25 * drawn.width / box.w));
        freeCanvas(drawn);
      }
    }
    const out = copyCanvas(layer.canvas), ox = out.getContext('2d');
    if (mask) {
      // original × (1 − máscara) + efeito × máscara: apaga pela máscara e soma o efeito recortado por ela.
      const ex = effect.getContext('2d');
      ex.imageSmoothingEnabled = ox.imageSmoothingEnabled = !pixel;
      ex.globalCompositeOperation = 'destination-in'; ex.drawImage(mask, 0, 0, box.w, box.h);
      ox.globalCompositeOperation = 'destination-out'; ox.drawImage(mask, box.x, box.y, box.w, box.h);
      ox.globalCompositeOperation = 'lighter';
      freeCanvas(mask);
    } else { ox.clearRect(box.x, box.y, box.w, box.h); }
    ox.drawImage(effect, box.x, box.y);
    freeCanvas(effect);
    return out;
  }
  function moveBlurDot(event) {
    if (bl.shape !== 'brush') { blurDot.hidden = true; return; }
    const area = wrap.getBoundingClientRect(), size = bl.brush * 2 * scale;
    blurDot.hidden = false;
    blurDot.style.width = blurDot.style.height = `${size}px`;
    blurDot.style.transform = `translate(${event.clientX - area.left - size / 2}px, ${event.clientY - area.top - size / 2}px)`;
  }
  blurArea.addEventListener('pointerdown', (event) => {
    if (busy || bl.stroke || !cur() || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    try { blurArea.setPointerCapture(event.pointerId); } catch { /* segue sem captura */ }
    const point = spotPoint(event);
    bl.stroke = { id: event.pointerId, shape: bl.shape, points: [point], to: point, dead: false };
    moveBlurDot(event); requestRender();
  }, { signal });
  blurArea.addEventListener('pointermove', (event) => {
    moveBlurDot(event);
    const stroke = bl.stroke;
    if (!stroke || event.pointerId !== stroke.id) return;
    if (pinch) stroke.dead = true; // virou pinça de zoom: a marcação não vale
    const point = spotPoint(event);
    if (stroke.shape === 'rect') { stroke.to = point; requestRender(); return; }
    const last = stroke.points[stroke.points.length - 1];
    if (Math.hypot(point[0] - last[0], point[1] - last[1]) < bl.brush / 4) return;
    stroke.points.push(point); requestRender();
  }, { signal });
  blurArea.addEventListener('pointerup', (event) => {
    const stroke = bl.stroke;
    if (!stroke || event.pointerId !== stroke.id) return;
    bl.stroke = null;
    if (event.pointerType !== 'mouse') blurDot.hidden = true;
    if (stroke.dead || pinch) { requestRender(); return; }
    if (stroke.shape === 'rect' && (Math.abs(stroke.to[0] - stroke.points[0][0]) * scale < 4 || Math.abs(stroke.to[1] - stroke.points[0][1]) * scale < 4)) {
      requestRender(); setStatus('Arraste sobre a imagem para marcar a área que quer esconder.');
      return;
    }
    const entry = cur();
    let out = null;
    try { out = applyBlur(entry.layer, stroke); } catch { out = null; }
    if (!out) { requestRender(); setStatus('Não foi possível aplicar o efeito nessa área. Tente marcar uma área menor.', true); return; }
    setStatus();
    const next = newLayer(out);
    next.faces = entry.layer.faces; // mesma geometria: o Retoque não precisa procurar os rostos de novo
    commit(next, entry.bg); // cada área marcada é um passo de desfazer
  }, { signal });
  const dropBlurStroke = () => { if (bl.stroke) { bl.stroke = null; requestRender(); } };
  blurArea.addEventListener('pointercancel', dropBlurStroke, { signal });
  blurArea.addEventListener('lostpointercapture', dropBlurStroke, { signal });
  blurArea.addEventListener('pointerleave', () => { if (!bl.stroke) blurDot.hidden = true; }, { signal });
  // Marcação em andamento, por cima da prévia (k: px da prévia por px da imagem).
  function paintBlurMark(x, k) {
    const stroke = bl.stroke;
    if (!stroke || active !== 'blur') return;
    x.save();
    x.strokeStyle = x.fillStyle = 'rgba(184, 245, 90, .45)';
    if (stroke.shape === 'rect') {
      const [ax, ay] = stroke.points[0], [bx, by] = stroke.to;
      const rx = Math.min(ax, bx) * k, ry = Math.min(ay, by) * k, rw = Math.abs(ax - bx) * k, rh = Math.abs(ay - by) * k;
      x.fillRect(rx, ry, rw, rh);
      x.strokeStyle = '#fff'; x.lineWidth = Math.max(1, k / scale); // cerca de 1 px na tela
      x.strokeRect(rx, ry, rw, rh);
    } else {
      x.lineCap = x.lineJoin = 'round'; x.lineWidth = bl.brush * 2 * k;
      x.beginPath();
      if (stroke.points.length === 1) { x.arc(stroke.points[0][0] * k, stroke.points[0][1] * k, bl.brush * k, 0, Math.PI * 2); x.fill(); }
      else { stroke.points.forEach(([px, py], index) => { if (index) x.lineTo(px * k, py * k); else x.moveTo(px * k, py * k); }); x.stroke(); }
    }
    x.restore();
  }
  function syncBlur() {
    const layer = cur()?.layer;
    if (!layer || active !== 'blur') return;
    const side = Math.min(layer.w, layer.h);
    setPressed($('edBlurShape'), 'shape', bl.shape);
    setPressed($('edBlurKind'), 'kind', bl.kind);
    blurAmount.value = String(bl.amount); $('edBlurAmountVal').textContent = `${bl.amount}%`;
    blurBrush.max = String(Math.max(16, Math.round(side * 0.25)));
    // Primeiro uso: pincel proporcional à foto.
    bl.brush = clamp(bl.brush || Math.round(side * 0.05), 4, Number(blurBrush.max));
    blurBrush.value = String(bl.brush); $('edBlurBrushVal').textContent = `${bl.brush} px`;
    $('edBlurBrushGroup').hidden = bl.shape !== 'brush';
    $('edBlurHint').textContent = bl.shape === 'rect'
      ? 'Arraste sobre a imagem para marcar um retângulo em volta do rosto, da placa ou do dado. Ao soltar, o efeito é aplicado.'
      : 'Pinte sobre o que quer esconder. Ao soltar, o efeito é aplicado. Dá para passar mais de uma vez.';
    blurArea.hidden = false;
    if (bl.shape !== 'brush') blurDot.hidden = true;
    window.updateAllRangeFills?.();
  }
  $('edBlurShape').addEventListener('click', (event) => {
    const shape = event.target.closest('[data-shape]')?.dataset.shape;
    if (!shape || busy) return;
    bl.shape = shape; bl.stroke = null; syncBlur(); requestRender();
  }, { signal });
  $('edBlurKind').addEventListener('click', (event) => {
    const kind = event.target.closest('[data-kind]')?.dataset.kind;
    if (!kind || busy) return;
    bl.kind = kind; syncBlur();
  }, { signal });
  blurAmount.addEventListener('input', () => { bl.amount = Number(blurAmount.value) || 60; syncBlur(); }, { signal });
  blurBrush.addEventListener('input', () => { bl.brush = Number(blurBrush.value) || 4; syncBlur(); }, { signal });
  tools.blur = {
    enter() { bl.stroke = null; syncBlur(); },
    leave() { bl.stroke = null; blurArea.hidden = true; blurDot.hidden = true; },
    sync() { bl.stroke = null; syncBlur(); },
  };

  /* ---------- Desenho, anotações, adesivos e imagens por cima (camada viva, como os textos) ----------
   * Cada objeto fica guardado junto do estado no histórico: centro em frações da imagem, largura,
   * altura e espessura em frações do lado menor (não mudam ao girar 90° nem ao redimensionar) e
   * ângulo em graus. Linha e seta são um comprimento (w) num ângulo. O traço à mão guarda os pontos
   * em frações da própria caixa (de -0,5 a 0,5), então acompanha mover, girar e esticar. A imagem
   * por cima guarda só o número da figura; o canvas dela fica em `obImages`. Tudo só é fundido na
   * foto ao exportar (ou ao endireitar em ângulo livre). A ordem da lista é a ordem das camadas.
   * As abas Desenho e Adesivos usam o mesmo mecanismo: com uma delas aberta, `ob.items` é a cópia
   * de trabalho e só os objetos daquela aba ganham caixa. */

  const objsLayer = $('edObjs'), drawArea = $('edDraw');
  const OVERLAY_MAX = 2048;                // maior lado guardado de uma imagem por cima
  const OBJ_MAX = 3;                       // maior largura ou altura, em vezes o lado menor
  const STROKE_MAX = 0.08;                 // maior espessura do traço, em fração do lado menor
  const EMOJI_FONT = '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
  const OBJ_NAMES = { rect: 'Retângulo', ellipse: 'Elipse', line: 'Linha', arrow: 'Seta', bubble: 'Balão de fala', marker: 'Marcador numerado', path: 'Traço à mão', image: 'Imagem por cima', emoji: 'Adesivo' };
  // `draw`: desenho à mão ligado ('pen' ou 'hl'); `pen` e `hl` guardam a cor e a espessura de cada um.
  const ob = {
    items: [], selectedId: null, drag: null, uid: 0, els: new Map(), draw: null, stroke: null, edit: null, tap: null,
    pen: { color: '#ff3b30', width: 0.008 }, hl: { color: '#ffe600', width: 0.045 },
  };
  const obImages = new Map();              // número da figura → canvas
  let obImageUid = 0;
  const isLine = (o) => o.kind === 'line' || o.kind === 'arrow';
  const keepsRatio = (o) => o.kind === 'image' || o.kind === 'emoji' || o.kind === 'marker';
  const obGroup = (o) => (o.kind === 'image' || o.kind === 'emoji' ? 'overlay' : 'shapes');
  const obActive = () => active === 'shapes' || active === 'overlay';
  const selectedObj = () => ob.items.find((o) => o.id === ob.selectedId) || null;
  const rotVec = (x, y, degrees) => { const r = degrees * Math.PI / 180, c = Math.cos(r), s = Math.sin(r); return [x * c - y * s, x * s + y * c]; };
  // Cor clara? (decide se o número do marcador sai preto ou branco)
  const lightColor = (hex) => { const n = parseInt(hex.slice(1), 16); return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 160; };

  // Texto do balão: a letra é a maior que cabe no corpo (largura e altura), então acompanha o tamanho.
  function bubbleText(o, w, h, line) {
    const lines = (o.text || ' ').split('\n'), body = h * 0.8;
    measureCtx.font = `${FONTS.inter.weight} 100px ${FONTS.inter.family}`;
    const widest = Math.max(1, ...lines.map((item) => measureCtx.measureText(item).width));
    return { lines, body, size: Math.max(1, Math.min(body * 0.74 / (lines.length * 1.2), (w * 0.84 - line) * 100 / widest)) };
  }
  // O mesmo desenho serve à prévia e ao arquivo final.
  function drawObj(x, o, W, H) {
    const side = Math.min(W, H), w = o.w * side, h = o.h * side, line = o.width * side;
    x.save();
    x.translate(o.x * W, o.y * H); x.rotate(o.angle * Math.PI / 180);
    if (o.kind === 'image') {
      const image = obImages.get(o.img);
      if (image) { x.globalAlpha = o.opacity; x.imageSmoothingQuality = 'high'; x.drawImage(image, -w / 2, -h / 2, w, h); }
    } else if (o.kind === 'emoji') {
      x.globalAlpha = o.opacity; x.font = `${h * 0.82}px ${EMOJI_FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#000';
      x.fillText(o.text, 0, h * 0.05);
    } else if (o.kind === 'path') {
      // Marca-texto: traço largo e translúcido, que deixa ler o que está embaixo.
      if (o.hl) x.globalAlpha = 0.45;
      x.strokeStyle = o.color; x.lineWidth = line; x.lineCap = x.lineJoin = 'round';
      x.beginPath();
      for (let i = 0; i < o.pts.length; i += 2) { if (i) x.lineTo(o.pts[i] * w, o.pts[i + 1] * h); else x.moveTo(o.pts[i] * w, o.pts[i + 1] * h); }
      if (o.pts.length === 2) x.lineTo(o.pts[0] * w + 0.01, o.pts[1] * h); // um toque só vira um ponto
      x.stroke();
    } else if (o.kind === 'marker') {
      x.beginPath(); x.arc(0, 0, h / 2, 0, Math.PI * 2); x.fillStyle = o.color; x.fill();
      x.fillStyle = lightColor(o.color) ? '#111111' : '#ffffff';
      x.font = `${FONTS.inter.weight} ${h * (o.n > 99 ? 0.4 : o.n > 9 ? 0.5 : 0.6)}px ${FONTS.inter.family}`; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.fillText(String(o.n), 0, h * 0.04);
    } else if (o.kind === 'bubble') {
      // Corpo de cantos redondos com o bico embaixo, à esquerda; o texto se ajusta ao corpo.
      const tail = h * 0.2, body = h - tail, left = -w / 2, right = w / 2, top = -h / 2, bottom = top + body, r = Math.min(w, body) * 0.24;
      x.beginPath();
      x.moveTo(left + r, top); x.arcTo(right, top, right, bottom, r); x.arcTo(right, bottom, left, bottom, r);
      x.lineTo(left + w * 0.4, bottom); x.lineTo(left + w * 0.18, h / 2); x.lineTo(left + w * 0.22, bottom);
      x.arcTo(left, bottom, left, top, r); x.arcTo(left, top, right, top, r); x.closePath();
      if (o.fill) { x.fillStyle = o.fillColor; x.fill(); }
      if (line > 0) { x.strokeStyle = o.color; x.lineWidth = line; x.lineJoin = 'round'; x.stroke(); }
      if (o.text.trim()) {
        const fit = bubbleText(o, w, h, line);
        x.fillStyle = o.color; x.font = `${FONTS.inter.weight} ${fit.size}px ${FONTS.inter.family}`; x.textAlign = 'center'; x.textBaseline = 'middle';
        fit.lines.forEach((item, index) => x.fillText(item, 0, top + body / 2 + (index - (fit.lines.length - 1) / 2) * fit.size * 1.2));
      }
    } else if (isLine(o)) {
      // Seta: o traço para dentro da ponta, que é um triângulo cheio.
      const head = o.kind === 'arrow' ? Math.min(w * 0.6, Math.max(line * 4, side * 0.012)) : 0;
      x.strokeStyle = x.fillStyle = o.color; x.lineWidth = line; x.lineCap = head ? 'butt' : 'round';
      x.beginPath(); x.moveTo(-w / 2, 0); x.lineTo(w / 2 - head * 0.8, 0); x.stroke();
      if (head) { x.beginPath(); x.moveTo(w / 2, 0); x.lineTo(w / 2 - head, -head * 0.55); x.lineTo(w / 2 - head, head * 0.55); x.closePath(); x.fill(); }
    } else {
      x.beginPath();
      if (o.kind === 'ellipse') x.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2); else x.rect(-w / 2, -h / 2, w, h);
      if (o.fill) { x.fillStyle = o.fillColor; x.fill(); }
      x.strokeStyle = o.color; x.lineWidth = line; x.lineJoin = 'miter'; x.stroke();
    }
    x.restore();
  }
  function drawObjs(x, objs, W, H) { for (const o of objs) drawObj(x, o, W, H); }

  // Recorte (e moldura, com uma área maior que a foto): os objetos acompanham a imagem; some o
  // que ficar inteiro fora da área.
  function cropObjs(objs, W, H, r) {
    const side = Math.min(W, H), k = side / Math.min(r.w, r.h);
    return objs.map((o) => {
      const cx = o.x * W - r.x, cy = o.y * H - r.y, reach = Math.hypot(o.w, isLine(o) ? o.width : o.h) * side / 2;
      if (cx + reach < 0 || cy + reach < 0 || cx - reach > r.w || cy - reach > r.h) return null;
      return Object.freeze({ ...o, x: cx / r.w, y: cy / r.h, w: Math.min(OBJ_MAX, o.w * k), h: Math.min(OBJ_MAX, o.h * k), width: Math.min(STROKE_MAX, o.width * k) });
    }).filter(Boolean);
  }
  // Giro de 90° e espelho. Formas são simétricas e imagens, adesivos, balões e números não são
  // espelhados (como os textos): basta mudar posição e ângulo. Linha e seta têm direção, então o
  // espelho a inverte; o traço à mão é espelhado ponto a ponto.
  function turnObjs(objs, kind) {
    const mirror = (o, axis) => (o.pts ? o.pts.map((v, index) => (index % 2 === axis ? -v : v)) : o.pts);
    return objs.map((o) => Object.freeze(
      kind === 'right' ? { ...o, x: 1 - o.y, y: o.x, angle: normAngle(o.angle + 90) }
      : kind === 'left' ? { ...o, x: o.y, y: 1 - o.x, angle: normAngle(o.angle - 90) }
      : kind === 'flipH' ? { ...o, x: 1 - o.x, angle: normAngle(isLine(o) ? 180 - o.angle : -o.angle), pts: mirror(o, 0) }
      : { ...o, y: 1 - o.y, angle: normAngle(-o.angle), pts: mirror(o, 1) }));
  }
  // Fecha as imagens por cima que nenhum passo do histórico (nem a cópia de trabalho) usa mais.
  function sweepObjImages() {
    if (!obImages.size) return;
    const live = new Set();
    for (const entry of hist.entries) for (const o of entry.objs) if (o.img) live.add(o.img);
    for (const o of ob.items) if (o.img) live.add(o.img);
    for (const [id, image] of obImages) if (!live.has(id)) { freeCanvas(image); obImages.delete(id); }
  }

  /* Cópia de trabalho e histórico */
  function loadObjs() {
    ob.items = (cur()?.objs || []).map((o) => ({ ...o }));
    const picked = selectedObj();
    if (!picked || obGroup(picked) !== active) ob.selectedId = null;
  }
  const objSnapshot = () => ob.items.map((o) => Object.freeze({ ...o }));
  const objsPending = () => obActive() && !!cur() && JSON.stringify(ob.items) !== JSON.stringify(cur().objs);
  // Grava a lista atual como um passo (a camada é a mesma: não gasta memória).
  function commitObjs() {
    if (busy || !objsPending()) return;
    const entry = cur();
    commit(entry.layer, entry.bg, entry.texts, objSnapshot());
  }

  function layoutObjs() {
    const layer = cur()?.layer, keep = new Set();
    if (layer && obActive()) {
      const side = Math.min(layer.w, layer.h);
      for (const o of ob.items) {
        if (obGroup(o) !== active) continue;
        let el = ob.els.get(o.id);
        if (!el) {
          el = document.createElement('div');
          el.className = isLine(o) ? 'ed-obj ed-obj-line' : 'ed-obj'; el.tabIndex = 0; el.dataset.id = String(o.id);
          el.setAttribute('role', 'button'); el.setAttribute('data-ah-label', OBJ_NAMES[o.kind]);
          el.setAttribute('aria-label', `${OBJ_NAMES[o.kind]}. Arraste para mover; as setas do teclado também movem e Delete exclui.`);
          // Linha e seta: uma alça em cada ponta. As outras: tamanho no canto e giro em cima, como no texto.
          el.innerHTML = isLine(o)
            ? '<span class="ed-text-grip ed-obj-end ed-obj-end-a" data-grip="a"></span><span class="ed-text-grip ed-obj-end ed-obj-end-b" data-grip="b"></span>'
            : '<span class="ed-text-grip ed-text-rotate" data-grip="rotate"></span><span class="ed-text-grip ed-text-scale" data-grip="size"></span>';
          objsLayer.append(el); ob.els.set(o.id, el);
        }
        // A caixa da linha tem pelo menos 28 px de altura na tela, para dar para pegar.
        const w = o.w * side, h = isLine(o) ? Math.max(o.width * side, 28 / scale) : o.h * side;
        el.style.width = `${w * scale}px`; el.style.height = `${h * scale}px`;
        el.style.transform = `translate(${(o.x * layer.w - w / 2) * scale}px, ${(o.y * layer.h - h / 2) * scale}px) rotate(${o.angle}deg)`;
        el.classList.toggle('selected', o.id === ob.selectedId);
        if (ob.edit?.id === o.id) {
          // O campo de digitar cobre o corpo do balão e acompanha a letra do canvas.
          const field = ob.edit.area, fit = bubbleText(o, w, h, o.width * side);
          field.style.height = `${fit.body * scale}px`;
          field.style.font = `${FONTS.inter.weight} ${fit.size * scale}px/1.2 ${FONTS.inter.family}`;
          field.style.paddingTop = `${Math.max(0, (fit.body - fit.lines.length * fit.size * 1.2) / 2 * scale - 2)}px`;
          field.style.caretColor = o.color;
        }
        keep.add(o.id);
      }
    }
    for (const [id, el] of ob.els) if (!keep.has(id)) { el.remove(); ob.els.delete(id); }
  }
  function syncObjPanel() {
    const o = selectedObj(), layer = cur()?.layer;
    if (!layer || !obActive()) return;
    const side = Math.min(layer.w, layer.h), any = ob.items.some((item) => obGroup(item) === active);
    if (active === 'shapes') {
      // Com o desenho à mão ligado, os campos valem para o pincel; senão, para o objeto selecionado.
      const pen = ob.draw ? ob[ob.draw] : null, target = pen || o;
      $('edShapeAdd').querySelectorAll('[data-shape]').forEach((button) => {
        const on = button.dataset.shape === ob.draw;
        button.classList.toggle('active', on);
        if (button.dataset.shape === 'pen' || button.dataset.shape === 'hl') button.setAttribute('aria-pressed', String(on));
      });
      drawArea.hidden = !ob.draw;
      $('edShapeFields').hidden = !target; $('edShapeActions').hidden = !o || !!pen;
      $('edShapeHint').textContent = pen
        ? (ob.draw === 'hl' ? 'Marca-texto ligado: passe sobre o que quer destacar. Cada traço vira um objeto que dá para mover ou excluir. Clique de novo no botão para parar.'
          : 'Pincel ligado: desenhe sobre a imagem. Cada traço vira um objeto que dá para mover ou excluir. Clique de novo no botão para parar.')
        : !o ? (any ? 'Clique num desenho da imagem para editar.' : 'Escolha o que adicionar: a forma aparece no meio da imagem e continua editável depois.')
        : isLine(o) ? 'Na imagem: arraste para mover e puxe as pontas para mudar o comprimento e a direção.'
        : o.kind === 'bubble' ? 'Na imagem: dois cliques (ou dois toques) no balão para digitar ali mesmo. Arraste para mover, puxe a alça do canto para mudar o tamanho e a de cima para girar.'
        : o.kind === 'marker' ? 'Na imagem: arraste o número para o lugar e puxe a alça do canto para mudar o tamanho. O próximo marcador já vem com o número seguinte.'
        : 'Na imagem: arraste para mover, puxe a alça do canto para mudar o tamanho (com Shift, mantém a proporção) e a de cima para girar.';
      if (!target) return;
      const range = $('edShapeWidth');
      range.min = !pen && o.kind === 'bubble' ? '0' : '1';
      range.max = String(Math.max(8, Math.round(side * STROKE_MAX)));
      const px = clamp(Math.round(target.width * side), Number(range.min), Number(range.max));
      range.value = String(px); $('edShapeWidthVal').textContent = `${px} px`;
      setColor('edShapeColor', target.color);
      $('edShapeColorLabel').textContent = pen ? 'Cor' : o.kind === 'marker' ? 'Cor do marcador' : o.kind === 'bubble' ? 'Cor do texto e do contorno' : 'Cor do traço';
      $('edShapeWidthGroup').hidden = !pen && o.kind === 'marker';
      const fills = !pen && (o.kind === 'rect' || o.kind === 'ellipse' || o.kind === 'bubble');
      $('edShapeFillRow').hidden = !fills;
      if (fills) { $('edShapeFill').checked = o.fill; setColor('edShapeFillColor', o.fillColor); $('edShapeFillColor').disabled = !o.fill; }
      const bubble = !pen && o.kind === 'bubble';
      $('edBubbleGroup').hidden = !bubble;
      if (bubble && $('edBubbleText').value !== o.text) $('edBubbleText').value = o.text;
    } else {
      $('edOverlayFields').hidden = !o;
      $('edOverlayHint').textContent = !o
        ? (any ? 'Clique num adesivo ou numa imagem colocada por cima para editar.' : 'Escolha um adesivo ou envie um logo ou outra foto: fica por cima da imagem e continua editável depois.')
        : 'Na imagem: arraste para mover, puxe a alça do canto para mudar o tamanho e a de cima para girar.';
      if (!o) return;
      const percent = Math.round(o.opacity * 100);
      $('edOverlayOpacity').value = String(percent); $('edOverlayOpacityVal').textContent = `${percent}%`;
    }
    window.updateAllRangeFills?.();
  }
  // Subir e descer ficam apagados quando o objeto já está no topo ou no fundo da pilha.
  function syncObjActions() {
    const at = ob.items.indexOf(selectedObj()), last = ob.items.length - 1;
    panels.querySelectorAll('[data-obj-act]').forEach((button) => {
      const act = button.dataset.objAct;
      button.disabled = at < 0 || ((act === 'up' || act === 'front') && at === last) || ((act === 'down' || act === 'back') && at === 0);
    });
  }
  function objChanged() { layoutObjs(); syncObjPanel(); syncObjActions(); updateUI(); requestRender(); }
  function selectObj(o) { ob.selectedId = o ? o.id : null; objChanged(); }
  // `select`: o objeto novo fica selecionado (no desenho à mão não, para o pincel seguir valendo).
  function addObj(props, select = true) {
    // Cada objeto novo nasce um pouco deslocado do anterior, para não ficarem empilhados.
    const count = ob.items.filter((item) => obGroup(item) === active).length % 6;
    const o = {
      id: 0, kind: 'rect', x: clamp(0.5 + count * 0.04, 0.05, 0.95), y: clamp(0.5 + count * 0.04, 0.05, 0.95), w: 0.4, h: 0.28, angle: 0,
      color: '#ff3b30', width: 0, fill: false, fillColor: '#ffffff', img: 0, opacity: 1, text: '', n: 0, pts: null, hl: false, ...props,
    };
    o.id = ++ob.uid;
    ob.items.push(o);
    ob.selectedId = select ? o.id : null;
    objChanged();
    commitObjs();
    if (select) ob.els.get(o.id)?.focus({ preventScroll: true }); // setas e Delete já valem para o objeto novo
  }
  function removeObj(o) {
    if (!o || busy) return;
    ob.items = ob.items.filter((item) => item !== o);
    ob.selectedId = null;
    objChanged();
    commitObjs();
  }
  // Enquanto a pessoa mexe, só a prévia muda; ao soltar (evento change), entra no histórico.
  const editObj = (change, done = false) => {
    const o = selectedObj();
    if (!o || busy) return;
    change(o); objChanged();
    if (done) commitObjs();
  };
  const nextMarker = () => Math.max(0, ...ob.items.filter((item) => item.kind === 'marker').map((item) => item.n)) + 1;
  // Duplicar, subir, descer, trazer para frente, mandar para trás e excluir: valem para qualquer objeto das duas abas.
  panels.addEventListener('click', (event) => {
    const act = event.target.closest('[data-obj-act]')?.dataset.objAct, o = selectedObj();
    if (!act || !o || busy || !obActive()) return;
    if (act === 'remove') { removeObj(o); return; }
    if (act === 'dup') {
      addObj({ ...o, x: clamp(o.x + 0.04, 0, 1), y: clamp(o.y + 0.04, 0, 1), n: o.kind === 'marker' ? nextMarker() : o.n });
      return;
    }
    // A ordem da lista é a ordem das camadas: o último é desenhado por cima de todos.
    const at = ob.items.indexOf(o);
    ob.items = ob.items.filter((item) => item !== o);
    if (act === 'front') ob.items.push(o);
    else if (act === 'back') ob.items.unshift(o);
    else ob.items.splice(clamp(at + (act === 'up' ? 1 : -1), 0, ob.items.length), 0, o); // uma posição por vez
    objChanged();
    commitObjs();
  }, { signal });

  /* Painel do desenho */
  function setDraw(mode) {
    ob.draw = mode; ob.stroke = null;
    if (mode) ob.selectedId = null;
    objChanged();
  }
  $('edShapeAdd').addEventListener('click', (event) => {
    const kind = event.target.closest('[data-shape]')?.dataset.shape;
    if (!kind || busy || !cur() || active !== 'shapes') return;
    if (kind === 'pen' || kind === 'hl') { setDraw(ob.draw === kind ? null : kind); return; }
    const shapes = ob.items.filter((item) => obGroup(item) === 'shapes' && item.kind !== 'path');
    const last = selectedObj() || shapes[shapes.length - 1], same = [...shapes].reverse().find((item) => item.kind === kind);
    const side = Math.min(dims().w, dims().h), thin = clamp(0.012, Math.min(STROKE_MAX, 2 / side), STROKE_MAX);
    if (ob.draw) setDraw(null);
    if (kind === 'marker') addObj({ kind, w: same?.w || 0.09, h: same?.h || 0.09, color: same?.color || '#ff3b30', n: nextMarker() });
    else if (kind === 'bubble') addObj({ kind, w: 0.46, h: 0.32, text: 'Olá!', color: same?.color || '#111111', fill: true, fillColor: same?.fillColor || '#ffffff', width: same ? same.width : thin / 2 });
    else {
      const line = kind === 'line' || kind === 'arrow', from = last && last.kind !== 'bubble' && last.kind !== 'marker' ? last : null;
      addObj({ kind, h: line ? 0 : 0.28, color: from?.color || '#ff3b30', fillColor: from?.fillColor || '#ffffff', width: from?.width || thin });
    }
  }, { signal });
  $('edShapeColor').addEventListener('input', () => {
    if (ob.draw) { ob[ob.draw].color = $('edShapeColor').value; return; }
    editObj((o) => { o.color = $('edShapeColor').value; });
  }, { signal });
  $('edShapeColor').addEventListener('change', () => commitObjs(), { signal });
  $('edShapeWidth').addEventListener('input', () => {
    const width = clamp((Number($('edShapeWidth').value) || 0) / Math.min(dims().w, dims().h), 0, STROKE_MAX);
    if (ob.draw) { ob[ob.draw].width = width; syncObjPanel(); return; }
    editObj((o) => { o.width = width; });
  }, { signal });
  $('edShapeWidth').addEventListener('change', () => commitObjs(), { signal });
  $('edShapeFill').addEventListener('change', () => editObj((o) => { o.fill = $('edShapeFill').checked; }, true), { signal });
  $('edShapeFillColor').addEventListener('input', () => editObj((o) => { o.fillColor = $('edShapeFillColor').value; }), { signal });
  $('edShapeFillColor').addEventListener('change', () => commitObjs(), { signal });
  $('edBubbleText').addEventListener('input', () => editObj((o) => { o.text = $('edBubbleText').value; }), { signal });
  $('edBubbleText').addEventListener('change', () => commitObjs(), { signal });

  /* Desenho à mão (pincel e marca-texto): a área por cima da imagem recebe o traço; ao soltar,
   * ele vira um objeto com os pontos guardados em frações da própria caixa. */
  drawArea.addEventListener('pointerdown', (event) => {
    if (busy || ob.stroke || !ob.draw || !cur() || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    try { drawArea.setPointerCapture(event.pointerId); } catch { /* segue sem captura */ }
    ob.stroke = { id: event.pointerId, points: [spotPoint(event)], dead: false };
    requestRender();
  }, { signal });
  drawArea.addEventListener('pointermove', (event) => {
    const stroke = ob.stroke;
    if (!stroke || event.pointerId !== stroke.id) return;
    if (pinch) stroke.dead = true; // virou pinça de zoom: o traço não vale
    const point = spotPoint(event), last = stroke.points[stroke.points.length - 1];
    // Um ponto a cada 2 px da tela basta; 1500 pontos é o teto de um traço.
    if (Math.hypot(point[0] - last[0], point[1] - last[1]) * scale < 2 || stroke.points.length >= 1500) return;
    stroke.points.push(point); requestRender();
  }, { signal });
  drawArea.addEventListener('pointerup', (event) => {
    const stroke = ob.stroke;
    if (!stroke || event.pointerId !== stroke.id) return;
    ob.stroke = null;
    if (stroke.dead || pinch || !ob.draw) { requestRender(); return; }
    const layer = dims(), side = Math.min(layer.w, layer.h), pen = ob[ob.draw];
    const xs = stroke.points.map((p) => p[0]), ys = stroke.points.map((p) => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(1, Math.max(...xs) - x0), h = Math.max(1, Math.max(...ys) - y0);
    const cx = x0 + (Math.max(...xs) - x0) / 2, cy = y0 + (Math.max(...ys) - y0) / 2;
    const pts = stroke.points.flatMap(([px, py]) => [Math.round((px - cx) / w * 1e4) / 1e4, Math.round((py - cy) / h * 1e4) / 1e4]);
    addObj({ kind: 'path', x: cx / layer.w, y: cy / layer.h, w: w / side, h: h / side, pts, hl: ob.draw === 'hl', color: pen.color, width: pen.width }, false);
  }, { signal });
  const dropDrawStroke = () => { if (ob.stroke) { ob.stroke = null; requestRender(); } };
  drawArea.addEventListener('pointercancel', dropDrawStroke, { signal });
  drawArea.addEventListener('lostpointercapture', dropDrawStroke, { signal });
  // Traço em andamento, por cima da prévia (k: px da prévia por px da imagem), já com a cara final.
  function paintDrawStroke(x, k) {
    const stroke = ob.stroke;
    if (!stroke || !ob.draw || active !== 'shapes') return;
    const layer = dims(), pen = ob[ob.draw];
    x.save();
    if (ob.draw === 'hl') x.globalAlpha = 0.45;
    x.strokeStyle = pen.color; x.lineWidth = pen.width * Math.min(layer.w, layer.h) * k; x.lineCap = x.lineJoin = 'round';
    x.beginPath();
    stroke.points.forEach(([px, py], index) => { if (index) x.lineTo(px * k, py * k); else x.moveTo(px * k, py * k); });
    if (stroke.points.length === 1) x.lineTo(stroke.points[0][0] * k + 0.01, stroke.points[0][1] * k);
    x.stroke();
    x.restore();
  }

  /* Painel dos adesivos e da imagem por cima */
  $('edEmojis').addEventListener('click', (event) => {
    const text = event.target.closest('[data-emoji]')?.dataset.emoji;
    if (!text || busy || !cur() || active !== 'overlay') return;
    const last = [...ob.items].reverse().find((item) => item.kind === 'emoji');
    addObj({ kind: 'emoji', text, w: last?.w || 0.2, h: last?.h || 0.2 });
  }, { signal });
  $('edOverlayPick').addEventListener('click', () => { if (!busy) $('edOverlayFile').click(); }, { signal });
  $('edOverlayFile').addEventListener('change', async () => {
    const picked = $('edOverlayFile').files[0]; $('edOverlayFile').value = '';
    if (!picked || busy || !cur()) return;
    try {
      const bitmap = await createImageBitmap(picked, { imageOrientation: 'from-image' });
      // Guardada reduzida: por cima da foto ela não precisa da resolução inteira.
      const factor = Math.min(1, OVERLAY_MAX / Math.max(bitmap.width, bitmap.height));
      const image = scaled(bitmap, bitmap.width * factor, bitmap.height * factor);
      bitmap.close();
      if (aborted || busy || active !== 'overlay') { freeCanvas(image); return; }
      const img = ++obImageUid, ratio = image.width / image.height;
      obImages.set(img, image);
      setStatus();
      // Começa com metade do lado menor da foto, na proporção da figura.
      addObj({ kind: 'image', img, w: ratio >= 1 ? 0.5 : 0.5 * ratio, h: ratio >= 1 ? 0.5 / ratio : 0.5 });
    } catch { setStatus('Não foi possível abrir essa imagem. Use PNG, JPG ou WebP.', true); }
  }, { signal });
  $('edOverlayOpacity').addEventListener('input', () => editObj((o) => { o.opacity = clamp((Number($('edOverlayOpacity').value) || 100) / 100, 0.05, 1); }), { signal });
  $('edOverlayOpacity').addEventListener('change', () => commitObjs(), { signal });

  /* Arrastar, redimensionar e girar na imagem. O tamanho é puxado pelo canto de baixo à direita
   * com o canto oposto parado, já contando o giro da caixa; na linha e na seta, cada ponta é
   * puxada com a outra parada. */
  /* Balão: dois cliques (ou dois toques) abrem um campo por cima dele para digitar ali mesmo,
   * como nos textos. A letra visível continua sendo a do canvas; o campo só mostra o cursor. */
  function startBubbleEdit(id) {
    const o = ob.items.find((item) => item.id === id), el = ob.els.get(id);
    if (!o || o.kind !== 'bubble' || !el || busy || ob.edit) return;
    const field = document.createElement('textarea');
    field.className = 'ed-text-edit'; field.maxLength = 200; field.wrap = 'off'; field.spellcheck = false;
    field.setAttribute('aria-label', 'Texto do balão. Esc ou Ctrl+Enter para concluir.');
    field.setAttribute('data-ah-mask', '');
    field.value = o.text;
    field.addEventListener('input', () => {
      const now = ob.items.find((item) => item.id === id);
      if (!now) return;
      now.text = field.value; objChanged(); // o campo do painel acompanha (syncObjPanel)
    }, { signal });
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
        event.preventDefault(); event.stopPropagation();
        endBubbleEdit();
        ob.els.get(id)?.focus({ preventScroll: true });
      }
    }, { signal });
    field.addEventListener('blur', endBubbleEdit, { signal }); // clicar fora conclui
    el.append(field); el.classList.add('editing');
    ob.edit = { id, area: field };
    ob.selectedId = id;
    objChanged();
    field.focus({ preventScroll: true }); field.select();
  }
  function endBubbleEdit() {
    const edit = ob.edit;
    if (!edit) return;
    ob.edit = null; // antes de tirar o campo: a remoção pode disparar outro blur
    edit.area.remove();
    ob.els.get(edit.id)?.classList.remove('editing');
    if (!obActive()) return;
    objChanged();
    commitObjs();
  }
  const objOf = (target) => ob.items.find((o) => String(o.id) === target.closest?.('.ed-obj')?.dataset.id);
  const objPoint = (event) => { const area = wrap.getBoundingClientRect(); return [(event.clientX - area.left) / scale, (event.clientY - area.top) / scale]; };
  objsLayer.addEventListener('pointerdown', (event) => {
    if (inlineField(event.target)) return; // digitando no balão: o clique só posiciona o cursor
    let o = objOf(event.target);
    if (!o || busy || ob.drag || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    const el = ob.els.get(o.id);
    el.focus({ preventScroll: true });
    // Tirar o foco de um campo pode gravar o que estava pendente e refazer a cópia de trabalho.
    o = ob.items.find((item) => item.id === o.id);
    if (!o) return;
    try { el.setPointerCapture(event.pointerId); } catch { /* segue sem captura */ }
    const layer = dims(), side = Math.min(layer.w, layer.h), p = objPoint(event);
    const cx = o.x * layer.w, cy = o.y * layer.h, w = o.w * side, h = o.h * side;
    const drag = {
      id: event.pointerId, o, kind: event.target.closest('[data-grip]')?.dataset.grip || 'move', moved: false,
      x: event.clientX, y: event.clientY, p, cx, cy, w, h, startX: o.x, startY: o.y, startAngle: o.angle,
      anchor: null, off: null, turn: Math.atan2(p[1] - cy, p[0] - cx),
    };
    if (drag.kind === 'size') {
      const [ax, ay] = rotVec(-w / 2, -h / 2, o.angle); // o canto oposto, que fica parado
      drag.anchor = [cx + ax, cy + ay];
      const [lx, ly] = rotVec(p[0] - drag.anchor[0], p[1] - drag.anchor[1], -o.angle);
      drag.off = [lx - w, ly - h]; // distância entre o ponteiro e o canto de verdade
    } else if (drag.kind === 'a' || drag.kind === 'b') {
      const [ax, ay] = rotVec(drag.kind === 'a' ? w / 2 : -w / 2, 0, o.angle); // a ponta que fica parada
      drag.anchor = [cx + ax, cy + ay];
    }
    ob.drag = drag;
    if (ob.selectedId !== o.id) selectObj(o);
  }, { signal });
  objsLayer.addEventListener('pointermove', (event) => {
    const drag = ob.drag;
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return; // um toque sem arrastar só seleciona
    drag.moved = true;
    const layer = dims(), side = Math.min(layer.w, layer.h), o = drag.o, p = objPoint(event);
    const min = Math.min(side * 0.5, 8), max = side * OBJ_MAX;
    if (drag.kind === 'move') {
      o.x = clamp(drag.startX + (p[0] - drag.p[0]) / layer.w, 0, 1); o.y = clamp(drag.startY + (p[1] - drag.p[1]) / layer.h, 0, 1);
    } else if (drag.kind === 'size') {
      let [lx, ly] = rotVec(p[0] - drag.anchor[0], p[1] - drag.anchor[1], -drag.startAngle);
      lx -= drag.off[0]; ly -= drag.off[1];
      let w, h;
      if (keepsRatio(o) || event.shiftKey) {
        // Imagem, adesivo e número (sempre) e as outras formas com Shift: a proporção é mantida.
        const k = clamp(Math.max(lx / drag.w, ly / drag.h), min / Math.min(drag.w, drag.h), max / Math.max(drag.w, drag.h));
        w = drag.w * k; h = drag.h * k;
      } else { w = clamp(lx, min, max); h = clamp(ly, min, max); }
      const [dx, dy] = rotVec(w / 2, h / 2, drag.startAngle);
      o.w = w / side; o.h = h / side;
      o.x = clamp((drag.anchor[0] + dx) / layer.w, 0, 1); o.y = clamp((drag.anchor[1] + dy) / layer.h, 0, 1);
    } else if (drag.kind === 'rotate') {
      let angle = normAngle(drag.startAngle + (Math.atan2(p[1] - drag.cy, p[0] - drag.cx) - drag.turn) * 180 / Math.PI);
      const snap = Math.round(angle / 45) * 45; // gruda nos ângulos retos e diagonais
      if (Math.abs(angle - snap) < 3) angle = normAngle(snap);
      o.angle = angle;
    } else {
      // Ponta da linha: o vetor vai sempre do começo (a) para o fim (b).
      const sign = drag.kind === 'b' ? 1 : -1;
      const vx = (p[0] - drag.anchor[0]) * sign, vy = (p[1] - drag.anchor[1]) * sign;
      const length = clamp(Math.hypot(vx, vy), min, max);
      let angle = Math.atan2(vy, vx) * 180 / Math.PI;
      const snap = Math.round(angle / 45) * 45;
      if (Math.abs(angle - snap) < 3) angle = snap;
      angle = normAngle(angle);
      const [dx, dy] = rotVec(length / 2, 0, angle);
      o.w = length / side; o.angle = angle;
      o.x = clamp((drag.anchor[0] + sign * dx) / layer.w, 0, 1); o.y = clamp((drag.anchor[1] + sign * dy) / layer.h, 0, 1);
    }
    layoutObjs(); syncObjPanel(); requestRender();
  }, { signal });
  const endObjDrag = (event) => {
    const drag = ob.drag;
    if (!drag || (event && event.pointerId !== drag.id)) return;
    ob.drag = null;
    if (drag.moved) { ob.tap = null; commitObjs(); return; }
    if (event?.type !== 'pointerup' || drag.kind !== 'move' || drag.o.kind !== 'bubble') return;
    // Dois toques seguidos no mesmo balão, sem arrastar: digitar ali mesmo.
    if (ob.tap && ob.tap.id === drag.o.id && event.timeStamp - ob.tap.time < 450) { ob.tap = null; startBubbleEdit(drag.o.id); }
    else ob.tap = { id: drag.o.id, time: event.timeStamp };
  };
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((type) => objsLayer.addEventListener(type, endObjDrag, { signal }));
  objsLayer.addEventListener('focusin', (event) => { const o = objOf(event.target); if (o && o.id !== ob.selectedId && !ob.drag) selectObj(o); }, { signal });
  objsLayer.addEventListener('keydown', (event) => {
    if (inlineField(event.target)) return; // as teclas são do campo de digitar
    const o = objOf(event.target);
    if (!o || busy) return;
    if (o.kind === 'bubble' && (event.key === 'Enter' || event.key === 'F2')) { event.preventDefault(); startBubbleEdit(o.id); return; }
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); removeObj(o); return; }
    const move = ARROWS[event.key];
    if (!move) return;
    event.preventDefault();
    // Um toque anda cerca de 1 px da tela (10 com Shift), seja qual for o zoom.
    const layer = dims(), stepSize = (event.shiftKey ? 10 : 1) / scale;
    o.x = clamp(o.x + move[0] * stepSize / layer.w, 0, 1); o.y = clamp(o.y + move[1] * stepSize / layer.h, 0, 1);
    layoutObjs(); requestRender();
  }, { signal });
  objsLayer.addEventListener('keyup', (event) => { if (ARROWS[event.key] && !inlineField(event.target)) commitObjs(); }, { signal });
  // As duas abas (Desenho e Adesivos) são a mesma ferramenta; `active` diz quais objetos ganham caixa.
  const objTool = {
    enter() { loadObjs(); objChanged(); },
    leave() { ob.edit = null; ob.tap = null; ob.items = []; ob.selectedId = null; ob.drag = null; ob.draw = null; ob.stroke = null; drawArea.hidden = true; layoutObjs(); sweepObjImages(); },
    sync() { loadObjs(); objChanged(); },
    flush: commitObjs,
    layout: layoutObjs,
    pending: objsPending,
  };
  tools.shapes = objTool; tools.overlay = objTool;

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
  // Pede o recorte à IA e devolve a máscara (a pessoa ou o objeto fica opaco) no tamanho enviado.
  async function aiMaskFor(layer) {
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
    return createImageBitmap(result.maskBlob);
  }
  // Roda um trabalho da IA com a tela ocupada e o Cancelar à mão. Devolve true se chegou ao fim.
  async function withAi(message, work) {
    if (busy || !cur()) return false;
    aiCancelled = false;
    setBusy(true, message, true);
    aiRun.disabled = fxBlurRun.disabled = fxBwRun.disabled = true; aiCancel.hidden = false; setStatus();
    aiStatus('Preparando a imagem…');
    try { await work(); return !aborted; }
    catch (error) {
      if (aborted) return false;
      if (aiCancelled) setStatus('Operação cancelada. A imagem ficou como estava.');
      else setStatus(error?.message || 'Não foi possível concluir. Tente novamente ou use uma imagem menor.', true);
      return false;
    } finally {
      aiReject = null;
      if (!aborted) { aiStatus(); aiRun.disabled = fxBlurRun.disabled = fxBwRun.disabled = false; aiCancel.hidden = true; setBusy(false); }
    }
  }
  aiRun.addEventListener('click', async () => {
    if (busy || !cur()) return;
    const entry = cur(), layer = entry.layer;
    const done = await withAi('Removendo o fundo…', async () => {
      const mask = await aiMaskFor(layer);
      if (aborted) { mask.close(); return; }
      const out = copyCanvas(layer.canvas), x = out.getContext('2d');
      x.globalCompositeOperation = 'destination-in'; x.imageSmoothingQuality = 'high';
      x.drawImage(mask, 0, 0, layer.w, layer.h);
      mask.close();
      commit(newLayer(out), entry.bg);
      // JPG não guarda transparência: se a pessoa ainda não escolheu o formato, passa para PNG.
      if (!exp.touched && exp.format === 'jpg') setFormat('png');
    });
    if (done) {
      activate('background');
      setStatus('Fundo removido. Escolha um fundo novo ou baixe em PNG ou WebP para manter a transparência.');
    }
  });

  /* Efeitos no fundo com o mesmo recorte da IA: a foto continua inteira, e só o que está atrás da
   * pessoa (ou do objeto) muda. A máscara fica guardada na camada (reduzida a até 2048 px), então
   * o segundo efeito ou outra intensidade não chamam a IA de novo. */
  const fxBlurRun = $('edFxBlurRun'), fxBwRun = $('edFxBwRun'), fxBlurAmount = $('edFxBlur');
  const maskCanvases = new Set(); // máscaras guardadas nas camadas
  let fxAmount = 50, fxGray = 100;
  // Fecha as máscaras que nenhuma camada do histórico usa mais.
  function sweepMasks() {
    if (!maskCanvases.size) return;
    const live = new Set(hist.entries.map((entry) => entry.layer.mask));
    for (const mask of maskCanvases) if (!live.has(mask)) { freeCanvas(mask); maskCanvases.delete(mask); }
  }
  async function subjectMask(layer) {
    if (layer.mask) return layer.mask;
    const bitmap = await aiMaskFor(layer);
    const factor = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const mask = scaled(bitmap, bitmap.width * factor, bitmap.height * factor);
    bitmap.close();
    maskCanvases.add(mask); layer.mask = mask;
    return mask;
  }
  /* Fundo desfocado (modo retrato). Antes de desfocar, a pessoa é apagada da cópia reduzida; os
   * buracos são preenchidos pelo próprio desfoque (a cópia empilhada sobre si mesma deixa de ser
   * transparente). Sem isso, as cores da pessoa vazariam num halo em volta dela. */
  function blurBackground(layer, mask, k) {
    const W = layer.w, H = layer.h, radius = Math.max(2, Math.min(W, H) * (0.004 + 0.03 * k));
    const pad = Math.ceil(radius * 3), f = Math.max(1, radius / 6);
    const { tiny, kx, ky } = paddedTiny(layer.canvas, W, H, { x: 0, y: 0, w: W, h: H }, pad, f);
    const back = blurred(tiny, radius / f); // reserva para o miolo da pessoa, onde nada sobra
    const tx = tiny.getContext('2d');
    tx.globalCompositeOperation = 'destination-out';
    // Apaga com uma folga de 1 px da cópia reduzida para cada lado, para a borda da pessoa não vazar.
    for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) tx.drawImage(mask, pad * kx + dx, pad * ky + dy, W * kx, H * ky);
    const holed = blurred(tiny, radius / f);
    freeCanvas(tiny);
    const bx = back.getContext('2d');
    for (let i = 0; i < 8; i++) bx.drawImage(holed, 0, 0);
    freeCanvas(holed);
    const out = copyCanvas(layer.canvas), ox = out.getContext('2d');
    ox.imageSmoothingQuality = 'high';
    ox.globalCompositeOperation = 'destination-in'; ox.drawImage(mask, 0, 0, W, H);
    ox.globalCompositeOperation = 'destination-over'; // o fundo entra por trás da pessoa recortada
    ox.drawImage(back, pad * kx, pad * ky, W * kx, H * ky, 0, 0, W, H);
    freeCanvas(back);
    return out;
  }
  // Fundo em preto e branco: a foto inteira sem cor e, por cima, a pessoa recortada com a cor original.
  async function grayBackground(layer, mask, k) {
    const out = await adjustFull(layer.canvas, { ...NEUTRAL, s: 1 - k });
    const subject = copyCanvas(layer.canvas), sx = subject.getContext('2d');
    sx.globalCompositeOperation = 'destination-in'; sx.imageSmoothingQuality = 'high';
    sx.drawImage(mask, 0, 0, layer.w, layer.h);
    out.getContext('2d').drawImage(subject, 0, 0);
    freeCanvas(subject);
    return out;
  }
  async function runBgEffect(kind) {
    if (busy || !cur()) return;
    const entry = cur(), before = hist.entries[hist.index - 1];
    // Repetir o mesmo efeito logo depois de aplicar (outra intensidade) refaz o passo a partir da
    // foto de antes, em vez de desfocar o que já está desfocado.
    const again = !!entry.layer.fx && entry.layer.fx.kind === kind && !!before && before.layer === entry.layer.fx.source;
    const layer = again ? before.layer : entry.layer, amount = (kind === 'blur' ? fxAmount : fxGray) / 100;
    const done = await withAi(kind === 'blur' ? 'Desfocando o fundo…' : 'Tirando a cor do fundo…', async () => {
      const mask = await subjectMask(layer);
      if (aborted) return;
      aiStatus('Aplicando o efeito…'); await pause();
      const out = kind === 'blur' ? blurBackground(layer, mask, amount) : await grayBackground(layer, mask, amount);
      if (aborted) { freeCanvas(out); return; }
      const next = newLayer(out);
      next.mask = mask; next.faces = layer.faces; next.fx = { kind, source: layer };
      if (again) hist.index--; // o passo anterior do mesmo efeito é substituído
      commit(next, entry.bg, entry.texts, entry.objs);
    });
    if (done) {
      setStatus(kind === 'blur'
        ? 'Fundo desfocado. Para mudar a força, mexa na intensidade: o efeito é refeito. Use Ver original para comparar.'
        : 'O fundo perdeu a cor e a pessoa continua colorida. Para mudar a força, mexa na intensidade: o efeito é refeito.');
    }
  }
  fxBlurRun.addEventListener('click', () => runBgEffect('blur'), { signal });
  fxBwRun.addEventListener('click', () => runBgEffect('bw'), { signal });
  fxBlurAmount.addEventListener('input', () => { fxAmount = Number(fxBlurAmount.value) || 50; $('edFxBlurVal').textContent = `${fxAmount}%`; }, { signal });
  // Soltou o controle com o fundo já desfocado: refaz com a intensidade nova.
  fxBlurAmount.addEventListener('change', () => { if (cur()?.layer.fx?.kind === 'blur') runBgEffect('blur'); }, { signal });
  $('edFxBw').addEventListener('input', () => { fxGray = Number($('edFxBw').value) || 100; $('edFxBwVal').textContent = `${fxGray}%`; }, { signal });
  $('edFxBw').addEventListener('change', () => { if (cur()?.layer.fx?.kind === 'bw') runBgEffect('bw'); }, { signal });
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

  /* ---------- Moldura e acabamento ----------
   * Borda, moldura tipo polaroid, cantos arredondados e sombra externa. Cada um é gravado na
   * camada como um passo do histórico. Borda, polaroid e sombra aumentam a tela; textos, desenhos
   * e adesivos são reposicionados para ficar no mesmo lugar da foto. */

  // `on`: há uma moldura em prévia (a pessoa escolheu um tipo e ainda não aplicou nem cancelou).
  const fr = { type: 'border', size: 20, color: '#ffffff', on: false };
  let frScratch = null; // canvas reaproveitado pela prévia
  const FRAME_TEXT = {
    border: ['Espessura da borda', 'Uma faixa da cor escolhida em volta da foto. A imagem cresce para fora: nada é cortado.'],
    polaroid: ['Largura da margem', 'Margem em volta da foto, maior embaixo, como numa foto instantânea. Fica ótima com um texto na parte de baixo.'],
    round: ['Arredondamento', 'Os cantos ficam transparentes: baixe em PNG ou WebP. Em JPG eles saem brancos. No máximo, a foto quadrada vira um círculo.'],
    shadow: ['Tamanho da sombra', 'Uma sombra suave em volta da foto, sobre fundo transparente: baixe em PNG ou WebP, ou escolha uma cor na ferramenta Fundo novo.'],
  };
  function roundPath(x, left, top, w, h, r) {
    x.beginPath();
    x.moveTo(left + r, top); x.arcTo(left + w, top, left + w, top + h, r); x.arcTo(left + w, top + h, left, top + h, r);
    x.arcTo(left, top + h, left, top, r); x.arcTo(left, top, left + w, top, r); x.closePath();
  }
  // Margens que a moldura acrescenta a uma imagem W × H (tudo proporcional ao lado menor, para a
  // prévia reduzida e o arquivo final ficarem iguais). `blur`: raio da sombra.
  function frameMargins(W, H) {
    const side = Math.min(W, H), k = fr.size / 100;
    let left = 0, top = 0, right = 0, bottom = 0, blur = 0;
    if (fr.type === 'border') left = top = right = bottom = Math.max(1, Math.round(side * 0.2 * k));
    else if (fr.type === 'polaroid') { left = top = right = Math.max(2, Math.round(side * (0.03 + 0.07 * k))); bottom = Math.round(left * 3.6); }
    else if (fr.type === 'shadow') { blur = Math.max(2, side * 0.1 * k); left = top = right = bottom = Math.ceil(blur * 1.7); }
    return { left, top, right, bottom, blur, w: W + left + right, h: H + top + bottom, radius: side / 2 * k };
  }
  // Desenha `source` com a moldura em `out` (que já tem o tamanho de `m`).
  function paintFrame(out, source, m) {
    const x = out.getContext('2d'), W = source.width, H = source.height;
    x.save();
    x.clearRect(0, 0, m.w, m.h);
    if (fr.type === 'round') {
      roundPath(x, 0, 0, W, H, m.radius); x.clip();
      x.drawImage(source, 0, 0);
    } else if (fr.type === 'shadow') {
      x.shadowColor = 'rgba(0, 0, 0, .45)'; x.shadowBlur = m.blur; x.shadowOffsetY = m.blur * 0.3;
      x.drawImage(source, m.left, m.top);
    } else {
      // Só a moldura é pintada: se a foto tem partes transparentes, elas continuam transparentes.
      x.fillStyle = fr.color; x.fillRect(0, 0, m.w, m.h);
      x.clearRect(m.left, m.top, W, H);
      x.drawImage(source, m.left, m.top);
    }
    x.restore();
  }
  // Prévia: a mesma moldura feita na cópia da tela. `area`: onde a foto fica dentro do quadro novo.
  function framePreview(source) {
    const m = frameMargins(source.width, source.height);
    frScratch ||= document.createElement('canvas');
    if (frScratch.width !== m.w || frScratch.height !== m.h) { frScratch.width = m.w; frScratch.height = m.h; }
    paintFrame(frScratch, source, m);
    return { canvas: frScratch, area: { x: -m.left, y: -m.top, w: m.w, h: m.h } };
  }
  function syncFrame() {
    if (active !== 'frame' || !cur()) return;
    setPressed($('edFrameType'), 'frame', fr.on ? fr.type : '');
    $('edFrameSize').value = String(fr.size); $('edFrameSizeVal').textContent = `${fr.size}%`;
    $('edFrameSizeLabel').textContent = FRAME_TEXT[fr.type][0];
    $('edFrameHint').textContent = fr.on ? FRAME_TEXT[fr.type][1] : 'Escolha um tipo para ver a moldura na foto. Ela só é gravada quando você clica em Aplicar.';
    $('edFrameFields').hidden = !fr.on;
    $('edFrameColorRow').hidden = fr.type === 'round' || fr.type === 'shadow';
    setColor('edFrameColor', fr.color);
    $('edFrameApply').disabled = $('edFrameCancel').disabled = !fr.on;
    window.updateAllRangeFills?.();
  }
  function frameChanged() { syncFrame(); requestRender(); }
  function dropFrame() { fr.on = false; freeCanvas(frScratch); frScratch = null; }
  $('edFrameType').addEventListener('click', (event) => {
    const type = event.target.closest('[data-frame]')?.dataset.frame;
    if (!type || busy) return;
    fr.type = type; fr.on = true; setStatus(); frameChanged();
  }, { signal });
  $('edFrameSize').addEventListener('input', () => { fr.size = Number($('edFrameSize').value) || 1; frameChanged(); }, { signal });
  $('edFrameColor').addEventListener('input', () => { fr.color = $('edFrameColor').value; requestRender(); }, { signal });
  $('edFrameCancel').addEventListener('click', () => { if (!busy) { dropFrame(); setStatus(); frameChanged(); } }, { signal });
  // Grava a moldura da prévia na resolução cheia, como um passo do histórico.
  function applyFrame() {
    if (busy || !cur() || !fr.on) return;
    const entry = cur(), layer = entry.layer, W = layer.w, H = layer.h, m = frameMargins(W, H);
    if (m.w * m.h > MAX_PIXELS || Math.max(m.w, m.h) > 16384 || !canvasWorks(m.w, m.h)) { setStatus('Com essa moldura a imagem passa do limite de 24 megapixels do editor. Diminua a moldura ou reduza a imagem em Tamanho.', true); return; }
    const out = makeCanvas(m.w, m.h);
    paintFrame(out, layer.canvas, m);
    const area = { x: -m.left, y: -m.top, w: m.w, h: m.h }, clear = fr.type === 'round' || fr.type === 'shadow';
    dropFrame();
    commit(newLayer(out), entry.bg, cropTexts(entry.texts, W, H, area), cropObjs(entry.objs, W, H, area));
    // JPG não guarda transparência: se a pessoa ainda não escolheu o formato, passa para PNG.
    if (clear && !exp.touched && exp.format === 'jpg') setFormat('png');
    setStatus(clear && exp.format === 'jpg'
      ? 'Aplicado. O formato escolhido é JPG, que não guarda transparência: troque para PNG ou WebP em Exportar.'
      : clear ? 'Aplicado. O arquivo sai em PNG, para manter a transparência.' : 'Moldura aplicada. Dá para desfazer com Ctrl+Z.');
  }
  $('edFrameApply').addEventListener('click', applyFrame, { signal });
  // Trocar de aba (ou desfazer) sem aplicar descarta a prévia.
  tools.frame = { enter() { dropFrame(); syncFrame(); }, leave: dropFrame, sync() { dropFrame(); syncFrame(); } };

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
      up.worker ||= new Worker('/js/upscale-worker.js?v=4', { type: 'module' });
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
    if (!bgPaints(entry.bg) && !entry.texts.length && !entry.objs.length && format !== 'jpg') return { canvas: layer.canvas, temp: false };
    const canvas = makeCanvas(layer.w, layer.h), x = canvas.getContext('2d');
    if (format === 'jpg') { x.fillStyle = '#fff'; x.fillRect(0, 0, layer.w, layer.h); } // JPEG não tem transparência
    paintBackground(x, entry.bg, layer.w, layer.h);
    x.drawImage(layer.canvas, 0, 0);
    drawObjs(x, entry.objs, layer.w, layer.h);
    drawTexts(x, entry.texts, layer.w, layer.h); // é aqui, e só aqui, que formas, imagens e textos são fundidos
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
    if (active === 'frame' && fr.on) applyFrame(); // a moldura que está na tela vai no arquivo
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
    showGroup(tabs.find((tab) => tab.dataset.tool === name)?.dataset.group);
    tools[name].enter?.();
    updateUI();
    render();
    window.updateAllRangeFills?.(); // controles que estavam ocultos não tinham largura para pintar
  }
  // Menu de cima: a coluna ao lado mostra só as ferramentas do grupo escolhido.
  const catBar = $('edCats'), cats = [...catBar.querySelectorAll('.ed-cat')];
  function showGroup(group) {
    if (!group) return;
    for (const tab of tabs) tab.hidden = tab.dataset.group !== group;
    for (const cat of cats) { const on = cat.dataset.group === group; cat.classList.toggle('active', on); cat.setAttribute('aria-pressed', String(on)); }
  }
  catBar.addEventListener('click', (event) => {
    const group = event.target.closest('.ed-cat')?.dataset.group;
    if (!group || busy || !cur()) return;
    // Já está numa ferramenta do grupo: nada muda. Senão, abre a primeira dele.
    if (tabs.find((tab) => tab.dataset.tool === active)?.dataset.group === group) return;
    selectTool(tabs.find((tab) => tab.dataset.group === group).dataset.tool);
  }, { signal });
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
    const shown = tabs.filter((tab) => !tab.hidden), index = shown.indexOf(event.target.closest('[data-tool]'));
    if (!dir || index < 0) return;
    event.preventDefault();
    const next = shown[(index + dir + shown.length) % shown.length];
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
    freeCanvas(frScratch); frScratch = null;
    clearTimeout(draftTimer); freeCanvas(draft?.canvas); draft = null;
    freeCanvas(rtScratch); rtScratch = null; rt.cache = null; rt.token++;
    try { landmarker?.close(); } catch { /* já encerrado */ }
    landmarker = null;
    freeCanvas(view);
    file = pendingFile = null;
  });
});
