/* Organizar páginas de PDF: miniaturas de cada página para reordenar (arrastando ou
 * pelas setas), girar e excluir; dá para juntar páginas de outros PDFs e páginas em
 * branco, e desfazer passo a passo. O resultado é montado com pdf-lib, copiando cada
 * página do seu arquivo de origem; nada sai do navegador. `document` é restrito à
 * página e `signal` aborta ao navegar. */
kompres.register('pdf-organize', (signal, document) => {
  const field = (id) => document.getElementById(id);
  const fileInput = field('orgFile');
  const addInput = field('orgAddFile');
  const dropZone = field('orgDrop');
  const grid = field('orgGrid');
  const statusEl = field('orgStatus');
  const applyBtn = field('orgApply');
  const addBtn = field('orgAdd');
  const blankBtn = field('orgBlank');
  const undoBtn = field('orgUndo');
  const reverseBtn = field('orgReverse');
  const resetBtn = field('orgReset');
  const clearBtn = field('orgClear');
  const fileInfo = field('orgFileInfo');
  if (!fileInput || !grid || !addBtn || !blankBtn || !undoBtn) return;

  const THUMB_PX = 220;   // lado maior da miniatura em px CSS; a tela decide a densidade
  const HISTORY_MAX = 100;
  const A4 = [595.28, 841.89]; // página em branco sem vizinha, em pontos

  let sources = [];    // PDFs abertos: { no (1, 2, …), name, data, doc, count }
  // Ordem atual. Cada página: { key, src (null na página em branco), index (0-based no
  // arquivo de origem), blank, turns, deleted, ratio (largura / altura), card }.
  let pages = [];
  let initial = null;  // estado logo depois de abrir os primeiros arquivos ("Desfazer tudo")
  let history = [];    // estados anteriores, um por ação ("Desfazer")
  let urls = [];       // blob URLs das miniaturas, revogadas ao limpar
  let seq = 0;         // chave crescente: a ordem de chegada das páginas
  let generation = 0;  // invalida leituras e renderizações depois de Limpar
  let busy = false;    // montando o PDF final
  let loading = false; // lendo arquivos

  /* ── Utilidades ── */

  function setStatus(message = '', error = false) {
    statusEl.textContent = message;
    statusEl.hidden = !message;
    statusEl.classList.toggle('error', error);
  }
  function rotationOf(page) { return (((page.turns % 4) + 4) % 4) * 90; }
  const isPdf = (file) => /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.setAttribute('data-ah-label', 'Arquivo baixado');
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  async function releaseDoc(src) {
    const doc = src?.doc;
    if (!doc) return;
    src.doc = null;
    try { await doc.destroy(); } catch { /* já liberado */ }
  }
  function revokeUrls() { urls.forEach((url) => URL.revokeObjectURL(url)); urls = []; }

  /* ── Desfazer: cada ação guarda antes a ordem e o estado de cada página ── */

  const snapshot = () => pages.map((page) => ({ page, turns: page.turns, deleted: page.deleted }));
  function restore(state) {
    pages = state.map((entry) => {
      entry.page.turns = entry.turns;
      entry.page.deleted = entry.deleted;
      return entry.page;
    });
  }
  function remember() {
    history.push(snapshot());
    if (history.length > HISTORY_MAX) history.shift();
  }
  function undo() {
    if (!sources.length || busy || loading || !history.length) return;
    endDrag();
    restore(history.pop());
    setStatus();
    render();
  }

  /* ── Entrada dos arquivos ── */

  fileInput.addEventListener('change', (event) => {
    handleFiles([...event.target.files]);
    fileInput.value = '';
  }, { signal });
  addInput?.addEventListener('change', (event) => {
    handleFiles([...event.target.files]);
    addInput.value = '';
  }, { signal });
  addBtn.addEventListener('click', () => (addInput || fileInput).click(), { signal });
  kompres.fileDrop({ signal, document, zone: dropZone, onFiles: handleFiles });

  /** Abre os PDFs em ordem. Com um documento já aberto, as páginas entram no fim da grade. */
  async function handleFiles(files) {
    if (!files.length) return;
    if (busy) { setStatus('Aguarde terminar de montar o PDF atual.', true); return; }
    if (loading) { setStatus('Aguarde terminar de ler o PDF.', true); return; }
    const pdfs = files.filter(isPdf);
    if (!pdfs.length) { setStatus('Selecione apenas arquivos PDF.', true); return; }

    const gen = generation;
    const adding = sources.length > 0;
    const before = snapshot();
    loading = true;
    setStatus('Lendo o PDF…');
    updateButtons();
    let added = 0, locked = 0, broken = 0;
    for (const file of pdfs) {
      try {
        const data = await file.arrayBuffer();
        const doc = await KompresPDF.loadPdf(data);
        if (gen !== generation || signal.aborted) { await doc.destroy(); return; }
        const src = { no: sources.length + 1, name: file.name, data, doc, count: doc.numPages };
        sources.push(src);
        const fresh = Array.from({ length: doc.numPages }, (_, index) => newPage({ src, index }));
        pages.push(...fresh);
        added++;
        render();
        renderThumbs(src, fresh, gen);
      } catch (err) {
        if (gen !== generation || signal.aborted) return;
        if (err?.name === 'PasswordException') locked++; else broken++;
      }
    }
    loading = false;
    if (added) {
      // Juntar outro PDF é um passo que dá para desfazer; o primeiro define o "original".
      if (adding) { history.push(before); if (history.length > HISTORY_MAX) history.shift(); }
      else { initial = snapshot(); history = []; }
      fileInfo.hidden = false;
    }
    const problems = [];
    if (locked) problems.push(KompresPDF.PASSWORD_MSG);
    if (broken) problems.push('Não foi possível ler este PDF: o arquivo parece corrompido ou incompleto. Abra no programa que o criou, salve de novo e tente outra vez.');
    if (files.length > pdfs.length) problems.push('Os arquivos que não são PDF ficaram de fora.');
    setStatus(problems.join(' '), locked + broken > 0);
    render();
  }

  function newPage(props) {
    const page = { key: ++seq, src: null, index: 0, blank: false, turns: 0, deleted: false, ratio: 0, card: null, ...props };
    page.card = buildCard(page);
    return page;
  }

  /* ── Miniaturas (em sequência, sem travar a interface) ── */

  async function renderThumbs(src, list, gen) {
    const doc = src.doc;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const item of list) {
      if (gen !== generation || signal.aborted) return;
      const card = item.card;
      try {
        const page = await doc.getPage(item.index + 1);
        const base = page.getViewport({ scale: 1 });
        item.ratio = base.width / base.height;
        const scale = (THUMB_PX * dpr) / Math.max(base.width, base.height);
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport, background: '#ffffff', intent: 'print' }).promise;
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
        canvas.width = 0; canvas.height = 0;
        page.cleanup();
        if (gen !== generation || !blob) return;
        const url = URL.createObjectURL(blob);
        urls.push(url);
        const img = card.querySelector('img');
        img.onload = () => card.classList.add('loaded');
        img.src = url;
      } catch {
        if (gen === generation) card.classList.add('thumb-error');
      }
    }
    // Com as miniaturas prontas, o pdf.js não é mais necessário: a montagem usa pdf-lib.
    if (gen === generation) await releaseDoc(src);
  }

  /* ── Cartões ── */

  function buildCard(page) {
    const card = document.createElement('div');
    card.className = 'org-card';
    card.setAttribute('role', 'listitem');
    card.dataset.key = String(page.key);
    card.innerHTML = `
      <div class="org-thumb">
        <img alt="" draggable="false">
        <span class="org-handle" title="Arraste para reordenar" aria-hidden="true"><span class="ico i-grip" aria-hidden="true"></span></span>
        <span class="org-rot" hidden></span>
      </div>
      <div class="org-meta"><span class="org-num"></span></div>
      <div class="org-btns">
        <button type="button" class="org-btn" data-act="left" title="Mover para a esquerda" aria-label="Mover para a esquerda"><span class="ico i-chevron-left" aria-hidden="true"></span></button>
        <button type="button" class="org-btn" data-act="rotate" title="Girar 90°" aria-label="Girar 90°"><span class="ico i-rotate-cw" aria-hidden="true"></span></button>
        <button type="button" class="org-btn org-btn-x" data-act="delete" title="Excluir" aria-label="Excluir página"><span class="ico i-x" aria-hidden="true"></span></button>
        <button type="button" class="org-btn" data-act="right" title="Mover para a direita" aria-label="Mover para a direita"><span class="ico i-chevron-right" aria-hidden="true"></span></button>
      </div>`;
    if (page.blank) {
      // Folha branca desenhada na hora, na proporção da página vizinha.
      const w = 200, h = Math.round(200 / (page.ratio || A4[0] / A4[1]));
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#fff"/></svg>`;
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      urls.push(url);
      card.classList.add('org-blank', 'loaded');
      card.querySelector('img').src = url;
    }
    return card;
  }
  const pageOf = (card) => pages.find((page) => page.card === card);

  /** Nome da página nos rótulos: o PDF de origem só aparece quando há mais de um. */
  function describe(page, many) {
    if (page.blank) return { short: 'Em branco', long: 'a página em branco' };
    const n = page.index + 1;
    return many
      ? { short: `PDF ${page.src.no} · pág. ${n}`, long: `a página ${n} do PDF ${page.src.no}` }
      : { short: `Pág. ${n}`, long: `a página ${n}` };
  }

  /** Reflete `pages` na tela: ordem dos cartões, rotação, exclusão, resumo e botões. */
  function render() {
    grid.replaceChildren(...pages.map((page) => page.card), indicator);
    const many = new Set(pages.filter((page) => page.src).map((page) => page.src)).size > 1;
    pages.forEach((page, position) => {
      const card = page.card;
      const name = describe(page, many);
      const rotation = rotationOf(page);
      card.classList.toggle('deleted', page.deleted);
      const img = card.querySelector('img');
      img.alt = name.long.replace(/^a /, '').replace(/^p/, 'P');
      img.style.transform = `rotate(${page.turns * 90}deg)`;
      card.querySelector('.org-num').textContent = name.short;
      const badge = card.querySelector('.org-rot');
      badge.hidden = !rotation;
      badge.textContent = rotation ? `${rotation}°` : '';
      const left = card.querySelector('[data-act="left"]');
      const right = card.querySelector('[data-act="right"]');
      const rotate = card.querySelector('[data-act="rotate"]');
      left.disabled = busy || position === 0;
      right.disabled = busy || position === pages.length - 1;
      rotate.disabled = busy;
      left.setAttribute('aria-label', `Mover ${name.long} para a esquerda`);
      right.setAttribute('aria-label', `Mover ${name.long} para a direita`);
      rotate.setAttribute('aria-label', `Girar ${name.long} em 90 graus`);
      const del = card.querySelector('[data-act="delete"]');
      del.disabled = busy;
      del.innerHTML = page.deleted ? '<span class="ico i-undo" aria-hidden="true"></span>' : '<span class="ico i-x" aria-hidden="true"></span>';
      del.title = page.deleted ? 'Restaurar' : 'Excluir';
      del.setAttribute('aria-label', `${page.deleted ? 'Restaurar' : 'Excluir'} ${name.long}`);
    });
    updateSummary();
    updateButtons();
  }

  function updateSummary() {
    const used = sources.filter((src) => pages.some((page) => page.src === src));
    const first = used[0] || sources[0];
    field('orgFileName').textContent = first
      ? first.name + (used.length > 1 ? ` + ${used.length - 1} ${used.length === 2 ? 'arquivo' : 'arquivos'}` : '')
      : '';
    const deleted = pages.filter((page) => page.deleted).length;
    const rotated = pages.filter((page) => rotationOf(page)).length;
    const blank = pages.filter((page) => page.blank).length;
    // Fora da ordem de chegada: alguma página veio parar antes de outra mais antiga.
    const reordered = pages.some((page, position) => position > 0 && pages[position - 1].key > page.key);
    const parts = [`${pages.length} página${pages.length === 1 ? '' : 's'}`];
    if (blank) parts.push(`${blank} em branco`);
    if (deleted) parts.push(`${deleted} excluída${deleted === 1 ? '' : 's'}`);
    if (rotated) parts.push(`${rotated} girada${rotated === 1 ? '' : 's'}`);
    if (reordered) parts.push('ordem alterada');
    field('orgSummary').textContent = parts.join(' · ');
  }

  function updateButtons() {
    const ready = sources.length > 0 && !busy && !loading;
    applyBtn.disabled = !ready;
    addBtn.disabled = !ready;
    blankBtn.disabled = !ready;
    undoBtn.disabled = !ready || !history.length;
    reverseBtn.disabled = !ready || pages.length < 2;
    resetBtn.disabled = !ready;
    clearBtn.disabled = (!sources.length && !loading) || busy;
    fileInput.disabled = busy;
    if (addInput) addInput.disabled = busy;
    applyBtn.textContent = busy ? 'Montando PDF…' : 'Aplicar e baixar PDF';
  }

  /* ── Ações por página ── */

  grid.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-act]');
    if (!button || busy || loading) return; // durante a leitura, o histórico do desfazer fica parado
    const page = pageOf(button.closest('.org-card'));
    const position = pages.indexOf(page);
    if (position < 0) return;
    const act = button.dataset.act;
    if (act === 'rotate') { remember(); page.turns++; }
    else if (act === 'delete') { remember(); page.deleted = !page.deleted; }
    else if (act === 'left' && position > 0) { remember(); movePage(position, position - 1); }
    else if (act === 'right' && position < pages.length - 1) { remember(); movePage(position, position + 1); }
    render();
    // O foco segue a página movida (o cartão foi reposicionado no DOM).
    if (act === 'left' || act === 'right') {
      const same = page.card.querySelector(`[data-act="${act}"]`);
      (same.disabled ? page.card.querySelector(`[data-act="${act === 'left' ? 'right' : 'left'}"]`) : same).focus();
    }
  }, { signal });

  function movePage(from, to) {
    const [moved] = pages.splice(from, 1);
    pages.splice(to, 0, moved);
  }

  /* ── Arrastar para reordenar (Pointer Events: mouse e toque) ── */

  let drag = null; // { pointerId, page, card, startX, startY, x, y, active, ghost, target, raf }
  const indicator = document.createElement('div');
  indicator.className = 'org-indicator';
  indicator.hidden = true;
  grid.append(indicator);

  grid.addEventListener('pointerdown', (event) => {
    if (busy || loading || drag || event.button !== 0) return;
    const card = event.target.closest('.org-card');
    if (!card || event.target.closest('button')) return;
    const page = pageOf(card);
    if (!page) return;
    const onHandle = !!event.target.closest('.org-handle');
    // No toque só a alça inicia o arrasto (ela tem touch-action: none); o resto da
    // página continua rolando normalmente. Com mouse, a miniatura inteira serve.
    if (!onHandle && (event.pointerType !== 'mouse' || !event.target.closest('.org-thumb'))) return;
    event.preventDefault();
    drag = { pointerId: event.pointerId, page, card, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, active: false, ghost: null, target: null, raf: 0 };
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
    moveGhost();
    updateTarget();
  }, { signal });
  window.addEventListener('pointerup', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { active, target, page } = drag;
    endDrag();
    if (active && target) {
      const from = pages.indexOf(page);
      let to = target.position + (target.before ? 0 : 1);
      if (to > from) to--;
      if (from >= 0 && to !== from) { remember(); movePage(from, to); }
      render();
    }
  }, { signal });
  window.addEventListener('pointercancel', (event) => {
    if (drag && event.pointerId === drag.pointerId) endDrag();
  }, { signal });

  function startDrag() {
    drag.active = true;
    const thumb = drag.card.querySelector('.org-thumb');
    const rect = thumb.getBoundingClientRect();
    // Fantasma da miniatura que segue o ponteiro; o cartão original fica esmaecido no lugar.
    const ghost = document.createElement('div');
    ghost.className = 'org-ghost';
    ghost.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px`;
    const img = thumb.querySelector('img').cloneNode();
    img.style.transform = `rotate(${drag.page.turns * 90}deg)`;
    ghost.append(img);
    document.body.append(ghost);
    drag.ghost = ghost;
    drag.card.classList.add('dragging');
    grid.classList.add('is-dragging');
    document.body.classList.add('org-grabbing');
    drag.raf = requestAnimationFrame(autoScroll);
  }

  function moveGhost() {
    if (drag.ghost) drag.ghost.style.transform = `translate(${drag.x - drag.startX}px, ${drag.y - drag.startY}px)`;
  }

  /** Perto da borda da janela, rola a página sozinho (no toque ela não rola durante o arrasto). */
  function autoScroll() {
    if (!drag?.active) return;
    const edge = 72, max = 16;
    let dy = 0;
    if (drag.y < edge) dy = -max * (1 - Math.max(0, drag.y) / edge);
    else if (drag.y > window.innerHeight - edge) dy = max * (1 - Math.max(0, window.innerHeight - drag.y) / edge);
    if (dy) { window.scrollBy(0, dy); updateTarget(); }
    drag.raf = requestAnimationFrame(autoScroll);
  }

  /** Decide onde a página entraria: antes ou depois do cartão mais próximo do ponteiro. */
  function updateTarget() {
    const ordered = pages.map((page) => page.card);
    let target = null;
    const hit = document.elementFromPoint(drag.x, drag.y)?.closest?.('.org-card');
    if (hit && hit !== drag.card && grid.contains(hit)) {
      const rect = hit.getBoundingClientRect();
      target = { position: ordered.indexOf(hit), before: drag.x < rect.left + rect.width / 2, rect };
    } else {
      // Ponteiro num espaço entre cartões: usa o cartão da mesma linha mais próximo na horizontal.
      let best = Infinity;
      ordered.forEach((card, position) => {
        if (card === drag.card) return;
        const rect = card.getBoundingClientRect();
        if (drag.y < rect.top || drag.y > rect.bottom) return;
        const distance = Math.abs(drag.x - (rect.left + rect.width / 2));
        if (distance < best) { best = distance; target = { position, before: drag.x < rect.left + rect.width / 2, rect }; }
      });
      if (!target && ordered.length > 1) {
        const first = ordered.find((card) => card !== drag.card), last = [...ordered].reverse().find((card) => card !== drag.card);
        if (drag.y < first.getBoundingClientRect().top) target = { position: ordered.indexOf(first), before: true, rect: first.getBoundingClientRect() };
        else if (drag.y > last.getBoundingClientRect().bottom) target = { position: ordered.indexOf(last), before: false, rect: last.getBoundingClientRect() };
      }
    }
    if (!target) { drag.target = null; indicator.hidden = true; return; }
    drag.target = target;
    const gridRect = grid.getBoundingClientRect();
    const x = (target.before ? target.rect.left : target.rect.right) - gridRect.left;
    indicator.hidden = false;
    indicator.style.cssText = `left:${x}px;top:${target.rect.top - gridRect.top}px;height:${target.rect.height}px`;
  }

  function endDrag() {
    if (!drag) return;
    cancelAnimationFrame(drag.raf);
    drag.ghost?.remove();
    drag.card.classList.remove('dragging');
    try { drag.card.releasePointerCapture(drag.pointerId); } catch { /* ponteiro já solto */ }
    grid.classList.remove('is-dragging');
    document.body.classList.remove('org-grabbing');
    indicator.hidden = true;
    drag = null;
  }

  /* ── Ações gerais ── */

  /** Página em branco no fim da grade, na proporção da última página; dá para arrastar depois. */
  function addBlank() {
    if (!sources.length || busy || loading) return;
    const last = pages[pages.length - 1];
    let ratio = last?.ratio || 0;
    if (ratio && last.turns % 2) ratio = 1 / ratio; // vizinha girada de lado
    remember();
    const page = newPage({ blank: true, ratio });
    pages.push(page);
    setStatus('Página em branco adicionada no fim. Arraste para o lugar certo: no PDF ela sai do tamanho da página vizinha.');
    render();
    page.card.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }

  blankBtn.addEventListener('click', addBlank, { signal });
  undoBtn.addEventListener('click', undo, { signal });
  reverseBtn.addEventListener('click', () => {
    if (!sources.length || busy || loading) return;
    remember();
    pages.reverse();
    render();
  }, { signal });
  resetBtn.addEventListener('click', () => {
    if (!sources.length || busy || loading || !initial) return;
    // Volta ao que foi aberto primeiro; o próprio "Desfazer tudo" pode ser desfeito.
    remember();
    restore(initial);
    setStatus();
    render();
  }, { signal });
  clearBtn.addEventListener('click', () => { if (!busy) clear(); }, { signal });
  applyBtn.addEventListener('click', apply, { signal });

  // Ctrl+Z (ou Cmd+Z) desfaz o último passo, menos quando o foco está num campo de texto.
  window.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'z') return;
    if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if (!sources.length || busy || loading || !history.length) return;
    event.preventDefault();
    undo();
  }, { signal });

  async function clear(resetStatus = true) {
    generation++;
    endDrag();
    const open = sources;
    sources = []; pages = []; history = []; initial = null; loading = false;
    await Promise.all(open.map(releaseDoc));
    revokeUrls();
    grid.replaceChildren(indicator);
    fileInfo.hidden = true;
    field('orgFileName').textContent = '';
    field('orgSummary').textContent = '';
    if (resetStatus) setStatus();
    updateButtons();
  }

  async function apply() {
    if (!sources.length || busy || loading) return;
    const kept = pages.filter((page) => !page.deleted);
    if (!kept.length) { setStatus('Todas as páginas foram excluídas. Restaure pelo menos uma antes de baixar.', true); return; }
    busy = true;
    endDrag();
    setStatus('Montando o PDF…');
    render();
    try {
      const output = await PDFLib.PDFDocument.create();
      // Cada página é copiada do seu arquivo de origem (uma leitura por arquivo usado).
      const copies = new Map();
      for (const src of sources) {
        const mine = kept.filter((page) => page.src === src);
        if (!mine.length) continue;
        const original = await PDFLib.PDFDocument.load(src.data, { ignoreEncryption: false });
        const copied = await output.copyPages(original, mine.map((page) => page.index));
        mine.forEach((page, i) => copies.set(page, copied[i]));
      }
      // Tamanho de cada página como o leitor mostra (com a rotação), para as páginas em branco.
      const dims = kept.map((page) => {
        const copy = copies.get(page);
        if (!copy) return null;
        const delta = rotationOf(page);
        if (delta) copy.setRotation(PDFLib.degrees((copy.getRotation().angle + delta) % 360));
        const box = copy.getCropBox();
        const sideways = Math.round(copy.getRotation().angle / 90) % 2 !== 0;
        return sideways ? [box.height, box.width] : [box.width, box.height];
      });
      const neighbour = (i) => {
        for (let k = i - 1; k >= 0; k--) if (dims[k]) return dims[k];
        for (let k = i + 1; k < dims.length; k++) if (dims[k]) return dims[k];
        return A4;
      };
      kept.forEach((page, i) => {
        if (page.blank) output.addPage(neighbour(i));
        else output.addPage(copies.get(page));
      });
      const bytes = await output.save({ useObjectStreams: true });
      if (signal.aborted || !sources.length) return;
      const name = (sources.find((src) => kept.some((page) => page.src === src)) || sources[0]).name;
      triggerDownload(new Blob([bytes], { type: 'application/pdf' }), `${KompresPDF.safeBase(name)}-organizado-kompres.pdf`);
      const removed = pages.length - kept.length;
      setStatus(`PDF pronto com ${kept.length} página${kept.length === 1 ? '' : 's'}${removed ? ` (${removed} removida${removed === 1 ? '' : 's'})` : ''}. O download começou.`);
    } catch (err) {
      setStatus(KompresPDF.explainError(err, 'Não foi possível montar o PDF. Tente de novo; se continuar, o arquivo pode ter uma estrutura que a ferramenta não lê.'), true);
    } finally {
      busy = false;
      if (sources.length) render(); else updateButtons();
    }
  }

  updateButtons();

  // Ao sair da página: libera os documentos, as miniaturas e um arrasto em andamento.
  signal.addEventListener('abort', () => { generation++; endDrag(); sources.forEach(releaseDoc); revokeUrls(); });
});
