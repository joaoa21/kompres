/* Remover fundo.
 * Montado a cada exibição da página (src/scripts/app.ts); `document` é restrito à página
 * e `signal` é abortado quando o usuário navega para outra ferramenta. */
kompres.register('background', (signal, document) => {
  const $ = id => document.getElementById(id);
  let items = [], busy = false, uid = 0, worker, rejectJob, cancelled = false;
  // Fundo novo, igual para todas as imagens. O recorte transparente (resultBlob) fica guardado:
  // o que se vê e se baixa é a composição (outBlob), refeita a cada mudança sem rodar a IA de novo.
  const bg = { type: 'none', color: '#ffffff', a: '#ffd7a8', b: '#ff8a5c', dir: 'vertical', image: null, imgZoom: 100, imgX: 50, imgY: 50, format: 'jpeg', quality: 92 };
  // Enquadramento: 'original' mantém o quadro da foto; 'square' e 'doc' (3:4) centralizam o recorte num quadro novo.
  const frame = { mode: 'original', trim: false, size: 1200, margin: 8, zoom: 100, shiftY: 0 };
  // Acabamento. Suavidade, distância e espessura são porcentagens do maior lado do recorte,
  // para o resultado ficar parecido em fotos de tamanhos diferentes.
  const fx = { shadow: false, shadowOpacity: 35, shadowBlur: 4, shadowOffset: 3, outline: false, outlineWidth: 2, outlineColor: '#ffffff' };
  const DOC_WIDTH = 900;   // foto 3x4 sai com 900 × 1200 px
  let composeRun = 0, composeTimer;
  let quality = 'fast';   // 'fast' ou 'detail' (ver background-worker.js)
  const fileInput = $('bgFiles'), run = $('bgRun'), download = $('bgDownload'), clear = $('bgClear');
  function status(message = '', error = false) { $('bgStatus').textContent = message; $('bgStatus').hidden = !message; $('bgStatus').classList.toggle('error', error); }
  function bytes(n) { return n < 1048576 ? `${(n/1024).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}\u00a0KB` : `${(n/1048576).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\u00a0MB`; }
  function filename(item) { return item.file.name.replace(/\.[^.]+$/, '').replace(/[\\/\x00-\x1f<>:"|?*]/g, '_').slice(0,140) + (item.outBlob && hasBackground() ? `-fundo-novo.${item.outExt}` : '-sem-fundo.png'); }
  function saveBlob(blob, name) { const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = name; a.setAttribute('data-ah-label', 'Arquivo baixado'); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000); }
  function canvasBlob(canvas) { return new Promise((resolve,reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Não foi possível salvar a imagem.')), 'image/png')); }
  // Vários resultados: separados, numa pasta ou em ZIP (setinha ao lado do botão).
  let dl;
  function update() {
    run.disabled = busy || !items.some(i => !i.resultBlob); run.textContent = busy ? 'Processando…' : 'Remover fundo';
    const count = items.filter(i => i.resultBlob).length;
    download.disabled = busy || !count; dl?.update(count); if (count <= 1) download.textContent = `Baixar ${outputPng() ? 'PNG' : 'JPG'}`;
    $('bgSheet').disabled = busy || !count;
    clear.disabled = busy || !items.length; fileInput.disabled = busy;
    $('bgCancel').hidden = !busy || !rejectJob;
    document.querySelectorAll('.bg-card button').forEach(button => button.disabled = busy);
  }
  function dispose(item) { URL.revokeObjectURL(item.originalUrl); if (item.resultUrl) URL.revokeObjectURL(item.resultUrl); if (item.outUrl) URL.revokeObjectURL(item.outUrl); }
  function render() {
    $('bgCards').replaceChildren();
    for (const item of items) {
      const card = document.createElement('article'); card.className = 'bg-card';
      const thumb = document.createElement('div'); thumb.className = 'bg-thumb';
      const img = document.createElement('img'); img.src = item.outUrl || item.resultUrl || item.originalUrl; img.alt = item.file.name;
      const remove = document.createElement('button'); remove.innerHTML = '<span class="ico i-x" aria-hidden="true"></span>'; remove.setAttribute('aria-label', `Remover ${item.file.name}`);
      remove.onclick = () => { if (busy) return; dispose(item); items = items.filter(i => i !== item); render(); };
      thumb.append(img, remove);
      let showingOriginal = false;
      if (item.outUrl && frame.mode !== 'original') movable(img, item, () => showingOriginal);
      const body = document.createElement('div'); body.className = 'bg-card-body';
      const name = document.createElement('strong'); name.textContent = item.file.name;
      const meta = document.createElement('small'); meta.textContent = item.error || `${item.outSize ? item.outSize[0] : item.width} × ${item.outSize ? item.outSize[1] : item.height} · ${bytes((item.outBlob || item.resultBlob)?.size || item.file.size)}`;
      body.append(name, meta);
      if (item.resultBlob) {
        const actions = document.createElement('div'); actions.className = 'bg-card-actions';
        const original = document.createElement('button'); original.textContent = 'Ver original';
        original.setAttribute('aria-pressed','false'); original.onclick = () => { const show = original.getAttribute('aria-pressed') !== 'true'; showingOriginal = show; img.src = show ? item.originalUrl : (item.outUrl || item.resultUrl); original.textContent = show ? 'Ver resultado' : 'Ver original'; original.setAttribute('aria-pressed',String(show)); };
        const edit = document.createElement('button'); edit.textContent = 'Ajustar recorte'; edit.onclick = () => openEditor(item, edit);
        const save = document.createElement('button'); save.className = 'dl-ico'; save.textContent = 'Baixar'; save.setAttribute('data-ah-label', 'Baixar resultado'); save.onclick = () => saveBlob(item.outBlob || item.resultBlob, filename(item));
        actions.append(original,edit,save);
        // Página da foto 3x4: a foto pronta pode seguir direto para o Criar currículo.
        if (document.querySelector('.bg-tool')?.dataset.preset === 'doc' && frame.mode === 'doc') {
          save.classList.add('is-main'); save.textContent = 'Baixar foto';
          const resume = document.createElement('button'); resume.className = 'card-resume'; resume.textContent = 'Criar currículo com a foto'; resume.setAttribute('data-ah-label', 'Usar no currículo');
          resume.onclick = () => kompres.downloads.toResume(item.outBlob || item.resultBlob, 'Foto 3x4', filename(item)).catch(() => alert('Não foi possível levar a foto. Baixe e escolha o arquivo no currículo.'));
          actions.append(resume);
        }
        body.append(actions);
      }
      card.append(thumb,body); $('bgCards').append(card);
    }
    update();
  }
  // Nos quadros Quadrado e 3x4, arrastar a miniatura muda a posição do recorte só daquela imagem.
  function movable(img, item, blocked) {
    img.classList.add('bg-movable'); img.draggable = false; img.title = 'Arraste para reposicionar. Dois cliques voltam ao centro.';
    let start = null;
    const limit = v => Math.max(-1, Math.min(1, v));
    img.onpointerdown = e => { if (busy || blocked() || e.button !== 0) return; e.preventDefault(); start = { x: e.clientX, y: e.clientY, id: e.pointerId }; try { img.setPointerCapture(e.pointerId); } catch {} img.classList.add('moving'); };
    img.onpointermove = e => { if (start && e.pointerId === start.id) img.style.transform = `translate(${e.clientX - start.x}px, ${e.clientY - start.y}px)`; };
    img.onpointerup = async e => {
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y; start = null; img.classList.remove('moving');
      if (Math.hypot(dx, dy) < 3 || !item.outSize) { img.style.transform = ''; return; }
      // A miniatura mostra o quadro inteiro encaixado (contain): converte pixels da tela em fração do quadro.
      const [ow, oh] = item.outSize, k = Math.min(img.clientWidth / ow, img.clientHeight / oh);
      item.shift = { x: limit((item.shift?.x || 0) + dx / (ow * k)), y: limit((item.shift?.y || 0) + dy / (oh * k)) };
      try { await compose(item); } catch (err) { status(err.message, true); }
      render();
    };
    img.onpointercancel = () => { start = null; img.classList.remove('moving'); img.style.transform = ''; };
    img.ondblclick = async () => { if (busy || !item.shift) return; item.shift = null; try { await compose(item); } catch (err) { status(err.message, true); } render(); };
  }
  async function addFiles(files) {
    if (busy || !files.length) return; busy = true; update(); const errors = [];
    try {
      for (const file of files) {
        if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { errors.push('Use imagens PNG, JPG ou WebP.'); continue; }
        if (items.length >= 10) { errors.push('Adicione até 10 imagens por vez.'); break; }
        if (file.size > 40*1024*1024) { errors.push(`${file.name}: limite de 40 MB.`); continue; }
        try {
          const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
          const width = bitmap.width, height = bitmap.height; bitmap.close();
          if (width*height > 12000000 || Math.max(width,height)>8192) { errors.push(`${file.name}: use até 12 megapixels e 8192 px por lado.`); continue; }
          items.push({ id: ++uid, file, width, height, originalUrl: URL.createObjectURL(file), resultBlob: null });
        } catch { errors.push(`${file.name}: imagem inválida.`); }
      }
      status(errors.join(' '), !!errors.length);
    } finally { busy = false; render(); }
  }
  fileInput.onchange = async () => { const files = [...fileInput.files]; fileInput.value = ''; await addFiles(files); };
  kompres.fileDrop({ signal, document, zone: $('bgDrop'), onFiles: files => { if (!busy) addFiles(files); } });
  function process(file) {
    return new Promise((resolve,reject) => {
      worker ||= new Worker('/js/background-worker.js?v=4', { type:'module' });
      rejectJob = reject;
      worker.onmessage = ({data}) => {
        if (data.type === 'progress') { status(data.message); return; }
        rejectJob = null;
        if (data.type === 'done') resolve(data); else reject(new Error(data.message));
      };
      worker.onerror = () => { worker.terminate(); worker = null; rejectJob = null; reject(new Error('Não foi possível iniciar a remoção. Verifique a conexão e tente novamente.')); };
      worker.postMessage({type:'remove', file, quality}); update();
    });
  }
  run.onclick = async () => {
    if (busy) return; busy = true; cancelled = false; update(); let failures = 0;
    try {
      for (const item of items.filter(i => !i.resultBlob)) {
        if (cancelled) break;
        item.error = ''; status(`Processando ${item.file.name}…`);
        try { const result = await process(item.file); item.resultBlob = result.blob; item.maskBlob = result.maskBlob; item.box = null; item.resultUrl = URL.createObjectURL(result.blob); await compose(item); }
        catch (err) { if (cancelled) break; item.error = err.message; failures++; }
        render();
      }
      status(cancelled ? 'Processamento cancelado. Os resultados concluídos foram mantidos.' : failures ? 'Algumas imagens não puderam ser processadas. Você pode tentar novamente.' : '', failures > 0);
    } finally { busy = false; rejectJob = null; render(); }
  };
  $('bgCancel').onclick = () => { if (!rejectJob) return; cancelled = true; worker?.terminate(); worker = null; const reject = rejectJob; rejectJob = null; reject(new Error('Cancelado')); };
  clear.onclick = () => { if (busy) return; items.forEach(dispose); items = []; status(); render(); };
  const downloadAll = async () => {
    if (busy) return; const done = items.filter(i => i.resultBlob); if (!done.length) return;
    const files = done.map(item => ({ name: filename(item), blob: item.outBlob || item.resultBlob }));
    busy = true; update(); if (files.length > 1) download.textContent = kompres.downloads.busyLabel();
    try { const result = await kompres.downloads.saveFiles(files, { zipName: 'kompres-sem-fundo.zip', store: true }); status(result === 'folder' ? `${files.length} imagens salvas na pasta escolhida.` : ''); }
    catch { status('Não foi possível salvar os arquivos. Tente outra forma de baixar na setinha ao lado do botão.', true); }
    finally { busy = false; update(); }
  };
  download.onclick = downloadAll;
  dl = kompres.downloads.attach({ signal, button: download, onPick: () => downloadAll() });

  /* Fundo novo, enquadramento e acabamento: tudo desenhado sobre o recorte transparente já pronto. */
  function paintBackground(x, w, h) {
    if (bg.type === 'image' && bg.image) {
      // Preenche o quadro (como "cover"); o zoom e a posição escolhem a parte da imagem que aparece.
      const scale = Math.max(w / bg.image.width, h / bg.image.height) * bg.imgZoom / 100, dw = bg.image.width * scale, dh = bg.image.height * scale;
      x.drawImage(bg.image, (w - dw) * bg.imgX / 100, (h - dh) * bg.imgY / 100, dw, dh);
      return;
    }
    if (bg.type === 'gradient') {
      // 'radial' imita fundo de estúdio: claro atrás do objeto e mais fechado nas bordas.
      const fill = bg.dir === 'radial' ? x.createRadialGradient(w / 2, h * 0.45, 0, w / 2, h * 0.45, Math.hypot(w, h) * 0.6)
        : bg.dir === 'horizontal' ? x.createLinearGradient(0, 0, w, 0) : bg.dir === 'diagonal' ? x.createLinearGradient(0, 0, w, h) : x.createLinearGradient(0, 0, 0, h);
      fill.addColorStop(0, bg.a); fill.addColorStop(1, bg.b); x.fillStyle = fill;
    } else { x.fillStyle = bg.color; }
    x.fillRect(0, 0, w, h);
  }
  // Imagem de fundo escolhida mas ainda não enviada: segue transparente até ela chegar.
  const hasBackground = () => bg.type !== 'none' && (bg.type !== 'image' || !!bg.image);
  const outputPng = () => !hasBackground() || bg.format === 'png';
  // Sem nada disso ligado, o que se baixa é o próprio recorte transparente.
  const needsCompose = () => hasBackground() || frame.mode !== 'original' || frame.trim || fx.shadow || fx.outline;
  // Quadro fora da página quando o navegador tem: salvar dele não espera a página ficar ociosa.
  const board = (w, h) => {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  };
  const encode = (canvas, type, quality, message) => canvas.convertToBlob
    ? canvas.convertToBlob({ type, quality }).catch(() => { throw new Error(message); })
    : new Promise((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error(message)), type, quality));
  // Caixa em volta do que sobrou do recorte, medida numa cópia reduzida (a foto pode ter 12 MP).
  function alphaBox(cut) {
    const k = Math.min(1, 1024 / Math.max(cut.width, cut.height)), small = board(cut.width * k, cut.height * k);
    const sx = small.getContext('2d', { willReadFrequently: true }); sx.drawImage(cut, 0, 0, small.width, small.height);
    const data = sx.getImageData(0, 0, small.width, small.height).data;
    let x0 = small.width, y0 = small.height, x1 = -1, y1 = -1;
    for (let y = 0, i = 3; y < small.height; y++) for (let x = 0; x < small.width; x++, i += 4) {
      if (data[i] > 12) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < 0) return { x: 0, y: 0, w: cut.width, h: cut.height };
    const left = Math.max(0, Math.floor(x0 / k) - 1), top = Math.max(0, Math.floor(y0 / k) - 1);
    return { x: left, y: top, w: Math.min(cut.width, Math.ceil((x1 + 1) / k) + 1) - left, h: Math.min(cut.height, Math.ceil((y1 + 1) / k) + 1) - top };
  }
  // Onde o recorte entra no quadro final: tamanho do quadro, escala e posição.
  function layout(cut, box, shift) {
    const mx = shift?.x || 0, my = shift?.y || 0;   // arrastar na miniatura, em fração do quadro
    if (frame.mode === 'square') {
      const side = frame.size, inner = side * (1 - 2 * frame.margin / 100), s = Math.min(inner / box.w, inner / box.h);
      return { W: side, H: side, s, dx: (side - box.w * s) / 2 - box.x * s + side * mx, dy: (side - box.h * s) / 2 - box.y * s + side * my };
    }
    if (frame.mode === 'doc') {
      // Retrato: o recorte ocupa a largura (ou a altura, se for baixo), com uma folga acima da cabeça.
      const W = DOC_WIDTH, H = W * 4 / 3, head = H * 0.07;
      const s = Math.max(W * 0.94 / box.w, (H - head) / box.h) * frame.zoom / 100;
      return { W, H, s, dx: (W - box.w * s) / 2 - box.x * s + W * mx, dy: head - box.y * s + H * (frame.shiftY / 100 + my) };
    }
    if (frame.trim) {
      const ref = Math.max(box.w, box.h);
      const pad = Math.ceil((fx.outline ? ref * fx.outlineWidth / 100 : 0) + (fx.shadow ? ref * (fx.shadowBlur * 2 + fx.shadowOffset) / 100 : 0));
      return { W: box.w + pad * 2, H: box.h + pad * 2, s: 1, dx: pad - box.x, dy: pad - box.y };
    }
    return { W: cut.width, H: cut.height, s: 1, dx: 0, dy: 0 };
  }
  // Contorno estilo figurinha: o recorte carimbado em volta de si mesmo e pintado de uma cor só.
  function outlined(cut, place, width) {
    const { W, H, s, dx, dy } = place, w = cut.width * s, h = cut.height * s;
    const ring = board(W, H), rx = ring.getContext('2d');
    const steps = Math.min(48, Math.max(16, Math.ceil(width * 1.5)));
    for (const radius of [width, width / 2]) for (let i = 0; i < steps; i++) {
      const angle = i / steps * Math.PI * 2;
      rx.drawImage(cut, dx + Math.cos(angle) * radius, dy + Math.sin(angle) * radius, w, h);
    }
    rx.globalCompositeOperation = 'source-in'; rx.fillStyle = fx.outlineColor; rx.fillRect(0, 0, W, H);
    rx.globalCompositeOperation = 'source-over'; rx.drawImage(cut, dx, dy, w, h);
    return ring;
  }
  async function draw(item) {
    const cut = await createImageBitmap(item.resultBlob);
    try {
      item.box ||= alphaBox(cut);
      const place = layout(cut, item.box, item.shift), ref = Math.max(item.box.w, item.box.h) * place.s;
      const out = board(place.W, place.H), x = out.getContext('2d');
      x.imageSmoothingQuality = 'high';
      if (hasBackground()) paintBackground(x, out.width, out.height);
      const subject = fx.outline ? outlined(cut, place, Math.max(1, ref * fx.outlineWidth / 100)) : null;
      if (fx.shadow) { x.shadowColor = `rgba(0, 0, 0, ${fx.shadowOpacity / 100})`; x.shadowBlur = ref * fx.shadowBlur / 100; x.shadowOffsetY = ref * fx.shadowOffset / 100; }
      if (subject) x.drawImage(subject, 0, 0); else x.drawImage(cut, place.dx, place.dy, cut.width * place.s, cut.height * place.s);
      return out;
    } finally { cut.close(); }
  }
  async function compose(item) {
    // A miniatura ainda aponta para a composição anterior até o próximo desenho: libera depois.
    if (item.outUrl) { const stale = item.outUrl; setTimeout(() => URL.revokeObjectURL(stale), 3000); }
    item.outBlob = item.outUrl = null; item.outSize = null;
    if (!item.resultBlob || !needsCompose()) return;
    const out = await draw(item), png = outputPng();
    const blob = await encode(out, png ? 'image/png' : 'image/jpeg', bg.quality / 100, 'Não foi possível aplicar o fundo.');
    item.outBlob = blob; item.outExt = png ? 'png' : 'jpg'; item.outUrl = URL.createObjectURL(blob); item.outSize = [out.width, out.height];
  }
  async function recompose() {
    const turn = ++composeRun;
    try { for (const item of items) { if (turn !== composeRun) return; await compose(item); } }
    catch (err) { status(err.message, true); }
    if (turn === composeRun) render();
  }
  const press = (root, key, value) => root.querySelectorAll('.fmt-btn').forEach(btn => { const on = btn.dataset[key] === String(value); btn.classList.toggle('active', on); btn.setAttribute('aria-pressed', String(on)); });
  // Cada controle deslizante: [campo, onde o valor fica guardado, chave].
  const RANGES = [
    ['bgImgZoom', bg, 'imgZoom'], ['bgImgX', bg, 'imgX'], ['bgImgY', bg, 'imgY'], ['bgJpegQuality', bg, 'quality'],
    ['bgMargin', frame, 'margin'], ['bgDocZoom', frame, 'zoom'], ['bgDocY', frame, 'shiftY'],
    ['bgShadowOpacity', fx, 'shadowOpacity'], ['bgShadowBlur', fx, 'shadowBlur'], ['bgShadowOffset', fx, 'shadowOffset'], ['bgOutlineWidth', fx, 'outlineWidth'],
  ];
  const FRAME_HINTS = {
    original: 'Mantém o tamanho e a posição da foto original.',
    square: 'Centraliza o recorte num quadrado, com a margem que você escolher. Arraste a foto pronta para reposicionar.',
    doc: 'Proporção 3:4 (900 × 1200 px), com o rosto no alto do quadro. Arraste a foto pronta para reposicionar.',
  };
  function syncBackgroundControls() {
    const show = (id, on) => $(id).classList.toggle('hidden', !on);
    press($('bgType'), 'type', bg.type); press($('bgFormat'), 'format', bg.format);
    press($('bgFrame'), 'frame', frame.mode); press($('bgSize'), 'size', frame.size);
    $('bgFx').querySelectorAll('.fmt-btn').forEach(btn => { const on = fx[btn.dataset.fx]; btn.classList.toggle('active', on); btn.setAttribute('aria-pressed', String(on)); });
    show('bgColorGroup', bg.type === 'color'); show('bgGradientGroup', bg.type === 'gradient');
    show('bgImageGroup', bg.type === 'image'); show('bgImageAdjust', !!bg.image);
    show('bgFormatGroup', bg.type !== 'none'); show('bgJpegAdjust', bg.format === 'jpeg');
    show('bgSquareAdjust', frame.mode === 'square'); show('bgDocAdjust', frame.mode === 'doc'); show('bgTrimRow', frame.mode === 'original');
    show('bgSheetGroup', frame.mode === 'doc');
    show('bgShadowAdjust', fx.shadow); show('bgOutlineAdjust', fx.outline);
    $('bgFrameHint').textContent = FRAME_HINTS[frame.mode];
    $('bgTrim').checked = frame.trim; $('bgColor').value = bg.color; $('bgOutlineColor').value = fx.outlineColor;
    for (const [id, store, key] of RANGES) { $(id).value = store[key]; $(`${id}Val`).textContent = `${store[key]}%`; }
    window.updateAllRangeFills?.();
    document.querySelectorAll('.bg-swatch').forEach(swatch => swatch.setAttribute('aria-pressed', String(swatch.dataset.color === bg.color)));
    document.querySelectorAll('.bg-ready').forEach(ready => ready.setAttribute('aria-pressed', String(ready.dataset.a === bg.a && ready.dataset.b === bg.b && ready.dataset.dir === bg.dir)));
    $('bgGradA').value = bg.a; $('bgGradB').value = bg.b;
    if ($('bgGradDir').value !== bg.dir) { $('bgGradDir').value = bg.dir; $('bgGradDir').dispatchEvent(new Event('kompres:sync')); }
  }
  // Arrastar um controle dispara muitos eventos: recompõe depois de uma pausa curta.
  function backgroundChanged() { syncBackgroundControls(); update(); clearTimeout(composeTimer); composeTimer = setTimeout(recompose, 120); }
  $('bgType').onclick = event => { const btn = event.target.closest('[data-type]'); if (!btn) return; bg.type = btn.dataset.type; backgroundChanged(); };
  $('bgFormat').onclick = event => { const btn = event.target.closest('[data-format]'); if (!btn) return; bg.format = btn.dataset.format; backgroundChanged(); };
  $('bgFrame').onclick = event => { const btn = event.target.closest('[data-frame]'); if (!btn) return; frame.mode = btn.dataset.frame; backgroundChanged(); };
  $('bgSize').onclick = event => { const btn = event.target.closest('[data-size]'); if (!btn) return; frame.size = Number(btn.dataset.size); backgroundChanged(); };
  $('bgFx').onclick = event => { const btn = event.target.closest('[data-fx]'); if (!btn) return; fx[btn.dataset.fx] = !fx[btn.dataset.fx]; backgroundChanged(); };
  $('bgTrim').onchange = () => { frame.trim = $('bgTrim').checked; backgroundChanged(); };
  for (const [id, store, key] of RANGES) $(id).oninput = () => { store[key] = Number($(id).value); backgroundChanged(); };
  document.querySelectorAll('.bg-swatch').forEach(swatch => swatch.onclick = () => { bg.color = swatch.dataset.color; backgroundChanged(); });
  $('bgColor').oninput = () => { bg.color = $('bgColor').value; backgroundChanged(); };
  $('bgOutlineColor').oninput = () => { fx.outlineColor = $('bgOutlineColor').value; backgroundChanged(); };
  document.querySelectorAll('.bg-ready').forEach(ready => ready.onclick = () => { bg.a = ready.dataset.a; bg.b = ready.dataset.b; bg.dir = ready.dataset.dir; backgroundChanged(); });
  $('bgGradA').oninput = () => { bg.a = $('bgGradA').value; backgroundChanged(); };
  $('bgGradB').oninput = () => { bg.b = $('bgGradB').value; backgroundChanged(); };
  $('bgGradDir').onchange = () => { bg.dir = $('bgGradDir').value; backgroundChanged(); };
  $('bgImageFile').onchange = async () => {
    const file = $('bgImageFile').files[0]; $('bgImageFile').value = '';
    if (!file) return;
    try {
      const picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
      bg.image?.close(); bg.image = picture; $('bgImageName').textContent = file.name; status();
      backgroundChanged();
    } catch { status('Não foi possível abrir a imagem de fundo. Use PNG, JPG ou WebP.', true); }
  };

  /* Usos prontos (barra de presets): cada um parte do zero e liga só o que precisa. */
  const PRESETS = {
    product: { bg: { type: 'color', color: '#ffffff', format: 'jpeg' }, frame: { mode: 'square', size: 1200, margin: 8 } },
    doc: { bg: { type: 'color', color: '#ffffff', format: 'jpeg' }, frame: { mode: 'doc' } },
    logo: { frame: { trim: true } },
    sticker: { frame: { trim: true }, fx: { outline: true, outlineWidth: 2, outlineColor: '#ffffff', shadow: true } },
    swap: { bg: { type: 'color', color: '#ffffff', format: 'jpeg' } },
  };
  function applyPreset(name) {
    const preset = PRESETS[name];
    if (!preset) return;
    Object.assign(bg, { type: 'none', format: 'jpeg', quality: 92 }, preset.bg);
    Object.assign(frame, { mode: 'original', trim: false, size: 1200, margin: 8, zoom: 100, shiftY: 0 }, preset.frame);
    Object.assign(fx, { shadow: false, shadowOpacity: 35, shadowBlur: 4, shadowOffset: 3, outline: false, outlineWidth: 2 }, preset.fx);
    backgroundChanged();
  }
  const presetBar = $('use-group');
  kompres.presetBar({ signal, bar: presetBar, controls: document.querySelector('.tool-side'), apply: applyPreset });
  // Páginas de uso pronto (foto 3x4, produto...) já abrem com o preset delas marcado.
  const startPreset = document.querySelector('.bg-tool')?.dataset.preset;
  if (PRESETS[startPreset]) { const button = presetBar?.querySelector(`[data-use="${startPreset}"]`); if (button) button.click(); else applyPreset(startPreset); }

  /* Folha para impressão: a primeira foto 3x4 repetida em 3 × 4 cm, a 300 DPI. */
  const SHEETS = { '10x15': { w: 1772, h: 1181, cols: 4, rows: 2, name: '10x15' }, a4: { w: 2480, h: 3508, cols: 6, rows: 6, name: 'a4' } };
  $('bgSheet').onclick = async () => {
    const item = items.find(i => i.resultBlob);
    if (busy || !item) return;
    busy = true; update();
    try {
      const photo = await draw(item), paper = SHEETS[$('bgSheetSize').value] || SHEETS['10x15'];
      const pw = 354, ph = 472;   // 3 × 4 cm a 300 DPI
      const sheet = board(paper.w, paper.h), x = sheet.getContext('2d');
      x.fillStyle = '#ffffff'; x.fillRect(0, 0, paper.w, paper.h); x.imageSmoothingQuality = 'high';
      const gapX = (paper.w - paper.cols * pw) / (paper.cols + 1), gapY = (paper.h - paper.rows * ph) / (paper.rows + 1);
      x.strokeStyle = '#c8c8c8'; x.lineWidth = 1;
      for (let row = 0; row < paper.rows; row++) for (let col = 0; col < paper.cols; col++) {
        const px = Math.round(gapX + col * (pw + gapX)), py = Math.round(gapY + row * (ph + gapY));
        x.drawImage(photo, px, py, pw, ph);
        x.strokeRect(px - .5, py - .5, pw + 1, ph + 1);   // linha fina para guiar a tesoura
      }
      const blob = await encode(sheet, 'image/jpeg', 0.95, 'Não foi possível montar a folha.');
      saveBlob(blob, `fotos-3x4-folha-${paper.name}.jpg`); status();
    } catch (err) { status(err.message, true); }
    finally { busy = false; update(); }
  };
  // Trocar a qualidade descarta os recortes prontos: o botão volta a valer para todas as imagens.
  $('bgQuality').onclick = event => {
    const btn = event.target.closest('[data-quality]');
    if (!btn || busy || btn.dataset.quality === quality) return;
    quality = btn.dataset.quality;
    $('bgQuality').querySelectorAll('.fmt-btn').forEach(item => { const on = item === btn; item.classList.toggle('active', on); item.setAttribute('aria-pressed', String(on)); });
    $('bgQualityHint').textContent = quality === 'detail'
      ? 'Analisa a imagem inteira e depois recortes ampliados das bordas, para pegar melhor cabelo, pelos e objetos finos. Demora mais, principalmente em fotos grandes ou sem placa de vídeo.'
      : 'Bom para a maioria das fotos e roda em qualquer aparelho.';
    const redo = items.some(item => item.resultBlob);
    items.forEach(item => {
      if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
      if (item.outUrl) URL.revokeObjectURL(item.outUrl);
      item.resultBlob = item.maskBlob = item.resultUrl = item.outBlob = item.outUrl = item.box = null;
    });
    status(redo ? 'Qualidade alterada. Clique em Remover fundo para refazer o recorte.' : '');
    render();
  };
  syncBackgroundControls();
  update();

  /* Non-destructive editor: brush changes only the alpha mask. */
  const dialog = $('bgEditor'), canvas = $('editorCanvas'), ctx = canvas.getContext('2d'), stage = $('editorStage');
  const mask = document.createElement('canvas'), mc = mask.getContext('2d', {willReadFrequently:true});
  let source = null, editing = null, mode = 'erase', history = [], previous = null, drawing = false, zoom = 1, showOriginal = false, saving = false, returnFocus;
  function composite() { ctx.globalCompositeOperation = 'source-over'; ctx.clearRect(0,0,canvas.width,canvas.height); ctx.drawImage(source,0,0); if (!showOriginal) { ctx.globalCompositeOperation = 'destination-in'; ctx.drawImage(mask,0,0); ctx.globalCompositeOperation = 'source-over'; } }
  function resizeView() {
    if (!editing) return;
    zoom = $('editorZoom').value === 'fit' ? Math.min(1, (stage.clientWidth-48)/canvas.width, (stage.clientHeight-48)/canvas.height) : Number($('editorZoom').value);
    zoom = Math.max(.01,zoom); canvas.style.width = `${canvas.width*zoom}px`; canvas.style.height = `${canvas.height*zoom}px`;
  }
  async function openEditor(item, opener) {
    if (busy || editing) return;
    busy = true; update();
    try {
      source = await createImageBitmap(item.file, {imageOrientation:'from-image'});
      const alpha = await createImageBitmap(item.maskBlob);
      canvas.width = mask.width = item.width; canvas.height = mask.height = item.height;
      mc.clearRect(0,0,mask.width,mask.height); mc.drawImage(alpha,0,0); alpha.close();
      editing = item; returnFocus = opener; history = []; $('editorUndo').disabled = true; $('editorZoom').value = 'fit'; $('editorZoom').dispatchEvent(new Event('kompres:sync')); showOriginal = false;
      $('editorOriginal').setAttribute('aria-pressed','false'); $('editorOriginal').textContent = 'Ver original';
      $('editorStatus').textContent = 'Apague o fundo que sobrou ou restaure detalhes.';
      composite(); dialog.showModal(); resizeView();
    } catch { source?.close(); source = null; editing = null; status('Não foi possível abrir o editor.',true); }
    finally { busy = false; update(); }
  }
  function closeEditor() {
    if (saving) return;
    drawing = false; previous = null; history = []; editing = null; source?.close(); source = null; canvas.width = mask.width = 0; canvas.height = mask.height = 0;
    $('brushCursor').hidden = true; dialog.close(); returnFocus?.focus();
  }
  $('editorClose').onclick = closeEditor;
  dialog.addEventListener('cancel', e => { e.preventDefault(); closeEditor(); });
  $('editorZoom').onchange = resizeView; window.addEventListener('resize',resizeView,{signal});
  $('brushSize').oninput = () => { $('brushValue').textContent = `${$('brushSize').value} px`; window.updateAllRangeFills?.(); };
  document.querySelectorAll('[data-brush]').forEach(btn => btn.onclick = () => { mode = btn.dataset.brush; document.querySelectorAll('[data-brush]').forEach(b => b.setAttribute('aria-pressed',String(b===btn))); canvas.style.cursor = mode==='pan' ? 'grab' : 'crosshair'; });
  document.querySelectorAll('[data-bg]').forEach(btn => btn.onclick = () => { $('editorSurface').dataset.background = btn.dataset.bg; document.querySelectorAll('[data-bg]').forEach(b => b.setAttribute('aria-pressed',String(b===btn))); });
  $('editorOriginal').onclick = () => { showOriginal = !showOriginal; $('editorOriginal').setAttribute('aria-pressed',String(showOriginal)); $('editorOriginal').textContent = showOriginal ? 'Ver recorte' : 'Ver original'; composite(); };
  function point(e) { const r = canvas.getBoundingClientRect(); return {x:(e.clientX-r.left)/zoom,y:(e.clientY-r.top)/zoom}; }
  function cursor(e) { const p=point(e), el=$('brushCursor'); el.hidden=mode==='pan'||showOriginal; el.style.left=`${p.x*zoom}px`; el.style.top=`${p.y*zoom}px`; el.style.width=el.style.height=`${Number($('brushSize').value)*zoom}px`; }
  function remember() {
    // Keep history under 64 MiB, with at most 20 strokes.
    const limit = Math.max(1,Math.min(20,Math.floor(64*1024*1024/(mask.width*mask.height*4))));
    while (history.length>=limit) history.shift();
    history.push(mc.getImageData(0,0,mask.width,mask.height)); $('editorUndo').disabled=false;
  }
  function stroke(from,to) {
    mc.globalCompositeOperation = mode==='erase'?'destination-out':'source-over'; mc.strokeStyle='#fff'; mc.fillStyle='#fff'; mc.lineWidth=Number($('brushSize').value); mc.lineCap='round'; mc.lineJoin='round';
    mc.beginPath(); mc.moveTo(from.x,from.y); mc.lineTo(to.x,to.y); mc.stroke();
    if (from.x===to.x&&from.y===to.y) { mc.beginPath(); mc.arc(to.x,to.y,mc.lineWidth/2,0,Math.PI*2); mc.fill(); }
    mc.globalCompositeOperation='source-over'; composite();
  }
  canvas.oncontextmenu = e => e.preventDefault();
  canvas.onpointerdown = e => {
    if (saving || showOriginal || e.button!==0) return;
    e.preventDefault(); canvas.setPointerCapture(e.pointerId); drawing=true;
    if (mode==='pan') { previous={x:e.clientX,y:e.clientY}; return; }
    remember(); previous=point(e); stroke(previous,previous); cursor(e);
  };
  canvas.onpointermove = e => {
    if (!editing) return; cursor(e); if (!drawing) return;
    if (mode==='pan') { stage.scrollLeft-=e.clientX-previous.x; stage.scrollTop-=e.clientY-previous.y; previous={x:e.clientX,y:e.clientY}; }
    else { const p=point(e); stroke(previous,p); previous=p; }
  };
  function endStroke() { drawing=false; previous=null; }
  canvas.onpointerup=endStroke; canvas.onpointercancel=endStroke; canvas.onlostpointercapture=endStroke; canvas.onpointerleave=()=>{$('brushCursor').hidden=true;};
  function undo() { if (!history.length||saving) return; mc.putImageData(history.pop(),0,0); $('editorUndo').disabled=!history.length; composite(); }
  $('editorUndo').onclick=undo;
  dialog.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();undo();}});
  $('editorSave').onclick = async () => {
    if (!editing||saving) return; saving=true; endStroke(); const controls=[...dialog.querySelectorAll('button,input,select')]; controls.forEach(b=>b.disabled=true); $('editorStatus').textContent='Salvando ajustes…';
    try {
      showOriginal=false; composite(); const result=await canvasBlob(canvas), alpha=await canvasBlob(mask);
      URL.revokeObjectURL(editing.resultUrl); editing.resultBlob=result; editing.maskBlob=alpha; editing.box=null; editing.resultUrl=URL.createObjectURL(result); await compose(editing);
      saving=false; closeEditor(); render();
      // The previous opener was replaced while rendering.
      const index=items.findIndex(i=>i.resultBlob===result); $('bgCards').children[index]?.querySelector('.bg-card-actions button')?.focus();
    } catch(err) { $('editorStatus').textContent=err.message; }
    finally { saving=false; controls.forEach(b=>b.disabled=false); $('editorUndo').disabled=!history.length; }
  };

  // Saiu da página: interrompe a IA, fecha o editor e libera as imagens.
  signal.addEventListener('abort', () => {
    worker?.terminate(); worker = null;
    if (dialog.open) dialog.close();
    source?.close();
    clearTimeout(composeTimer); composeRun++; bg.image?.close(); bg.image = null;
    items.forEach(dispose); items = [];
  });
});
