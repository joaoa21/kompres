/* Gerador de QR Code.
 * Não recebe arquivo para processar: os campos da coluna lateral montam o conteúdo e o código
 * é redesenhado a cada tecla. A biblioteca qrcode-generator só calcula a matriz de quadradinhos;
 * o SVG (prévia e download) e o PNG (canvas, sem suavização) são desenhados aqui a partir dela. */
kompres.register('qr-code', (signal, document) => {
  const QR_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
  // Maior conteúdo que cabe num QR Code (versão 40, modo byte), por nível de correção.
  const CAPACITY = { L: 2953, M: 2331, Q: 1663, H: 1273 };
  const SAMPLE = 'https://kompres.com.br/';
  const SIZE_MIN = 128, SIZE_MAX = 4096, SIZE_DEFAULT = 1024, MARGIN_DEFAULT = 4;
  const page = window.document; // o `document` recebido é restrito à página; criar elementos usa o global

  const $ = (id) => document.getElementById(id);
  const on = (target, type, handler) => target.addEventListener(type, handler, { signal });
  const checked = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
  const check = (name, value) => { document.querySelector(`input[name="${name}"][value="${value}"]`).checked = true; };

  const statusLine = $('qrStatus'), frame = $('qrFrame'), preview = $('qrPreview');
  const caption = $('qrCaption'), contentLine = $('qrContentLine');
  const pngBtn = $('qrDownloadPng'), svgBtn = $('qrDownloadSvg'), clearBtn = $('qrClear');
  const colorDark = $('qrColorDark'), colorLight = $('qrColorLight'), contrastLine = $('qrContrast');
  const sizeInput = $('qrSize'), marginInput = $('qrMargin'), marginVal = $('qrMarginVal');
  const logoInput = $('qrLogo'), logoName = $('qrLogoName'), logoRemove = $('qrLogoRemove');
  const waHint = $('qrWaHint'), textCount = $('qrTextCount'), levelHint = $('qrLevelHint');
  const WA_HINT = waHint.textContent, LEVEL_HINT = levelHint.textContent, TEXT_HINT = textCount.textContent;

  let size = SIZE_DEFAULT;   // último tamanho válido digitado
  let logo = null;           // { canvas, data (PNG em data URL), name }
  let levelBeforeLogo = 'M'; // nível a devolver quando o logo sai
  let current = null;        // último código válido: { modules, count, svg }
  let qrLoading = null;

  /* ---------- biblioteca ---------- */

  function loadQr() {
    if (window.qrcode) return Promise.resolve(window.qrcode);
    qrLoading ??= new Promise((resolve, reject) => {
      const script = page.createElement('script');
      script.src = QR_SRC;
      script.onload = () => (window.qrcode ? resolve(window.qrcode) : reject(new Error('QR indisponível')));
      script.onerror = () => { qrLoading = null; script.remove(); reject(new Error('QR indisponível')); };
      page.head.append(script);
    });
    return qrLoading;
  }

  /** Matriz de quadradinhos (true = escuro). Lança erro se o conteúdo não couber. */
  function matrix(qrcode, text, level) {
    // A biblioteca grava um byte por caractere: passamos o texto já em UTF-8, um byte em cada
    // posição da string, para que acentos e emojis cheguem inteiros ao leitor.
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    const qr = qrcode(0, level); // 0 = menor versão em que o conteúdo cabe
    qr.addData(binary, 'Byte');
    qr.make();
    const count = qr.getModuleCount();
    const modules = [];
    for (let row = 0; row < count; row++) {
      const line = new Array(count);
      for (let col = 0; col < count; col++) line[col] = qr.isDark(row, col);
      modules.push(line);
    }
    return { modules, count };
  }

  /* ---------- conteúdo de cada tipo ---------- */

  const wifiEscape = (value) => value.replace(/([\\;,:"])/g, '\\$1');

  /** Devolve { data, notes[], ask }: `ask` diz o que falta quando ainda não dá para gerar. */
  function payload() {
    const type = checked('qrType');
    const notes = [];
    if (type === 'link') {
      const value = $('qrLink').value.trim();
      if (!value) return { data: '', ask: 'Digite o endereço do link para gerar o seu código.' };
      // Sem "https://" o celular trata o conteúdo como texto e não oferece abrir a página.
      return { data: /^[a-z][a-z0-9+-]*:/i.test(value) ? value : `https://${value}`, notes, show: true };
    }
    if (type === 'text') {
      const value = $('qrText').value;
      textCount.textContent = value.length ? `${value.length} ${value.length === 1 ? 'caractere' : 'caracteres'}. ${TEXT_HINT}` : TEXT_HINT;
      if (!value.trim()) return { data: '', ask: 'Escreva o texto para gerar o seu código.' };
      return { data: value, notes };
    }
    if (type === 'wifi') {
      const name = $('qrWifiName').value, pass = $('qrWifiPass').value, security = checked('qrWifiSec');
      if (!name) return { data: '', ask: 'Digite o nome da rede para gerar o seu código.' };
      if (security === 'nopass') return { data: `WIFI:T:nopass;S:${wifiEscape(name)};;`, notes };
      if (!pass) return { data: '', ask: 'Digite a senha da rede, ou escolha Sem senha se ela for aberta.' };
      if (security === 'WPA' && pass.length < 8) notes.push('Senhas WPA têm pelo menos 8 caracteres. Confira se a senha está completa.');
      return { data: `WIFI:T:${security};S:${wifiEscape(name)};P:${wifiEscape(pass)};;`, notes };
    }
    if (type === 'whatsapp') {
      const digits = $('qrWaNumber').value.replace(/\D/g, '').replace(/^0+/, '');
      const message = $('qrWaMessage').value.trim();
      // 10 ou 11 dígitos é o tamanho de um número brasileiro só com DDD: falta o 55.
      const missing = (digits.length === 10 || digits.length === 11) && !digits.startsWith('55');
      waHint.textContent = missing ? 'Parece faltar o código do país. Para um número do Brasil, coloque 55 antes do DDD.' : WA_HINT;
      waHint.classList.toggle('qr-warn', missing);
      if (digits.length < 8) return { data: '', ask: 'Digite o número completo, com código do país e DDD.' };
      return { data: `https://wa.me/${digits}${message ? `?text=${encodeURIComponent(message)}` : ''}`, notes, show: true };
    }
    // E-mail
    const to = $('qrMailTo').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { data: '', ask: to ? 'Confira o e-mail de destino: parece incompleto.' : 'Digite o e-mail de destino para gerar o seu código.' };
    const subject = $('qrMailSubject').value.trim(), body = $('qrMailBody').value.trim();
    const query = [subject && `subject=${encodeURIComponent(subject)}`, body && `body=${encodeURIComponent(body)}`].filter(Boolean).join('&');
    return { data: `mailto:${to}${query ? `?${query}` : ''}`, notes, show: true };
  }

  /* ---------- cores e contraste ---------- */

  const hex = (input, fallback) => (/^#[0-9a-f]{6}$/i.test(input.value) ? input.value.toLowerCase() : fallback);
  function luminance(color) {
    const channel = (offset) => {
      const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  }
  function contrastWarning(dark, light) {
    const a = luminance(dark), b = luminance(light);
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < 3) return 'Contraste baixo demais: a maioria das câmeras não vai conseguir ler. Escureça o código ou clareie o fundo.';
    if (a > b) return 'Código claro em fundo escuro: vários leitores não reconhecem. Prefira código escuro em fundo claro.';
    if (ratio < 4.5) return 'Contraste no limite. Teste a leitura com o celular antes de usar.';
    return '';
  }

  /* ---------- desenho ---------- */

  /** Lado da placa do logo, em quadradinhos. Ímpar como o código, para encaixar na grade. */
  function plateSize(count) {
    const side = Math.max(5, Math.round(count * 0.24));
    return side % 2 ? side : side + 1;
  }

  /** Percorre os trechos horizontais de quadradinhos escuros: menos formas, arquivo menor. */
  function eachRun(modules, count, draw) {
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (!modules[row][col]) continue;
        let end = col;
        while (end + 1 < count && modules[row][end + 1]) end++;
        draw(col, row, end - col + 1);
        col = end;
      }
    }
  }

  function buildSvg({ modules, count }, { dark, light, margin, pixels }) {
    const total = count + margin * 2;
    let path = '';
    eachRun(modules, count, (x, y, width) => { path += `M${x + margin} ${y + margin}h${width}v1h-${width}z`; });
    let extra = '';
    if (logo) {
      const side = plateSize(count), start = (total - side) / 2;
      extra = `<rect x="${start}" y="${start}" width="${side}" height="${side}" fill="${light}"/>`
        + `<image x="${start + 0.5}" y="${start + 0.5}" width="${side - 1}" height="${side - 1}" preserveAspectRatio="xMidYMid meet" href="${logo.data}" xlink:href="${logo.data}"/>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${pixels}" height="${pixels}" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges">`
      + `<rect width="${total}" height="${total}" fill="${light}"/><path fill="${dark}" d="${path}"/>${extra}</svg>`;
  }

  /** Quantos pixels inteiros cabem em cada quadradinho no PNG deste tamanho. */
  const cellSize = (count, margin, pixels) => Math.floor(pixels / (count + margin * 2));

  function buildCanvas({ modules, count }, { dark, light, margin, pixels }) {
    // Cada quadradinho ocupa um número inteiro de pixels, para as bordas saírem nítidas;
    // o que sobra da divisão vira margem, e a imagem fica com o tamanho pedido.
    const cell = cellSize(count, margin, pixels);
    const offset = Math.floor((pixels - cell * count) / 2);
    const canvas = page.createElement('canvas');
    canvas.width = canvas.height = pixels;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, pixels, pixels);
    ctx.fillStyle = dark;
    eachRun(modules, count, (x, y, width) => ctx.fillRect(offset + x * cell, offset + y * cell, width * cell, cell));
    if (logo) {
      const side = plateSize(count), start = offset + ((count - side) / 2) * cell;
      ctx.fillStyle = light;
      ctx.fillRect(start, start, side * cell, side * cell);
      const box = (side - 1) * cell;
      const scale = Math.min(box / logo.canvas.width, box / logo.canvas.height);
      const width = logo.canvas.width * scale, height = logo.canvas.height * scale;
      ctx.imageSmoothingEnabled = true; // só o logo é suavizado; os quadradinhos são retângulos inteiros
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(logo.canvas, start + (side * cell - width) / 2, start + (side * cell - height) / 2, width, height);
    }
    return canvas;
  }

  /* ---------- atualização ---------- */

  const level = () => (logo ? 'H' : checked('qrLevel'));
  const options = () => ({
    dark: hex(colorDark, '#000000'), light: hex(colorLight, '#ffffff'),
    margin: Math.min(10, Math.max(0, Number(marginInput.value) || 0)), pixels: size,
  });

  function setStatus(message = '', error = false) {
    statusLine.textContent = message; statusLine.hidden = !message; statusLine.classList.toggle('error', error);
  }

  function showEmpty(qrcode, opts, text) {
    current = null;
    pngBtn.disabled = svgBtn.disabled = true;
    frame.classList.add('is-empty');
    preview.setAttribute('aria-label', 'Exemplo de QR Code');
    try { preview.innerHTML = buildSvg(matrix(qrcode, SAMPLE, level()), opts); } catch { preview.innerHTML = ''; }
    caption.textContent = text;
    contentLine.hidden = true;
  }

  async function render() {
    const opts = options();
    $('qrColorDarkVal').textContent = opts.dark;
    $('qrColorLightVal').textContent = opts.light;
    marginVal.textContent = `${opts.margin} ${opts.margin === 1 ? 'módulo' : 'módulos'}`;
    const warning = contrastWarning(opts.dark, opts.light);
    contrastLine.textContent = warning; contrastLine.hidden = !warning;
    document.querySelectorAll('[data-qr-size]').forEach((button) => {
      const active = Number(button.dataset.qrSize) === size;
      button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active));
    });

    let qrcode;
    try { qrcode = await loadQr(); } catch {
      if (signal.aborted) return;
      current = null; pngBtn.disabled = svgBtn.disabled = true;
      setStatus('Não foi possível carregar o gerador de QR Code. Verifique a conexão e tente de novo.', true);
      return;
    }
    if (signal.aborted) return;

    const { data, notes = [], ask, show } = payload();
    if (!data) { setStatus(); showEmpty(qrcode, opts, `Exemplo. ${ask}`); return; }

    const lvl = level(), bytes = new TextEncoder().encode(data).length;
    let code = null;
    if (bytes <= CAPACITY[lvl]) { try { code = matrix(qrcode, data, lvl); } catch { code = null; } }
    if (!code) {
      const tip = logo ? ' Encurte o conteúdo ou remova o logo.'
        : lvl !== 'L' && bytes <= CAPACITY.L ? ' Encurte o conteúdo ou escolha uma correção de erro mais baixa.' : ' Encurte o conteúdo.';
      setStatus(`Conteúdo longo demais para um QR Code: são ${bytes} bytes e, com esta correção de erro, cabem ${CAPACITY[lvl]} (letras com acento contam por dois).${tip}`, true);
      showEmpty(qrcode, opts, 'O conteúdo não cabe num QR Code.');
      return;
    }

    const svg = buildSvg(code, opts);
    current = { ...code, svg };
    frame.classList.remove('is-empty');
    preview.innerHTML = svg;
    preview.setAttribute('aria-label', 'QR Code gerado');
    caption.textContent = `${code.count} × ${code.count} quadradinhos · PNG de ${size} × ${size} px`;
    contentLine.textContent = show ? data : ''; contentLine.hidden = !show;

    // PNG: precisa de pelo menos 1 px por quadradinho; abaixo de 3 px a leitura fica arriscada.
    const cell = cellSize(code.count, opts.margin, size);
    const total = code.count + opts.margin * 2;
    svgBtn.disabled = false;
    pngBtn.disabled = cell < 1;
    if (cell < 1) { setStatus(`Este conteúdo precisa de um PNG com pelo menos ${Math.min(SIZE_MAX, total * 3)} px. Aumente o tamanho da imagem ou baixe em SVG.`, true); return; }
    if (cell < 3) notes.push(`Neste tamanho cada quadradinho fica com ${cell} px. Aumente o tamanho da imagem para pelo menos ${Math.min(SIZE_MAX, total * 3)} px.`);
    else if (code.count >= 65) notes.push('O código ficou denso. Para facilitar a leitura, encurte o conteúdo ou imprima em tamanho maior.');
    setStatus(notes.join(' '));
  }

  /* ---------- campos ---------- */

  function showFields() {
    const type = checked('qrType');
    document.querySelectorAll('[data-qr-fields]').forEach((group) => { group.hidden = group.dataset.qrFields !== type; });
  }
  function syncWifi() {
    const open = checked('qrWifiSec') === 'nopass';
    $('qrWifiPass').disabled = open;
    $('qrWifiPassLabel').classList.toggle('qr-off', open);
  }
  function syncLevel() {
    document.querySelectorAll('input[name="qrLevel"]').forEach((input) => { input.disabled = Boolean(logo) && input.value !== 'H'; });
    levelHint.textContent = logo ? 'Com logo no centro, a correção fica em Máxima para compensar a parte coberta.' : LEVEL_HINT;
  }

  function setSize(value, writeField) {
    const number = Math.round(Number(value));
    if (!Number.isFinite(number) || number < SIZE_MIN || number > SIZE_MAX) return false;
    size = number;
    if (writeField) sizeInput.value = String(number);
    return true;
  }

  function clearLogo() {
    if (!logo) return;
    logo = null;
    logoInput.value = '';
    logoName.textContent = 'Nenhuma imagem';
    logoRemove.hidden = true;
    check('qrLevel', levelBeforeLogo);
    syncLevel();
  }

  /** Lê o logo e guarda uma cópia PNG de até 512 px: serve ao canvas e vai embutida no SVG. */
  function loadLogo(file) {
    if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type)) { setStatus('Este arquivo não serve como logo. Use PNG, JPG, WebP ou SVG.', true); return; }
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      if (signal.aborted) return;
      // SVG sem medidas declaradas chega com tamanho zero em alguns navegadores.
      const width = image.naturalWidth || 512, height = image.naturalHeight || 512;
      const scale = Math.min(1, 512 / Math.max(width, height));
      const canvas = page.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      if (!logo) levelBeforeLogo = checked('qrLevel');
      logo = { canvas, data: canvas.toDataURL('image/png'), name: file.name };
      logoName.textContent = file.name;
      logoRemove.hidden = false;
      check('qrLevel', 'H');
      syncLevel();
      render();
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      if (!signal.aborted) setStatus('Não foi possível abrir a imagem do logo. Tente outro arquivo.', true);
    };
    image.src = url;
  }

  // Qualquer digitação ou troca de opção redesenha o código.
  const side = document.querySelector('.tool-side');
  on(side, 'input', (event) => {
    if (event.target === logoInput) return;
    if (event.target === sizeInput) setSize(sizeInput.value, false); // valor fora da faixa: mantém o último válido
    render();
  });
  on(side, 'change', (event) => {
    const target = event.target;
    if (target === logoInput) { const file = logoInput.files[0]; if (file) loadLogo(file); return; }
    if (target.name === 'qrType') showFields();
    if (target.name === 'qrWifiSec') syncWifi();
    if (target === sizeInput) sizeInput.value = String(size); // ao sair do campo, mostra o tamanho em uso
    render();
  });
  on(side, 'click', (event) => {
    const shortcut = event.target.closest('[data-qr-size]');
    if (shortcut) { setSize(shortcut.dataset.qrSize, true); render(); }
  });
  on(logoRemove, 'click', () => { clearLogo(); render(); });

  on(clearBtn, 'click', () => {
    ['qrLink', 'qrText', 'qrWifiName', 'qrWifiPass', 'qrWaNumber', 'qrWaMessage', 'qrMailTo', 'qrMailSubject', 'qrMailBody'].forEach((id) => { $(id).value = ''; });
    logo = null; logoInput.value = ''; logoName.textContent = 'Nenhuma imagem'; logoRemove.hidden = true;
    check('qrType', 'link'); check('qrWifiSec', 'WPA'); check('qrLevel', 'M');
    levelBeforeLogo = 'M';
    colorDark.value = '#000000'; colorLight.value = '#ffffff';
    marginInput.value = String(MARGIN_DEFAULT);
    marginInput.dispatchEvent(new Event('input', { bubbles: true })); // o preenchimento verde do controle acompanha
    setSize(SIZE_DEFAULT, true);
    showFields(); syncWifi(); syncLevel();
    render();
    $('qrLink').focus();
  });

  /* ---------- downloads ---------- */

  const toBlob = (canvas) => new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG'))), 'image/png'));

  on(pngBtn, 'click', async () => {
    if (!current) return;
    pngBtn.disabled = true;
    try {
      const canvas = buildCanvas(current, options());
      let blob = null;
      // O otimizador do site deixa o PNG menor; se falhar, vale o do navegador. Em imagens
      // grandes ele demoraria, e o PNG de poucas cores do navegador já sai leve.
      if (canvas.width <= 1024 && typeof kompres.pngFromCanvas === 'function') { try { blob = await kompres.pngFromCanvas(canvas, 1); } catch { blob = null; } }
      if (!(blob instanceof Blob)) blob = await toBlob(canvas);
      canvas.width = canvas.height = 0; // libera a memória do canvas grande
      await kompres.downloads.saveFiles([{ name: 'qr-code-kompres.png', blob }]);
    } catch {
      setStatus('Não foi possível gerar o PNG. Tente um tamanho menor ou baixe em SVG.', true);
    }
    if (!signal.aborted) pngBtn.disabled = !current;
  });

  on(svgBtn, 'click', async () => {
    if (!current) return;
    const blob = new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${current.svg}`], { type: 'image/svg+xml' });
    await kompres.downloads.saveFiles([{ name: 'qr-code-kompres.svg', blob }]);
  });

  signal.addEventListener('abort', () => { logo = null; current = null; });

  // Sem área de arrastar, é esta chamada que leva o "Baixar PNG" para o cabeçalho no computador.
  kompres.journey?.attach?.({ signal, zone: $('qrStage'), onFiles: () => {} });

  // O navegador pode devolver valores antigos ao voltar para a página: parte do que está nos campos.
  setSize(sizeInput.value, false) || setSize(SIZE_DEFAULT, true);
  showFields(); syncWifi(); syncLevel();
  render();
});
