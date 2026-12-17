/* Foto de perfil redonda (recorte circular).
 * Montado a cada exibição da página (src/scripts/app.ts); `document` é restrito à página
 * e `signal` é abortado quando o usuário navega para outra ferramenta.
 * O enquadramento é guardado em pixels da foto original (zoom + centro); a tela só o
 * exibe em escala, e o arquivo final é desenhado a partir do original. */
kompres.register('profile-photo', (signal, document) => {
  const $ = (id) => document.getElementById(id);
  const fileInput = $('pfFile'), dropZone = $('pfDrop'), stage = $('pfStage');
  const circle = $('pfCircle'), canvas = $('pfCanvas');
  const zoomInput = $('pfZoom'), zoomVal = $('pfZoomVal');
  const sizeInput = $('pfSize'), sizeHint = $('pfSizeHint'), formatHint = $('pfFormatHint');
  const borderOptions = $('pfBorderOptions'), borderWidth = $('pfBorderWidth'), borderWidthVal = $('pfBorderWidthVal');
  const borderColor = $('pfBorderColor'), borderColorHex = $('pfBorderColorHex'), borderHint = $('pfBorderHint');
  const runBtn = $('pfRun'), centerBtn = $('pfCenter'), clearBtn = $('pfClear'), changeBtn = $('pfChange');
  const statusLine = $('pfStatus');
  const presetButtons = [...document.querySelectorAll('.profile-tool [data-size]')];

  const MIN_OUT = 64, MAX_OUT = 4096, DEFAULT_OUT = 640;
  const MIN_SIDE = 32;      // menor lado aceito e menor recorte, em px da foto original
  const MAX_ZOOM = 8;
  const PREVIEW_CAP = 2048; // lado maior da cópia usada só na tela
  const SIZE_HINT = 'Largura e altura da foto final, em pixels (de 64 a 4096).';
  const FORMAT_HINTS = {
    png: 'Círculo com os cantos transparentes. Fica redondo em qualquer lugar que aceite PNG.',
    jpg: 'Quadrado inteiro, sem recorte. Para sites e aplicativos que recortam em círculo sozinhos; o círculo da prévia mostra o que eles costumam exibir.',
  };

  let image = null;   // { file, bitmap, width, height, thumb, factor }
  let view = null;    // { zoom, cx, cy }: zoom 1 = o lado menor da foto preenche o círculo
  let maxZoom = 1;
  let busy = false;
  let frame = 0;      // requestAnimationFrame pendente
  const pointers = new Map(); // dedos ou mouse sobre a prévia
  let pinch = null;   // { dist, zoom } no início do gesto de dois dedos

  function setStatus(message = '', error = false) {
    statusLine.textContent = message; statusLine.hidden = !message; statusLine.classList.toggle('error', error);
  }
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const checked = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
  const isRound = () => checked('pfFormat') === 'png';
  const hasBorder = () => isRound() && checked('pfBorder') === 'on';
  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes}\u00a0B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}\u00a0KB`;
    return `${(bytes / (1024 * 1024)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\u00a0MB`;
  }
  function outSize() {
    const value = Math.round(Number(sizeInput.value));
    return Number.isFinite(value) && value > 0 ? clamp(value, MIN_OUT, MAX_OUT) : DEFAULT_OUT;
  }
  // A espessura é uma fração do tamanho, para a prévia e o arquivo ficarem iguais.
  const borderPx = (size) => Math.max(1, Math.round(size * Number(borderWidth.value) / 100));

  /* ---------- entrada ---------- */

  fileInput.addEventListener('change', () => { const file = fileInput.files[0]; fileInput.value = ''; if (file) load(file); });
  kompres.fileDrop({ signal, document, zone: dropZone, onFiles: (files) => load(files[0]) });
  changeBtn.addEventListener('click', () => fileInput.click());

  async function load(file) {
    if (busy || !file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { setStatus('Use uma foto PNG, JPG ou WebP.', true); return; }
    busy = true; updateUI(); setStatus('Abrindo foto…');
    try {
      // from-image: respeita a orientação EXIF, para a foto aparecer em pé como no celular.
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (Math.min(bitmap.width, bitmap.height) < MIN_SIDE) { bitmap.close(); throw new Error(`A foto precisa ter pelo menos ${MIN_SIDE} × ${MIN_SIDE} px.`); }
      dispose();
      image = { file, bitmap, width: bitmap.width, height: bitmap.height, ...makeThumb(bitmap) };
      maxZoom = clamp(Math.min(image.width, image.height) / MIN_SIDE, 1, MAX_ZOOM);
      zoomInput.max = String(Math.round(maxZoom * 100));
      $('pfName').textContent = file.name;
      $('pfDims').textContent = `${image.width} × ${image.height} px · ${formatBytes(file.size)}`;
      stage.hidden = false;
      center();
      setStatus();
    } catch (err) {
      setStatus(err?.message?.startsWith('A foto') ? err.message : 'Não foi possível abrir a foto. Verifique se o arquivo não está corrompido.', true);
    } finally { busy = false; updateUI(); }
  }

  // Cópia reduzida para a tela: arrastar uma foto de 12 MP a cada movimento ficaria lento.
  function makeThumb(bitmap) {
    const factor = Math.min(1, PREVIEW_CAP / Math.max(bitmap.width, bitmap.height));
    if (factor === 1) return { thumb: bitmap, factor };
    const thumb = document.createElement('canvas');
    thumb.width = Math.max(1, Math.round(bitmap.width * factor));
    thumb.height = Math.max(1, Math.round(bitmap.height * factor));
    const ctx = thumb.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, thumb.width, thumb.height);
    return { thumb, factor };
  }

  function dispose() {
    if (image) {
      if (image.thumb !== image.bitmap) image.thumb.width = image.thumb.height = 0;
      image.bitmap.close();
    }
    image = null; view = null; pinch = null; pointers.clear();
    cancelAnimationFrame(frame); frame = 0;
    canvas.width = canvas.height = 1;
  }

  /* ---------- geometria ---------- */

  // Lado do quadrado recortado, em px da foto original.
  const side = () => Math.min(image.width, image.height) / view.zoom;
  function region() {
    const s = side();
    return { x: view.cx - s / 2, y: view.cy - s / 2, s };
  }
  // O quadrado nunca sai da foto: assim o círculo fica sempre preenchido.
  function clampView() {
    view.zoom = clamp(view.zoom, 1, maxZoom);
    const half = side() / 2;
    view.cx = clamp(view.cx, half, image.width - half);
    view.cy = clamp(view.cy, half, image.height - half);
  }
  function center() {
    if (!image) return;
    view = { zoom: 1, cx: image.width / 2, cy: image.height / 2 };
    sync();
  }
  // Zoom mantendo fixo o ponto da foto que está sob o cursor (ou no meio, sem ponto).
  function zoomAt(zoom, clientX, clientY) {
    if (!image) return;
    let u = 0.5, v = 0.5;
    if (clientX !== undefined) {
      const box = circle.getBoundingClientRect();
      if (box.width) { u = clamp((clientX - box.left) / box.width, 0, 1); v = clamp((clientY - box.top) / box.height, 0, 1); }
    }
    const before = region();
    const px = before.x + u * before.s, py = before.y + v * before.s;
    view.zoom = clamp(zoom, 1, maxZoom);
    const s = side();
    view.cx = px - u * s + s / 2;
    view.cy = py - v * s + s / 2;
    sync();
  }
  // Deslocamento em px de tela: a foto acompanha o dedo, então o centro vai no sentido oposto.
  function panBy(dx, dy) {
    const width = circle.clientWidth;
    if (!image || !width) return;
    const k = side() / width;
    view.cx -= dx * k; view.cy -= dy * k;
    sync();
  }

  /* ---------- prévia ---------- */

  function sync() {
    if (!image) return;
    clampView();
    const percent = Math.round(view.zoom * 100);
    zoomInput.value = String(percent);
    zoomVal.textContent = `${percent}%`;
    updateHints();
    draw();
  }
  function draw() {
    if (frame || !image) return;
    frame = requestAnimationFrame(() => { frame = 0; render(); });
  }
  function render() {
    const width = circle.clientWidth;
    if (!image || !width) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const d = Math.round(width * dpr);
    if (canvas.width !== d) canvas.width = canvas.height = d;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, d, d);
    ctx.imageSmoothingQuality = 'high';
    const { x, y, s } = region(), f = image.factor;
    ctx.drawImage(image.thumb, x * f, y * f, s * f, s * f, 0, 0, d, d);

    // Fora do círculo: escurecido. No JPG os cantos entram no arquivo, então escurece menos.
    ctx.fillStyle = isRound() ? 'rgba(0, 0, 0, .62)' : 'rgba(0, 0, 0, .38)';
    ctx.beginPath(); ctx.rect(0, 0, d, d); ctx.arc(d / 2, d / 2, d / 2, 0, Math.PI * 2);
    ctx.fill('evenodd');

    ctx.beginPath();
    if (hasBorder()) {
      const t = borderPx(d);
      ctx.lineWidth = t; ctx.strokeStyle = borderColor.value;
      ctx.arc(d / 2, d / 2, d / 2 - t / 2, 0, Math.PI * 2);
    } else {
      // Linha fina só de guia, para o círculo aparecer também em fotos escuras.
      const t = 1.5 * dpr;
      ctx.lineWidth = t; ctx.strokeStyle = 'rgba(255, 255, 255, .85)';
      ctx.arc(d / 2, d / 2, d / 2 - t / 2, 0, Math.PI * 2);
    }
    ctx.stroke();
  }
  window.addEventListener('resize', draw, { signal });

  /* ---------- mouse, toque e teclado ---------- */

  circle.addEventListener('pointerdown', (event) => {
    if (!image || busy || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault(); // sem seleção de texto nem foco automático (focamos à mão)
    circle.focus({ preventScroll: true });
    circle.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    pinch = pointers.size === 2 ? { dist: pinchDistance(), zoom: view.zoom } : null;
    circle.classList.add('dragging');
  });
  circle.addEventListener('pointermove', (event) => {
    const last = pointers.get(event.pointerId);
    if (!last || !image) return;
    const dx = event.clientX - last.x, dy = event.clientY - last.y;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 1) { panBy(dx, dy); return; }
    if (pinch && pinch.dist > 0) {
      // Dois dedos: a distância entre eles dá o zoom, em torno do ponto do meio.
      const [a, b] = [...pointers.values()];
      zoomAt(pinch.zoom * pinchDistance() / pinch.dist, (a.x + b.x) / 2, (a.y + b.y) / 2);
    }
  });
  function pinchDistance() {
    const [a, b] = [...pointers.values()];
    return b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }
  const endPointer = (event) => {
    if (!pointers.delete(event.pointerId)) return;
    pinch = null; // sobrou um dedo: ele segue arrastando de onde está
    if (!pointers.size) circle.classList.remove('dragging');
  };
  circle.addEventListener('pointerup', endPointer);
  circle.addEventListener('pointercancel', endPointer);
  circle.addEventListener('lostpointercapture', endPointer);

  // Roda do mouse: zoom em torno do cursor. passive: false para a página não rolar junto.
  circle.addEventListener('wheel', (event) => {
    if (!image || busy) return;
    event.preventDefault();
    const delta = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaY; // Firefox conta em linhas
    zoomAt(view.zoom * Math.exp(-delta * 0.0015), event.clientX, event.clientY);
  }, { passive: false });

  // Setas movem a foto 2% do recorte (10% com Shift); + e - mudam o zoom.
  circle.addEventListener('keydown', (event) => {
    if (!image || busy) return;
    const step = circle.clientWidth * (event.shiftKey ? 0.1 : 0.02);
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const move = moves[event.key];
    if (move) { event.preventDefault(); panBy(move[0], move[1]); return; }
    if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomAt(view.zoom * 1.1); }
    else if (event.key === '-' || event.key === '_') { event.preventDefault(); zoomAt(view.zoom / 1.1); }
  });

  zoomInput.addEventListener('input', () => zoomAt(Number(zoomInput.value) / 100));

  /* ---------- ajustes ---------- */

  function updateHints() {
    const size = outSize(), round = isRound(), border = checked('pfBorder') === 'on';
    presetButtons.forEach((button) => {
      const active = Number(button.dataset.size) === size;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const available = image ? Math.round(side()) : 0;
    sizeHint.textContent = image && available < size
      ? `A parte escolhida da foto tem cerca de ${available} px. Em ${size} px ela será ampliada e pode perder nitidez.`
      : SIZE_HINT;
    formatHint.textContent = FORMAT_HINTS[round ? 'png' : 'jpg'];
    borderOptions.hidden = !(round && border);
    borderWidthVal.textContent = `${borderPx(size)} px`;
    borderColorHex.textContent = borderColor.value.toUpperCase();
    borderHint.textContent = round
      ? 'Opcional. A borda entra só no PNG redondo.'
      : 'No JPG quadrado não há borda: escolha PNG redondo para usar.';
    document.querySelectorAll('input[name="pfBorder"]').forEach((input) => { input.disabled = !round; });
    $('pfBorderGroup').classList.toggle('pf-off', !round);
  }

  document.querySelectorAll('input[name="pfFormat"], input[name="pfBorder"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      document.querySelectorAll(`input[name="${radio.name}"]`).forEach((input) => input.closest('.fmt-btn')?.classList.toggle('active', input.checked));
      updateHints(); draw();
    });
  });
  presetButtons.forEach((button) => button.addEventListener('click', () => {
    sizeInput.value = button.dataset.size;
    updateHints();
  }));
  sizeInput.addEventListener('input', updateHints);
  // Ao sair do campo, mostra o valor que será usado de fato (dentro dos limites).
  sizeInput.addEventListener('change', () => { sizeInput.value = String(outSize()); updateHints(); });
  sizeInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') sizeInput.blur(); });
  borderWidth.addEventListener('input', () => { updateHints(); draw(); });
  borderColor.addEventListener('input', () => { updateHints(); draw(); });

  centerBtn.addEventListener('click', () => { center(); circle.focus({ preventScroll: true }); });
  clearBtn.addEventListener('click', clearAll);
  runBtn.addEventListener('click', exportPhoto);

  function clearAll() {
    if (busy) return;
    dispose();
    stage.hidden = true;
    $('pfName').textContent = ''; $('pfDims').textContent = '';
    zoomInput.value = '100'; zoomVal.textContent = '100%';
    circle.classList.remove('dragging');
    setStatus(); updateHints(); updateUI();
  }

  /* ---------- saída ---------- */

  function makeCanvas(size) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    return c;
  }

  // Quadrado recortado do original já no tamanho final. Reduções grandes são feitas
  // pela metade a cada passo: uma redução só de 4000 para 400 px deixa serrilhado.
  function scaledSquare(x, y, s, size) {
    let source = image.bitmap, sx = x, sy = y, sw = s, current = s;
    const steps = [];
    while (current / 2 > size) {
      const next = Math.ceil(current / 2);
      const step = makeCanvas(next);
      const ctx = step.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, sx, sy, sw, sw, 0, 0, next, next);
      steps.push(step);
      source = step; sx = 0; sy = 0; sw = next; current = next;
    }
    const final = makeCanvas(size);
    const ctx = final.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, sx, sy, sw, sw, 0, 0, size, size);
    steps.forEach((step) => { step.width = step.height = 0; }); // libera a memória dos passos
    return final;
  }

  async function exportPhoto() {
    if (!image || busy) return;
    busy = true; updateUI(); setStatus('Gerando a foto…');
    try {
      const size = outSize(), round = isRound();
      sizeInput.value = String(size);
      const { x, y, s } = region();
      const square = scaledSquare(x, y, s, size);
      const out = makeCanvas(size);
      const ctx = out.getContext('2d');
      if (round) {
        ctx.save();
        ctx.beginPath(); ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2); ctx.clip();
        ctx.drawImage(square, 0, 0);
        ctx.restore();
        if (hasBorder()) {
          const t = borderPx(size);
          ctx.beginPath(); ctx.lineWidth = t; ctx.strokeStyle = borderColor.value;
          ctx.arc(size / 2, size / 2, size / 2 - t / 2, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        // JPEG não tem transparência: fundo branco por baixo, como no compressor.
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size);
        ctx.drawImage(square, 0, 0);
      }
      square.width = square.height = 0;

      const blob = round
        ? await kompres.pngFromCanvas(out, 1)
        : await new Promise((resolve, reject) => out.toBlob((result) => {
            if (!result) reject(new Error('Não foi possível gerar a foto em JPG.'));
            else resolve(result);
          }, 'image/jpeg', 0.92));
      out.width = out.height = 0;

      const ext = round ? 'png' : 'jpg';
      const base = image.file.name.replace(/\.[^.]+$/, '').replace(/[\\/\x00-\x1f<>:"|?*]/g, '_').slice(0, 140) || 'foto';
      await kompres.downloads.saveFiles([{ name: `${base}-perfil.${ext}`, blob }]);
      setStatus(`Foto de ${size} × ${size} px salva em ${round ? 'PNG redondo' : 'JPG quadrado'} · ${formatBytes(blob.size)}.`);
    } catch (err) {
      setStatus(err?.message || 'Não foi possível gerar a foto.', true);
    } finally { busy = false; updateUI(); }
  }

  function updateUI() {
    const has = !!image;
    runBtn.disabled = busy || !has;
    centerBtn.disabled = busy || !has;
    clearBtn.disabled = busy || !has;
    changeBtn.disabled = busy;
    fileInput.disabled = busy;
    zoomInput.disabled = busy || !has || maxZoom <= 1;
  }

  updateHints();
  updateUI();

  // Saiu da página: libera o bitmap, a cópia da prévia e o desenho pendente.
  signal.addEventListener('abort', dispose);
});
