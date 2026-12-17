/* Juntar imagens (/juntar-imagens/): duas ou mais fotos viram uma só (lado a lado, empilhadas ou em grade).
 * Montado a cada exibição da página (src/scripts/app.ts); `document` é restrito à página
 * e `signal` é abortado quando o usuário navega para outra ferramenta.
 * A prévia usa cópias reduzidas das fotos para ficar fluida; o download abre de novo cada
 * arquivo original, um por vez, para montar em resolução cheia sem guardar tudo na memória. */
kompres.register('join-images', (signal, document) => {
  const $ = (id) => document.getElementById(id);
  const fileInput = $('joinFile'), dropZone = $('joinDrop'), stage = $('joinStage');
  const canvas = $('joinCanvas'), previewBox = $('joinPreview'), info = $('joinInfo');
  const queue = $('joinQueue'), indicator = $('joinIndicator');
  const colsBox = $('joinColsBox'), fitBox = $('joinFitBox'), fitHint = $('joinFitHint');
  const gapInput = $('joinGap'), marginInput = $('joinMargin'), radiusInput = $('joinRadius');
  const gapVal = $('joinGapVal'), marginVal = $('joinMarginVal'), radiusVal = $('joinRadiusVal');
  const bgInput = $('joinBg'), bgHex = $('joinBgHex'), widthInput = $('joinWidth'), sizeHint = $('joinSizeHint');
  const downloadBtn = $('joinDownload'), clearBtn = $('joinClear'), statusLine = $('joinStatus');
  const bgButtons = Array.from(document.querySelectorAll('[data-bg]'));
  const widthButtons = Array.from(document.querySelectorAll('[data-width]'));
  const formatRadios = Array.from(document.querySelectorAll('input[name="joinFormat"]'));

  const MIN_IMAGES = 2, MAX_IMAGES = 20;
  const PREVIEW_SOURCE = 1200;  // lado maior da cópia de cada foto usada na prévia
  const PREVIEW_MAX = 1400;     // lado maior do canvas da prévia
  const MIN_SIDE = 16;          // nenhuma foto encolhe abaixo disso, mesmo com muito espaço e margem
  const MAX_SIDE = 16384;       // limite seguro de canvas por lado
  // iPhone e iPad recusam canvas acima de ~16,7 megapixels; nos demais, 60 MP é seguro.
  const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const MAX_AREA = IOS ? 16e6 : 60e6;
  const FILE_BASE = 'kompres-montagem';

  let items = [];       // { id, name, file, width, height, preview, thumbUrl, el }
  let nextId = 1;
  let bg = '#ffffff';   // cor em hexadecimal ou 'transparent'
  let autoPng = false;  // o PNG foi escolhido pela ferramenta (fundo transparente), não pela pessoa
  let busy = false;     // gerando o arquivo final
  let jobId = 0;        // invalida uma geração em andamento (Limpar, sair da página)
  let raf = 0;
  let loading = Promise.resolve();
  const notes = { load: '', loadError: false, format: '', result: '', resultError: false };
  const ctx = canvas.getContext('2d');

  /* ---------- utilidades ---------- */

  const checked = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
  const num = (value, digits = 1) => value.toLocaleString('pt-BR', { maximumFractionDigits: digits });
  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes}\u00a0B`;
    if (bytes < 1024 * 1024) return `${num(bytes / 1024)}\u00a0KB`;
    return `${num(bytes / (1024 * 1024), 2)}\u00a0MB`;
  }
  function setStatus(message = '', error = false) {
    statusLine.textContent = message; statusLine.hidden = !message; statusLine.classList.toggle('error', error);
  }
  const settings = () => {
    const maxWidth = Math.round(Number(widthInput.value));
    return {
      layout: checked('joinLayout'),
      cols: Number(checked('joinCols')),
      fit: checked('joinFit'),
      gap: Number(gapInput.value),
      margin: Number(marginInput.value),
      radius: Number(radiusInput.value),
      bg,
      // Campo vazio ou inválido = Original (o tamanho das próprias fotos).
      maxWidth: Number.isFinite(maxWidth) && maxWidth > 0 ? Math.min(MAX_SIDE, Math.max(200, maxWidth)) : 0,
      format: checked('joinFormat'),
    };
  };

  /* ---------- disposição ---------- */

  // Calcula onde cada foto entra, em pixels da imagem final. O espaço e a margem não encolhem
  // com a largura máxima: só as fotos mudam de tamanho.
  function computeLayout(list, s) {
    const n = list.length;
    if (!n) return null;
    const { gap, margin, maxWidth } = s;
    const rects = [];
    let width, height;

    if (s.layout === 'row') {
      // Lado a lado: mesma altura para todas, largura pela proporção de cada uma.
      const ratios = list.reduce((sum, it) => sum + it.width / it.height, 0);
      const fixed = 2 * margin + (n - 1) * gap;
      let h = Math.max(...list.map((it) => it.height));
      if (maxWidth && fixed + ratios * h > maxWidth) h = Math.max(MIN_SIDE, (maxWidth - fixed) / ratios);
      let x = margin;
      list.forEach((item) => {
        const w = item.width / item.height * h;
        rects.push({ item, x, y: margin, w, h, cell: false });
        x += w + gap;
      });
      width = x - gap + margin; height = h + 2 * margin;
    } else if (s.layout === 'column') {
      // Empilhadas: mesma largura para todas, altura pela proporção de cada uma.
      let w = Math.max(...list.map((it) => it.width));
      if (maxWidth && w + 2 * margin > maxWidth) w = Math.max(MIN_SIDE, maxWidth - 2 * margin);
      let y = margin;
      list.forEach((item) => {
        const h = item.height / item.width * w;
        rects.push({ item, x: margin, y, w, h, cell: false });
        y += h + gap;
      });
      width = w + 2 * margin; height = y - gap + margin;
    } else {
      // Grade: quadros iguais, na proporção da primeira foto; a última linha fica centralizada.
      const cols = Math.min(s.cols, n), rows = Math.ceil(n / cols);
      const aspect = list[0].width / list[0].height;
      const fixed = 2 * margin + (cols - 1) * gap;
      let cw = Math.max(...list.map((it) => it.width));
      if (maxWidth && fixed + cols * cw > maxWidth) cw = Math.max(MIN_SIDE, (maxWidth - fixed) / cols);
      const ch = cw / aspect;
      list.forEach((item, i) => {
        const row = Math.floor(i / cols), col = i % cols;
        const inRow = row === rows - 1 ? n - row * cols : cols;
        const offset = (cols - inRow) * (cw + gap) / 2;
        rects.push({ item, x: margin + offset + col * (cw + gap), y: margin + row * (ch + gap), w: cw, h: ch, cell: true });
      });
      width = fixed + cols * cw; height = 2 * margin + (rows - 1) * gap + rows * ch;
    }

    // Acima do limite seguro de canvas, tudo é reduzido na mesma proporção.
    const limit = Math.min(1, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height)));
    return {
      rects, limit,
      outWidth: Math.max(1, Math.floor(width * limit)),
      outHeight: Math.max(1, Math.floor(height * limit)),
    };
  }

  function roundedPath(context, x, y, w, h, r) {
    context.beginPath();
    context.moveTo(x + r, y);
    context.arcTo(x + w, y, x + w, y + h, r);
    context.arcTo(x + w, y + h, x, y + h, r);
    context.arcTo(x, y + h, x, y, r);
    context.arcTo(x, y, x + w, y, r);
    context.closePath();
  }

  function paintBackground(context, s) {
    const { width, height } = context.canvas;
    context.clearRect(0, 0, width, height);
    if (s.bg !== 'transparent') { context.fillStyle = s.bg; context.fillRect(0, 0, width, height); }
  }

  // Desenha uma foto no seu lugar. `source` pode ser a cópia da prévia ou o original: só a proporção importa.
  function place(context, rect, source, scale, s) {
    // Bordas arredondadas para pixels inteiros: fotos vizinhas sem espaço não deixam um fio de fundo entre elas.
    const x0 = Math.round(rect.x * scale), y0 = Math.round(rect.y * scale);
    const x1 = Math.max(x0 + 1, Math.round((rect.x + rect.w) * scale)), y1 = Math.max(y0 + 1, Math.round((rect.y + rect.h) * scale));
    let dx = x0, dy = y0, dw = x1 - x0, dh = y1 - y0;
    let sx = 0, sy = 0, sw = source.width, sh = source.height;
    if (rect.cell) {
      const imageRatio = source.width / source.height, cellRatio = dw / dh;
      if (s.fit === 'fill') {
        // Preencher: corta as sobras pelo centro.
        if (imageRatio > cellRatio) { sw = source.height * cellRatio; sx = (source.width - sw) / 2; }
        else { sh = source.width / cellRatio; sy = (source.height - sh) / 2; }
      } else if (imageRatio > cellRatio) {
        const h = dw / imageRatio; dy += (dh - h) / 2; dh = h;
      } else {
        const w = dh * imageRatio; dx += (dw - w) / 2; dw = w;
      }
    }
    const radius = Math.min(s.radius * scale, dw / 2, dh / 2);
    context.save();
    if (radius >= 0.5) { roundedPath(context, dx, dy, dw, dh, radius); context.clip(); }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
    context.restore();
  }

  /* ---------- entrada ---------- */

  fileInput.addEventListener('change', () => { const files = Array.from(fileInput.files); fileInput.value = ''; addFiles(files); }, { signal });
  kompres.fileDrop({ signal, document, zone: dropZone, onFiles: (files) => addFiles(files) });

  // Fila: arquivos soltos durante a leitura entram depois, na ordem.
  function addFiles(files) {
    loading = loading.then(() => loadFiles(Array.from(files || []))).catch(() => {});
  }

  async function loadFiles(files) {
    if (signal.aborted || !files.length) return;
    const images = files.filter((file) => /^image\/(png|jpeg|webp)$/.test(file.type));
    const rejected = files.length - images.length;
    const accepted = images.slice(0, Math.max(0, MAX_IMAGES - items.length));
    const messages = [];
    if (rejected) messages.push(rejected === 1 ? '1 arquivo não é PNG, JPG ou WebP e foi ignorado.' : `${rejected} arquivos não são PNG, JPG ou WebP e foram ignorados.`);
    if (images.length > accepted.length) {
      const left = images.length - accepted.length;
      messages.push(`A montagem aceita até ${MAX_IMAGES} imagens: ${left === 1 ? '1 ficou' : `${left} ficaram`} de fora.`);
    }

    let failed = 0;
    notes.result = '';
    for (let i = 0; i < accepted.length; i++) {
      if (signal.aborted) return;
      if (accepted.length > 1) setStatus(`Abrindo imagem ${i + 1} de ${accepted.length}…`);
      try {
        const item = await openImage(accepted[i]);
        if (signal.aborted) { release(item); return; }
        items.push(item);
        queue.append(item.el);
        refresh();
      } catch { failed++; }
    }
    if (failed) messages.push(failed === 1 ? '1 imagem não pôde ser aberta (arquivo corrompido?).' : `${failed} imagens não puderam ser abertas (arquivos corrompidos?).`);
    notes.load = messages.join(' '); notes.loadError = messages.length > 0;
    refresh();
  }

  // Decodifica respeitando o EXIF, guarda o tamanho real e uma cópia reduzida para a prévia.
  async function openImage(file) {
    const source = await createImageBitmap(file, { imageOrientation: 'from-image' });
    try {
      const factor = Math.min(1, PREVIEW_SOURCE / Math.max(source.width, source.height));
      const work = document.createElement('canvas');
      work.width = Math.max(1, Math.round(source.width * factor));
      work.height = Math.max(1, Math.round(source.height * factor));
      const c = work.getContext('2d');
      c.imageSmoothingQuality = 'high';
      c.drawImage(source, 0, 0, work.width, work.height);
      const preview = await createImageBitmap(work);
      work.width = work.height = 0;
      let thumbUrl;
      try { thumbUrl = URL.createObjectURL(await thumbnail(preview)); }
      catch (err) { preview.close(); throw err; }
      const item = { id: nextId++, name: file.name, file, width: source.width, height: source.height, preview, thumbUrl, el: null };
      item.el = buildCard(item);
      return item;
    } finally { source.close(); }
  }

  // Miniatura pequena em PNG (mantém a transparência): um <img> com o original decodificaria a foto inteira.
  function thumbnail(bitmap) {
    const side = 220, factor = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const thumb = document.createElement('canvas');
    thumb.width = Math.max(1, Math.round(bitmap.width * factor));
    thumb.height = Math.max(1, Math.round(bitmap.height * factor));
    thumb.getContext('2d').drawImage(bitmap, 0, 0, thumb.width, thumb.height);
    return new Promise((resolve, reject) => thumb.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('miniatura'))), 'image/png'));
  }

  function release(item) {
    item.preview.close();
    URL.revokeObjectURL(item.thumbUrl);
  }

  const ICON = {
    prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>',
    remove: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    grip: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
  };

  function buildCard(item) {
    const li = document.createElement('li');
    li.className = 'join-item';
    li.dataset.id = item.id;
    li.innerHTML = `
      <div class="join-item-thumb"><img alt="" draggable="false"><span class="join-item-num"></span></div>
      <button type="button" class="join-item-remove" data-act="remove" data-ah-label="Remover foto">${ICON.remove}</button>
      <div class="join-item-tools">
        <button type="button" class="join-item-btn" data-act="prev" data-ah-label="Subir foto na ordem">${ICON.prev}</button>
        <span class="join-grip" title="Arraste para mudar a ordem" aria-hidden="true">${ICON.grip}</span>
        <button type="button" class="join-item-btn" data-act="next" data-ah-label="Descer foto na ordem">${ICON.next}</button>
      </div>`;
    const img = li.querySelector('img');
    img.src = item.thumbUrl;
    img.alt = item.name;
    li.title = item.name;
    return li;
  }

  /* ---------- lista de fotos ---------- */

  // Reordena os cartões no DOM conforme `items` e atualiza números, rótulos e estados.
  function renderQueue() {
    const active = document.activeElement?.closest?.('.join-item');
    const focused = active ? { id: active.dataset.id, act: document.activeElement.dataset.act } : null;
    items.forEach((item, i) => {
      if (queue.children[i] !== item.el) queue.insertBefore(item.el, queue.children[i] || null);
      const n = i + 1, el = item.el;
      el.querySelector('.join-item-num').textContent = n;
      const [prev, next] = el.querySelectorAll('.join-item-btn');
      const remove = el.querySelector('.join-item-remove');
      prev.setAttribute('aria-label', `Subir a foto ${n} na ordem`);
      next.setAttribute('aria-label', `Descer a foto ${n} na ordem`);
      remove.setAttribute('aria-label', `Remover a foto ${n}`);
      prev.disabled = busy || i === 0;
      next.disabled = busy || i === items.length - 1;
      remove.disabled = busy;
    });
    // Mover um elemento no DOM tira o foco dele; devolve ao mesmo botão da mesma foto.
    if (focused && document.activeElement === document.body) {
      const el = queue.querySelector(`.join-item[data-id="${focused.id}"]`);
      let target = el?.querySelector(`[data-act="${focused.act}"]`);
      if (target?.disabled) target = el.querySelector('[data-act]:not(:disabled)');
      target?.focus();
    }
  }

  function moveItem(from, to) {
    if (from === to || to < 0 || to >= items.length) return;
    const [item] = items.splice(from, 1);
    items.splice(to, 0, item);
    notes.result = '';
    refresh();
  }

  function removeItem(index) {
    const [item] = items.splice(index, 1);
    // Quem removeu pelo teclado continua na lista: o foco vai para a foto que ocupou o lugar.
    const hadFocus = item.el.contains(document.activeElement);
    item.el.remove();
    release(item);
    notes.result = '';
    if (!items.length) { notes.load = ''; notes.loadError = false; }
    refresh();
    if (hadFocus) (items[Math.min(index, items.length - 1)]?.el.querySelector('.join-item-remove') || fileInput).focus();
  }

  queue.addEventListener('click', (event) => {
    const card = event.target.closest('.join-item');
    if (!card || busy) return;
    const index = items.findIndex((item) => String(item.id) === card.dataset.id);
    if (index < 0) return;
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (act === 'prev') moveItem(index, index - 1);
    else if (act === 'next') moveItem(index, index + 1);
    else if (act === 'remove') removeItem(index);
  }, { signal });

  /* Arrastar para reordenar (Pointer Events). Mouse e caneta arrastam pela miniatura;
     no toque só pela alça, para o dedo continuar rolando a página sobre as miniaturas. */
  let drag = null; // { pointerId, el, index, startX, startY, x, y, active, ghost, target, raf }

  queue.addEventListener('pointerdown', (event) => {
    if (busy || drag || event.button !== 0 || event.target.closest('button')) return;
    const card = event.target.closest('.join-item');
    if (!card) return;
    const onGrip = !!event.target.closest('.join-grip');
    if (!onGrip && (event.pointerType === 'touch' || !event.target.closest('.join-item-thumb'))) return;
    if (onGrip) event.preventDefault();
    drag = {
      pointerId: event.pointerId, el: card, index: items.findIndex((item) => String(item.id) === card.dataset.id),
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
    if (!active || !target) return;
    let to = target.before ? target.position : target.position + 1;
    if (index < to) to--;
    moveItem(index, to);
  }, { signal });
  window.addEventListener('pointercancel', (event) => { if (drag && event.pointerId === drag.pointerId) endDrag(); }, { signal });

  function startDrag() {
    drag.active = true;
    const rect = drag.el.getBoundingClientRect();
    const ghost = drag.el.cloneNode(true);
    ghost.classList.add('join-ghost');
    ghost.removeAttribute('data-id');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.querySelectorAll('button').forEach((button) => { button.tabIndex = -1; });
    Object.assign(ghost.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    queue.parentElement.append(ghost);
    drag.ghost = ghost;
    drag.el.classList.add('dragging');
    queue.classList.add('is-dragging');
    drag.raf = requestAnimationFrame(autoScroll);
  }

  // Perto da borda da janela, rola a página para alcançar fotos fora da tela.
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
    const cards = items.map((item) => item.el);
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

  /* ---------- prévia ---------- */

  const FIT_HINTS = {
    row: 'Igualar a altura: todas as fotos ficam com a mesma altura, na proporção original e sem cortes.',
    column: 'Igualar a largura: todas as fotos ficam com a mesma largura, na proporção original e sem cortes.',
    grid: 'Os quadros da grade têm a proporção da primeira foto da lista. Preencher corta as sobras pelo centro; Caber mostra a foto inteira sobre o fundo.',
  };

  function refresh() {
    cancelAnimationFrame(raf); raf = 0;
    const s = settings();
    const grid = s.layout === 'grid';
    colsBox.hidden = !grid;
    fitBox.hidden = !grid;
    fitHint.textContent = FIT_HINTS[s.layout];
    gapVal.textContent = `${s.gap} px`;
    marginVal.textContent = `${s.margin} px`;
    radiusVal.textContent = s.radius ? `${s.radius} px` : 'Sem';
    bgButtons.forEach((button) => {
      const on = button.dataset.bg === bg;
      button.classList.toggle('active', on);
      button.setAttribute('aria-pressed', String(on));
    });
    bgHex.textContent = bg === 'transparent' ? 'Transparente' : bg.toUpperCase();
    widthButtons.forEach((button) => {
      const on = Number(button.dataset.width || 0) === s.maxWidth;
      button.classList.toggle('active', on);
      button.setAttribute('aria-pressed', String(on));
    });
    // Fundo transparente não existe em JPG: a opção fica travada enquanto ele estiver escolhido.
    formatRadios.forEach((radio) => { if (radio.value === 'jpeg') radio.disabled = bg === 'transparent'; });
    previewBox.classList.toggle('is-transparent', bg === 'transparent');

    stage.hidden = !items.length;
    const layout = computeLayout(items, s);
    const messages = [];
    let error = false;
    if (notes.load) { messages.push(notes.load); error = notes.loadError; }
    if (layout) {
      const preview = Math.min(1, PREVIEW_MAX / Math.max(layout.outWidth, layout.outHeight));
      const pw = Math.max(1, Math.round(layout.outWidth * preview)), ph = Math.max(1, Math.round(layout.outHeight * preview));
      if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
      paintBackground(ctx, s);
      // A mesma conta do arquivo final, só que numa escala menor.
      const scale = pw / (layout.outWidth / layout.limit);
      layout.rects.forEach((rect) => place(ctx, rect, rect.item.preview, scale, s));
      const count = items.length === 1 ? '1 foto' : `${items.length} fotos`;
      info.textContent = `${layout.outWidth} × ${layout.outHeight} px · ${count} · ${s.format === 'png' ? 'PNG' : 'JPG'}`;
      sizeHint.textContent = `Resultado: ${layout.outWidth} × ${layout.outHeight} px. A altura acompanha e as fotos nunca são ampliadas além do tamanho original.`;
      if (items.length < MIN_IMAGES) messages.push('Envie pelo menos mais uma foto para montar.');
      if (notes.format) messages.push(notes.format);
      if (layout.limit < 1) messages.push(`A montagem passaria do tamanho que o navegador consegue gerar e foi reduzida para ${layout.outWidth} × ${layout.outHeight} px.`);
    } else {
      info.textContent = '';
      sizeHint.textContent = 'A altura acompanha. A montagem nunca é ampliada além do tamanho das fotos.';
      if (notes.format) messages.push(notes.format);
    }
    if (notes.result) { messages.push(notes.result); error = error || notes.resultError; }
    if (!busy) setStatus(messages.join(' '), error);
    renderQueue();
    updateUI();
  }

  // Sliders disparam muitos eventos: a prévia é redesenhada uma vez por quadro.
  function schedule() {
    notes.result = '';
    if (!raf) raf = requestAnimationFrame(refresh);
  }

  [gapInput, marginInput, radiusInput, widthInput].forEach((input) => input.addEventListener('input', schedule, { signal }));
  document.querySelectorAll('input[name="joinLayout"], input[name="joinCols"], input[name="joinFit"]')
    .forEach((input) => input.addEventListener('change', schedule, { signal }));

  widthButtons.forEach((button) => button.addEventListener('click', () => {
    widthInput.value = button.dataset.width;
    schedule();
  }, { signal }));

  // Fundo transparente exige PNG: a troca é feita sozinha e desfeita ao voltar para uma cor.
  function setBackground(value) {
    bg = value;
    const jpeg = formatRadios.find((radio) => radio.value === 'jpeg'), png = formatRadios.find((radio) => radio.value === 'png');
    if (bg === 'transparent') {
      if (jpeg.checked) {
        png.checked = true; autoPng = true;
        notes.format = 'O JPG não guarda transparência: o formato de saída mudou para PNG.';
      }
    } else {
      if (autoPng) { jpeg.disabled = false; jpeg.checked = true; }
      autoPng = false; notes.format = '';
      bgInput.value = bg;
    }
    schedule();
  }
  bgButtons.forEach((button) => button.addEventListener('click', () => setBackground(button.dataset.bg), { signal }));
  bgInput.addEventListener('input', () => setBackground(bgInput.value), { signal });
  formatRadios.forEach((radio) => radio.addEventListener('change', () => {
    // Escolha da pessoa: deixa de ser uma troca automática a desfazer.
    autoPng = false; notes.format = '';
    schedule();
  }, { signal }));

  /* ---------- arquivo final ---------- */

  async function exportImage() {
    if (busy || items.length < MIN_IMAGES) return;
    const job = ++jobId;
    const list = items.slice(), s = settings(), layout = computeLayout(list, s);
    busy = true; notes.result = ''; refresh();
    const out = document.createElement('canvas');
    try {
      out.width = layout.outWidth; out.height = layout.outHeight;
      const octx = out.getContext('2d');
      if (!octx) throw new Error('canvas');
      paintBackground(octx, s);
      const scale = layout.limit;
      for (let i = 0; i < layout.rects.length; i++) {
        setStatus(`Montando a imagem: foto ${i + 1} de ${layout.rects.length}…`);
        // Abre o original só na hora de desenhar e fecha em seguida: 20 fotos grandes não cabem juntas na memória.
        const bitmap = await createImageBitmap(layout.rects[i].item.file, { imageOrientation: 'from-image' });
        try {
          if (job !== jobId) return;
          place(octx, layout.rects[i], bitmap, scale, s);
        } finally { bitmap.close(); }
      }
      setStatus('Gerando o arquivo…');
      const png = s.format === 'png' || s.bg === 'transparent';
      let blob;
      if (png) {
        try { blob = await kompres.pngFromCanvas(out, 1); }
        catch { blob = await toBlob(out, 'image/png'); }
      } else {
        blob = await toBlob(out, 'image/jpeg', 0.92);
      }
      if (job !== jobId) return;
      await kompres.downloads.saveFiles([{ name: `${FILE_BASE}.${png ? 'png' : 'jpg'}`, blob }], { zipName: `${FILE_BASE}.zip` });
      notes.result = `Montagem pronta: ${layout.outWidth} × ${layout.outHeight} px, ${formatBytes(blob.size)}. O download começou.`;
      notes.resultError = false;
    } catch (err) {
      if (job !== jobId) return;
      console.error(err);
      notes.result = 'Não foi possível gerar a montagem. Tente uma largura máxima menor ou menos fotos.';
      notes.resultError = true;
    } finally {
      out.width = out.height = 0;
      if (job === jobId) { busy = false; refresh(); }
    }
  }

  function toBlob(source, type, quality) {
    return new Promise((resolve, reject) => source.toBlob((blob) => {
      // Canvas grande demais devolve nulo (ou outro formato, quando o navegador não codifica o pedido).
      if (!blob || blob.type !== type) reject(new Error('Não foi possível gerar a imagem neste formato.'));
      else resolve(blob);
    }, type, quality));
  }

  function clearAll() {
    jobId++; busy = false;
    endDrag();
    items.forEach(release);
    items = [];
    queue.replaceChildren();
    Object.assign(notes, { load: '', loadError: false, result: '', resultError: false });
    refresh();
  }

  function updateUI() {
    downloadBtn.disabled = busy || items.length < MIN_IMAGES;
    downloadBtn.textContent = busy ? 'Baixar imagem…' : 'Baixar imagem';
    clearBtn.disabled = !items.length;
    stage.classList.toggle('is-busy', busy);
  }

  downloadBtn.addEventListener('click', exportImage, { signal });
  clearBtn.addEventListener('click', clearAll, { signal });

  signal.addEventListener('abort', () => {
    jobId++; busy = false;
    cancelAnimationFrame(raf);
    if (drag) { cancelAnimationFrame(drag.raf); drag.ghost?.remove(); drag = null; }
    items.forEach(release);
    items = [];
  });

  refresh();
});
