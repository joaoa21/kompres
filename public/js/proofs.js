/* Comprovantes do Lattes: certificados, diplomas e declarações (PDF ou foto) viram um PDF só,
 * separado por grupos, com índice, folhas de rosto e números. Nada sai do navegador.
 * A primeira parte (KompresProofs) monta o PDF e não depende da tela; a segunda cuida da lista. */
(function (scope) {
  // Grupos iniciais, na ordem das seções do Currículo Lattes. A pessoa renomeia conforme o edital.
  const GROUPS = [
    { kind: 'formacao', name: 'Formação acadêmica' },
    { kind: 'cursos', name: 'Formação complementar' },
    { kind: 'atuacao', name: 'Atuação profissional' },
    { kind: 'producao', name: 'Produção bibliográfica' },
    { kind: 'eventos', name: 'Eventos' },
    { kind: 'outros', name: 'Outros comprovantes' },
  ];
  // Palpite pelo nome do arquivo, do mais específico ao mais geral. A pessoa confere e muda.
  const GUESSES = [
    ['eventos', /congresso|evento|simposio|seminario|palestra|encontro|jornada|semana|ouvinte|workshop|oficina|apresentacao|coloquio/],
    ['producao', /artigo|livro|capitulo|publica|anais|\bdoi\b|isbn|issn|revista|periodico/],
    ['cursos', /\b(mini)?cursos?\b|capacitacao|treinamento|idioma|ingles|espanhol/],
    ['atuacao', /monitoria|estagio|docencia|iniciacao|pibic|pibid|bolsa|vinculo|contrato|ctps|trabalho|extensao/],
    ['formacao', /diploma|historico|graduacao|mestrado|doutorado|especializacao|bacharel|licenciatura|colacao|conclusao/],
  ];
  const plain = (name) => String(name).replace(/\.[^.]+$/, '').replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
  function guessGroup(name) {
    const text = plain(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return GUESSES.find(([, rule]) => rule.test(text))?.[0] || 'outros';
  }
  function titleFrom(name) {
    const text = plain(name);
    return text ? text[0].toLocaleUpperCase('pt-BR') + text.slice(1) : 'Comprovante';
  }
  /** Número de cada comprovante. Grupos vazios não entram nem contam.
   *  'sequence': 1, 2, 3… no documento todo. 'group': 1.1, 1.2, 2.1… */
  function plan(groups, numbering) {
    let count = 0;
    return groups.filter((group) => group.items.length).map((group, g) => ({
      name: group.name.trim() || `Grupo ${g + 1}`,
      number: g + 1,
      items: group.items.map((item, i) => ({ item, title: item.title.trim() || 'Comprovante', number: numbering === 'group' ? `${g + 1}.${i + 1}` : String(++count) })),
    }));
  }

  const A4 = [595.28, 841.89], MARGIN = 56;
  // Quebra o texto na largura; uma palavra maior que a linha é cortada em pedaços.
  function wrap(font, text, size, width) {
    const lines = [];
    let line = '';
    for (let word of text.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) { line = next; continue; }
      if (line) lines.push(line);
      while (font.widthOfTextAtSize(word, size) > width) {
        let cut = word.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(word.slice(0, cut), size) > width) cut--;
        lines.push(word.slice(0, cut)); word = word.slice(cut);
      }
      line = word;
    }
    if (line) lines.push(line);
    return lines.length ? lines : [''];
  }

  /** Foto de celular: reduz a até 2.000 px no lado maior (cerca de 170 dpi em A4, legível).
   *  Devolve o original quando a versão nova não fica menor. */
  async function lighten(file) {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const canvas = document.createElement('canvas');
    try {
      const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', .82));
      return blob && blob.size < file.size ? new File([blob], 'foto.jpg', { type: 'image/jpeg' }) : file;
    } finally { bitmap.close(); canvas.width = 0; canvas.height = 0; }
  }

  /** Abre espaço em branco acima e abaixo da página (como o leitor a mostra) e escreve ali:
   *  o número nunca cobre assinatura, carimbo ou código de autenticação do documento. */
  function addBands(page, font, { top, bottom }) {
    const { PDFName, degrees, rgb } = PDFLib;
    const old = KompresPDF.pageFrame(page);
    const scale = Math.min(4, Math.max(.6, Math.min(old.width, old.height) / A4[0]));
    const size = 9 * scale, band = 24 * scale;
    const up = top ? band : 0, down = bottom ? band : 0;
    const { box, rotation } = old;
    const side = rotation === 90 ? { left: up, right: down, top: 0, bottom: 0 }
      : rotation === 180 ? { left: 0, right: 0, top: down, bottom: up }
        : rotation === 270 ? { left: down, right: up, top: 0, bottom: 0 }
          : { left: 0, right: 0, top: up, bottom: down };
    const next = [box.x - side.left, box.y - side.bottom, box.width + side.left + side.right, box.height + side.top + side.bottom];
    page.setMediaBox(...next);
    page.setCropBox(...next);
    for (const key of ['BleedBox', 'TrimBox', 'ArtBox']) page.node.delete(PDFName.of(key));
    const frame = KompresPDF.pageFrame(page);
    const write = (text, y0, alignRight) => {
      // Fundo branco: esconde sobras que estavam fora da área visível do documento original.
      const a = KompresPDF.toPagePoint(frame, 0, y0), b = KompresPDF.toPagePoint(frame, frame.width, y0 + band);
      page.drawRectangle({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y), color: rgb(1, 1, 1) });
      const width = font.widthOfTextAtSize(text, size);
      const x = alignRight ? frame.width - width - 20 * scale : (frame.width - width) / 2;
      page.drawText(text, { ...KompresPDF.toPagePoint(frame, x, y0 + (band - size * .72) / 2), size, font, color: rgb(.1, .1, .1), rotate: degrees(frame.rotation) });
    };
    if (top) write(top, frame.height - band, true);
    if (bottom) write(bottom, 0, false);
  }

  /** groups: [{ name, items: [{ title, file, image, data }] }]
   *  options: { title, person, index, covers, stamp, pageNumbers, light, numbering } */
  async function build(groups, options, progress = () => {}) {
    const { PDFDocument, StandardFonts, rgb } = PDFLib;
    const doc = await PDFDocument.create();
    const regular = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const clean = (text) => KompresPDF.encodable(regular, text);
    const ink = rgb(.1, .1, .1), soft = rgb(.4, .4, .4);
    const list = plan(groups, options.numbering);
    const total = list.reduce((sum, group) => sum + group.items.length, 0);
    const title = clean(options.title || '').trim() || 'Comprovantes do Currículo Lattes';
    doc.setTitle(title);
    const width = A4[0] - MARGIN * 2;

    // Índice: as linhas são medidas antes, para saber quantas folhas ele ocupa; os números
    // das páginas só são conhecidos (e escritos) depois que os comprovantes entram.
    const sheets = [], rows = [];
    if (options.index) {
      let y = 0, sheet = -1;
      const newSheet = () => { sheets.push(doc.addPage([...A4])); sheet++; y = A4[1] - MARGIN; };
      const write = (line, x, at, size, font, color) => sheets[sheet].drawText(line, { x, y: at, size, font, color });
      newSheet();
      for (const line of wrap(bold, title, 18, width)) { y -= 20; write(line, MARGIN, y, 18, bold, ink); }
      const person = clean(options.person || '').trim();
      if (person) for (const line of wrap(regular, person, 11, width)) { y -= 18; write(line, MARGIN, y, 11, regular, soft); }
      y -= 12;
      for (const group of list) {
        const head = wrap(bold, clean(`${group.number}. ${group.name}`), 12, width);
        if (y - head.length * 16 - 48 < MARGIN) newSheet(); // título de grupo nunca fica sozinho no pé da folha
        y -= 14;
        for (const line of head) { y -= 16; write(line, MARGIN, y, 12, bold, ink); }
        y -= 6;
        for (const entry of group.items) {
          const lines = wrap(regular, clean(entry.title), 10.5, width - 36 - 40);
          const height = lines.length * 14 + 4;
          if (y - height < MARGIN) newSheet();
          rows.push({ entry, sheet, y: y - 14, bottom: y - height });
          write(entry.number, MARGIN, y - 14, 10.5, regular, soft);
          lines.forEach((line, i) => write(line, MARGIN + 36, y - 14 * (i + 1), 10.5, regular, ink));
          y -= height;
        }
      }
    }

    const marks = new Map(); // página → texto do alto
    let done = 0;
    for (const group of list) {
      if (options.covers) {
        const cover = doc.addPage([...A4]);
        const lines = wrap(bold, clean(group.name), 26, width);
        let y = A4[1] / 2 + lines.length * 16;
        for (const line of lines) { cover.drawText(line, { x: (A4[0] - bold.widthOfTextAtSize(line, 26)) / 2, y, size: 26, font: bold, color: ink }); y -= 32; }
        const first = group.items[0].number, last = group.items[group.items.length - 1].number;
        const note = group.items.length === 1 ? `Comprovante ${first}` : `Comprovantes ${first} a ${last}`;
        cover.drawText(note, { x: (A4[0] - regular.widthOfTextAtSize(note, 13)) / 2, y: y - 4, size: 13, font: regular, color: soft });
      }
      for (const entry of group.items) {
        progress(++done, total);
        const { item } = entry;
        try {
          let data = item.data;
          if (item.image) {
            const file = options.light ? await lighten(item.file) : item.file;
            data = await (await KompresPDF.imagesToPdf([{ file }], { pageSize: 'a4-auto', marginMM: 10 })).arrayBuffer();
          }
          const source = await PDFDocument.load(data, { ignoreEncryption: false });
          const copied = await doc.copyPages(source, source.getPageIndices());
          copied.forEach((page) => { doc.addPage(page); if (options.stamp) marks.set(page, `Comprovante ${entry.number}`); });
          entry.page = copied[0];
        } catch (error) {
          throw KompresPDF.fail(`Comprovante ${entry.number}: ${KompresPDF.explainError(error, 'não foi possível ler o arquivo. Ele pode estar corrompido.', { pdf: !item.image })}`);
        }
      }
    }

    const pages = doc.getPages();
    pages.forEach((page, i) => {
      const top = marks.get(page), bottom = options.pageNumbers ? `Página ${i + 1} de ${pages.length}` : '';
      if (top || bottom) addBands(page, regular, { top, bottom });
    });
    for (const row of rows) {
      const sheet = sheets[row.sheet], label = String(pages.indexOf(row.entry.page) + 1);
      sheet.drawText(label, { x: A4[0] - MARGIN - regular.widthOfTextAtSize(label, 10.5), y: row.y, size: 10.5, font: regular, color: ink });
      // A linha inteira do índice leva ao comprovante.
      const link = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [MARGIN, row.bottom, A4[0] - MARGIN, row.y + 12], Border: [0, 0, 0], Dest: [row.entry.page.ref, 'Fit'] }));
      sheet.node.addAnnot(link);
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return { blob: new Blob([bytes], { type: 'application/pdf' }), pages: pages.length, proofs: total };
  }
  scope.KompresProofs = { GROUPS, guessGroup, titleFrom, plan, build };
})(typeof window === 'undefined' ? globalThis : window);

if (typeof kompres !== 'undefined') kompres.register('proofs', (signal, document) => {
  const field = (id) => document.getElementById(id);
  const list = field('proofList'), statusEl = field('proofStatus'), fileInput = field('proofFile');
  const buildBtn = field('proofBuild'), clearBtn = field('proofClear'), groupBtn = field('proofAddGroup');
  if (!list || !fileInput) return;
  if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  let groups = [], seq = 0, generation = 0, busy = false, loading = false, undoState = null;
  const start = () => { groups = KompresProofs.GROUPS.map((group) => ({ ...group, id: ++seq, items: [] })); };
  start();
  const count = () => groups.reduce((sum, group) => sum + group.items.length, 0);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const formatBytes = (bytes) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`);

  function setStatus(message = '', { error = false, undo = false } = {}) {
    statusEl.textContent = message;
    statusEl.hidden = !message;
    statusEl.classList.toggle('error', error);
    if (!undo) return;
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'proof-undo'; button.textContent = 'Desfazer';
    button.addEventListener('click', () => { if (!undoState || busy || loading) return; groups = undoState; undoState = null; setStatus(); render(); });
    statusEl.append(' ', button);
  }
  const snapshot = () => groups.map((group) => ({ ...group, items: [...group.items] }));

  /* ── Entrada ── */

  fileInput.addEventListener('change', () => { addFiles([...fileInput.files]); fileInput.value = ''; }, { signal });
  kompres.fileDrop({ signal, document, zone: field('proofDrop'), onFiles: (files) => addFiles(files) });

  async function thumbOf(data) {
    const doc = await KompresPDF.loadPdf(data);
    try {
      const page = await doc.getPage(1), base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 168 / Math.max(base.width, base.height) });
      const canvas = window.document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff', intent: 'print' }).promise;
      return canvas.toDataURL('image/jpeg', .8);
    } finally { await doc.destroy(); }
  }

  async function addFiles(files) {
    if (!files.length) return;
    if (busy || loading) { setStatus('Aguarde terminar o que está em andamento e adicione de novo.', { error: true }); return; }
    if (!window.PDFLib || !window.KompresPDF) { setStatus('Não foi possível carregar a ferramenta. Recarregue a página.', { error: true }); return; }
    const gen = generation, problems = [];
    let added = 0;
    loading = true; undoState = null; render();
    for (const [i, file] of files.entries()) {
      setStatus(`Lendo arquivo ${i + 1} de ${files.length}…`);
      const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
      const isImage = /^image\/(jpeg|png|webp)$/.test(file.type) || /\.(jpe?g|png|webp)$/i.test(file.name);
      try {
        if (!isPdf && !isImage) throw KompresPDF.fail(/\.hei[cf]$/i.test(file.name) ? 'converta a foto HEIC para JPG antes.' : 'use PDF, JPG, PNG ou WebP.');
        const item = { id: ++seq, title: KompresProofs.titleFrom(file.name), size: file.size, image: !isPdf, file: null, pages: 1, data: null, thumb: '' };
        if (isPdf) {
          item.data = await file.arrayBuffer();
          // A mesma leitura da montagem: arquivo com senha ou quebrado é avisado já aqui.
          item.pages = (await PDFLib.PDFDocument.load(item.data, { ignoreEncryption: false })).getPageCount();
          item.thumb = await thumbOf(item.data).catch(() => '');
        } else {
          item.file = file;
          item.thumb = (await KompresPDF.imageInfo(file)).thumbUrl;
        }
        if (gen !== generation || signal.aborted) return;
        const kind = KompresProofs.guessGroup(file.name);
        (groups.find((group) => group.kind === kind) || groups[groups.length - 1]).items.push(item);
        added++;
        render();
      } catch (error) {
        if (gen !== generation || signal.aborted) return;
        problems.push(`${file.name}: ${KompresPDF.explainError(error, 'não foi possível ler o arquivo.', { pdf: isPdf })}`);
      }
    }
    loading = false;
    setStatus(added ? 'Separamos pelo nome do arquivo. Confira o grupo, o título e a ordem de cada comprovante.' : '');
    if (problems.length) {
      // O que falhou vai em vermelho, uma linha por arquivo; o que deu certo continua neutro.
      const failed = document.createElement('span');
      failed.className = 'proof-failed'; failed.textContent = `${problems.length === 1 ? 'Ficou de fora' : 'Ficaram de fora'}:\n${problems.join('\n')}`;
      statusEl.append(failed); statusEl.hidden = false;
    }
    render();
  }

  /* ── Lista ── */

  function button(act, icon, label, disabled = false) {
    const el = document.createElement('button');
    const arrow = icon.startsWith('ico-');
    el.type = 'button'; el.className = `row-btn${arrow ? ` ${icon}` : ' row-btn-x'}`;
    el.dataset.act = act; el.title = label; el.setAttribute('aria-label', label); el.disabled = disabled || busy || loading;
    if (!arrow) el.innerHTML = `<span class="ico ${icon}" aria-hidden="true"></span>`;
    return el;
  }
  function textInput(className, value, label, onInput) {
    const input = document.createElement('input');
    input.type = 'text'; input.className = className; input.value = value; input.maxLength = 200; input.autocomplete = 'off';
    input.setAttribute('aria-label', label); input.disabled = busy || loading;
    input.addEventListener('input', () => onInput(input.value));
    return input;
  }

  function render() {
    list.replaceChildren();
    if (count()) {
      const numbers = new Map(KompresProofs.plan(groups, field('proofNumbering').value).flatMap((group) => group.items.map((entry) => [entry.item, entry.number])));
      groups.forEach((group, g) => list.append(groupEl(group, g, numbers)));
    }
    groupBtn.hidden = !count();
    updateButtons();
  }

  function groupEl(group, g, numbers) {
    const section = document.createElement('section');
    section.className = 'proof-group'; section.dataset.group = group.id;
    section.setAttribute('aria-label', group.name || 'Grupo');
    const head = document.createElement('div');
    head.className = 'proof-head';
    const tools = document.createElement('div');
    tools.className = 'pdf-actions';
    tools.append(button('up', 'ico-up', 'Subir grupo', g === 0), button('down', 'ico-down', 'Descer grupo', g === groups.length - 1));
    if (!group.items.length) tools.append(button('remove', 'i-x', 'Remover grupo vazio', groups.length === 1));
    head.append(textInput('proof-name', group.name, 'Nome do grupo', (value) => { group.name = value; list.querySelectorAll('.proof-move').forEach(fillMove); }), tools);
    if (!group.items.length) {
      const empty = document.createElement('p');
      empty.className = 'proof-empty'; empty.textContent = 'Vazio. Não entra no PDF.';
      head.append(empty);
    }
    section.append(head);
    group.items.forEach((item, i) => section.append(rowEl(item, group, g, i, numbers.get(item))));
    return section;
  }
  function fillMove(select) {
    const { value } = select;
    select.replaceChildren(...groups.map((group, g) => new Option(group.name.trim() || `Grupo ${g + 1}`, group.id)));
    select.value = value;
  }

  function rowEl(item, group, g, i, number) {
    const row = document.createElement('div');
    row.className = 'pdf-row proof-row'; row.dataset.item = item.id;
    const handle = document.createElement('span');
    handle.className = 'proof-handle'; handle.title = 'Arraste para mudar a ordem ou o grupo'; handle.setAttribute('aria-hidden', 'true');
    handle.innerHTML = '<span class="ico i-grip"></span>';
    const index = document.createElement('span');
    index.className = 'pdf-index'; index.textContent = number;
    const thumb = document.createElement(item.thumb ? 'img' : 'span');
    thumb.className = `pdf-thumb${item.thumb ? '' : ' pdf-thumb-empty'}`;
    if (item.thumb) { thumb.src = item.thumb; thumb.alt = ''; thumb.draggable = false; } else thumb.textContent = 'PDF';
    const info = document.createElement('div');
    info.className = 'pdf-info';
    const meta = document.createElement('small');
    meta.textContent = `${item.image ? 'Foto' : plural(item.pages, 'página', 'páginas')} · ${formatBytes(item.size)}`;
    info.append(textInput('proof-title', item.title, `Título do comprovante ${number}`, (value) => { item.title = value; }), meta);
    const move = document.createElement('select');
    move.className = 'proof-move'; move.setAttribute('aria-label', `Grupo do comprovante ${number}`); move.disabled = busy || loading;
    fillMove(move); move.value = String(group.id);
    move.addEventListener('change', () => {
      const target = groups.find((entry) => String(entry.id) === move.value);
      group.items.splice(group.items.indexOf(item), 1); target.items.push(item);
      changed(); focusOn('item', item.id, '.proof-move');
    });
    const tools = document.createElement('div');
    tools.className = 'pdf-actions';
    tools.append(
      button('up', 'ico-up', `Subir comprovante ${number}`, g === 0 && i === 0),
      button('down', 'ico-down', `Descer comprovante ${number}`, g === groups.length - 1 && i === group.items.length - 1),
      button('remove', 'i-x', `Remover comprovante ${number}`),
    );
    row.append(handle, index, thumb, info, move, tools);
    return row;
  }
  function changed() { undoState = null; setStatus(); render(); }
  // A lista é redesenhada a cada mudança: o foco volta para o mesmo controle.
  function focusOn(type, id, selector) { list.querySelector(`[data-${type}="${id}"] ${selector}`)?.focus(); }

  list.addEventListener('click', (event) => {
    const pressed = event.target.closest('button[data-act]');
    if (!pressed || busy || loading) return;
    const { act } = pressed.dataset, row = pressed.closest('[data-item]');
    const g = groups.findIndex((group) => String(group.id) === pressed.closest('[data-group]').dataset.group), group = groups[g];
    const before = snapshot();
    if (!row) {
      groups.splice(g, 1);
      if (act === 'remove') { undoState = before; render(); setStatus('Grupo removido.', { undo: true }); return; }
      groups.splice(act === 'up' ? g - 1 : g + 1, 0, group);
      changed(); focusOn('group', group.id, `[data-act="${act}"]`);
      return;
    }
    const i = group.items.findIndex((item) => String(item.id) === row.dataset.item), item = group.items[i];
    group.items.splice(i, 1);
    if (act === 'remove') { undoState = before; render(); setStatus('Comprovante removido.', { undo: true }); return; }
    // Na ponta do grupo, a seta leva o comprovante para o grupo vizinho.
    if (act === 'up') { if (i) group.items.splice(i - 1, 0, item); else groups[g - 1].items.push(item); }
    else if (i < group.items.length) group.items.splice(i + 1, 0, item);
    else groups[g + 1].items.unshift(item);
    changed(); focusOn('item', item.id, `[data-act="${act}"]`);
  }, { signal });

  /* ── Arrastar pela alça (mouse e toque), inclusive entre grupos ── */

  let drag = null; // { pointerId, item, row, x, y, mark, raf }
  const unmark = () => list.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((el) => el.classList.remove('drop-before', 'drop-after', 'drop-into'));
  function aim() {
    unmark(); drag.mark = null;
    const section = window.document.elementFromPoint(drag.x, drag.y)?.closest('.proof-group');
    if (!section || !list.contains(section)) return;
    const rows = [...section.querySelectorAll('.proof-row')];
    let at = rows.findIndex((row) => { const rect = row.getBoundingClientRect(); return drag.y < rect.top + rect.height / 2; });
    if (at < 0) at = rows.length;
    if (!rows.length) section.classList.add('drop-into');
    else if (at < rows.length) rows[at].classList.add('drop-before');
    else rows[at - 1].classList.add('drop-after');
    drag.mark = { group: groups.find((entry) => String(entry.id) === section.dataset.group), at };
  }
  /** Perto da borda da janela, rola a página sozinho. */
  function scrollEdges() {
    if (!drag) return;
    const edge = 80, dy = drag.y < edge ? -12 : drag.y > window.innerHeight - edge ? 12 : 0;
    if (dy) { window.scrollBy({ top: dy, behavior: 'instant' }); aim(); }
    drag.raf = requestAnimationFrame(scrollEdges);
  }
  function endDrag() {
    if (!drag) return null;
    const ended = drag;
    cancelAnimationFrame(drag.raf); unmark();
    drag.row.classList.remove('dragging'); window.document.body.classList.remove('proof-grabbing');
    drag = null;
    return ended;
  }
  list.addEventListener('pointerdown', (event) => {
    const handle = event.target.closest('.proof-handle');
    if (!handle || busy || loading || drag || event.button !== 0) return;
    event.preventDefault();
    const row = handle.closest('.proof-row');
    const item = groups.flatMap((group) => group.items).find((entry) => String(entry.id) === row.dataset.item);
    drag = { pointerId: event.pointerId, item, row, x: event.clientX, y: event.clientY, mark: null, raf: 0 };
    row.classList.add('dragging'); window.document.body.classList.add('proof-grabbing');
  }, { signal });
  window.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.x = event.clientX; drag.y = event.clientY;
    aim();
    drag.raf ||= requestAnimationFrame(scrollEdges); // só rola depois que o ponteiro se mexe
  }, { signal });
  window.addEventListener('pointerup', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { item, mark } = endDrag();
    if (!mark) return;
    const from = groups.find((group) => group.items.includes(item)), i = from.items.indexOf(item);
    const at = mark.group === from && i < mark.at ? mark.at - 1 : mark.at;
    if (mark.group === from && at === i) return;
    from.items.splice(i, 1);
    mark.group.items.splice(at, 0, item);
    changed();
  }, { signal });
  window.addEventListener('pointercancel', (event) => { if (drag?.pointerId === event.pointerId) endDrag(); }, { signal });

  /* ── Ações ── */

  function updateButtons() {
    buildBtn.disabled = busy || loading || !count();
    clearBtn.disabled = busy || (!count() && !loading);
    groupBtn.disabled = busy || loading;
    fileInput.disabled = busy;
    buildBtn.textContent = busy ? 'Montando PDF…' : 'Montar e baixar PDF';
  }
  field('proofNumbering').addEventListener('change', render, { signal });
  groupBtn.addEventListener('click', () => {
    const group = { id: ++seq, kind: '', name: 'Novo grupo', items: [] };
    groups.push(group); changed();
    const input = list.querySelector(`[data-group="${group.id}"] .proof-name`);
    input.focus(); input.select();
  }, { signal });
  clearBtn.addEventListener('click', () => {
    generation++; loading = false; endDrag();
    const before = count() ? snapshot() : null;
    start(); render(); undoState = before;
    setStatus(before ? 'Lista limpa.' : '', { undo: !!before });
  }, { signal });

  buildBtn.addEventListener('click', async () => {
    if (busy || loading || !count()) return;
    const checked = (id) => field(id).checked;
    busy = true; undoState = null; render(); setStatus('Montando o PDF…');
    try {
      const result = await KompresProofs.build(groups, {
        title: field('proofTitle').value, person: field('proofPerson').value, numbering: field('proofNumbering').value,
        index: checked('proofIndex'), covers: checked('proofCovers'), stamp: checked('proofStamp'), pageNumbers: checked('proofPages'), light: checked('proofLight'),
      }, (current, total) => { if (!signal.aborted) setStatus(`Montando o comprovante ${current} de ${total}…`); });
      if (signal.aborted) return;
      const url = URL.createObjectURL(result.blob), a = window.document.createElement('a');
      a.href = url; a.download = 'comprovantes-lattes-kompres.pdf'; a.setAttribute('data-ah-label', 'Arquivo baixado');
      window.document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setStatus(`PDF pronto: ${plural(result.proofs, 'comprovante', 'comprovantes')}, ${plural(result.pages, 'página', 'páginas')}, ${formatBytes(result.blob.size)}. Confira o arquivo antes de enviar.`);
    } catch (error) {
      setStatus(KompresPDF.explainError(error, 'Não foi possível montar o PDF. Tente de novo; se continuar, retire o último arquivo adicionado.'), { error: true });
    } finally { busy = false; if (!signal.aborted) render(); }
  }, { signal });

  render();
  signal.addEventListener('abort', () => { generation++; endDrag(); });
});
