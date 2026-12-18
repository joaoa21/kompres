/* Compressor e conversor de imagens.
 * Montado a cada exibição da página (src/scripts/app.ts); `document` é restrito à página
 * e `signal` é abortado quando o usuário navega para outra ferramenta. */
kompres.register('compressor', (signal, document) => {
  const qualitySlider = document.getElementById('quality-slider');
  const qualityVal = document.getElementById('quality-val');
  const fmtToggle = document.getElementById('fmt-toggle');
  const dropZone = document.getElementById('drop-zone');
  const fileInput = document.getElementById('file-input');
  const imageGrid = document.getElementById('image-grid');
  const btnCompress = document.getElementById('btn-compress');
  const btnDownloadAll = document.getElementById('btn-download-all');
  const btnClear = document.getElementById('btn-clear');
  const btnCancel = document.getElementById('btn-cancel');
  const statsBar = document.getElementById('stats-bar');
  const statCount = document.getElementById('stat-count');
  const statOriginal = document.getElementById('stat-original');
  const statNew = document.getElementById('stat-new');
  const statSaved = document.getElementById('stat-saved');
  const cookieBanner = document.getElementById('cookie-banner');
  const modeToggle = document.getElementById('mode-toggle');
  const qualityGroup = document.getElementById('quality-group');
  const sizeGroup = document.getElementById('size-group');
  const targetSizeInput = document.getElementById('target-size');
  const targetUnit = document.getElementById('target-unit');
  const svgGroup = document.getElementById('svg-group');
  const svgWidthInput = document.getElementById('svg-width');

  // Formato inicial definido pela página (/, /converter/png-para-jpg/, ...).
  let selectedFormat = fmtToggle.querySelector('.fmt-btn.active')?.dataset.fmt || 'webp';
  // Modo inicial também vem da página (/comprimir-imagem-para-100kb/ abre em Tamanho máx.).
  let compressMode = modeToggle.querySelector('.fmt-btn.active')?.dataset.mode || 'quality'; // 'quality' | 'size'
  let images = [];
  let busy = false;
  let rerun = false;       // configurações mudaram ou chegaram arquivos durante um processamento
  let batch = 0;           // muda a cada lote e a cada cancelamento: o lote antigo percebe e para
  let inputGeneration = 0;
  const statusLine = document.getElementById('compressor-status');
  function setStatus(message = '', error = false) {
    if (!statusLine) return;
    statusLine.textContent = message; statusLine.hidden = !message; statusLine.classList.toggle('error', error);
  }

  qualitySlider.addEventListener('input', () => {
    qualityVal.textContent = `${qualitySlider.value}%`;
    updateAllRangeFills();
  });

  qualitySlider.addEventListener('change', () => {
    resetCompressedResults();
  });

  function selectFormat(format) {
    selectedFormat = format;
    fmtToggle.querySelectorAll('.fmt-btn').forEach((item) => item.classList.toggle('active', item.dataset.fmt === format));
  }

  fmtToggle.querySelectorAll('.fmt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectFormat(btn.dataset.fmt);
      updateFormatControls();
      resetCompressedResults();
    });
  });

  modeToggle.querySelectorAll('.fmt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.mode === compressMode) return;

      modeToggle.querySelectorAll('.fmt-btn').forEach((item) => item.classList.remove('active'));
      btn.classList.add('active');

      compressMode = btn.dataset.mode;
      updateFormatControls();
      sizeGroup.classList.toggle('hidden', compressMode !== 'size');

      if (compressMode === 'quality' && typeof updateAllRangeFills === 'function') updateAllRangeFills();
      resetCompressedResults();
    });
  });

  // Páginas de conversão: só o formato de saída fica à vista (qualidade fixa, definida na página).
  const converter = document.getElementById('compressor-controls')?.dataset.converter === 'true';
  // AVIF só existe na página inicial e fica fora do modo Tamanho máx.: a busca pelo limite
  // exigiria várias codificações, e cada uma em AVIF é lenta.
  const avifBtn = fmtToggle.querySelector('.fmt-btn[data-fmt="avif"]');
  const avifHint = document.getElementById('avif-hint');
  function updateFormatControls() {
    qualityGroup.classList.toggle('hidden', converter || compressMode !== 'quality');
    if (avifBtn) {
      avifBtn.classList.toggle('hidden', compressMode === 'size');
      if (compressMode === 'size' && selectedFormat === 'avif') selectFormat('webp');
    }
    avifHint?.classList.toggle('hidden', selectedFormat !== 'avif');
  }

  // Atalhos de tamanho (só nas páginas que os têm): preenchem o campo; digitar outro valor desmarca.
  const sizePresets = document.getElementById('size-presets');
  const markPreset = () => sizePresets?.querySelectorAll('.fmt-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.value === targetSizeInput.value && btn.dataset.unit === targetUnit.value);
  });
  sizePresets?.addEventListener('click', (event) => {
    const btn = event.target.closest('.fmt-btn');
    if (!btn) return;
    targetSizeInput.value = btn.dataset.value;
    targetUnit.value = btn.dataset.unit;
    targetUnit.dispatchEvent(new Event('kompres:sync'));
    markPreset();
    resetCompressedResults();
  });

  targetSizeInput.addEventListener('change', () => { markPreset(); resetCompressedResults(); });
  targetUnit.addEventListener('change', () => { markPreset(); resetCompressedResults(); });

  // Presets (só na página inicial): cada um define modo, formato e qualidade de uma vez.
  // Os ajustes da coluna lateral mostram o que o uso escolheu; mexer neles volta para "Personalizado".
  const USES = {
    site: { fmt: 'webp', mode: 'quality', quality: 80 },
    whats: { fmt: 'jpeg', mode: 'quality', quality: 75 },
    email: { fmt: 'jpeg', mode: 'size', size: 500, unit: 'KB' },
    max: { fmt: 'jpeg', mode: 'quality', quality: 92 },
  };
  kompres.presetBar({ signal, bar: document.getElementById('use-group'), controls: document.querySelector('.tool-side'), apply: (name) => {
    const use = USES[name];
    if (!use) return;
    selectFormat(use.fmt);
    compressMode = use.mode;
    modeToggle.querySelectorAll('.fmt-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.mode === use.mode));
    if (use.quality) { qualitySlider.value = use.quality; qualityVal.textContent = `${use.quality}%`; }
    if (use.size) {
      targetSizeInput.value = use.size;
      targetUnit.value = use.unit;
      targetUnit.dispatchEvent(new Event('kompres:sync'));
      markPreset();
    }
    updateFormatControls();
    sizeGroup.classList.toggle('hidden', compressMode !== 'size');
    updateAllRangeFills();
    resetCompressedResults();
  } });

  // SVG: a largura escolhida muda a rasterização, então o data URL é refeito.
  svgWidthInput.addEventListener('change', () => {
    images.filter((image) => image.svgText).forEach((image) => {
      try { image.previewUrl = svgDataUrl(image.svgText, svgWidth()); } catch { return; }
      const thumb = document.querySelector(`.image-card[data-id="${CSS.escape(image.id)}"] .card-thumb`);
      if (thumb) thumb.src = image.previewUrl;
    });
    resetCompressedResults();
  });

  kompres.fileDrop({ signal, document, zone: dropZone, onFiles: handleFiles });

  fileInput.addEventListener('change', () => {
    handleFiles([...fileInput.files]);
  });

  // Com imagens ainda sem resultado (depois de um cancelamento, por exemplo), o botão continua
  // de onde parou e preserva o que já está pronto; com tudo pronto, refaz tudo.
  btnCompress.addEventListener('click', () => compressAllImages(!pendingImages().length));
  btnCancel?.addEventListener('click', cancelRun);
  btnDownloadAll.addEventListener('click', downloadAllAsZip);
  // Vários resultados: separados, numa pasta ou em ZIP (setinha ao lado do botão).
  const dl = kompres.downloads.attach({ signal, button: btnDownloadAll, onPick: () => downloadAllAsZip() });
  btnClear.addEventListener('click', clearAll);

  // Aviso de foto pequena (só nas páginas que o pedem, como a do Lattes): uma imagem com o lado
  // menor abaixo do mínimo sai borrada; o aviso sugere melhorar com IA antes de comprimir.
  const lowResHint = document.getElementById('lowres-hint');
  function checkLowRes(url) {
    if (!lowResHint) return;
    const probe = new Image();
    probe.onload = () => { if (Math.min(probe.naturalWidth, probe.naturalHeight) < Number(lowResHint.dataset.min)) lowResHint.hidden = false; };
    probe.src = url;
  }

  function handleFiles(files) {
    const generation = inputGeneration;
    const validFiles = files.filter((file) => ['image/png', 'image/webp', 'image/jpeg', 'image/svg+xml', 'image/heic'].includes(fileType(file)));
    const skipped = files.length - validFiles.length;
    setStatus(skipped ? `${skipped} ${skipped === 1 ? 'arquivo ignorado' : 'arquivos ignorados'}: use PNG, JPG, WebP, HEIC ou SVG.` : '', skipped > 0);
    fileInput.value = '';
    if (!validFiles.length) return;

    // Quando todos os arquivos terminarem de ser lidos, a compressão começa sozinha.
    let remaining = validFiles.length;
    const loaded = () => { if (--remaining === 0 && generation === inputGeneration) scheduleRun(); };

    validFiles.forEach((file) => {
      const id = `${Date.now()}-${Math.random()}`;
      const add = (previewUrl, svgText = null, source = null) => {
        images.push({
          id,
          file,
          source, // HEIC: o que o navegador sabe desenhar (o próprio arquivo no Safari, um PNG nos outros)
          previewUrl,
          svgText,
          compressed: null,
          compressedName: null,
        });

        renderCard(images[images.length - 1]);
        classify(images[images.length - 1]);
        updateUI();
        updateStats();
        checkLowRes(previewUrl);
      };

      if (fileType(file) === 'image/heic') {
        // HEIC: decodifica antes de entrar na lista. Fora do Safari baixa o conversor na primeira vez.
        if (!window.heic2any) setStatus('Preparando o conversor de HEIC… (só na primeira vez)');
        kompres.heicToBlob(file).then(({ blob }) => {
          if (generation !== inputGeneration) return;
          setStatus('');
          add(URL.createObjectURL(blob), null, blob);
          loaded();
        }, (error) => {
          if (generation !== inputGeneration) return;
          setStatus(error?.message === 'heic-load'
            ? 'Não foi possível baixar o conversor de HEIC. Verifique a conexão e tente de novo.'
            : `"${file.name}" não abriu: o HEIC pode estar corrompido.`, true);
          loaded();
        });
        return;
      }

      if (fileType(file) !== 'image/svg+xml') {
        // A miniatura aponta para o próprio arquivo (object URL): um data URL guardaria na
        // memória uma cópia em texto, cerca de um terço maior que o arquivo.
        add(URL.createObjectURL(file));
        loaded();
        return;
      }

      // SVG vira um data URL com largura explícita; o <img> rasteriza na hora de desenhar.
      const reader = new FileReader();
      reader.onload = (event) => {
        if (generation !== inputGeneration) return;
        const svgText = event.target.result;
        let previewUrl;
        try { previewUrl = svgDataUrl(svgText, svgWidth()); }
        catch { setStatus(`"${file.name}" não é um SVG válido.`, true); loaded(); return; }
        add(previewUrl, svgText);
        loaded();
      };
      reader.onerror = loaded;
      reader.readAsText(file);
    });
  }

  // Só as miniaturas de arquivo são object URLs; as de SVG são data URLs e não precisam ser liberadas.
  function releasePreview(image) {
    if (image.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(image.previewUrl);
  }

  // Processa o que estiver pendente; se já houver um processamento, ele repete ao terminar.
  function scheduleRun() {
    if (busy) { rerun = true; return; }
    compressAllImages();
  }

  function renderCard(image) {
    const card = document.createElement('div');
    card.className = 'image-card';
    card.dataset.id = image.id;

    card.innerHTML = `
      <div class="card-thumb-wrap">
        <img class="card-thumb" src="${image.previewUrl}" alt="${escapeHtml(image.file.name)}">
        <button class="card-remove" type="button" data-ah-label="Remover imagem" title="Remover" aria-label="Remover imagem"><span class="ico i-x" aria-hidden="true"></span></button>
        <span class="card-saving-overlay" id="overlay-${image.id}"></span>
      </div>

      <div class="card-body">
        <div class="card-name" title="${escapeHtml(image.file.name)}">${escapeHtml(image.file.name)}</div>
        <div class="progress-bar"><div class="progress-fill" id="prog-${image.id}"></div></div>
        <div class="card-sizes" id="sizes-${image.id}">
          <span class="size-original">${formatBytes(image.file.size)}</span>
          <span class="size-arrow">→</span>
          <span class="size-new" style="color:var(--muted)!important">aguardando</span>
        </div>
        <div class="card-note" id="note-${image.id}"></div>
        <button class="card-compare" type="button" data-ah-label="Comparar antes e depois">Comparar antes e depois</button>
        <button class="card-download dl-ico" type="button" data-ah-label="Baixar resultado" disabled id="dl-${image.id}">baixar</button>
      </div>
    `;

    card.querySelector('.card-remove').addEventListener('click', () => removeImage(image.id));
    card.querySelector('.card-compare').addEventListener('click', (event) => openCompare(image, event.currentTarget));

    // Segurar a miniatura mostra o original; soltar volta ao resultado.
    const thumb = card.querySelector('.card-thumb');
    thumb.draggable = false;
    thumb.addEventListener('pointerdown', (event) => {
      if (!image.resultUrl || event.button !== 0) return;
      event.preventDefault();
      thumb.src = image.previewUrl;
      card.classList.add('comparing');
    });
    const release = () => {
      if (!card.classList.contains('comparing')) return;
      card.classList.remove('comparing');
      thumb.src = image.resultUrl || image.previewUrl;
    };
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((type) => thumb.addEventListener(type, release));
    thumb.addEventListener('contextmenu', (event) => { if (image.resultUrl) event.preventDefault(); });

    imageGrid.appendChild(card);
  }

  /* ---------- Comparar antes e depois ----------
   * Janela grande com o original de um lado e o resultado do outro, separados por uma linha que
   * a pessoa arrasta. Responde à dúvida de quem comprime: "ficou feio?". */
  let compare = null;
  function compareDialog() {
    if (compare) return compare;
    const dialog = document.createElement('dialog');
    dialog.className = 'cmp-dialog';
    dialog.setAttribute('aria-labelledby', 'cmpTitle');
    dialog.innerHTML = `
      <div class="cmp-head">
        <div class="cmp-title"><strong id="cmpTitle"></strong><span class="cmp-info"></span></div>
        <div class="cmp-zoom format-toggle" role="group" aria-label="Zoom da comparação">
          <button type="button" class="fmt-btn active" data-zoom="fit" aria-pressed="true">Ajustar</button>
          <button type="button" class="fmt-btn" data-zoom="1" aria-pressed="false">100%</button>
          <button type="button" class="fmt-btn" data-zoom="2" aria-pressed="false">200%</button>
        </div>
        <button type="button" class="btn btn-outline cmp-close">Fechar</button>
      </div>
      <div class="cmp-stage">
        <div class="cmp-frame">
          <img class="cmp-after" alt="Imagem comprimida" draggable="false">
          <img class="cmp-before" alt="Imagem original" draggable="false">
          <span class="cmp-line" aria-hidden="true"><span class="cmp-knob"></span></span>
          <span class="cmp-tag cmp-tag-a" aria-hidden="true">Original</span>
          <span class="cmp-tag cmp-tag-b" aria-hidden="true">Comprimida</span>
          <input type="range" class="cmp-range" min="0" max="100" step="1" value="50" aria-label="Posição da linha: à esquerda fica o original, à direita a imagem comprimida">
        </div>
      </div>
      <p class="cmp-foot">Arraste a linha (ou use as setas do teclado). Em 100% cada ponto da imagem ocupa um ponto da tela: é o zoom certo para julgar a nitidez.</p>`;
    document.body.append(dialog);
    const frame = dialog.querySelector('.cmp-frame'), stage = dialog.querySelector('.cmp-stage');
    const before = dialog.querySelector('.cmp-before'), after = dialog.querySelector('.cmp-after');
    const range = dialog.querySelector('.cmp-range');
    let zoom = 'fit';
    const split = (percent) => {
      const p = Math.max(0, Math.min(100, percent));
      range.value = String(Math.round(p));
      frame.style.setProperty('--cmp', `${p}%`);
    };
    const size = () => {
      const w = after.naturalWidth, h = after.naturalHeight;
      if (!w || !h) return;
      const fit = Math.min(1, (stage.clientWidth - 2) / w, (stage.clientHeight - 2) / h);
      const scale = zoom === 'fit' ? fit : Number(zoom);
      frame.style.width = `${Math.max(1, Math.round(w * scale))}px`;
      frame.style.height = `${Math.max(1, Math.round(h * scale))}px`;
    };
    after.addEventListener('load', size);
    window.addEventListener('resize', () => { if (dialog.open) size(); }, { signal });
    dialog.querySelector('.cmp-zoom').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-zoom]');
      if (!btn) return;
      zoom = btn.dataset.zoom;
      dialog.querySelectorAll('[data-zoom]').forEach((item) => { const on = item === btn; item.classList.toggle('active', on); item.setAttribute('aria-pressed', String(on)); });
      size();
    });
    range.addEventListener('input', () => split(Number(range.value)));
    // Arrastar em qualquer ponto da imagem leva a linha até ali.
    let dragging = false;
    const follow = (event) => { const box = frame.getBoundingClientRect(); split((event.clientX - box.left) / box.width * 100); };
    frame.addEventListener('pointerdown', (event) => { if (event.button !== 0) return; dragging = true; try { frame.setPointerCapture(event.pointerId); } catch { /* segue sem captura */ } follow(event); event.preventDefault(); range.focus({ preventScroll: true }); });
    frame.addEventListener('pointermove', (event) => { if (dragging) follow(event); });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((type) => frame.addEventListener(type, () => { dragging = false; }));
    const close = () => {
      dialog.close();
      // As imagens saem depois da animação de fechar, para a janela não ficar vazia enquanto some.
      setTimeout(() => { if (!dialog.open) { before.removeAttribute('src'); after.removeAttribute('src'); } }, 200);
      compare.opener?.focus();
    };
    dialog.querySelector('.cmp-close').addEventListener('click', close);
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
    dialog.addEventListener('click', (event) => { if (event.target === dialog) close(); });   // clique fora da janela
    signal.addEventListener('abort', () => { if (dialog.open) dialog.close(); dialog.remove(); });
    compare = { dialog, before, after, split, size, reset: () => { zoom = 'fit'; dialog.querySelectorAll('[data-zoom]').forEach((item) => { const on = item.dataset.zoom === 'fit'; item.classList.toggle('active', on); item.setAttribute('aria-pressed', String(on)); }); }, opener: null };
    return compare;
  }
  function openCompare(image, opener) {
    if (!image.resultUrl || !image.compressed) return;
    const view = compareDialog();
    view.opener = opener;
    view.reset();
    view.dialog.querySelector('#cmpTitle').textContent = image.file.name;
    const saved = calculateSavingPercent(image.file.size, image.compressed.size);
    view.dialog.querySelector('.cmp-info').textContent = `Original ${formatBytes(image.file.size)} → ${formatBytes(image.compressed.size)}${saved > 0 ? ` (-${saved}%)` : ''}`;
    view.before.src = image.previewUrl;
    view.after.src = image.resultUrl;
    view.split(50);
    view.dialog.showModal();
    view.size();
  }

  /* ---------- Sugestão de formato pelo tipo de imagem ----------
   * Print, logo e desenho têm áreas lisas e bordas duras: em JPG as letras ficam com "sujeira" e
   * em PNG saem nítidas. Foto é o contrário: em PNG pesa várias vezes mais do que em WebP ou JPG.
   * A medida é simples e roda no aparelho: num trecho do meio da imagem, em tamanho real, conta
   * quantos pontos vizinhos têm a mesma cor. */
  async function classify(image) {
    if (image.svgText) return;
    let bitmap;
    try { bitmap = await createImageBitmap(image.source || image.file); } catch { return; }
    try {
      const side = Math.min(128, bitmap.width, bitmap.height);
      if (side < 32) return;
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = side;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      // Cinco trechos em tamanho real (os quatro quadrantes e o meio). Sem reduzir: reduzir suaviza
      // as bordas e todo print passaria por foto. Um trecho só engana (um céu liso no meio da foto).
      const shares = [];
      for (const [fx, fy] of [[0.25, 0.25], [0.75, 0.25], [0.5, 0.5], [0.25, 0.75], [0.75, 0.75]]) {
        const sx = Math.max(0, Math.min(bitmap.width - side, Math.round(bitmap.width * fx - side / 2)));
        const sy = Math.max(0, Math.min(bitmap.height - side, Math.round(bitmap.height * fy - side / 2)));
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, side, side);
        ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, side, side);
        const data = ctx.getImageData(0, 0, side, side).data;
        let same = 0, pairs = 0;
        for (let y = 0; y < side; y++) for (let x = 1; x < side; x++) {
          const i = (y * side + x) * 4;
          if (data[i] === data[i - 4] && data[i + 1] === data[i - 3] && data[i + 2] === data[i - 2]) same++;
          pairs++;
        }
        shares.push(same / pairs);
      }
      // Valor do meio dos cinco: desenhos e prints ficam acima de 0,7; fotos, abaixo de 0,35.
      const flat = shares.sort((x, y) => x - y)[2];
      image.kind = flat > 0.55 ? 'graphic' : flat < 0.3 ? 'photo' : null;
    } finally { bitmap.close(); }
    updateFormatTip();
  }
  const formatTip = document.createElement('div');
  formatTip.className = 'format-tip'; formatTip.hidden = true; formatTip.setAttribute('role', 'status');
  (statusLine || imageGrid).before(formatTip);
  let tipDismissed = false;
  function updateFormatTip() {
    const graphics = images.filter((image) => image.kind === 'graphic').length, photos = images.filter((image) => image.kind === 'photo').length;
    let text = '', target = '';
    // Nas páginas de conversão e no modo de tamanho máximo o formato é a própria tarefa: sem palpite.
    if (!converter && !tipDismissed && compressMode === 'quality') {
      if (selectedFormat === 'jpeg' && graphics) { target = 'png'; text = `${graphics === 1 ? (images.length === 1 ? 'Esta imagem parece' : '1 imagem parece') : `${graphics} imagens parecem`} print, logo ou desenho. Em PNG as letras e as linhas ficam mais nítidas do que em JPG.`; }
      else if (selectedFormat === 'png' && photos) { target = 'webp'; text = photos === 1 ? `${images.length === 1 ? 'Esta imagem é' : '1 imagem é'} foto. Em WebP ela fica bem mais leve do que em PNG, com a mesma aparência.` : `${photos} imagens são fotos. Em WebP elas ficam bem mais leves do que em PNG, com a mesma aparência.`; }
    }
    formatTip.hidden = !text;
    if (!text) { formatTip.replaceChildren(); return; }
    if (formatTip.dataset.target === target && formatTip.dataset.text === text) return;
    formatTip.dataset.target = target; formatTip.dataset.text = text;
    const message = document.createElement('span'); message.textContent = text;
    const use = document.createElement('button'); use.type = 'button'; use.className = 'format-tip-use'; use.textContent = `Usar ${target === 'png' ? 'PNG' : 'WebP'}`;
    use.setAttribute('data-ah-label', `Sugestão de formato: ${target}`);
    use.addEventListener('click', () => fmtToggle.querySelector(`.fmt-btn[data-fmt="${target}"]`)?.click());
    const skip = document.createElement('button'); skip.type = 'button'; skip.className = 'format-tip-skip'; skip.textContent = 'Agora não';
    skip.addEventListener('click', () => { tipDismissed = true; updateFormatTip(); });
    formatTip.replaceChildren(message, use, skip);
  }

  function removeImage(id) {
    const removed = images.find((image) => image.id === id);
    if (removed) {
      removed.runId = (removed.runId || 0) + 1;
      if (removed.resultUrl) URL.revokeObjectURL(removed.resultUrl);
      releasePreview(removed);
    }
    images = images.filter((image) => image.id !== id);

    const card = document.querySelector(`.image-card[data-id="${CSS.escape(id)}"]`);
    if (card) {
      card.style.transition = 'opacity 0.18s, transform 0.18s';
      card.style.opacity = '0';
      card.style.transform = 'scale(0.9)';
      setTimeout(() => card.remove(), 180);
    }

    updateUI();
    updateStats();
  }

  function resetCompressedResults({ run = true } = {}) {
    images.forEach((image) => {
      if (image.resultUrl) URL.revokeObjectURL(image.resultUrl);
      image.resultUrl = null;
      image.compressed = null;
      image.compressedName = null;
      image.awaiting = false;
      image.failed = false;
      image.runId = (image.runId || 0) + 1;
      setNote(image, '');

      const card = document.querySelector(`.image-card[data-id="${CSS.escape(image.id)}"]`);
      const progress = document.getElementById(`prog-${image.id}`);
      const sizes = document.getElementById(`sizes-${image.id}`);
      const overlay = document.getElementById(`overlay-${image.id}`);
      const downloadButton = document.getElementById(`dl-${image.id}`);

      if (card) {
        card.classList.remove('done');
        card.querySelector('.card-thumb').src = image.previewUrl;
      }
      if (progress) progress.style.width = '0%';

      if (sizes) {
        sizes.innerHTML = `
          <span class="size-original">${formatBytes(image.file.size)}</span>
          <span class="size-arrow">→</span>
          <span class="size-new" style="color:var(--muted)!important">aguardando</span>
        `;
      }

      if (overlay) {
        overlay.textContent = '';
        overlay.style.display = 'none';
      }

      if (downloadButton) {
        downloadButton.disabled = true;
        downloadButton.onclick = null;
      }
    });

    updateUI();
    updateStats();
    if (run && images.length) scheduleRun();
  }

  // Imagens ainda sem resultado (e que não estão esperando uma resposta do usuário).
  const pendingImages = () => images.filter((image) => !image.compressed && !image.awaiting && !image.failed);

  async function compressAllImages(force = false) {
    if (busy) { rerun = true; return; }
    if (force) resetCompressedResults({ run: false });
    if (!pendingImages().length) { updateUI(); return; }

    const myBatch = ++batch;
    const stale = () => batch !== myBatch; // cancelado ou limpo: quem cancelou já liberou a tela
    busy = true;
    updateUI();

    do {
      rerun = false;
      // Lidas a cada rodada: podem ter mudado durante o processamento.
      const format = selectedFormat;
      const quality = Number(qualitySlider.value) / 100;
      const target = getTarget();

      if (compressMode === 'size' && !target) {
        setStatus('Informe um tamanho máximo válido para começar.', true);
        break;
      }
      setStatus('');

      for (const image of pendingImages()) {
        // Cede a vez entre uma imagem e outra: a tela (e o Cancelar) continua respondendo.
        await pause();
        if (stale()) return;
        if (!images.includes(image)) continue;

        const run = (image.runId = (image.runId || 0) + 1);
        setNote(image, '');
        const progress = document.getElementById(`prog-${image.id}`);
        if (progress) progress.style.width = '15%';

        let source = null;
        try {
          // Decodificada uma vez só; todas as tentativas desta imagem reaproveitam.
          source = await openSource(image);
          source.alive = () => !stale() && image.runId === run;
          if (!source.alive()) continue;

          if (compressMode === 'size') {
            const result = await compressToTarget(image, source, format, target.bytes, progress);
            if (!source.alive()) continue;

            if (result.fits) {
              showResult(image, result.blob, format, { note: `${result.label} · até ${target.label}` });
            } else {
              askResize(image, format, target, result.blob);
            }
          } else {
            let blob = await encode(source, format, quality);
            if (!source.alive()) continue;

            if (!isConversion(image, format) && blob.size >= image.file.size) {
              blob = image.file;
            }
            showResult(image, blob, format, { note: blob === image.file ? 'Original mantido: não houve redução com esta qualidade.' : '' });
          }
        } catch (error) {
          if (stale() || image.runId !== run) continue;
          image.failed = true;
          showError(image, error, format);
          if (progress) progress.style.width = '0%';
        } finally {
          source?.close();
        }
      }
    } while (rerun);

    if (stale()) return;
    busy = false;
    updateUI();
  }

  // Interrompe o lote: o que já ficou pronto continua; o resto volta a "aguardando".
  function cancelRun() {
    if (!busy) return;
    batch++;
    busy = false;
    rerun = false;
    stopAvif();
    images.forEach((image) => {
      if (image.compressed || image.awaiting) return;
      image.runId = (image.runId || 0) + 1;
      const progress = document.getElementById(`prog-${image.id}`);
      if (progress) progress.style.width = '0%';
      if (!image.failed) setNote(image, '');
    });
    const done = images.some((image) => image.compressed);
    setStatus(`Processamento cancelado.${done ? ' Os resultados que já estavam prontos foram mantidos.' : ''}`);
    updateUI();
  }

  // Devolve o controle ao navegador para a tela não travar. Com a aba em segundo plano não há
  // tela para atender e os temporizadores ficam lentos, então segue direto.
  function pause() {
    if (window.document.hidden) return Promise.resolve();
    if (window.scheduler?.yield) return window.scheduler.yield();
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  /* ── Erros com motivo ── */

  const fail = (code) => Object.assign(new Error(code), { code });
  const FORMAT_LABEL = { webp: 'WebP', png: 'PNG', jpeg: 'JPG', avif: 'AVIF' };
  // Acima disto os navegadores (principalmente no celular) costumam recusar o canvas.
  const tooBig = (width, height) => width * height > 16777216 || Math.max(width, height) > 16384;

  function showError(image, error, format) {
    const note = document.getElementById(`note-${image.id}`);
    if (!note) return;
    note.className = 'card-note warn';
    const code = error?.code;
    if (code === 'size') {
      note.innerHTML = 'Esta imagem é grande demais para o navegador processar. <a href="/resizer/" data-ah-label="Abrir redimensionador" style="color:inherit;text-decoration:underline">Reduza as dimensões no redimensionador</a> e tente de novo.';
    } else if (code === 'decode') {
      note.textContent = 'Não foi possível abrir este arquivo. Ele pode estar corrompido ou não ser uma imagem PNG, JPG, WebP, HEIC ou SVG válida.';
    } else if (code === 'avif-load') {
      note.textContent = 'Não foi possível carregar o codificador AVIF. Verifique a conexão e tente de novo, ou escolha outro formato.';
    } else if (code === 'webp-load') {
      note.textContent = 'Não foi possível carregar o codificador WebP. Verifique a conexão e tente de novo, ou escolha outro formato.';
    } else {
      note.textContent = `Falha ao gerar o arquivo em ${FORMAT_LABEL[format] || format}. Escolha outro formato de saída ou tente de novo.`;
    }
  }

  // O formato se chama jpeg no navegador, mas o arquivo sai .jpg: é o que formulários costumam pedir.
  const extensionOf = (format) => (format === 'jpeg' ? 'jpg' : format);

  /* Exibe o resultado final no card */
  function showResult(image, blob, format, { note = '', warn = false, name = null } = {}) {
    const card = document.querySelector(`.image-card[data-id="${CSS.escape(image.id)}"]`);
    if (!card) return;

    if (image.resultUrl) URL.revokeObjectURL(image.resultUrl);
    image.resultUrl = URL.createObjectURL(blob);
    card.querySelector('.card-thumb').src = image.resultUrl;
    image.compressed = blob;
    image.compressedName = name || `${stripExtension(image.file.name)}-kompres.${extensionOf(format)}`;

    const progress = document.getElementById(`prog-${image.id}`);
    if (progress) progress.style.width = '100%';

    document.getElementById(`sizes-${image.id}`).innerHTML = `
      <span class="size-original">${formatBytes(image.file.size)}</span>
      <span class="size-arrow">→</span>
      <span class="size-new">${formatBytes(blob.size)}</span>
    `;

    const savedPercent = calculateSavingPercent(image.file.size, blob.size);
    const overlay = document.getElementById(`overlay-${image.id}`);
    if (savedPercent > 0) {
      overlay.textContent = `-${savedPercent}%`;
      overlay.style.display = 'block';
    } else {
      overlay.textContent = '';
      overlay.style.display = 'none';
    }

    setNote(image, note, warn);

    const downloadButton = document.getElementById(`dl-${image.id}`);
    downloadButton.disabled = false;
    downloadButton.onclick = () => downloadBlob(blob, image.compressedName);

    // Página da foto do currículo: baixar é o principal; a foto também pode seguir para o Criar currículo.
    const resumeFrom = document.querySelector('[data-to-resume]')?.dataset.toResume;
    if (resumeFrom) {
      downloadButton.classList.add('is-main');
      downloadButton.textContent = 'Baixar foto';
      let toResume = card.querySelector('.card-resume');
      if (!toResume) {
        toResume = document.createElement('button');
        toResume.type = 'button';
        toResume.className = 'card-resume';
        toResume.setAttribute('data-ah-label', 'Usar no currículo');
        toResume.textContent = 'Criar currículo com a foto';
        downloadButton.after(toResume);
      }
      toResume.onclick = () => kompres.downloads.toResume(blob, resumeFrom, image.compressedName).catch(() => setNote(image, 'Não foi possível levar a foto. Baixe e escolha o arquivo no currículo.', true));
    }

    card.classList.add('done');
    updateUI();
    updateStats();
  }

  function setNote(image, text, warn = false) {
    const note = document.getElementById(`note-${image.id}`);
    if (!note) return;
    note.className = warn ? 'card-note warn' : 'card-note';
    note.textContent = text;
  }

  /* ── Modo "Tamanho máximo" ── */

  // Base 1000 de propósito: 300 KB = 300.000 bytes. Assim o arquivo fica dentro do
  // limite tanto em sistemas que contam KB como 1000 quanto como 1024 bytes.
  function getTarget() {
    const value = parseFloat(String(targetSizeInput.value).replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0) return null;
    const unit = targetUnit.value;
    return {
      bytes: Math.floor(value * (unit === 'MB' ? 1000 * 1000 : 1000)),
      label: `${value} ${unit}`,
    };
  }

  // Busca a MAIOR qualidade que ainda cabe no limite
  async function compressToTarget(image, source, format, targetBytes, progress) {
    const setProgress = (pct) => { if (progress) progress.style.width = `${pct}%`; };

    // já cabe e não é conversão: mantém o original, sem perda nenhuma
    if (!isConversion(image, format) && image.file.size <= targetBytes) {
      return { fits: true, blob: image.file, label: 'original já estava no limite' };
    }

    if (format === 'png') return pngToTarget(image, source, targetBytes, setProgress);

    const MIN = 0.3;
    const MAX = 0.95;

    const top = await encode(source, format, MAX);
    if (top.size <= targetBytes) return { fits: true, blob: top, label: `qualidade ${Math.round(MAX * 100)}%` };
    setProgress(25);

    const bottom = await encode(source, format, MIN);
    if (bottom.size > targetBytes) return { fits: false, blob: bottom };
    setProgress(35);

    let lo = MIN;
    let hi = MAX;
    let best = { blob: bottom, q: MIN };
    const steps = 7;

    for (let i = 0; i < steps; i++) {
      const mid = (lo + hi) / 2;
      const blob = await encode(source, format, mid);
      if (blob.size <= targetBytes) {
        best = { blob, q: mid };
        lo = mid;
      } else {
        hi = mid;
      }
      setProgress(35 + Math.round(((i + 1) / steps) * 60));
    }

    return { fits: true, blob: best.blob, label: `qualidade ${Math.round(best.q * 100)}%` };
  }

  // PNG: tenta compressão inteligente antes de oferecer redução de dimensões.
  async function pngToTarget(image, source, targetBytes, setProgress) {
    let blob = await encode(source, 'png', 1, 1, targetBytes);
    if (!isConversion(image, 'png') && image.file.size < blob.size) blob = image.file;
    setProgress(90);
    return { fits: blob.size <= targetBytes, blob, label: 'Concluído' };
  }

  // Não coube nem na qualidade mínima: pergunta antes de redimensionar
  function askResize(image, format, target, minBlob) {
    image.awaiting = true;
    const progress = document.getElementById(`prog-${image.id}`);
    if (progress) progress.style.width = '100%';

    const sizes = document.getElementById(`sizes-${image.id}`);
    if (sizes) {
      sizes.innerHTML = `
        <span class="size-original">${formatBytes(image.file.size)}</span>
        <span class="size-arrow">→</span>
        <span class="size-new">${formatBytes(minBlob.size)}</span>
      `;
    }

    const note = document.getElementById(`note-${image.id}`);
    if (!note) return;

    const run = image.runId;
    note.className = 'card-note warn';
    note.innerHTML = `
      <span>Com as configurações atuais ficou acima de ${escapeHtml(target.label)}. Posso reduzir as dimensões para caber?</span>
      <div class="card-note-actions">
        <button class="card-download primary" type="button" data-act="resize">Redimensionar</button>
        <button class="card-download" type="button" data-ah-label="Manter tamanho original" data-act="keep">Manter assim</button>
      </div>
    `;

    note.querySelector('[data-act="resize"]').onclick = async () => {
      if (image.runId !== run || busy) return;
      image.awaiting = false;
      const myBatch = ++batch;
      busy = true; updateUI();
      let source = null;
      try {
      setNote(image, 'Redimensionando…');
      if (progress) progress.style.width = '30%';

      source = await openSource(image);
      source.alive = () => batch === myBatch && image.runId === run;
      const result = await resizeToTarget(source, format, target.bytes, progress);
      if (!source.alive()) return;

      if (result) {
        showResult(image, result.blob, format, {
          note: `redimensionada para ${result.width}×${result.height} px · até ${target.label}`,
          name: `${stripExtension(image.file.name)}-${result.width}x${result.height}-kompres.${extensionOf(format)}`,
        });
      } else {
        showResult(image, minBlob, format, {
          note: `Não foi possível chegar a ${target.label}. Mantida a versão disponível.`,
          warn: true,
        });
      }
      } catch (error) {
        if (batch === myBatch && image.runId === run) { image.failed = true; showError(image, error, format); }
      } finally {
        source?.close();
        // Se foi cancelado, quem cancelou já liberou a tela (e pode haver outro lote em andamento).
        if (batch === myBatch) { busy = false; updateUI(); if (rerun) scheduleRun(); }
      }
    };

    note.querySelector('[data-act="keep"]').onclick = () => {
      if (image.runId !== run) return;
      image.awaiting = false;
      showResult(image, minBlob, format, {
        note: `acima de ${target.label} · dimensões originais`,
        warn: true,
      });
    };
  }

  // Maior escala (dimensões) que cabe no limite, com qualidade boa fixa
  async function resizeToTarget(source, format, targetBytes, progress) {
    const quality = format === 'png' ? 0.75 : 0.8;
    const steps = format === 'png' ? 5 : 8;

    let lo = 0.05;
    let hi = 1;
    let best = null;

    for (let i = 0; i < steps; i++) {
      const mid = (lo + hi) / 2;
      const blob = await encode(source, format, quality, mid);
      if (blob.size <= targetBytes) {
        best = { blob, scale: mid };
        lo = mid;
      } else {
        hi = mid;
      }
      if (progress) progress.style.width = `${30 + Math.round(((i + 1) / steps) * 70)}%`;
    }

    if (!best) {
      const blob = await encode(source, format, quality, 0.05);
      if (blob.size > targetBytes) return null;
      best = { blob, scale: 0.05 };
    }

    return {
      blob: best.blob,
      width: scaledSize(source.width, best.scale),
      height: scaledSize(source.height, best.scale),
    };
  }

  function scaledSize(value, scale) {
    return Math.max(1, Math.round(value * scale));
  }

  function isConversion(image, format) {
    return fileType(image.file) !== `image/${format}`;
  }

  // Alguns sistemas não informam o tipo do .svg; a extensão resolve.
  function fileType(file) {
    if (kompres.isHeic(file)) return 'image/heic'; // também image/heif e arquivos sem tipo (Windows)
    return file.type || (/\.svg$/i.test(file.name) ? 'image/svg+xml' : '');
  }

  function stripExtension(name) {
    return name.replace(/\.(png|webp|jpe?g|svg|hei[cf])$/i, '');
  }

  /* ── SVG ── */

  function svgWidth() {
    const value = Math.round(Number(svgWidthInput.value));
    return value >= 16 && value <= 8192 ? value : null;
  }

  // Devolve o SVG como data URL com width/height definidos: sem isso, SVGs só com
  // viewBox rasterizam em 300×150 ou vazio. `width` nulo mantém o tamanho do arquivo.
  function svgDataUrl(text, width) {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const svg = doc.documentElement;
    if (svg.nodeName !== 'svg' || doc.querySelector('parsererror')) throw new Error('SVG inválido');
    const px = (value) => { const n = parseFloat(value); return /%/.test(value || '') || !(n > 0) ? null : n; };
    const viewBox = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const box = viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0 ? { w: viewBox[2], h: viewBox[3] } : null;
    let w = px(svg.getAttribute('width')), h = px(svg.getAttribute('height'));
    if (!w || !h) { w = box?.w ?? w ?? h ?? 1024; h = box?.h ?? h ?? w; }
    if (!box) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    if (width) { h = Math.max(1, Math.round(width * h / w)); w = width; }
    svg.setAttribute('width', String(Math.round(w)));
    svg.setAttribute('height', String(Math.round(h)));
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  }

  async function downloadAllAsZip() {
    const done = images.filter((image) => image.compressed);
    if (!done.length) return;
    const files = done.map((item) => ({ name: item.compressedName, blob: item.compressed }));
    btnDownloadAll.disabled = true;
    if (files.length > 1) btnDownloadAll.textContent = kompres.downloads.busyLabel();
    try {
      const result = await kompres.downloads.saveFiles(files, { zipName: 'imagens-kompres.zip' });
      if (result === 'folder') setStatus(`${files.length} imagens salvas na pasta escolhida.`);
    } catch { setStatus('Não foi possível salvar os arquivos. Tente outra forma de baixar na setinha ao lado do botão.', true); }
    finally { updateUI(); }
  }

  function clearAll() {
    if (lowResHint) lowResHint.hidden = true;
    inputGeneration++;
    // Um lote em andamento para aqui (também ao sair da página).
    batch++;
    busy = false;
    rerun = false;
    stopAvif();
    images.forEach((image) => {
      image.runId = (image.runId || 0) + 1;
      if (image.resultUrl) URL.revokeObjectURL(image.resultUrl);
      releasePreview(image);
    });
    images = [];
    imageGrid.innerHTML = '';
    fileInput.value = '';
    setStatus('');
    updateUI();
    updateStats();
  }

  // Controles ficam ativos durante o processamento: mudar algo refaz o resultado.
  function updateUI() {
    updateFormatTip();
    const hasImages = images.length > 0;
    const done = images.filter((image) => image.compressed).length;

    document.querySelectorAll('.card-note-actions button').forEach((el) => el.disabled = busy);
    btnCancel?.classList.toggle('hidden', !busy);
    btnCompress.disabled = busy || !hasImages;
    btnCompress.textContent = converter
      ? (busy ? 'Convertendo…' : hasImages && !pendingImages().length ? 'Converter novamente' : 'Converter tudo')
      : (busy ? 'Comprimindo…' : hasImages && !pendingImages().length ? 'Comprimir novamente' : 'Comprimir tudo');
    btnClear.disabled = !hasImages;
    btnDownloadAll.disabled = !done;
    dl.update(done);
    // O campo de largura só aparece quando há SVG (ou na página de SVG).
    svgGroup.classList.toggle('hidden', !(svgGroup.dataset.always || images.some((image) => image.svgText)));
  }

  // Placar: os números trocam com uma transição discreta (motion.js).
  const setStat = (el, value) => (kompres.motion ? kompres.motion.setNumber(el, value) : (el.textContent = value));

  function updateStats() {
    if (!images.length) {
      statsBar.hidden = true;
      setStat(statCount, '0');
      setStat(statOriginal, '—');
      setStat(statNew, '—');
      setStat(statSaved, '—');
      return;
    }

    const doneImages = images.filter((image) => image.compressed);
    const totalOriginal = images.reduce((sum, image) => sum + image.file.size, 0);
    const totalNew = doneImages.reduce((sum, image) => sum + image.compressed.size, 0);
    const originalDone = doneImages.reduce((sum, image) => sum + image.file.size, 0);
    const saved = originalDone - totalNew;
    const savedPercent = doneImages.length ? calculateSavingPercent(originalDone, totalNew) : 0;

    statsBar.hidden = false;
    setStat(statCount, images.length);
    setStat(statOriginal, formatBytes(totalOriginal));

    if (!doneImages.length) {
      setStat(statNew, 'aguardando');
      setStat(statSaved, 'aguardando');
      return;
    }

    setStat(statNew, formatBytes(totalNew));
    setStat(statSaved, `${formatSignedBytes(saved)} (${savedPercent}%)`);
  }

  /* ── Decodificar uma vez, codificar quantas vezes precisar ── */

  // Abre a imagem UMA vez por processamento. O bitmap é decodificado fora da thread principal
  // e respeita a rotação do EXIF; SVG (e navegadores que recusam o bitmap) seguem pelo <img>.
  async function openSource(image) {
    let element = null;
    if (!image.svgText && typeof createImageBitmap === 'function') {
      try { element = await createImageBitmap(image.source || image.file, { imageOrientation: 'from-image' }); }
      catch { element = null; } // tenta pelo <img> antes de dizer que o arquivo não abre
    }
    const bitmap = !!element;
    if (!element) {
      try { element = await loadImage(image.previewUrl); }
      catch { throw fail('decode'); }
    }
    const width = bitmap ? element.width : element.naturalWidth;
    const height = bitmap ? element.height : element.naturalHeight;
    if (!width || !height) { if (bitmap) element.close(); throw fail('decode'); }

    const source = {
      element,
      width,
      height,
      full: null,          // canvas em tamanho real, reaproveitado entre as tentativas
      alive: () => true,   // quem abre troca por um teste de "ainda vale a pena continuar"
      close() {
        if (bitmap) element.close();
        if (source.full) { source.full.canvas.width = source.full.canvas.height = 0; source.full = null; }
      },
    };
    return source;
  }

  // Canvas com a imagem na escala pedida. O de tamanho real é desenhado uma vez e reaproveitado.
  function canvasFor(source, format, scale = 1) {
    const white = format === 'jpeg'; // JPG não tem transparência: fundo branco
    if (scale === 1 && source.full?.white === white) return source.full.canvas;

    const canvas = document.createElement('canvas');
    canvas.width = scaledSize(source.width, scale);
    canvas.height = scaledSize(source.height, scale);

    const context = canvas.getContext('2d');
    if (!context) throw fail('size');
    context.imageSmoothingEnabled = scale !== 1;
    context.imageSmoothingQuality = 'high';
    try {
      if (white) { context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); }
      if (scale === 1) context.drawImage(source.element, 0, 0);
      else context.drawImage(source.element, 0, 0, canvas.width, canvas.height);
    } catch {
      throw fail(tooBig(canvas.width, canvas.height) ? 'size' : 'decode');
    }

    if (scale === 1) {
      if (source.full) source.full.canvas.width = source.full.canvas.height = 0;
      source.full = { white, canvas };
    }
    return canvas;
  }

  // Uma tentativa de codificação. Cede a vez antes de cada uma e para cedo se o resultado
  // já não interessa (cancelado, removido ou ajustes trocados).
  async function encode(source, format, quality, scale = 1, targetBytes = null) {
    await pause();
    if (!source.alive()) throw fail('cancel');

    const canvas = canvasFor(source, format, scale);
    try {
      // PNG: otimização em Web Worker (png-client.js). Sem upload.
      if (format === 'png') return await kompres.pngFromCanvas(canvas, quality, targetBytes);
      if (format === 'avif') return await encodeAvif(canvas, quality);
      // WebP pelo helper comum: no Safari, que não gera WebP pelo canvas, usa o libwebp em WebAssembly.
      if (format === 'webp') {
        try { return await kompres.webpFromCanvas(canvas, quality); }
        catch (error) { throw fail(['size', 'webp-load'].includes(error?.message) ? error.message : 'encode'); }
      }
      return await canvasBlob(canvas, format, quality);
    } catch (error) {
      if (error?.code) throw error;
      throw fail(tooBig(canvas.width, canvas.height) ? 'size' : 'encode');
    } finally {
      if (canvas !== source.full?.canvas) canvas.width = canvas.height = 0;
    }
  }

  function canvasBlob(canvas, format, quality) {
    const mimeType = `image/${format}`;
    const width = canvas.width, height = canvas.height;
    return new Promise((resolve, reject) => {
      try {
        canvas.toBlob((blob) => {
          // Sem arquivo: em geral o canvas passou do limite do navegador. Tipo trocado: o
          // navegador não sabe gerar este formato (WebP em Safari antigo, por exemplo).
          if (!blob) reject(fail(tooBig(width, height) ? 'size' : 'encode'));
          else if (blob.type !== mimeType) reject(fail('encode'));
          else resolve(blob);
        }, mimeType, quality);
      } catch { reject(fail('encode')); }
    });
  }

  /* ── AVIF: codificador em WebAssembly dentro de um worker, carregado só ao ser usado ── */

  let avifWorker = null;
  let avifJob = null;
  let avifSeq = 0;

  function encodeAvif(canvas, quality) {
    return new Promise((resolve, reject) => {
      let pixels;
      try { pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height); }
      catch { reject(fail('size')); return; }

      avifJob?.cancel();
      try { avifWorker ||= new Worker('/js/compressor-worker.js?v=1', { type: 'module' }); }
      catch { reject(fail('avif-load')); return; }

      const worker = avifWorker;
      const id = ++avifSeq;
      const finish = (error, blob) => {
        if (avifJob?.id !== id) return;
        clearTimeout(avifJob.timer);
        avifJob = null;
        if (!error) { resolve(blob); return; }
        // Depois de um erro (ou cancelamento) o worker é descartado: o próximo começa limpo.
        worker.terminate();
        if (avifWorker === worker) avifWorker = null;
        reject(error);
      };
      avifJob = { id, cancel: () => finish(fail('cancel')), timer: setTimeout(() => finish(fail('encode')), 300000) };
      worker.onmessage = ({ data }) => {
        if (data.id !== id) return;
        if (data.error) finish(fail(data.error));
        else finish(null, new Blob([data.buffer], { type: 'image/avif' }));
      };
      worker.onerror = () => finish(fail('avif-load'));
      // A escala do AVIF rende mais que a do JPG: 80% no controle equivale a 64 no codificador.
      worker.postMessage({ id, buffer: pixels.data.buffer, width: pixels.width, height: pixels.height, quality: Math.round(quality * 80) }, [pixels.data.buffer]);
    });
  }

  // Interrompe a codificação em andamento (cancelar, limpar ou sair da página).
  function stopAvif() {
    avifJob?.cancel();
    avifWorker?.terminate();
    avifWorker = null;
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = src;
    });
  }

  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name; anchor.setAttribute('data-ah-label', 'Arquivo baixado');
    document.body.append(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function calculateSavingPercent(originalSize, newSize) {
    if (!originalSize || !newSize) return 0;
    return Math.max(Math.round(((originalSize - newSize) / originalSize) * 100), 0);
  }

  /* "Economia total": quanto diminuiu, sem sinal. Se o arquivo cresceu, diz que não houve economia. */
  function formatSignedBytes(bytes) {
    return bytes >= 0 ? formatBytes(bytes) : `nenhuma (+${formatBytes(-bytes)})`;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes}\u00a0B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}\u00a0KB`;
    return `${(bytes / (1024 * 1024)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\u00a0MB`;
  }

  function escapeHtml(value) {
    return value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  updateAllRangeFills();
  updateFormatControls();

  // Saiu da página: descarta arquivos e libera os object URLs.
  signal.addEventListener('abort', clearAll);
});
