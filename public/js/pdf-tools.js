/* PDF operations shared by the new tools. File bytes stay in the browser. */
(function (scope) {
  function parsePages(value, count) {
    const text = String(value).trim();
    if (!Number.isInteger(count) || count < 1) throw fail('Não foi possível contar as páginas.');
    if (!text || /^todas$/i.test(text)) return Array.from({ length: count }, (_, i) => i);
    const result = [], seen = new Set();
    for (const token of text.split(',')) {
      const match = token.trim().match(/^(\d+)\s*(?:[-–]\s*(\d+))?$/);
      if (!match) throw fail('Informe páginas como 1-3, 7 ou deixe o campo vazio para todas.');
      const first = Number(match[1]), last = Number(match[2] || match[1]);
      if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first || last > count) {
        throw fail(`Use páginas de 1 a ${count}, com intervalos em ordem crescente.`);
      }
      for (let page = first; page <= last; page++) if (!seen.has(page)) { seen.add(page); result.push(page - 1); }
    }
    return result;
  }
  // Um grupo de páginas por trecho separado por vírgula ("1-3, 4-8" → dois grupos); vazio = um grupo com todas.
  function parsePageGroups(value, count) {
    const text = String(value).trim();
    if (!text || /^todas$/i.test(text)) return [parsePages('', count)];
    return text.split(',').map(token => {
      if (!token.trim()) throw fail('Informe páginas como 1-3, 7 ou deixe o campo vazio para todas.');
      return parsePages(token, count);
    });
  }

  /* ── Mensagens de erro ──
     Erros criados aqui (fail) já estão em português e vão direto para a tela. Os das bibliotecas
     (pdf-lib, pdf.js) vêm em inglês: explainError reconhece os motivos comuns e devolve um texto claro. */
  // Aponta para a ferramenta do próprio site que tira a senha.
  const PASSWORD_MSG = 'Este PDF é protegido por senha. Tire a senha em Desbloquear PDF (no menu PDF) e volte com a cópia sem senha.';
  const MEMORY_MSG = 'O arquivo é grande demais para a memória deste aparelho. Feche outras abas ou divida o arquivo em partes e tente de novo.';
  const CORRUPT_MSG = 'Este PDF parece estar corrompido ou incompleto. Abra o arquivo no programa que o criou, salve de novo e tente outra vez.';
  function fail(message) { return Object.assign(new Error(message), { friendly: true }); }
  // options.pdf = false: o arquivo não é PDF (imagens), então não cabe falar em senha nem em PDF corrompido.
  function explainError(err, fallback = 'Não foi possível processar o arquivo.', options = {}) {
    if (err?.friendly) return err.message;
    const text = `${err?.name || ''} ${err?.message || ''}`;
    if (options.pdf !== false && /encrypt|password/i.test(text)) return PASSWORD_MSG;
    if (/out of memory|allocation failed|array buffer allocation|invalid (typed )?array length|invalid array buffer length|invalid string length/i.test(text)) return MEMORY_MSG;
    if (options.pdf !== false && /InvalidPDF|MissingPDF|FormatError|parse|PDF header|invalid object|expected instance|xref|trailer|catalog/i.test(text)) return CORRUPT_MSG;
    return fallback;
  }
  function safeBase(name) {
    return String(name).replace(/\.[^.]+$/, '').replace(/[\\/\x00-\x1f<>:"|?*]/g, '_').slice(0, 140) || 'documento';
  }
  async function loadPdf(data) {
    if (!scope.pdfjsLib) throw fail('Não foi possível carregar o leitor de PDF. Recarregue a página.');
    const task = scope.pdfjsLib.getDocument({ data: data.slice(0), isEvalSupported: false });
    try { return await task.promise; }
    catch (error) { await task.destroy(); throw error; }
  }
  function toBlob(canvas, mime = 'image/png', quality = 1) {
    return new Promise((resolve, reject) => canvas.toBlob(blob => {
      if (blob && blob.type === mime) resolve(blob);
      else reject(fail('Não foi possível gerar a imagem: ela é grande demais para a memória deste aparelho. Tente uma resolução menor.'));
    }, mime, quality));
  }
  const isSvg = file => file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  // SVG: o navegador rasteriza o vetor na medida pedida (nítido em qualquer tamanho).
  // Devolve o desenho num canvas e o tamanho "natural" do SVG, que define a página em Tamanho da imagem.
  // Fontes e imagens por link externo não carregam (o SVG é aberto como <img>, sem scripts).
  async function svgCanvas(file, longSide) {
    const doc = new DOMParser().parseFromString(await file.text(), 'image/svg+xml');
    const svg = doc.documentElement;
    if (svg.nodeName !== 'svg' || doc.querySelector('parsererror')) throw fail('SVG inválido.');
    const px = value => { const n = parseFloat(value); return /%/.test(value || '') || !(n > 0) ? null : n; };
    const viewBox = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const box = viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0 ? { w: viewBox[2], h: viewBox[3] } : null;
    let w = px(svg.getAttribute('width')), h = px(svg.getAttribute('height'));
    if (!w || !h) { w = box?.w ?? w ?? h ?? 1024; h = box?.h ?? h ?? w; }
    if (!box) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const scale = Math.min(longSide / Math.max(w, h), Math.sqrt(40000000 / (w * h)));
    const rw = Math.max(1, Math.round(w * scale)), rh = Math.max(1, Math.round(h * scale));
    svg.setAttribute('width', String(rw)); svg.setAttribute('height', String(rh));
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = rw; canvas.height = rh;
      canvas.getContext('2d').drawImage(img, 0, 0, rw, rh);
      return { canvas, width: w, height: h };
    } finally { URL.revokeObjectURL(url); }
  }
  async function imageInfo(file) {
    if (isSvg(file)) {
      const { canvas, width, height } = await svgCanvas(file, 168);
      try { return { width: Math.round(width), height: Math.round(height), thumbUrl: canvas.toDataURL('image/png') }; }
      finally { canvas.width = 0; canvas.height = 0; }
    }
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    try {
      if (bitmap.width * bitmap.height > 40000000) throw fail('Imagem muito grande. Reduza suas dimensões antes de adicionar.');
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 168 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return { width: bitmap.width, height: bitmap.height, thumbUrl: canvas.toDataURL('image/png') };
    } finally { bitmap.close(); }
  }
  async function imagesToPdf(items, options, progress = () => {}) {
    const doc = await PDFLib.PDFDocument.create();
    const margin = Number(options.marginMM) * 72 / 25.4;
    if (!Number.isFinite(margin) || margin < 0 || margin > 40 * 72 / 25.4) throw fail('Margem inválida.');
    // Duas imagens por página (frente e verso de RG ou CNH): uma em cima da outra, na folha em pé.
    const perPage = options.perPage === 2 ? 2 : 1;
    let sheet = null;
    for (let index = 0; index < items.length; index++) {
      try {
        if (perPage === 1) await addImagePage(doc, items[index], options, margin);
        else {
          const { embedded } = await embedImage(doc, items[index], options);
          const [width, height] = PAGE_SIZES[options.pageSize] && options.pageSize !== 'a4-landscape' ? PAGE_SIZES[options.pageSize] : PAGE_SIZES.a4;
          const slot = index % 2;
          if (slot === 0) sheet = doc.addPage([width, height]);
          const pad = Math.max(margin, 24), cellH = (height - pad * 3) / 2;
          // Documento pequeno não é esticado até a borda: no máximo 60% da largura útil.
          const scale = Math.min(((width - pad * 2) * .6) / embedded.width, cellH / embedded.height);
          const w = embedded.width * scale, h = embedded.height * scale;
          const top = pad + slot * (cellH + pad);
          sheet.drawImage(embedded, { x: (width - w) / 2, y: height - top - (cellH + h) / 2, width: w, height: h });
        }
      }
      catch (err) {
        if (err?.friendly) throw err;
        throw fail(`Imagem ${index + 1} da lista: ${explainError(err, 'não foi possível ler o arquivo. Ele pode estar corrompido.', { pdf: false })}`);
      }
      progress(index + 1, items.length);
    }
    return new Blob([await doc.save()], { type: 'application/pdf' });
  }
  // Tamanhos de página em pontos (1 pt = 1/72 pol). Ofício aqui é o de 216 × 356 mm (Legal).
  const PAGE_SIZES = { a4: [595.28, 841.89], 'a4-landscape': [841.89, 595.28], letter: [612, 792], legal: [612, 1008] };
  const isJpegFile = file => file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name);
  const isWebpFile = file => file.type === 'image/webp' || /\.webp$/i.test(file.name);
  // Orientação EXIF de um JPEG: 1 = normal (ou sem EXIF); 2 a 8 = girada ou espelhada; 0 = não deu para ler.
  function jpegOrientation(b) {
    try {
      if (b[0] !== 0xff || b[1] !== 0xd8) return 0;
      let i = 2;
      while (i + 4 <= b.length) {
        if (b[i] !== 0xff) return 0;
        const marker = b[i + 1];
        if (marker === 0xff) { i++; continue; } // bytes de preenchimento
        if (marker === 0xda || marker === 0xd9) break; // começo dos dados da imagem: o cabeçalho acabou
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; } // marcadores sem tamanho
        const length = (b[i + 2] << 8) | b[i + 3];
        if (length < 2) return 0;
        // APP1 que começa com "Exif\0\0": dentro dele, um TIFF com a etiqueta 0x0112 (orientação).
        if (marker === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66 && b[i + 8] === 0 && b[i + 9] === 0) {
          const start = i + 10, end = Math.min(b.length, i + 2 + length);
          const view = new DataView(b.buffer, b.byteOffset + start, end - start);
          const order = view.getUint16(0);
          if (order !== 0x4949 && order !== 0x4d4d) return 0;
          const little = order === 0x4949;
          const ifd = view.getUint32(4, little);
          const count = view.getUint16(ifd, little);
          for (let n = 0; n < count; n++) {
            const entry = ifd + 2 + n * 12;
            if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little) || 1;
          }
          return 1;
        }
        i += 2 + length;
      }
      return 1;
    } catch { return 0; } // EXIF truncado ou fora do padrão: na dúvida, passa pelo canvas
  }
  // WebP com perdas e sem transparência (o caso das fotos)? Lê só o cabeçalho; na dúvida, responde que não.
  function webpIsOpaquePhoto(b) {
    const tag = offset => String.fromCharCode(b[offset], b[offset + 1], b[offset + 2], b[offset + 3]);
    if (b.length < 34 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return false;
    if (tag(12) === 'VP8 ') return true;
    // Formato estendido: o bit 0x10 avisa que há transparência; o primeiro bloco depois dele diz se é com perdas.
    return tag(12) === 'VP8X' && !(b[20] & 0x10) && tag(30) === 'VP8 ';
  }
  // Acrescenta ao PDF uma página com a imagem do item.
  async function embedImage(doc, item, options) {
    const file = item.file;
    let embedded = null, natural = null; // natural: medidas em px que definem a página em "Tamanho da imagem"
    // JPEG sem rotação EXIF: os bytes originais entram direto no PDF, sem recodificar (não perde qualidade nem incha).
    if (isJpegFile(file) && !options.filter) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (jpegOrientation(bytes) === 1) {
        try { embedded = await doc.embedJpg(bytes); natural = { width: embedded.width, height: embedded.height }; }
        catch { embedded = null; } // JPEG fora do padrão: tenta pelo canvas
      }
    }
    if (!embedded) {
      // SVG: rasterizado com 3508 px no lado maior (A4 a 300 dpi); a página usa o tamanho natural do SVG.
      const svg = isSvg(file) ? await svgCanvas(file, 3508) : null;
      const bitmap = svg ? null : await createImageBitmap(file, { imageOrientation: 'from-image' }); // já aplica a orientação EXIF
      const canvas = svg ? svg.canvas : document.createElement('canvas');
      try {
        natural = svg ? { width: svg.width, height: svg.height } : { width: bitmap.width, height: bitmap.height };
        // Fotos (JPEG e WebP com perdas, sem transparência) saem em JPEG; o resto em PNG, sem perdas.
        const photo = (!!options.filter && !svg) || isJpegFile(file) || (isWebpFile(file) && webpIsOpaquePhoto(new Uint8Array(await file.slice(0, 40).arrayBuffer())));
        if (!svg) {
          // Digitalizar: 2480 px no lado maior (A4 a 300 DPI) bastam e deixam o PDF leve.
          const shrink = options.filter ? Math.min(1, 2480 / Math.max(bitmap.width, bitmap.height)) : 1;
          canvas.width = Math.round(bitmap.width * shrink); canvas.height = Math.round(bitmap.height * shrink);
          const ctx = canvas.getContext('2d', { willReadFrequently: !!options.filter });
          if (photo) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
          ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          if (options.filter) { scanFilter(canvas, options.filter); natural = { width: canvas.width, height: canvas.height }; }
        }
        const blob = await toBlob(canvas, photo ? 'image/jpeg' : 'image/png', options.filter ? .8 : .92);
        const bytes = await blob.arrayBuffer();
        embedded = photo ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
      } finally { bitmap?.close(); canvas.width = 0; canvas.height = 0; }
    }
    return { embedded, natural };
  }
  /** Filtro de digitalização: tira a sombra e o amarelado do papel dividindo cada ponto pela luz
   *  ao redor dele (a foto bem reduzida e ampliada de volta) e reforça o texto. 'bw' sai em cinza. */
  function scanFilter(canvas, kind) {
    const { width, height } = canvas;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const small = document.createElement('canvas'), light = document.createElement('canvas');
    small.width = Math.max(8, Math.round(width / 40)); small.height = Math.max(8, Math.round(height / 40));
    light.width = width; light.height = height;
    const sctx = small.getContext('2d'), lctx = light.getContext('2d', { willReadFrequently: true });
    sctx.imageSmoothingQuality = 'high'; sctx.drawImage(canvas, 0, 0, small.width, small.height);
    lctx.imageSmoothingQuality = 'high'; lctx.drawImage(small, 0, 0, width, height);
    const image = ctx.getImageData(0, 0, width, height), px = image.data, bg = lctx.getImageData(0, 0, width, height).data;
    small.width = 0; light.width = 0;
    // Curva: abaixo de 55% fica mais escuro (texto), acima de 88% vira branco (papel).
    const curve = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) { const t = Math.min(1, Math.max(0, (v / 255 - .35) / .53)); curve[v] = Math.round(255 * t * t * (3 - 2 * t)); }
    for (let i = 0; i < px.length; i += 4) {
      const r = Math.min(255, px[i] * 255 / Math.max(40, bg[i])), g = Math.min(255, px[i + 1] * 255 / Math.max(40, bg[i + 1])), b = Math.min(255, px[i + 2] * 255 / Math.max(40, bg[i + 2]));
      if (kind === 'bw') { px[i] = px[i + 1] = px[i + 2] = curve[Math.round((r * 299 + g * 587 + b * 114) / 1000)]; }
      else {
        // Colorido: a curva vale para o brilho, e a cor de carimbos e assinaturas é mantida.
        const y = (r * 299 + g * 587 + b * 114) / 1000, k = y > 0 ? curve[Math.round(y)] / y : 0;
        px[i] = r * k; px[i + 1] = g * k; px[i + 2] = b * k;
      }
    }
    ctx.putImageData(image, 0, 0);
  }
  async function addImagePage(doc, item, options, margin) {
    const { embedded, natural } = await embedImage(doc, item, options);
    // "A4 · automático": cada página fica em pé ou deitada conforme a imagem, para ela ocupar a folha.
    const size = options.pageSize === 'image'
      ? [natural.width * .75 + margin * 2, natural.height * .75 + margin * 2]
      : options.pageSize === 'a4-auto'
        ? [...(natural.width > natural.height ? PAGE_SIZES['a4-landscape'] : PAGE_SIZES.a4)]
        : [...(PAGE_SIZES[options.pageSize] || PAGE_SIZES.a4)];
    if (Math.max(...size) > 14400) throw fail('A imagem é grande demais para virar uma página do tamanho dela. Em Tamanho da página, escolha A4.');
    const [width, height] = size;
    const scale = Math.min((width - margin * 2) / embedded.width, (height - margin * 2) / embedded.height);
    const drawWidth = embedded.width * scale, drawHeight = embedded.height * scale;
    const page = doc.addPage(size);
    page.drawImage(embedded, { x: (width - drawWidth) / 2, y: (height - drawHeight) / 2, width: drawWidth, height: drawHeight });
  }
  // groups: uma lista de páginas (índices) por arquivo de saída. single = pedido de um PDF só.
  async function extract(item, groups, single, progress = () => {}) {
    const source = await PDFLib.PDFDocument.load(item.data, { ignoreEncryption: false });
    const files = [], used = new Set();
    const pad = index => String(index + 1).padStart(3, '0');
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      const output = await PDFLib.PDFDocument.create();
      const copied = await output.copyPages(source, group);
      copied.forEach(page => output.addPage(page));
      const bytes = await output.save();
      const label = single ? 'paginas' : group.length === 1 ? `pagina-${pad(group[0])}` : `paginas-${pad(group[0])}-${pad(group[group.length - 1])}`;
      // Intervalos repetidos dariam nomes iguais (e um arquivo cobriria o outro no ZIP): numera a partir do segundo.
      let name = `${safeBase(item.name)}-${label}-kompres.pdf`;
      for (let n = 2; used.has(name); n++) name = `${safeBase(item.name)}-${label}-${n}-kompres.pdf`;
      used.add(name);
      files.push({ name, blob: new Blob([bytes], { type: 'application/pdf' }) });
      progress(i + 1, groups.length);
    }
    return files;
  }
  async function exportImages(item, indices, options, progress = () => {}) {
    const doc = await loadPdf(item.data);
    const files = [];
    try {
      for (let i = 0; i < indices.length; i++) {
        const page = await doc.getPage(indices[i] + 1);
        const viewport = page.getViewport({ scale: options.dpi / 72 });
        if (viewport.width * viewport.height > 24000000 || Math.max(viewport.width, viewport.height) > 8192) {
          throw fail(`A página ${indices[i] + 1} é grande demais para ${options.dpi} DPI. Escolha uma resolução menor e converta de novo.`);
        }
        const canvas = document.createElement('canvas');
        try {
          canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
          const ctx = canvas.getContext('2d');
          await page.render({ canvasContext: ctx, viewport, background: '#ffffff', intent: 'print' }).promise;
          const mime = options.format === 'png' ? 'image/png' : 'image/jpeg';
          const blob = await toBlob(canvas, mime, options.quality);
          files.push({ name: `${safeBase(item.name)}-pagina-${String(indices[i] + 1).padStart(3, '0')}.${options.format === 'png' ? 'png' : 'jpg'}`, blob });
        } finally { canvas.width = 0; canvas.height = 0; page.cleanup(); }
        progress(i + 1, indices.length);
      }
    } finally { await doc.destroy(); }
    return files;
  }
  async function rotate(item, indices, angle) {
    const doc = await PDFLib.PDFDocument.load(item.data, { ignoreEncryption: false });
    const pages = doc.getPages();
    for (const index of indices) {
      const page = pages[index];
      page.setRotation(PDFLib.degrees((page.getRotation().angle + angle) % 360));
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return [{ name: `${safeBase(item.name)}-girado-kompres.pdf`, blob: new Blob([bytes], { type: 'application/pdf' }) }];
  }
  // Espelha as páginas sem rasterizar: o conteúdo original fica entre um "q <matriz> cm" e um "Q".
  // O eixo é o que a pessoa vê: numa página com /Rotate 90 ou 270, horizontal e vertical se invertem.
  // Links e campos de formulário (anotações) não são espelhados.
  async function mirror(item, indices, axis) {
    const doc = await PDFLib.PDFDocument.load(item.data, { ignoreEncryption: false });
    const pages = doc.getPages();
    for (const index of indices) {
      const page = pages[index];
      const box = page.getMediaBox();
      const turned = page.getRotation().angle % 180 !== 0;
      const horizontal = (axis === 'horizontal') !== turned;
      const matrix = horizontal ? [-1, 0, 0, 1, 2 * box.x + box.width, 0] : [1, 0, 0, -1, 0, 2 * box.y + box.height];
      const start = doc.context.register(doc.context.contentStream([PDFLib.pushGraphicsState(), PDFLib.concatTransformationMatrix(...matrix)]));
      const end = doc.context.register(doc.context.contentStream([PDFLib.popGraphicsState()]));
      if (!page.node.wrapContentStreams(start, end)) throw fail('Não foi possível espelhar este PDF.');
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return [{ name: `${safeBase(item.name)}-espelhado-kompres.pdf`, blob: new Blob([bytes], { type: 'application/pdf' }) }];
  }
  async function removePages(item, indices) {
    const source = await PDFLib.PDFDocument.load(item.data, { ignoreEncryption: false });
    const remove = new Set(indices);
    const keep = source.getPageIndices().filter(index => !remove.has(index));
    if (!keep.length) throw fail('O PDF ficaria sem páginas. Deixe pelo menos uma.');
    const output = await PDFLib.PDFDocument.create();
    (await output.copyPages(source, keep)).forEach(page => output.addPage(page));
    const bytes = await output.save({ useObjectStreams: true });
    return [{ name: `${safeBase(item.name)}-paginas-removidas-kompres.pdf`, blob: new Blob([bytes], { type: 'application/pdf' }) }];
  }

  /* ── Posicionamento no sistema "visual" ──
     O leitor exibe a página girada por /Rotate, mas pdf-lib desenha no sistema sem rotação.
     Os helpers abaixo trabalham em coordenadas de como o leitor mostra (origem no canto
     inferior esquerdo visível) e convertem para o sistema da página. */
  const MM = 72 / 25.4;
  const normalizeAngle = angle => ((Math.round(angle) % 360) + 360) % 360;
  function pageFrame(page) {
    const box = page.getCropBox(); // área visível; cai para a MediaBox quando não há CropBox
    const rotation = normalizeAngle(page.getRotation().angle);
    const sideways = rotation === 90 || rotation === 270;
    return { box, rotation, width: sideways ? box.height : box.width, height: sideways ? box.width : box.height };
  }
  function toPagePoint(frame, x, y) {
    const { box, rotation } = frame;
    if (rotation === 90) return { x: box.x + box.width - y, y: box.y + x };
    if (rotation === 180) return { x: box.x + box.width - x, y: box.y + box.height - y };
    if (rotation === 270) return { x: box.x + y, y: box.y + box.height - x };
    return { x: box.x + x, y: box.y + y };
  }
  const CAP_HEIGHT = .72; // altura das maiúsculas da Helvetica em relação ao tamanho da fonte

  const WATERMARK_COLORS = { gray: [.5, .5, .5], black: [0, 0, 0], red: [.8, .1, .1], blue: [.1, .3, .75] };
  const WATERMARK_ANGLES = [0, 45, -45, 90]; // ângulos da posição Livre (graus, anti-horário como no PDF)
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  // WinAnsi cobre os acentos do português; o que a fonte não codifica vira "?".
  // Aceita a fonte embutida (PDFFont) ou o StandardFontEmbedder usado pela prévia.
  function encodable(font, text) {
    return Array.from(String(text).replace(/[\x00-\x1f\x7f]/g, '')).map(ch => { try { font.encodeText(ch); return ch; } catch { return '?'; } }).join('');
  }

  /* ── Marca d'água: geometria comum ao PDF e à prévia ──
     watermarkLayout trabalha no sistema visual (origem no canto inferior esquerdo da página
     como o leitor mostra, y para cima) e devolve o tamanho da marca, o ângulo e o CENTRO de
     cada carimbo. aspect = altura ÷ largura da marca (imagem: proporção; texto: altura das
     maiúsculas ÷ largura do texto). É pura: a prévia usa a mesma conta e bate com o PDF.
     Posição Livre: options.free = { x, y } é o centro em frações da página visível (x a partir
     da esquerda, y a partir do topo, como na tela) e options.size é a largura em % da página. */
  function watermarkLayout(W, H, options, aspect) {
    const position = String(options.position || 'diagonal');
    const free = position === 'free', diagonal = position === 'diagonal', tile = position === 'tile';
    const sizePct = clamp(Number(options.size) || 0, 1, 100) / 100;
    const angle = free ? (WATERMARK_ANGLES.includes(Number(options.angle)) ? Number(options.angle) : 0) : diagonal ? 45 : 0;
    const margin = Math.min(12 * MM, W * .06, H * .06);
    // Largura em % da página visível; a altura segue a proporção da imagem ou da fonte.
    let w = W * sizePct, h = w * aspect;
    if (!free) {
      // Reduz para caber: na diagonal, a caixa girada; nos cantos, dentro das margens.
      // Na posição Livre quem decide é a pessoa (o que passar da página é cortado, como na prévia).
      const fit = diagonal ? Math.min(W, H) * .95 * Math.SQRT2 / (w + h) : tile ? Math.min(W / w, H / h) : Math.min((W - 2 * margin) / w, (H - 2 * margin) / h);
      if (fit < 1) { w *= fit; h *= fit; }
    }
    const spots = [];
    if (free) {
      const frac = value => value !== null && value !== '' && Number.isFinite(Number(value)) ? clamp(Number(value), 0, 1) : .5;
      spots.push({ x: frac(options.free?.x) * W, y: (1 - frac(options.free?.y)) * H });
    } else if (tile) {
      let cellW = w * 1.6, cellH = Math.max(h * 3, cellW * .5);
      let cols = Math.ceil(W / cellW), rows = Math.ceil(H / cellH);
      if (cols * rows > 400) { const grow = Math.sqrt(cols * rows / 400); cellW *= grow; cellH *= grow; cols = Math.ceil(W / cellW); rows = Math.ceil(H / cellH); } // limite de carimbos por página
      const x0 = (W - cols * cellW + cellW - w) / 2, y0 = (H - rows * cellH + cellH - h) / 2;
      for (let row = 0; row < rows; row++) {
        const shift = row % 2 ? cellW / 2 : 0; // linhas alternadas deslocadas: mosaico menos regular
        for (let col = -1; col < cols; col++) spots.push({ x: x0 + col * cellW + shift + w / 2, y: y0 + row * cellH + h / 2 });
      }
    } else if (diagonal || position === 'center') {
      spots.push({ x: W / 2, y: H / 2 });
    } else {
      const right = position.endsWith('right'), top = position.startsWith('top');
      spots.push({ x: (right ? W - margin - w : margin) + w / 2, y: (top ? H - margin - h : margin) + h / 2 });
    }
    return { w, h, angle, spots };
  }
  /** Leva a geometria visual para pontos da página: para cada carimbo, o canto de ancoragem
   *  (inferior esquerdo do texto/imagem, já girado) e o ângulo final do desenho, respeitando
   *  /Rotate e CropBox. frame vem de pageFrame. */
  function watermarkPlacements(frame, options, aspect) {
    const layout = watermarkLayout(frame.width, frame.height, options, aspect);
    // A âncora do desenho é o canto inferior esquerdo: desloca do centro pelo meio do bloco (girado).
    const rad = layout.angle * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
    const hx = layout.w / 2, hy = layout.h / 2;
    const points = layout.spots.map(c => toPagePoint(frame, c.x - (hx * cos - hy * sin), c.y - (hx * sin + hy * cos)));
    return { w: layout.w, h: layout.h, angle: layout.angle, points, rotate: layout.angle + frame.rotation };
  }
  // Texto da marca como vai para o PDF (Helvetica Bold, WinAnsi) e sua largura com fonte de 1 pt.
  // Sem criar documento: a prévia chama a cada tecla.
  let helveticaBold = null, lastText = null;
  function watermarkText(value) {
    if (lastText && lastText.value === value) return lastText.result;
    helveticaBold ||= PDFLib.StandardFontEmbedder.for(PDFLib.StandardFonts.HelveticaBold);
    const text = encodable(helveticaBold, value).trim();
    const unitWidth = text ? helveticaBold.widthOfTextAtSize(text, 1) : 0;
    const result = { text, unitWidth, aspect: unitWidth ? CAP_HEIGHT / unitWidth : 0 };
    lastText = { value, result };
    return result;
  }
  // Largura e altura de um PNG ou JPG pelos bytes (as mesmas que o pdf-lib usa ao embutir).
  function imageDims(input) {
    const b = new Uint8Array(input || []);
    if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
      const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
      const width = view.getUint32(16), height = view.getUint32(20);
      return width && height ? { width, height } : null;
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 8 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const marker = b[i + 1];
        if (marker === 0xff) { i++; continue; } // bytes de preenchimento
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { i += 2; continue; } // marcadores sem tamanho
        // SOF0…SOF15 (menos DHT, JPG e DAC): altura e largura logo depois da precisão.
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          const height = (b[i + 5] << 8) | b[i + 6], width = (b[i + 7] << 8) | b[i + 8];
          return width && height ? { width, height } : null;
        }
        i += 2 + ((b[i + 2] << 8) | b[i + 3]);
      }
    }
    return null;
  }

  async function watermark(item, indices, options) {
    const doc = await PDFLib.PDFDocument.load(item.data, { ignoreEncryption: false });
    const opacity = Math.min(1, Math.max(.02, Number(options.opacity) / 100));
    const color = PDFLib.rgb(...(WATERMARK_COLORS[options.color] || WATERMARK_COLORS.gray));
    let font, text, unitWidth, image, aspect;
    if (options.type === 'image') {
      const bytes = new Uint8Array(options.image || []);
      const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
      const jpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
      if (!png && !jpg) throw fail("A marca d'água precisa ser uma imagem PNG ou JPG.");
      image = png ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      aspect = image.height / image.width;
    } else {
      font = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
      text = encodable(font, options.text).trim();
      if (!text) throw fail("Digite o texto da marca d'água.");
      unitWidth = font.widthOfTextAtSize(text, 1);
      aspect = CAP_HEIGHT / unitWidth;
    }
    const pages = doc.getPages();
    for (const index of indices) {
      const page = pages[index];
      // Mesma posição relativa em todas as páginas escolhidas, cada uma com o seu tamanho e /Rotate.
      const place = watermarkPlacements(pageFrame(page), options, aspect);
      const rotate = PDFLib.degrees(place.rotate);
      const size = image ? null : place.w / unitWidth;
      for (const point of place.points) {
        if (image) page.drawImage(image, { x: point.x, y: point.y, width: place.w, height: place.h, rotate, opacity });
        else page.drawText(text, { x: point.x, y: point.y, size, font, color, rotate, opacity });
      }
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return [{ name: `${safeBase(item.name)}-marca-dagua-kompres.pdf`, blob: new Blob([bytes], { type: 'application/pdf' }) }];
  }

  const NUMBER_FORMATS = {
    n: n => `${n}`,
    'pagina-n': n => `Página ${n}`,
    'n-de-total': (n, total) => `${n} de ${total}`,
    'pagina-n-de-total': (n, total) => `Página ${n} de ${total}`,
  };
  async function numberPages(item, indices, options) {
    const start = Number(options.start);
    if (!Number.isInteger(start) || start < 0 || start > 999999) throw fail('O número inicial precisa ser um inteiro entre 0 e 999999.');
    const doc = await PDFLib.PDFDocument.load(item.data, { ignoreEncryption: false });
    const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    const size = [10, 12, 14].includes(Number(options.fontSize)) ? Number(options.fontSize) : 12;
    const format = NUMBER_FORMATS[options.format] || NUMBER_FORMATS.n;
    const [vertical, horizontal] = String(options.position || 'bottom-center').split('-');
    const pages = doc.getPages();
    const total = pages.length + start - 1; // "1 de N": N é o número da última página do documento
    const margin = 12 * MM;
    for (const index of indices) {
      const page = pages[index];
      const frame = pageFrame(page);
      const label = format(index + start, total); // a contagem segue a posição da página, mesmo pulando algumas
      const w = font.widthOfTextAtSize(label, size), h = size * CAP_HEIGHT;
      const x = horizontal === 'left' ? margin : horizontal === 'right' ? frame.width - margin - w : (frame.width - w) / 2;
      const y = vertical === 'top' ? frame.height - margin - h : margin;
      const point = toPagePoint(frame, x, y);
      page.drawText(label, { x: point.x, y: point.y, size, font, color: PDFLib.rgb(0, 0, 0), rotate: PDFLib.degrees(frame.rotation) });
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return [{ name: `${safeBase(item.name)}-numerado-kompres.pdf`, blob: new Blob([bytes], { type: 'application/pdf' }) }];
  }

  async function crop(item, indices, margins) {
    const cut = {};
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const value = Number(margins?.[side]);
      if (!Number.isFinite(value) || value < 0) throw fail('As margens precisam ser números em milímetros, a partir de 0.');
      cut[side] = value * MM;
    }
    if (!Object.values(cut).some(value => value > 0)) throw fail('Informe pelo menos uma margem maior que zero.');
    const doc = await PDFLib.PDFDocument.load(item.data, { ignoreEncryption: false });
    const pages = doc.getPages();
    for (const index of indices) {
      const page = pages[index];
      const rotation = normalizeAngle(page.getRotation().angle);
      // "Superior" é o topo como o leitor exibe: em páginas giradas, os lados trocam de lugar.
      const sides = rotation === 90 ? { left: cut.top, bottom: cut.left, right: cut.bottom, top: cut.right }
        : rotation === 180 ? { left: cut.right, bottom: cut.top, right: cut.left, top: cut.bottom }
        : rotation === 270 ? { left: cut.bottom, bottom: cut.right, right: cut.top, top: cut.left }
        : { left: cut.left, bottom: cut.bottom, right: cut.right, top: cut.top };
      const box = page.getCropBox(); // parte da área visível (CropBox ou, sem ela, MediaBox)
      const width = box.width - sides.left - sides.right, height = box.height - sides.bottom - sides.top;
      if (width < 20 * MM || height < 20 * MM) throw fail(`A página ${index + 1} ficaria com menos de 20 mm de largura ou altura. Reduza as margens.`);
      const x = box.x + sides.left, y = box.y + sides.bottom;
      // MediaBox e CropBox juntas: alguns leitores só respeitam uma delas.
      page.setMediaBox(x, y, width, height);
      page.setCropBox(x, y, width, height);
      for (const [key, setter] of [['BleedBox', 'setBleedBox'], ['TrimBox', 'setTrimBox'], ['ArtBox', 'setArtBox']]) {
        if (page.node.has(PDFLib.PDFName.of(key)) && typeof page[setter] === 'function') page[setter](x, y, width, height);
      }
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return [{ name: `${safeBase(item.name)}-recortado-kompres.pdf`, blob: new Blob([bytes], { type: 'application/pdf' }) }];
  }

  /* ── PDF para texto ──
     layoutText recebe os trechos já na página como o leitor mostra (y cresce para baixo):
     { str, x, y (linha de base), w (largura), h (altura da fonte), eol (hasEOL do pdf.js) }.
     Agrupa por linha (y com tolerância), ordena cada linha por x e separa parágrafos pelos
     saltos verticais grandes. É pura, para poder ser testada fora do navegador. */
  function layoutText(items, options = {}) {
    const parts = [];
    for (const item of items || []) {
      if (!item || typeof item.str !== 'string' || !Number.isFinite(item.x) || !Number.isFinite(item.y)) continue;
      const str = item.str.replace(/\s+/g, ' ');
      // Trecho vazio só com quebra de linha: a quebra vale para o trecho anterior.
      if (!str.trim()) { if (item.eol && parts.length) parts[parts.length - 1].eol = true; continue; }
      parts.push({ str, x: item.x, y: item.y, w: Math.max(0, Number(item.w) || 0), h: Math.abs(Number(item.h)) || 10, eol: !!item.eol });
    }
    if (!parts.length) return '';

    // Linhas: mesma linha de base, com folga de meia altura (pega índices e expoentes).
    const lines = [];
    for (const part of parts.slice().sort((a, b) => a.y - b.y || a.x - b.x)) {
      const line = lines[lines.length - 1];
      if (line && Math.abs(part.y - line.y) <= Math.max(2, .5 * Math.max(line.h, part.h))) {
        line.items.push(part);
        if (part.h > line.h) { line.h = part.h; line.y = part.y; } // a base da linha é a do texto maior
      } else lines.push({ y: part.y, h: part.h, items: [part] });
    }
    for (const line of lines) {
      let text = '', prev = null;
      for (const part of line.items.sort((a, b) => a.x - b.x)) {
        if (prev && part.str === prev.str && Math.abs(part.x - prev.x) < 1) continue; // negrito falso: o mesmo texto desenhado duas vezes
        if (prev) {
          const gap = part.x - (prev.x + prev.w);
          // Espaço quando há distância entre os trechos ou o pdf.js marcou fim de linha (ex.: duas colunas).
          if ((prev.eol || gap > .15 * Math.min(prev.h, part.h)) && !/ $/.test(text) && !/^ /.test(part.str)) text += ' ';
        }
        text += part.str; prev = part;
      }
      line.text = text.trim();
    }

    // Parágrafo: salto bem maior que o espaçamento típico entre linhas da página.
    const gaps = lines.slice(1).map((line, i) => line.y - lines[i].y).filter(gap => gap > 0).sort((a, b) => a - b);
    const typical = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
    // Markdown: o corpo é a altura de letra mais comum (pelo total de caracteres); linhas curtas e
    // bem maiores viram títulos, e marcadores de lista viram "- ". Tabelas e negrito não são detectados.
    let body = 0;
    if (options.markdown) {
      const weight = new Map();
      for (const line of lines) { const key = Math.round(line.h * 2) / 2; weight.set(key, (weight.get(key) || 0) + line.text.length); }
      body = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
    }
    const mark = (line) => {
      if (!body || !line.text) return line.text;
      const bullet = line.text.match(/^[•◦▪‣·●○■\-–—*]\s+(.*)$/);
      if (bullet) return `- ${bullet[1]}`;
      if (line.text.length > 120) return line.text;
      const ratio = line.h / body;
      return ratio >= 1.7 ? `# ${line.text}` : ratio >= 1.35 ? `## ${line.text}` : ratio >= 1.15 ? `### ${line.text}` : line.text;
    };
    let out = '';
    lines.forEach((line, i) => {
      const text = mark(line), heading = text !== line.text && text.startsWith('#');
      if (i) {
        const gap = line.y - lines[i - 1].y, h = Math.max(line.h, lines[i - 1].h);
        out += heading || lines[i - 1].heading || gap > 1.9 * h || (typical && gap > 1.45 * typical && gap > 1.3 * h) ? '\n\n' : '\n';
      }
      line.heading = heading;
      out += text;
    });
    return out.replace(/\n{3,}/g, '\n\n').trim();
  }
  // Junta as páginas; com "Separar páginas", cada uma ganha um cabeçalho.
  function joinPages(pages, separate) {
    if (separate === 'markdown') return pages.map(page => `<!-- Página ${page.number} -->\n\n${page.text || '(página sem texto)'}`).join('\n\n');
    if (separate) return pages.map(page => `--- Página ${page.number} ---\n${page.text || '(página sem texto)'}`).join('\n\n');
    return pages.map(page => page.text).filter(Boolean).join('\n\n');
  }
  async function extractText(item, indices, options = {}, progress = () => {}) {
    const doc = await loadPdf(item.data);
    const pages = [];
    try {
      for (let i = 0; i < indices.length; i++) {
        const page = await doc.getPage(indices[i] + 1);
        try {
          // A matriz da página (com /Rotate) leva cada trecho para a posição em que o leitor mostra.
          const viewport = page.getViewport({ scale: 1 });
          const content = await page.getTextContent();
          const parts = content.items.filter(entry => typeof entry.str === 'string').map(entry => {
            const m = scope.pdfjsLib.Util.transform(viewport.transform, entry.transform);
            return { str: entry.str, x: m[4], y: m[5], w: entry.width, h: Math.hypot(m[2], m[3]) || entry.height, eol: entry.hasEOL };
          });
          pages.push({ number: indices[i] + 1, text: layoutText(parts, { markdown: !!options.markdown }) });
        } finally { page.cleanup(); }
        progress(i + 1, indices.length);
      }
    } finally { await doc.destroy(); }
    if (!pages.some(page => page.text)) {
      throw fail(indices.length < item.pages
        ? 'As páginas escolhidas não têm texto; podem ser imagens escaneadas. Tente outras páginas.'
        : 'Este PDF parece ser uma imagem escaneada; não há texto para extrair. Passe o arquivo pelo OCR de PDF (no menu PDF) e volte com o PDF pesquisável.');
    }
    return joinPages(pages, options.separatePages ? (options.markdown ? 'markdown' : true) : false);
  }

  /* ── Folha nova: várias páginas por folha e ajuste de tamanho ──
     Cada página original entra como um desenho (form XObject) reduzido ou ampliado para caber
     na célula, centralizada. O conteúdo continua vetorial; links, campos e anotações não vão junto. */
  const SHEETS = { a4: [595.28, 841.89], letter: [612, 792], legal: [612, 1008], a3: [841.89, 1190.55], a5: [419.53, 595.28] };
  const GRIDS = { 1: [1, 1], 2: [1, 2], 4: [2, 2], 6: [2, 3], 9: [3, 3], 16: [4, 4] };
  // Desenha a página incorporada dentro da célula, do jeito que o leitor a mostra (respeita /Rotate).
  function drawFitted(sheet, embedded, frame, cell) {
    const scale = Math.min(cell.w / frame.width, cell.h / frame.height);
    const w = frame.box.width * scale, h = frame.box.height * scale;
    const x = cell.x + (cell.w - frame.width * scale) / 2, y = cell.y + (cell.h - frame.height * scale) / 2;
    const origin = frame.rotation === 90 ? [x, y + w] : frame.rotation === 180 ? [x + w, y + h] : frame.rotation === 270 ? [x + h, y] : [x, y];
    sheet.drawPage(embedded, { x: origin[0], y: origin[1], xScale: scale, yScale: scale, rotate: PDFLib.degrees(-frame.rotation) });
  }
  async function impose(item, indices, options, progress = () => {}) {
    const source = await PDFLib.PDFDocument.load(item.data, { ignoreEncryption: false });
    const output = await PDFLib.PDFDocument.create();
    const pages = source.getPages();
    const perSheet = GRIDS[options.perSheet] ? Number(options.perSheet) : 1;
    const base = SHEETS[options.size] || SHEETS.a4;
    const margin = Math.max(0, Number(options.marginMM) || 0) * MM, gap = perSheet > 1 ? 4 * MM : 0;
    const frames = indices.map(index => pageFrame(pages[index]));
    for (let start = 0; start < indices.length; start += perSheet) {
      const group = indices.slice(start, start + perSheet);
      const first = frames[start];
      // Uma página por folha: a folha acompanha a página (em pé ou deitada). Várias: a grade deitada
      // quando há mais colunas que linhas depois de girar (2 e 6 por folha com páginas em pé).
      let [cols, rows] = GRIDS[perSheet];
      const portraitPage = first.height >= first.width;
      let landscape = options.orientation === 'landscape' || (options.orientation !== 'portrait' && (perSheet === 1 ? !portraitPage : (cols !== rows) === portraitPage));
      if (perSheet > 1 && cols !== rows && landscape) [cols, rows] = [rows, cols];
      const [sw, sh] = landscape ? [base[1], base[0]] : base;
      const sheet = output.addPage([sw, sh]);
      const cw = (sw - 2 * margin - gap * (cols - 1)) / cols, ch = (sh - 2 * margin - gap * (rows - 1)) / rows;
      if (cw < 10 || ch < 10) throw fail('A margem é grande demais para esta folha. Escolha uma margem menor.');
      for (let n = 0; n < group.length; n++) {
        const page = pages[group[n]], frame = frames[start + n];
        const box = frame.box;
        const embedded = await output.embedPage(page, { left: box.x, bottom: box.y, right: box.x + box.width, top: box.y + box.height });
        const col = n % cols, row = Math.floor(n / cols);
        drawFitted(sheet, embedded, frame, { x: margin + col * (cw + gap), y: sh - margin - (row + 1) * ch - row * gap, w: cw, h: ch });
      }
      progress(Math.min(start + perSheet, indices.length), indices.length);
    }
    const bytes = await output.save({ useObjectStreams: true });
    return [{ name: `${safeBase(item.name)}-${perSheet > 1 ? `${perSheet}-por-folha` : 'ajustado'}-kompres.pdf`, blob: new Blob([bytes], { type: 'application/pdf' }) }];
  }

  /* ── Escala de cinza ──
     Cada página escolhida é redesenhada como imagem em tons de cinza; as outras seguem como estão.
     O texto dessas páginas deixa de ser selecionável (é o preço de valer para qualquer PDF). */
  async function grayscale(item, indices, options, progress = () => {}) {
    const doc = await loadPdf(item.data);
    const source = await PDFLib.PDFDocument.load(item.data, { ignoreEncryption: false });
    const output = await PDFLib.PDFDocument.create();
    const chosen = new Set(indices);
    let made = 0;
    try {
      for (let index = 0; index < source.getPageCount(); index++) {
        if (!chosen.has(index)) { const [copy] = await output.copyPages(source, [index]); output.addPage(copy); continue; }
        const page = await doc.getPage(index + 1);
        const viewport = page.getViewport({ scale: options.dpi / 72 });
        if (viewport.width * viewport.height > 24000000 || Math.max(viewport.width, viewport.height) > 8192) throw fail(`A página ${index + 1} é grande demais para ${options.dpi} DPI. Escolha uma resolução menor.`);
        const canvas = document.createElement('canvas');
        try {
          canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          await page.render({ canvasContext: ctx, viewport, background: '#ffffff', intent: 'print' }).promise;
          // Luminância Rec. 601 direto nos pixels: funciona também onde o filtro do canvas não existe (Safari antigo).
          const image = ctx.getImageData(0, 0, canvas.width, canvas.height), px = image.data;
          for (let i = 0; i < px.length; i += 4) { const v = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000; px[i] = px[i + 1] = px[i + 2] = v; }
          ctx.putImageData(image, 0, 0);
          const jpg = await output.embedJpg(await (await toBlob(canvas, 'image/jpeg', options.quality)).arrayBuffer());
          const base = page.getViewport({ scale: 1 });
          output.addPage([base.width, base.height]).drawImage(jpg, { x: 0, y: 0, width: base.width, height: base.height });
        } finally { canvas.width = 0; canvas.height = 0; page.cleanup(); }
        progress(++made, indices.length);
      }
    } finally { await doc.destroy(); }
    const bytes = await output.save({ useObjectStreams: true });
    return [{ name: `${safeBase(item.name)}-cinza-kompres.pdf`, blob: new Blob([bytes], { type: 'application/pdf' }) }];
  }

  /* ── Extrair imagens ──
     Percorre os comandos de desenho de cada página e salva cada imagem no tamanho em que foi
     guardada no PDF. O leitor entrega os pontos já decodificados, então o arquivo é regravado
     (PNG sem perdas ou JPG): não é o JPEG original byte a byte. Máscaras de recorte ficam de fora. */
  async function extractImages(item, indices, options, progress = () => {}) {
    const doc = await loadPdf(item.data);
    const OPS = scope.pdfjsLib.OPS;
    const files = [], seen = new Set();
    const pad = n => String(n).padStart(3, '0');
    let small = 0;
    try {
      for (let i = 0; i < indices.length; i++) {
        const page = await doc.getPage(indices[i] + 1);
        try {
          const list = await page.getOperatorList();
          let onPage = 0;
          for (let k = 0; k < list.fnArray.length; k++) {
            const fn = list.fnArray[k];
            if (fn !== OPS.paintImageXObject && fn !== OPS.paintInlineImageXObject && fn !== OPS.paintImageXObjectRepeat) continue;
            const arg = list.argsArray[k][0];
            const image = typeof arg === 'string'
              ? await new Promise(resolve => { try { (arg.startsWith('g_') ? page.commonObjs : page.objs).get(arg, resolve); } catch { resolve(null); } })
              : arg;
            if (!image?.width || !image.height) continue;
            if (Math.min(image.width, image.height) < options.minSide) { small++; continue; }
            const canvas = document.createElement('canvas');
            try {
              canvas.width = image.width; canvas.height = image.height;
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (image.bitmap) ctx.drawImage(image.bitmap, 0, 0);
              else if (image.data) {
                const out = ctx.createImageData(image.width, image.height), px = out.data, src = image.data, count = image.width * image.height;
                if (image.kind === 3) px.set(src.subarray(0, count * 4));
                else if (image.kind === 2) for (let p = 0; p < count; p++) { px[p * 4] = src[p * 3]; px[p * 4 + 1] = src[p * 3 + 1]; px[p * 4 + 2] = src[p * 3 + 2]; px[p * 4 + 3] = 255; }
                else { // 1 bit por ponto, linhas alinhadas em bytes
                  const stride = (image.width + 7) >> 3;
                  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) { const v = (src[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0, p = (y * image.width + x) * 4; px[p] = px[p + 1] = px[p + 2] = v; px[p + 3] = 255; }
                }
                ctx.putImageData(out, 0, 0);
              } else continue;
              // A mesma imagem repetida em várias páginas (logo, cabeçalho) sai uma vez só.
              const sample = ctx.getImageData(0, 0, Math.min(64, canvas.width), Math.min(64, canvas.height)).data;
              let hash = 2166136261; for (let b = 0; b < sample.length; b += 3) hash = Math.imul(hash ^ sample[b], 16777619);
              const key = `${canvas.width}x${canvas.height}:${hash >>> 0}`;
              if (seen.has(key)) continue;
              seen.add(key);
              let target = canvas, flat = null;
              if (options.format === 'jpg') { // JPG não tem transparência: fundo branco
                flat = document.createElement('canvas'); flat.width = canvas.width; flat.height = canvas.height;
                const fctx = flat.getContext('2d'); fctx.fillStyle = '#ffffff'; fctx.fillRect(0, 0, flat.width, flat.height); fctx.drawImage(canvas, 0, 0); target = flat;
              }
              const blob = await toBlob(target, options.format === 'jpg' ? 'image/jpeg' : 'image/png', .92);
              if (flat) { flat.width = 0; flat.height = 0; }
              files.push({ name: `${safeBase(item.name)}-pagina-${pad(indices[i] + 1)}-imagem-${String(++onPage).padStart(2, '0')}.${options.format === 'jpg' ? 'jpg' : 'png'}`, blob });
            } finally { canvas.width = 0; canvas.height = 0; }
          }
        } finally { page.cleanup(); }
        progress(i + 1, indices.length);
      }
    } finally { await doc.destroy(); }
    return { outputs: files, small };
  }

  /* ── Comparar ──
     Página a página: o texto das duas versões é comparado palavra por palavra e as páginas são
     desenhadas e comparadas ponto a ponto. A imagem de diferenças mostra em vermelho o que só
     existe no original e em verde o que só existe na versão nova. */
  function diffWords(a, b) {
    // Maior subsequência comum, com o começo e o fim iguais aparados antes (páginas quase iguais ficam baratas).
    let start = 0; while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length, endB = b.length; while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
    const x = a.slice(start, endA), y = b.slice(start, endB), parts = [];
    const push = (type, word) => { const last = parts[parts.length - 1]; if (last && last.type === type) last.words.push(word); else parts.push({ type, words: [word] }); };
    a.slice(0, start).forEach(word => push('same', word));
    if (x.length * y.length > 6e6) { x.forEach(word => push('del', word)); y.forEach(word => push('ins', word)); } // página enorme toda diferente: sem alinhamento fino
    else {
      const cols = y.length + 1, table = new Uint16Array((x.length + 1) * cols);
      for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) table[i * cols + j] = x[i] === y[j] ? table[(i + 1) * cols + j + 1] + 1 : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
      let i = 0, j = 0;
      while (i < x.length && j < y.length) {
        if (x[i] === y[j]) { push('same', x[i]); i++; j++; }
        else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) push('del', x[i++]);
        else push('ins', y[j++]);
      }
      while (i < x.length) push('del', x[i++]);
      while (j < y.length) push('ins', y[j++]);
    }
    a.slice(endA).forEach(word => push('same', word));
    return parts;
  }
  async function pageWords(doc, number) {
    if (number > doc.numPages) return null;
    const page = await doc.getPage(number);
    try {
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const parts = content.items.filter(entry => typeof entry.str === 'string').map(entry => {
        const m = scope.pdfjsLib.Util.transform(viewport.transform, entry.transform);
        return { str: entry.str, x: m[4], y: m[5], w: entry.width, h: Math.hypot(m[2], m[3]) || entry.height, eol: entry.hasEOL };
      });
      return layoutText(parts, {}).split(/\s+/).filter(Boolean);
    } finally { page.cleanup(); }
  }
  async function pagePixels(doc, number, width, height) {
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, width, height);
    if (number <= doc.numPages) {
      const page = await doc.getPage(number);
      try {
        const base = page.getViewport({ scale: 1 });
        await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: Math.min(width / base.width, height / base.height) }), background: '#ffffff' }).promise;
      } finally { page.cleanup(); }
    }
    return { canvas, ctx };
  }
  async function compare(first, second, progress = () => {}) {
    const a = await loadPdf(first.data), b = await loadPdf(second.data).catch(async err => { await a.destroy(); throw err; });
    const firstPages = a.numPages, secondPages = b.numPages;
    const total = Math.max(firstPages, secondPages), pages = [];
    try {
      for (let number = 1; number <= total; number++) {
        const wordsA = await pageWords(a, number), wordsB = await pageWords(b, number);
        const entry = { number, status: 'same', parts: [], removed: 0, added: 0, image: null };
        if (!wordsA || !wordsB) {
          entry.status = wordsA ? 'only-first' : 'only-second';
        } else {
          const parts = diffWords(wordsA, wordsB);
          entry.removed = parts.reduce((sum, part) => sum + (part.type === 'del' ? part.words.length : 0), 0);
          entry.added = parts.reduce((sum, part) => sum + (part.type === 'ins' ? part.words.length : 0), 0);
          if (entry.removed || entry.added) { entry.status = 'changed'; entry.parts = parts; }
          // Mesma área de desenho para as duas (900 px de largura), para comparar ponto a ponto.
          const sizeOf = async (doc) => { const page = await doc.getPage(number); const v = page.getViewport({ scale: 1 }); return v; };
          const va = await sizeOf(a), vb = await sizeOf(b);
          const width = 900, height = Math.round(width * Math.max(va.height / va.width, vb.height / vb.width));
          const pa = await pagePixels(a, number, width, height), pb = await pagePixels(b, number, width, height);
          const da = pa.ctx.getImageData(0, 0, width, height).data, image = pb.ctx.getImageData(0, 0, width, height), db = image.data;
          let differing = 0;
          for (let p = 0; p < db.length; p += 4) {
            const la = (da[p] * 299 + da[p + 1] * 587 + da[p + 2] * 114) / 1000, lb = (db[p] * 299 + db[p + 1] * 587 + db[p + 2] * 114) / 1000;
            if (Math.abs(la - lb) > 48) { differing++; if (la < lb) { db[p] = 214; db[p + 1] = 40; db[p + 2] = 40; } else { db[p] = 22; db[p + 1] = 150; db[p + 2] = 70; } }
            else { const soft = 255 - (255 - lb) * .35; db[p] = db[p + 1] = db[p + 2] = soft; } // o que é igual fica em cinza claro
          }
          pa.canvas.width = 0;
          // Mudou na imagem sem mudar no texto: figura trocada, fonte, posição. Ruído de desenho (menos de 0,05%) não conta.
          entry.visual = differing / (width * height);
          if (entry.visual > .0005) {
            if (entry.status === 'same') entry.status = 'visual';
            pb.ctx.putImageData(image, 0, 0);
            entry.image = await toBlob(pb.canvas, 'image/png');
          }
          pb.canvas.width = 0;
        }
        pages.push(entry);
        progress(number, total);
      }
    } finally { await a.destroy(); await b.destroy(); }
    return { pages, total, firstPages, secondPages };
  }

  /* ── HTML para PDF ──
     O HTML é aberto num quadro isolado, sem rodar scripts, e fotografado folha a folha pela
     html2canvas (cdnjs, baixada ao usar). Cada folha entra no PDF como imagem. */
  const HTML2CANVAS_URL = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
  let html2canvasLoading = null;
  function loadHtml2canvas() {
    if (scope.html2canvas) return Promise.resolve(scope.html2canvas);
    html2canvasLoading ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = HTML2CANVAS_URL;
      script.onload = () => resolve(scope.html2canvas);
      script.onerror = () => { html2canvasLoading = null; reject(fail('Não foi possível baixar o conversor. Confira a internet e tente de novo.')); };
      document.head.append(script);
    });
    return html2canvasLoading;
  }
  /** Quadro fora da tela com o HTML do usuário. Sem allow-scripts: o código da página não roda. */
  async function htmlFrame(html, width) {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
    frame.setAttribute('aria-hidden', 'true'); frame.tabIndex = -1;
    Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: `${width}px`, height: '1200px', border: '0', background: '#fff' });
    const loaded = new Promise(resolve => { frame.onload = resolve; setTimeout(resolve, 8000); });
    frame.srcdoc = html;
    document.body.append(frame);
    await loaded;
    const inner = frame.contentDocument;
    if (!inner?.body) { frame.remove(); throw fail('Não foi possível abrir este HTML.'); }
    // Imagens e fontes de fora: espera até 6 segundos; o que não chegar fica de fora.
    const pending = [...inner.images].filter(img => !img.complete).map(img => new Promise(resolve => { img.onload = img.onerror = resolve; }));
    await Promise.race([Promise.all([...pending, inner.fonts?.ready]), new Promise(resolve => setTimeout(resolve, 6000))]);
    return frame;
  }
  async function htmlToPdf(item, options, progress = () => {}) {
    const html = await item.file.text();
    if (!html.trim()) throw fail('Este arquivo está vazio.');
    const html2canvas = await loadHtml2canvas();
    const width = options.width;
    const frame = await htmlFrame(html, width);
    try {
      const inner = frame.contentDocument, root = inner.documentElement;
      const [sheetW, sheetH] = options.landscape ? PAGE_SIZES['a4-landscape'] : PAGE_SIZES.a4;
      const margin = Number(options.marginMM) * 72 / 25.4;
      // Altura de conteúdo que cabe em cada folha, na mesma proporção da área útil.
      const slice = Math.floor(width * (sheetH - margin * 2) / (sheetW - margin * 2));
      const full = Math.max(root.scrollHeight, inner.body.scrollHeight);
      const count = Math.ceil(full / slice);
      if (count > 60) throw fail('Esta página passaria de 60 folhas. Divida o HTML em partes menores.');
      const doc = await PDFLib.PDFDocument.create();
      const background = inner.defaultView.getComputedStyle(inner.body).backgroundColor;
      for (let n = 0; n < count; n++) {
        const height = Math.min(slice, full - n * slice);
        const canvas = await html2canvas(root, { x: 0, y: n * slice, width, height, windowWidth: width, windowHeight: slice, scale: 2, useCORS: true, logging: false, backgroundColor: /rgba?\(0, 0, 0, 0\)|transparent/.test(background) ? '#ffffff' : background });
        const jpg = await doc.embedJpg(await (await toBlob(canvas, 'image/jpeg', .9)).arrayBuffer());
        canvas.width = 0; canvas.height = 0;
        const drawW = sheetW - margin * 2, drawH = drawW * height / width;
        doc.addPage([sheetW, sheetH]).drawImage(jpg, { x: margin, y: sheetH - margin - drawH, width: drawW, height: drawH });
        progress(n + 1, count);
      }
      const title = inner.title?.trim();
      if (title) doc.setTitle(title);
      return [{ name: `${safeBase(item.name)}-kompres.pdf`, blob: new Blob([await doc.save()], { type: 'application/pdf' }) }];
    } finally { frame.remove(); }
  }
  /** O mesmo HTML pela impressão do navegador, que mantém o texto selecionável e os links. */
  async function printHtml(item) {
    const frame = await htmlFrame(await item.file.text(), 794);
    const done = () => frame.remove();
    frame.contentWindow.addEventListener('afterprint', done, { once: true });
    setTimeout(done, 10 * 60 * 1000);
    frame.contentWindow.focus();
    frame.contentWindow.print();
  }

  /* ── OCR (PDF pesquisável) ──
     O Tesseract em WebAssembly lê cada página escaneada e o texto reconhecido é escrito invisível
     por cima dela, palavra por palavra, na posição em que aparece: a página continua igual, mas
     passa a aceitar busca, seleção e cópia. Páginas que já têm texto são deixadas como estão.
     A biblioteca (jsDelivr) e o modelo do idioma só são baixados quando a ferramenta é usada. */
  const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  let tesseractLoading = null;
  function loadTesseract() {
    if (scope.Tesseract) return Promise.resolve(scope.Tesseract);
    tesseractLoading ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = TESSERACT_URL;
      script.onload = () => resolve(scope.Tesseract);
      script.onerror = () => { tesseractLoading = null; reject(fail('Não foi possível baixar o leitor de texto. Confira a internet e tente de novo.')); };
      document.head.append(script);
    });
    return tesseractLoading;
  }
  async function ocr(item, indices, options, progress = () => {}, signal = null) {
    const Tesseract = await loadTesseract();
    const doc = await loadPdf(item.data);
    const output = await PDFLib.PDFDocument.load(item.data, { ignoreEncryption: false });
    const font = await output.embedFont(PDFLib.StandardFonts.Helvetica);
    const pages = output.getPages();
    const encodable = (word) => [...word].filter((ch) => { try { font.encodeText(ch); return true; } catch { return false; } }).join('');
    let worker = null, current = 0, read = 0, skipped = 0, words = 0;
    const text = [];
    const stop = () => { worker?.terminate().catch(() => {}); };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      try {
        worker = await Tesseract.createWorker(options.lang, 1, { logger: (m) => { if (m.status === 'recognizing text') progress(current + m.progress, indices.length); } });
      } catch { throw fail('Não foi possível baixar o modelo do idioma. Confira a internet e tente de novo.'); }
      for (const index of indices) {
        if (signal?.aborted) throw fail('Leitura cancelada.');
        const page = await doc.getPage(index + 1);
        // Página que já tem texto de verdade não precisa de leitura (e ficaria com o texto dobrado).
        const existing = (await page.getTextContent()).items.reduce((sum, it) => sum + it.str.trim().length, 0);
        if (existing > 20) { skipped++; page.cleanup(); progress(++current, indices.length); continue; }
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(200 / 72, Math.sqrt(12e6 / (base.width * base.height)));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        let data;
        try {
          canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
          await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff', intent: 'print' }).promise;
          ({ data } = await worker.recognize(canvas));
        } finally { canvas.width = 0; canvas.height = 0; page.cleanup(); }
        if (signal?.aborted) throw fail('Leitura cancelada.');
        const target = pages[index], frame = pageFrame(target);
        const rotate = PDFLib.degrees(frame.rotation);
        for (const word of data.words || []) {
          const str = encodable((word.text || '').trim());
          if (!str || word.confidence < 30) continue;
          const { x0, y0, x1, y1 } = word.bbox;
          const width = (x1 - x0) / scale, height = (y1 - y0) / scale;
          // Letra do tamanho que faz a palavra ocupar a mesma largura da imagem, sem passar muito da altura.
          const size = Math.max(2, Math.min(width / font.widthOfTextAtSize(str, 1), height * 1.4));
          const bottom = (word.baseline?.y1 ?? y1) / scale;
          const at = toPagePoint(frame, x0 / scale, frame.height - bottom);
          target.drawText(str, { x: at.x, y: at.y, size, font, rotate, opacity: 0 });
          words++;
        }
        text.push((data.text || '').trim());
        read++;
        progress(++current, indices.length);
      }
    } finally {
      signal?.removeEventListener('abort', stop);
      await worker?.terminate().catch(() => {});
      await doc.destroy();
    }
    const bytes = await output.save({ useObjectStreams: true });
    return { read, skipped, words, text: text.filter(Boolean).join('\n\n'), outputs: [{ name: `${safeBase(item.name)}-pesquisavel-kompres.pdf`, blob: new Blob([bytes], { type: 'application/pdf' }) }] };
  }

  /* ── Metadados ──
     Lê o que o arquivo conta sobre si (título, autor, programa, datas) e apaga: o dicionário Info
     fica vazio e o bloco XMP do catálogo sai. O conteúdo das páginas não muda. */
  const META_FIELDS = [['Title', 'título'], ['Author', 'autor'], ['Subject', 'assunto'], ['Keywords', 'palavras-chave'], ['Creator', 'programa de origem'], ['Producer', 'programa que gerou o PDF'], ['CreationDate', 'data de criação'], ['ModDate', 'data de alteração']];
  async function stripMetadata(item) {
    const doc = await PDFLib.PDFDocument.load(item.data, { ignoreEncryption: false, updateMetadata: false });
    const { PDFName, PDFDict } = PDFLib;
    const info = doc.context.lookup(doc.context.trailerInfo.Info);
    const found = [];
    if (info instanceof PDFDict) {
      for (const [key, label] of META_FIELDS) if (info.has(PDFName.of(key))) found.push(label);
      for (const key of info.keys()) info.delete(key);
    }
    if (doc.catalog.has(PDFName.of('Metadata'))) { doc.catalog.delete(PDFName.of('Metadata')); if (!found.length) found.push('bloco XMP'); }
    const bytes = await doc.save({ useObjectStreams: true });
    return { found, outputs: [{ name: `${safeBase(item.name)}-sem-metadados-kompres.pdf`, blob: new Blob([bytes], { type: 'application/pdf' }) }] };
  }

  /* ── qpdf (senha, desbloqueio e reparo) ──
     A pdf-lib não cifra nem decifra. O qpdf compilado para WebAssembly (ISC; o qpdf é Apache 2.0) faz
     isso no navegador: vem do jsDelivr só quando uma dessas ferramentas é usada (cerca de 1,4 MB). */
  const QPDF = 'https://cdn.jsdelivr.net/npm/@neslinesli93/qpdf-wasm@0.3.1/dist';
  let qpdfScript = null;
  function loadQpdf() {
    qpdfScript ||= new Promise((resolve, reject) => {
      if (typeof scope.Module === 'function') return resolve();
      const el = document.createElement('script');
      el.src = `${QPDF}/qpdf.js`; el.onload = resolve;
      el.onerror = () => { qpdfScript = null; reject(fail('Não foi possível baixar o componente de senha. Confira a conexão e tente de novo.')); };
      document.head.append(el);
    });
    return qpdfScript;
  }
  // Uma instância por chamada: o qpdf encerra o módulo ao terminar, como um programa de linha de comando.
  // Esta compilação não devolve as mensagens de erro, só o código de saída: 0 = certo, 3 = certo com avisos.
  async function qpdf(data, args) {
    await loadQpdf();
    let code = 0;
    const module = await scope.Module({ locateFile: () => `${QPDF}/qpdf.wasm`, noInitialRun: true, print: () => {}, printErr: () => {} });
    module.FS.writeFile('/in.pdf', new Uint8Array(data.slice(0)));
    try { code = module.callMain(args.map(arg => arg === '@in' ? '/in.pdf' : arg === '@out' ? '/out.pdf' : arg)) ?? 0; }
    catch (error) { code = typeof error?.status === 'number' ? error.status : 2; }
    let bytes = null;
    try { bytes = module.FS.readFile('/out.pdf'); } catch { /* sem saída: vale o código */ }
    return { code, bytes: code === 0 || code === 3 ? bytes : null };
  }
  // O qpdf desta compilação não diz por que falhou; o leitor (pdf.js) diz: sem senha, senha errada ou outro motivo.
  async function passwordProblem(data, password) {
    try { await (await scope.pdfjsLib.getDocument({ data: data.slice(0), password: password || undefined, isEvalSupported: false }).promise).destroy(); return false; }
    catch (error) { return error?.name === 'PasswordException'; }
  }
  const pdfBlob = bytes => new Blob([bytes], { type: 'application/pdf' });
  async function protect(item, options) {
    const user = options.password, owner = options.ownerPassword || options.password;
    const flags = [];
    if (options.noPrint) flags.push('--print=none');
    if (options.noCopy) flags.push('--extract=n');
    if (options.noEdit) flags.push('--modify=none');
    const result = await qpdf(item.data, ['@in', '--encrypt', user, owner, '256', ...flags, '--', '@out']);
    if (!result.bytes) {
      if (await passwordProblem(item.data, '')) throw fail('Este PDF já tem senha. Tire a senha em Desbloquear PDF e proteja de novo.');
      throw fail('Não foi possível proteger este PDF. O arquivo pode estar corrompido: tente Reparar PDF antes.');
    }
    return [{ name: `${safeBase(item.name)}-protegido-kompres.pdf`, blob: pdfBlob(result.bytes) }];
  }
  async function unlock(item, password) {
    const result = await qpdf(item.data, [`--password=${password || ''}`, '--decrypt', '@in', '@out']);
    if (!result.bytes) {
      if (await passwordProblem(item.data, password)) throw fail(password ? 'Senha incorreta. Confira maiúsculas, minúsculas e espaços e tente de novo.' : 'Este PDF pede senha para abrir. Digite a senha no campo Senha do PDF.');
      throw fail('Não foi possível abrir este PDF. O arquivo pode estar corrompido: tente Reparar PDF.');
    }
    return [{ name: `${safeBase(item.name)}-desbloqueado-kompres.pdf`, blob: pdfBlob(result.bytes) }];
  }
  async function repair(item) {
    const result = await qpdf(item.data, ['@in', '@out']);
    if (!result.bytes) {
      if (await passwordProblem(item.data, '')) throw fail('Este PDF pede senha. Tire a senha em Desbloquear PDF e repare a cópia.');
      throw fail('Não deu para recuperar este arquivo: falta uma parte grande demais dele ou ele não é um PDF.');
    }
    return [{ name: `${safeBase(item.name)}-reparado-kompres.pdf`, blob: pdfBlob(result.bytes) }];
  }

  scope.KompresPDF = { extractImages, compare, htmlToPdf, printHtml, ocr, impose, grayscale, stripMetadata, protect, unlock, repair, parsePages, parsePageGroups, fail, explainError, PASSWORD_MSG, MEMORY_MSG, safeBase, loadPdf, imageInfo, imagesToPdf, extract, exportImages, rotate, removePages, watermark, watermarkLayout, watermarkPlacements, watermarkText, imageDims, WATERMARK_COLORS, pageFrame, toPagePoint, numberPages, encodable, crop, layoutText, joinPages, extractText, mirror };
})(window);
