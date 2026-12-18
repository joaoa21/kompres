/* Criar currículo (/criar-curriculo/).
 * Os campos da coluna de ajustes viram um PDF montado aqui com o pdf-lib: texto de verdade, numa
 * coluna só, com quebra de página automática. A prévia é esse mesmo PDF desenhado pelo pdf.js,
 * então o que aparece na tela é exatamente o que vai ser baixado. Nada sai do navegador: os
 * campos ficam guardados no localStorage para a pessoa continuar depois. */
kompres.register('resume', (signal, document) => {
  const page = window.document; // o `document` recebido é restrito à página; criar elementos usa o global
  const KEY = 'kompres-curriculo';
  const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  const PDFJS_FONTS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/standard_fonts/';
  const FIELDS = ['name', 'headline', 'city', 'phone', 'email', 'link', 'summary', 'courses', 'skills', 'languages', 'extra'];
  const ITEM_FIELDS = { exp: ['role', 'company', 'period', 'desc'], edu: ['course', 'school', 'period'] };
  const ITEM_LABEL = { exp: 'Experiência', edu: 'Formação' };

  // A4 em pontos e margens.
  const W = 595.28, H = 841.89, MX = 50, MTOP = 46, MBOTTOM = 48, CW = W - 2 * MX;
  const PW = 78, PH = 104; // foto 3x4
  const LH = 1.38;

  const SAMPLE = {
    name: 'Mariana Souza',
    headline: 'Assistente administrativa',
    city: 'Recife, PE', phone: '(81) 90000-0000', email: 'mariana.souza@email.com', link: '',
    summary: 'Assistente administrativa com quatro anos de experiência em rotinas de escritório, atendimento ao cliente e controle financeiro. Organizada, atenta a prazos e acostumada a trabalhar com Excel e sistemas de gestão.',
    exp: [
      { role: 'Assistente administrativa', company: 'Comercial Boa Vista, Recife', period: 'mar/2022 – atual', desc: 'Controle de contas a pagar e a receber\nAtendimento a clientes e fornecedores por telefone e e-mail\nOrganização de documentos e arquivos digitais' },
      { role: 'Recepcionista', company: 'Clínica Bem Estar, Olinda', period: 'fev/2020 – fev/2022', desc: 'Agendamento de consultas e confirmação com os pacientes\nRecebimento de pagamentos e emissão de recibos' },
    ],
    edu: [
      { course: 'Técnico em Administração', school: 'Escola Técnica Estadual', period: '2018 – 2019' },
      { course: 'Ensino médio completo', school: 'Escola Estadual Santos Dumont', period: '2017' },
    ],
    courses: 'Excel avançado, 40 horas, 2023\nAtendimento ao cliente, 20 horas, 2021',
    skills: 'Excel, Pacote Office, atendimento ao cliente, rotinas financeiras, organização, comunicação',
    languages: 'Inglês: básico\nEspanhol: intermediário',
    extra: 'CNH categoria B\nDisponibilidade para início imediato',
  };

  const $ = (id) => document.getElementById(id);
  const on = (target, type, handler) => target.addEventListener(type, handler, { signal });
  const checked = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value;
  const check = (name, value) => { const input = document.querySelector(`input[name="${name}"][value="${value}"]`); if (input) input.checked = true; };

  const form = document.querySelector('.cv-controls');
  const lists = { exp: $('cvExpList'), edu: $('cvEduList') };
  const templates = { exp: $('cvExpTpl'), edu: $('cvEduTpl') };
  const statusLine = $('cvStatus'), caption = $('cvCaption'), pagesBox = $('cvPages'), pageCount = $('cvPageCount');
  const downloadBtn = $('cvDownload'), sampleBtn = $('cvSample'), clearBtn = $('cvClear');
  const broughtBox = $('cvBrought'), broughtFile = $('cvBroughtFile');
  const photoInput = $('cvPhoto'), photoName = $('cvPhotoName'), photoRemove = $('cvPhotoRemove');
  const field = (name) => form.querySelector(`[data-cv="${name}"]`);

  /* ---------- cor ---------- */

  // Cores prontas (do HTML) e "Outra cor", livre. A cor é guardada pelo nome (prontas) ou em hex.
  const colorRadios = [...document.querySelectorAll('input[name="cvColor"]')];
  const COLORS = Object.fromEntries(colorRadios.filter((r) => r.dataset.hex).map((r) => [r.value, r.dataset.hex]));
  const customInput = $('cvCustom'), customRow = $('cvCustomRow');
  const colorChip = $('cvColorChip'), colorName = $('cvColorName'), colorHint = $('cvColorHint');
  const HEX = /^#?([0-9a-f]{6})$/i;
  const hexOf = (color) => COLORS[color] || (HEX.test(color || '') ? `#${HEX.exec(color)[1].toLowerCase()}` : COLORS.marinho);
  // Contraste com o branco (WCAG): a cor aparece em texto sobre branco e atrás do nome em branco.
  function luminance(hex) {
    const n = parseInt(hex.slice(1), 16);
    const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  }
  // Escurece aos poucos uma cor clara demais até o texto ficar legível (contraste de 4,5:1).
  function legible(hex) {
    let n = parseInt(hex.slice(1), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const out = () => `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
    for (let i = 0; i < 40 && 1.05 / (luminance(out()) + 0.05) < 4.5; i++) { r = Math.round(r * 0.92); g = Math.round(g * 0.92); b = Math.round(b * 0.92); }
    return out();
  }
  function readColor() {
    const value = checked('cvColor') || 'marinho';
    return value === 'custom' ? customInput.value : value;
  }
  function writeColor(color) {
    const preset = COLORS[color] ? color : Object.keys(COLORS).find((key) => COLORS[key] === color);
    if (preset) { check('cvColor', preset); return; }
    if (HEX.test(color || '')) { customInput.value = hexOf(color); customInput._kcSync?.(); check('cvColor', 'custom'); return; }
    check('cvColor', 'marinho');
  }
  function colorUi() {
    const radio = document.querySelector('input[name="cvColor"]:checked');
    const custom = radio?.value === 'custom';
    const hex = hexOf(readColor()), used = legible(hex);
    customRow.hidden = !custom;
    colorName.textContent = custom ? 'Outra cor' : radio?.dataset.name || '';
    colorChip.style.background = used;
    colorHint.hidden = used === hex;
  }
  // "Outra cor" abre o seletor de cor do site (colors.js: paleta, recentes, quadro de tom, código e
  // conta-gotas), que troca o <input type="color"> por um botão ao lado dele.
  on(document.querySelector('.cv-color-custom'), 'click', (event) => {
    if (event.target.matches('input')) return; // o clique no rótulo chega de novo no rádio
    setTimeout(() => { colorUi(); customRow.querySelector('.kc-chip')?.click(); }, 0);
  });
  on(customInput, 'input', () => { check('cvColor', 'custom'); colorUi(); });

  let photo = null;       // { data: JPEG em data URL, name }
  let samplePhoto;        // foto do exemplo (undefined: não carregada; null: indisponível)
  let timer = 0, token = 0, lastWidth = 0;
  let notice = '';        // aviso que fica até a pessoa mexer no formulário (foto trazida de outra página)

  /* ---------- formulário ---------- */

  function addItem(kind, data = {}, focus = false) {
    const node = templates[kind].content.firstElementChild.cloneNode(true);
    for (const name of ITEM_FIELDS[kind]) node.querySelector(`[data-f="${name}"]`).value = data[name] || '';
    lists[kind].append(node);
    renumber(kind);
    if (focus) node.querySelector('[data-f]').focus();
  }
  function renumber(kind) {
    const items = [...lists[kind].children];
    items.forEach((item, i) => {
      // Em tela estreita o nome some (CSS) e fica só o número, para caber ao lado dos botões.
      item.querySelector('.cv-item-head').innerHTML = `<span class="cv-item-kind">${ITEM_LABEL[kind]} </span>${i + 1}`;
      item.querySelector('[data-move="-1"]').disabled = i === 0;
      item.querySelector('[data-move="1"]').disabled = i === items.length - 1;
    });
  }
  const readItem = (node, names) => Object.fromEntries(names.map((name) => [name, node.querySelector(`[data-f="${name}"]`).value]));
  const filledItem = (item) => Object.values(item).some((value) => value.trim());

  function readState() {
    const s = { model: checked('cvModel') || 'classico', color: readColor() };
    for (const name of FIELDS) s[name] = field(name).value;
    for (const kind of Object.keys(lists)) s[kind] = [...lists[kind].children].map((node) => readItem(node, ITEM_FIELDS[kind]));
    s.photo = photo?.data || null;
    s.photoName = photo?.name || '';
    return s;
  }
  function writeState(s) {
    check('cvModel', s.model || 'classico');
    writeColor(s.color || 'marinho');
    for (const name of FIELDS) field(name).value = s[name] || '';
    for (const kind of Object.keys(lists)) {
      lists[kind].replaceChildren();
      const items = (s[kind] || []).filter(filledItem);
      (items.length ? items : [{}]).forEach((item) => addItem(kind, item));
    }
    setPhoto(s.photo ? { data: s.photo, name: s.photoName || 'Foto' } : null);
    colorUi();
  }
  const hasContent = (s) => FIELDS.some((name) => s[name].trim()) || s.exp.some(filledItem) || s.edu.some(filledItem) || !!s.photo;

  function save(s) {
    try {
      if (hasContent(s)) localStorage.setItem(KEY, JSON.stringify({ ...s, exp: s.exp.filter(filledItem), edu: s.edu.filter(filledItem) }));
      else localStorage.removeItem(KEY);
    } catch { /* navegador sem espaço ou em modo restrito: o currículo continua funcionando */ }
  }
  function load() {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
  }

  /* ---------- foto ---------- */

  function setPhoto(value) {
    photo = value;
    broughtBox.hidden = true; // o aviso só vale para a foto trazida de outra página
    photoName.textContent = value ? value.name : 'Sem foto';
    photoRemove.hidden = !value;
    if (!value) photoInput.value = '';
  }
  // Corta no formato 3x4 (um pouco acima do centro, onde costuma estar o rosto) e guarda em JPEG.
  async function photoFromSource(source) {
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('imagem'));
      image.src = source;
    });
    const ratio = 3 / 4;
    let sw = img.naturalWidth, sh = img.naturalHeight;
    if (sw / sh > ratio) sw = sh * ratio; else sh = sw / ratio;
    const sx = (img.naturalWidth - sw) / 2;
    const sy = Math.max(0, (img.naturalHeight - sh) * 0.35);
    const canvas = page.createElement('canvas');
    canvas.width = 450; canvas.height = 600;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.88);
  }
  on(photoInput, 'change', async () => {
    const file = photoInput.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      setPhoto({ data: await photoFromSource(url), name: file.name });
      status('');
      schedule(0);
    } catch {
      setPhoto(null);
      status(/heic|heif/i.test(file.type + file.name)
        ? 'Fotos HEIC do iPhone não abrem direto no navegador. Converta antes em <a href="/converter/heic-para-jpg/">HEIC para JPG</a>.'
        : 'Não foi possível abrir essa imagem. Tente uma foto em JPG ou PNG.', true);
    } finally { URL.revokeObjectURL(url); }
  });
  on(photoRemove, 'click', () => { notice = ''; setPhoto(null); schedule(0); photoInput.focus(); });

  /* ---------- PDF ---------- */

  const dataToBytes = (data) => Uint8Array.from(atob(data.split(',')[1]), (c) => c.charCodeAt(0));
  function rgbOf(hex, alpha = 1) {
    const n = parseInt(hex.slice(1), 16);
    const mixWhite = (v) => (v / 255) * alpha + (1 - alpha);
    return PDFLib.rgb(mixWhite((n >> 16) & 255), mixWhite((n >> 8) & 255), mixWhite(n & 255));
  }
  // Caracteres fora da fonte do PDF: alguns têm um equivalente; o resto (emoji, por exemplo) sai.
  const SWAP = { 0x2010: '-', 0x2011: '-', 0x2212: '-', 0x2007: ' ', 0x2009: ' ', 0x202f: ' ', 0x200b: '', 0xfe0f: '', 0x200d: '' };

  async function buildPdf(s, picture) {
    const { PDFDocument, StandardFonts } = PDFLib;
    const doc = await PDFDocument.create();
    const reg = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const charset = new Set(reg.getCharacterSet());
    let dropped = false;
    const clean = (text) => {
      let out = '';
      for (const ch of String(text || '').normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, ' ')) {
        const cp = ch.codePointAt(0);
        if (ch === '\n' || charset.has(cp)) out += ch;
        else if (cp in SWAP) out += SWAP[cp];
        else dropped = true;
      }
      return out.split('\n').map((line) => line.replace(/ {2,}/g, ' ').trim()).join('\n').trim();
    };

    const INK = rgbOf('#1a1a1a'), SOFT = rgbOf('#474747'), MUTED = rgbOf('#6b6b6b'), RULE = rgbOf('#d4d4d4');
    const WHITE = PDFLib.rgb(1, 1, 1);
    const accentHex = legible(hexOf(s.color));
    const accent = rgbOf(accentHex);
    const modern = s.model === 'moderno';

    let pg, y;
    const addPage = () => {
      pg = doc.addPage([W, H]);
      y = H - MTOP;
      if (modern && doc.getPageCount() > 1) pg.drawRectangle({ x: 0, y: H - 8, width: W, height: 8, color: accent });
    };
    const ensure = (h) => { if (y - h < MBOTTOM) addPage(); };
    const width = (text, font, size) => font.widthOfTextAtSize(text, size);

    function wrap(text, font, size, max) {
      const out = [];
      for (const para of text.split('\n')) {
        let line = '';
        for (let word of para.split(' ').filter(Boolean)) {
          while (width(word, font, size) > max) { // palavra maior que a linha (um link, por exemplo)
            let cut = word.length - 1;
            while (cut > 1 && width(word.slice(0, cut), font, size) > max) cut--;
            if (line) { out.push(line); line = ''; }
            out.push(word.slice(0, cut));
            word = word.slice(cut);
          }
          const test = line ? `${line} ${word}` : word;
          if (line && width(test, font, size) > max) { out.push(line); line = word; } else line = test;
        }
        if (line) out.push(line);
      }
      return out;
    }
    // Itens curtos lado a lado (contato, habilidades), quebrando só entre um item e outro.
    function pack(items, font, size, max, sep) {
      const out = [];
      let line = '';
      for (const item of items) {
        const test = line ? line + sep + item : item;
        if (line && width(test, font, size) > max) { out.push(line); line = item; } else line = test;
      }
      if (line) out.push(line);
      return out.flatMap((l) => wrap(l, font, size, max));
    }
    function draw(lines, { x = MX, font = reg, size = 10, color = INK, lh = LH, opacity = 1 } = {}) {
      for (const line of lines) {
        ensure(size * lh);
        pg.drawText(line, { x, y: y - size * 0.8, size, font, color, opacity });
        y -= size * lh;
      }
    }
    function bullets(items, size = 10) {
      for (const item of items) {
        wrap(item, reg, size, CW - 12).forEach((line, i) => {
          ensure(size * LH);
          if (i === 0) pg.drawText('•', { x: MX + 2, y: y - size * 0.8, size, font: reg, color: accent });
          pg.drawText(line, { x: MX + 12, y: y - size * 0.8, size, font: reg, color: INK });
          y -= size * LH;
        });
        y -= 1.5;
      }
    }
    const BULLET = /^[-•*·–—>]\s*/;
    function block(text, size = 10) {
      const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
      if (!lines.length) return;
      if (lines.length > 1 || BULLET.test(lines[0])) bullets(lines.map((line) => line.replace(BULLET, '')).filter(Boolean), size);
      else draw(wrap(lines[0], reg, size, CW), { size });
    }

    let first = true;
    function section(title) {
      y -= first ? 6 : 14;
      first = false;
      ensure(11 + 10 + 3 * 10 * LH); // título com o começo do conteúdo, sem ficar sozinho no fim da página
      const size = 11;
      if (modern) {
        pg.drawRectangle({ x: MX, y: y - size + 1, width: 3.2, height: size - 1, color: accent });
        pg.drawText(title.toUpperCase(), { x: MX + 10, y: y - size * 0.8, size, font: bold, color: INK });
        y -= size + 8;
      } else {
        pg.drawText(title.toUpperCase(), { x: MX, y: y - size * 0.8, size, font: bold, color: accent });
        y -= size + 3;
        pg.drawLine({ start: { x: MX, y }, end: { x: W - MX, y }, thickness: 0.7, color: accent });
        y -= 8;
      }
    }
    function entry(title, right, sub, desc) {
      const tSize = 10.5, rSize = 9, sSize = 9.5;
      const rW = right ? width(right, reg, rSize) + 14 : 0;
      const tl = title ? wrap(title, bold, tSize, CW - rW) : [];
      const sl = sub ? wrap(sub, reg, sSize, tl.length ? CW : CW - rW) : [];
      ensure(tl.length * tSize * LH + sl.length * sSize * LH + (desc ? 2 * 10 * LH : 0));
      // O período é escrito depois do cargo, para quem lê o texto do PDF (sistemas de vagas) ver o cargo primeiro.
      const rightY = y - (tl.length ? tSize : sSize) * 0.8, rightPage = pg;
      draw(tl, { font: bold, size: tSize });
      if (right && !tl.length && !sl.length) y -= rSize * LH;
      if (right) rightPage.drawText(right, { x: W - MX - width(right, reg, rSize), y: rightY, size: rSize, font: reg, color: MUTED });
      draw(sl, { size: sSize, color: SOFT });
      if (desc) { y -= 2; block(desc); }
      y -= 7;
    }

    /* Cabeçalho */
    const name = clean(s.name), headline = clean(s.headline);
    const contacts = [s.city, s.phone, s.email, s.link].map(clean).filter(Boolean);
    const image = picture ? await doc.embedJpg(picture) : null;
    const textW = image ? CW - PW - 20 : CW;
    const nameSize = 24, headSize = 12.5, contactSize = 9.5;
    const nl = name ? wrap(name, bold, nameSize, textW) : [];
    const hl = headline ? wrap(headline, reg, headSize, textW) : [];
    const cl = contacts.length ? pack(contacts, reg, contactSize, textW, '   •   ') : [];
    const textH = nl.length * nameSize * 1.15 + (hl.length ? 3 + hl.length * headSize * 1.3 : 0) + (cl.length ? 7 + cl.length * contactSize * 1.5 : 0);

    addPage();
    if (modern) {
      const pad = 30;
      const bandH = Math.max(textH, image ? PH : 0, 40) + pad * 2;
      pg.drawRectangle({ x: 0, y: H - bandH, width: W, height: bandH, color: accent });
      if (image) {
        const top = H - (bandH - PH) / 2;
        pg.drawRectangle({ x: W - MX - PW - 2.5, y: top - PH - 2.5, width: PW + 5, height: PH + 5, color: WHITE });
        pg.drawImage(image, { x: W - MX - PW, y: top - PH, width: PW, height: PH });
      }
      y = H - (bandH - textH) / 2;
      draw(nl, { font: bold, size: nameSize, color: WHITE, lh: 1.15 });
      if (hl.length) { y -= 3; draw(hl, { size: headSize, color: WHITE, lh: 1.3, opacity: 0.9 }); }
      if (cl.length) { y -= 7; draw(cl, { size: contactSize, color: WHITE, lh: 1.5, opacity: 0.85 }); }
      y = H - bandH - 18;
    } else {
      const top = y;
      if (image) pg.drawImage(image, { x: W - MX - PW, y: top - PH, width: PW, height: PH });
      if (image && textH < PH) y -= (PH - textH) / 2; // texto centralizado ao lado da foto
      draw(nl, { font: bold, size: nameSize, lh: 1.15 });
      if (hl.length) { y -= 3; draw(hl, { size: headSize, color: accent, lh: 1.3 }); }
      if (cl.length) { y -= 7; draw(cl, { size: contactSize, color: SOFT, lh: 1.5 }); }
      if (image) y = Math.min(y, top - PH);
      if (nl.length || hl.length || cl.length || image) {
        y -= 12;
        pg.drawLine({ start: { x: MX, y }, end: { x: W - MX, y }, thickness: 0.8, color: RULE });
        y -= 6;
      }
    }

    /* Seções */
    const summary = clean(s.summary);
    if (summary) { section('Resumo'); draw(wrap(summary, reg, 10, CW), { size: 10 }); }

    const exp = (s.exp || []).map((item) => ({ role: clean(item.role), company: clean(item.company), period: clean(item.period), desc: clean(item.desc) })).filter((item) => item.role || item.company || item.desc);
    if (exp.length) { section('Experiência profissional'); exp.forEach((item) => entry(item.role, item.period, item.company, item.desc)); y += 7; }

    const edu = (s.edu || []).map((item) => ({ course: clean(item.course), school: clean(item.school), period: clean(item.period) })).filter((item) => item.course || item.school);
    if (edu.length) { section('Formação'); edu.forEach((item) => entry(item.course, item.period, item.school, '')); y += 7; }

    const list = (text) => clean(text).split('\n').map((line) => line.replace(BULLET, '').trim()).filter(Boolean);
    const courses = list(s.courses);
    if (courses.length) { section('Cursos e certificados'); bullets(courses); }
    const skills = clean(s.skills).split(/[,;\n]+/).map((item) => item.replace(BULLET, '').trim()).filter(Boolean);
    if (skills.length) { section('Habilidades'); draw(pack(skills, reg, 10, CW, '   •   '), { size: 10, lh: 1.5 }); }
    const languages = list(s.languages);
    if (languages.length) { section('Idiomas'); bullets(languages); }
    const extra = list(s.extra);
    if (extra.length) { section('Informações adicionais'); bullets(extra); }

    const title = String(s.name || '').trim();
    doc.setTitle(title ? `Currículo - ${title}` : 'Currículo');
    if (title) doc.setAuthor(title);
    doc.setSubject('Currículo');
    doc.setCreator('Kompres (kompres.com.br)');
    doc.setProducer('Kompres');
    if (typeof doc.setLanguage === 'function') doc.setLanguage('pt-BR');
    return { bytes: await doc.save(), dropped, pages: doc.getPageCount() };
  }

  /* ---------- prévia ---------- */

  function status(html, isError = false) {
    statusLine.hidden = !html;
    statusLine.innerHTML = html;
    statusLine.classList.toggle('is-error', isError);
  }
  const libsReady = () => !!(window.PDFLib && window.pdfjsLib);

  async function loadSamplePhoto() {
    if (samplePhoto !== undefined) return samplePhoto;
    try { samplePhoto = dataToBytes(await photoFromSource('/img/exemplo/retrato.webp')); } catch { samplePhoto = null; }
    return samplePhoto;
  }

  function schedule(delay = 350) {
    clearTimeout(timer);
    timer = setTimeout(update, delay);
  }
  async function update() {
    const my = ++token;
    const s = readState();
    save(s);
    const filled = hasContent(s);
    const named = !!s.name.trim();
    markTabs(s);
    downloadBtn.disabled = !(filled && named) || !libsReady();
    caption.hidden = filled && named;
    caption.textContent = filled ? 'Falta o nome: ele é o título do currículo.' : 'Exemplo. Comece pelo nome para montar o seu.';
    pagesBox.classList.toggle('is-sample', !filled);
    if (!libsReady()) { status('Não foi possível carregar o gerador de PDF. Verifique a conexão e recarregue a página.', true); return; }
    try {
      const data = filled ? s : { ...SAMPLE, model: s.model, color: s.color };
      const picture = filled ? (s.photo ? dataToBytes(s.photo) : null) : await loadSamplePhoto();
      if (my !== token) return;
      const result = await buildPdf(data, picture);
      if (my !== token) return;
      await render(result.bytes, my);
      if (my !== token) return;
      pageCount.hidden = !filled;
      pageCount.textContent = result.pages === 1 ? '1 página' : `${result.pages} páginas`;
      status(filled && result.dropped ? 'Alguns símbolos, como emoji, não existem na fonte do PDF e ficaram de fora.' : notice);
    } catch (error) {
      console.error(error);
      if (my === token) status('Não foi possível montar a prévia. Recarregue a página e tente de novo.', true);
    }
  }
  async function render(bytes, my) {
    if (!pdfjsLib.GlobalWorkerOptions.workerSrc) pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
    const pdf = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false, standardFontDataUrl: PDFJS_FONTS }).promise;
    try {
      lastWidth = pagesBox.clientWidth || 600;
      const cssWidth = Math.min(lastWidth, 820);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const canvases = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const pdfPage = await pdf.getPage(i);
        const viewport = pdfPage.getViewport({ scale: (cssWidth * dpr) / pdfPage.getViewport({ scale: 1 }).width });
        const canvas = page.createElement('canvas');
        canvas.className = 'cv-page';
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', `Página ${i} do currículo`);
        await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        if (my !== token) return;
        canvases.push(canvas);
      }
      pagesBox.replaceChildren(...canvases);
    } finally {
      pdf.destroy();
    }
  }

  /* ---------- menu de cima ---------- */

  // Cada parte do currículo abre sozinha na coluna ao lado, como os grupos do editor de fotos.
  const tabs = [...document.querySelectorAll('.cv-tab')];
  const panels = Object.fromEntries(tabs.map((tab) => [tab.dataset.tab, $(`cvPanel-${tab.dataset.tab}`)]));
  const side = form.closest('.tool-side');
  const narrow = () => window.matchMedia('(max-width: 900px)').matches;
  function openTab(id, { focusTab = false, reveal = false } = {}) {
    for (const tab of tabs) {
      const active = tab.dataset.tab === id;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      panels[tab.dataset.tab].hidden = !active;
      if (active) {
        tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (focusTab) tab.focus();
      }
    }
    if (side) side.scrollTop = 0;
    // No celular a coluna não rola sozinha: volta para o menu, para a parte nova começar no topo.
    if (reveal && narrow()) tabs[0].parentElement.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  tabs.forEach((tab, i) => {
    on(tab, 'click', () => openTab(tab.dataset.tab));
    on(tab, 'keydown', (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      openTab(tabs[(i + step + tabs.length) % tabs.length].dataset.tab, { focusTab: true });
    });
    const next = tabs[i + 1];
    if (!next) return;
    const button = page.createElement('button');
    button.type = 'button';
    button.className = 'cv-next';
    button.dataset.ahLabel = `Currículo: ir para ${next.dataset.tab}`;
    button.innerHTML = `Próximo: ${next.querySelector('span').textContent}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>`;
    on(button, 'click', () => {
      openTab(next.dataset.tab, { reveal: true });
      panels[next.dataset.tab].querySelector('input:not([type="file"]):not([type="radio"]), textarea')?.focus({ preventScroll: true });
    });
    panels[tab.dataset.tab].append(button);
  });
  // Marquinha nas partes que já têm alguma coisa preenchida.
  const DADOS = ['name', 'headline', 'city', 'phone', 'email', 'link'], MAIS = ['courses', 'skills', 'languages', 'extra'];
  function markTabs(s) {
    const filled = {
      dados: DADOS.some((name) => s[name].trim()) || !!s.photo,
      resumo: !!s.summary.trim(),
      exp: s.exp.some(filledItem),
      edu: s.edu.some(filledItem),
      mais: MAIS.some((name) => s[name].trim()),
    };
    for (const tab of tabs) tab.classList.toggle('is-filled', !!filled[tab.dataset.tab]);
  }

  /* ---------- ações ---------- */

  const slug = (text) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  on(downloadBtn, 'click', async () => {
    const s = readState();
    if (!s.name.trim() || !libsReady()) return;
    clearTimeout(timer);
    const label = downloadBtn.textContent;
    downloadBtn.disabled = true;
    downloadBtn.textContent = 'Gerando…';
    try {
      const { bytes } = await buildPdf(s, s.photo ? dataToBytes(s.photo) : null);
      await kompres.downloads.saveFiles([{ name: `curriculo-${slug(s.name) || 'kompres'}.pdf`, blob: new Blob([bytes], { type: 'application/pdf' }) }]);
    } catch (error) {
      console.error(error);
      status('Não foi possível gerar o PDF. Tente de novo.', true);
    } finally {
      downloadBtn.textContent = label;
      downloadBtn.disabled = false;
    }
  });

  on(sampleBtn, 'click', () => {
    if (hasContent(readState()) && !window.confirm('Trocar o que você digitou pelo exemplo?')) return;
    writeState({ ...SAMPLE, model: checked('cvModel'), color: readColor() });
    schedule(0);
  });
  on(clearBtn, 'click', () => {
    if (hasContent(readState()) && !window.confirm('Apagar todos os campos do currículo? Isso não pode ser desfeito.')) return;
    writeState({ model: checked('cvModel'), color: readColor() });
    try { localStorage.removeItem(KEY); } catch { /* sem acesso ao armazenamento */ }
    notice = '';
    status('');
    schedule(0);
    openTab('dados');
    field('name').focus();
  });

  for (const button of form.querySelectorAll('[data-add]')) {
    on(button, 'click', () => { addItem(button.dataset.add, {}, true); schedule(); });
  }
  for (const [kind, box] of Object.entries(lists)) {
    on(box, 'click', (event) => {
      const button = event.target.closest('button');
      const item = button?.closest('.cv-item');
      if (!item) return;
      if (button.hasAttribute('data-remove')) {
        const next = item.nextElementSibling || item.previousElementSibling;
        item.remove();
        if (!box.children.length) addItem(kind);
        renumber(kind);
        (next || box.firstElementChild)?.querySelector('[data-f]')?.focus();
      } else if (button.dataset.move) {
        const step = Number(button.dataset.move);
        if (step < 0 && item.previousElementSibling) item.previousElementSibling.before(item);
        if (step > 0 && item.nextElementSibling) item.nextElementSibling.after(item);
        renumber(kind);
        button.disabled ? item.querySelector(`[data-move="${-step}"]`)?.focus() : button.focus();
      } else return;
      schedule(0);
    });
  }
  on(form, 'input', (event) => { if (event.target !== photoInput) { notice = ''; schedule(); } });
  on(form, 'change', (event) => { if (event.target.type === 'radio') { colorUi(); schedule(0); } });

  // A prévia acompanha a largura da coluna (girar o celular, redimensionar a janela).
  let resizeTimer = 0;
  on(window, 'resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (Math.abs((pagesBox.clientWidth || 0) - lastWidth) > 40) schedule(0); }, 250);
  });

  writeState(load() || {});
  colorUi();
  schedule(0);

  // Foto trazida pelo botão "Criar currículo com a foto" (foto do Lattes ou foto 3x4). O aviso
  // no topo também deixa baixar só a foto, para quem veio parar aqui sem querer um currículo.
  on($('cvBroughtClose'), 'click', () => { broughtBox.hidden = true; });
  const brought = kompres.downloads?.takeResumePhoto?.();
  if (brought) {
    photoFromSource(brought.data).then((data) => {
      setPhoto({ data, name: brought.from ? `${brought.from} (trazida)` : 'Foto trazida' });
      openTab('dados');
      const file = brought.file?.data?.startsWith('data:image/') ? brought.file : null;
      broughtFile.hidden = !file;
      if (file) {
        const url = URL.createObjectURL(new Blob([dataToBytes(file.data)], { type: file.data.slice(5, file.data.indexOf(';')) }));
        broughtFile.href = url; broughtFile.download = file.name;
        signal?.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
      }
      $('cvBroughtImg').src = data;
      broughtBox.hidden = false;
      schedule(0);
    }).catch(() => status('Não foi possível trazer a foto. Escolha o arquivo em Foto.', true));
  }
});
