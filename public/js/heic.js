/* HEIC para JPG, PNG ou WebP em lote.
 * Cada foto é decodificada uma vez: primeiro pelo próprio navegador (o Safari abre HEIC) e,
 * se ele não souber, pela biblioteca heic2any, baixada só quando chega o primeiro HEIC (~1 MB).
 * O resultado decodificado fica guardado, então mudar formato ou qualidade só recodifica.
 * Montado a cada exibição da página (src/scripts/app.ts); `document` é restrito à página
 * e `signal` é abortado quando o usuário navega para outra ferramenta. */
(() => {
  // A heic2any é carregada pelo helper comum (png-client.js), compartilhado com o compressor.
  const loadHeic2any = () => kompres.loadHeic2any();

  kompres.register('heic', (signal, document) => {
    const { formatBytes, escapeHtml } = kompres;
    const fileInput = document.getElementById('heicInput');
    const dropZone = document.getElementById('heicDropZone');
    const downloadBtn = document.getElementById('heicDownload');
    const clearBtn = document.getElementById('heicClear');
    const grid = document.getElementById('heicGrid');
    const statusLine = document.getElementById('heicStatus');
    const setStatus = kompres.statusOf(statusLine);
    const qualityGroup = document.getElementById('heicQualityGroup');
    const qualitySlider = document.getElementById('heicQuality');
    const qualityVal = document.getElementById('heicQualityVal');
    const formatInputs = [...document.querySelectorAll('input[name="heicFormat"]')];

    const QUALITY_DEBOUNCE_MS = 300;

    let images = [];
    let qualityTimer = null;
    let libNotice = false; // "Preparando o conversor…" visível na linha de status
    // Uma foto por vez: fotos de 12 MP ou mais ocupam muita memória decodificadas.
    const queue = kompres.batch({
      signal, items: () => images,
      work: (item) => convert(item, settings()),
      onItem: (item) => { updateCard(item); updateUI(); },
      onChange: () => {
        if (!queue.busy && libNotice) { libNotice = false; setStatus(''); }
        updateUI();
      },
    });

    const FORMATS = ['jpg', 'png', 'webp'];
    const settings = () => {
      const choice = formatInputs.find((input) => input.checked)?.value;
      // WebP usa a mesma qualidade do JPG; PNG é sem perdas.
      return { format: FORMATS.includes(choice) ? choice : 'jpg', quality: Number(qualitySlider.value) / 100 };
    };

    // ── Entrada ───────────────────────────────────────────────────────
    const extension = (name) => (name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
    // No Windows e no Chrome o `file.type` de um HEIC costuma vir vazio: vale a extensão.
    const isHeic = (file) => /^image\/hei[cf]/.test(file.type) || ['heic', 'heif', 'hif'].includes(extension(file.name));
    const isCommon = (file) => ['image/jpeg', 'image/png'].includes(file.type) || ['jpg', 'jpeg', 'png'].includes(extension(file.name));

    fileInput.addEventListener('change', (event) => handleFiles([...event.target.files]));
    kompres.fileDrop({ signal, document, zone: dropZone, onFiles: handleFiles });
    downloadBtn.addEventListener('click', downloadAll);
    // Várias fotos: separadas, numa pasta ou em ZIP (setinha ao lado do botão).
    const dl = kompres.downloads.attach({ signal, button: downloadBtn, onPick: () => downloadAll() });
    clearBtn.addEventListener('click', clearAll);

    formatInputs.forEach((input) => input.addEventListener('change', () => {
      syncControls();
      settingsChanged();
    }));
    qualitySlider.addEventListener('input', () => {
      qualityVal.textContent = `${qualitySlider.value}%`;
      // Espera o usuário soltar o controle antes de recodificar todas as fotos.
      clearTimeout(qualityTimer);
      qualityTimer = setTimeout(settingsChanged, QUALITY_DEBOUNCE_MS);
    });

    function handleFiles(files) {
      const valid = files.filter((file) => isHeic(file) || isCommon(file));
      const skipped = files.length - valid.length;
      setStatus(skipped ? `${skipped} ${skipped === 1 ? 'arquivo ignorado' : 'arquivos ignorados'}: use fotos HEIC ou HEIF.` : '', skipped > 0);
      fileInput.value = '';
      if (!valid.length) return;

      for (const file of valid) {
        const item = {
          file, heic: isHeic(file),
          source: null, frames: 1, width: 0, height: 0, // decodificação (feita uma vez)
          processed: null, downloadUrl: null, failed: false, card: null,
        };
        images.push(item);
        item.card = createCard(item);
        grid.appendChild(item.card);
        updateCard(item);
      }
      updateUI();
      queue.schedule();
    }

    /** Formato ou qualidade mudou: todas as fotos são recodificadas (a decodificação fica). */
    function settingsChanged() {
      clearTimeout(qualityTimer);
      qualityTimer = null;
      if (!images.length) return;
      queue.discard();
      images.forEach(updateCard);
      updateUI();
      queue.schedule();
    }

    // ── Processamento ─────────────────────────────────────────────────
    const toBitmap = (blob) => createImageBitmap(blob, { imageOrientation: 'from-image' });

    /** Devolve a foto decodificada e guarda em `item.source` um Blob que o navegador sabe desenhar. */
    async function decode(item) {
      if (item.source) {
        try { return await toBitmap(item.source); } catch { throw new Error('Arquivo corrompido ou formato não suportado.'); }
      }
      // Safari (e JPG/PNG enviados por engano): o navegador decodifica o arquivo direto.
      try {
        const bitmap = await toBitmap(item.file);
        item.source = item.file;
        return bitmap;
      } catch { /* sem suporte nativo: tenta a heic2any abaixo */ }
      if (!item.heic) throw new Error('Arquivo corrompido ou formato não suportado.');

      let heic2any;
      if (!window.heic2any) {
        libNotice = true;
        setStatus('Preparando o conversor… (só na primeira vez)');
      }
      try { heic2any = await loadHeic2any(); } catch {
        libNotice = false;
        setStatus('Não foi possível baixar o conversor de HEIC. Verifique a conexão e mude um ajuste para tentar de novo.', true);
        throw new Error('Conversor indisponível. Verifique a conexão.');
      }
      if (libNotice) { libNotice = false; setStatus(''); }

      let output;
      // PNG como intermediário: sem perdas, e a codificação final acontece depois, com os ajustes.
      try { output = await heic2any({ blob: item.file, toType: 'image/png', multiple: true }); } catch {
        throw new Error('HEIC corrompido ou não suportado.');
      }
      const blobs = Array.isArray(output) ? output : [output];
      if (!blobs[0]) throw new Error('HEIC corrompido ou não suportado.');
      item.source = blobs[0];
      item.frames = blobs.length; // HEIC com várias imagens (sequência): fica só a primeira
      try { return await toBitmap(item.source); } catch { throw new Error('HEIC corrompido ou não suportado.'); }
    }

    /** Decodifica, desenha no canvas e codifica no formato escolhido. */
    async function convert(item, { format, quality }) {
      const bitmap = await decode(item);
      item.width = bitmap.width;
      item.height = bitmap.height;

      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d');
      // JPG não tem transparência: fundo branco no lugar do preto.
      if (format === 'jpg') { context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); }
      context.drawImage(bitmap, 0, 0);
      bitmap.close?.();

      let blob;
      try {
        if (format === 'png') blob = await kompres.pngFromCanvas(canvas, 1);
        // WebP pelo helper comum: no Safari, que não gera WebP pelo canvas, usa o libwebp em WebAssembly.
        else if (format === 'webp') blob = await kompres.webpFromCanvas(canvas, quality);
        else blob = await new Promise((resolve, reject) => canvas.toBlob((out) => (out ? resolve(out) : reject(new Error())), 'image/jpeg', quality));
      } catch (error) {
        if (error?.message === 'webp-load') throw new Error('Não foi possível carregar o codificador WebP. Verifique a conexão.');
        if (error?.message === 'encode') throw new Error('Não foi possível gerar o WebP. Tente de novo ou escolha JPG.');
        // Costuma ser o limite de tamanho de canvas do navegador (iPhone com fotos de 48 MP).
        throw new Error('Imagem grande demais para este navegador.');
      } finally {
        canvas.width = 0; canvas.height = 0; // libera a memória do canvas na hora
      }
      const base = item.file.name.replace(/\.[^/.]+$/, '') || 'foto';
      return { blob, fileName: `${base}.${format}` };
    }

    // ── Cartões ───────────────────────────────────────────────────────
    function createCard(item) {
      const name = escapeHtml(item.file.name);
      const card = document.createElement('div');
      card.className = 'image-card heic-card';
      card.innerHTML = `
        <div class="card-thumb-wrap">
          <img class="card-thumb" alt="${name}" hidden>
          <span class="heic-placeholder" aria-hidden="true"></span>
          <button class="card-remove" type="button" data-ah-label="Remover imagem" aria-label="Remover ${name}"><span class="ico i-x" aria-hidden="true"></span></button>
        </div>
        <div class="card-body">
          <div class="card-name" title="${name}">${name}</div>
          <small class="card-meta heic-dims"></small>
          <small class="card-meta heic-size"></small>
          <small class="card-meta heic-note" hidden></small>
          <div class="heic-card-action"></div>
        </div>
      `;
      card.querySelector('.card-remove').addEventListener('click', () => removeImage(item));
      return card;
    }

    function updateCard(item) {
      const card = item.card;
      if (!card || !card.isConnected) return;
      const thumb = card.querySelector('.card-thumb');
      const placeholder = card.querySelector('.heic-placeholder');

      card.classList.toggle('done', !!item.processed);
      card.classList.toggle('failed', !!item.failed);

      // O HEIC original não abre no <img> fora do Safari: a miniatura é o próprio resultado.
      if (item.downloadUrl) {
        if (thumb.src !== item.downloadUrl) thumb.src = item.downloadUrl;
        thumb.hidden = false;
        placeholder.hidden = true;
      } else {
        thumb.hidden = true;
        thumb.removeAttribute('src');
        placeholder.hidden = false;
        placeholder.textContent = item.failed ? 'Erro' : 'Convertendo…';
      }

      card.querySelector('.heic-dims').textContent = item.width ? `${item.width}×${item.height}` : extension(item.file.name).toUpperCase();

      const size = card.querySelector('.heic-size');
      if (item.processed) size.innerHTML = `${formatBytes(item.file.size)} → <span class="size-new">${formatBytes(item.processed.blob.size)}</span>`;
      else if (item.failed) size.innerHTML = `<span class="card-error">${escapeHtml(item.failed)}</span>`;
      else size.textContent = `${formatBytes(item.file.size)} → aguardando`;

      const note = card.querySelector('.heic-note');
      // HEIC comprime cerca de duas vezes melhor que JPG: é normal o arquivo convertido ficar maior.
      const notes = [];
      if (item.frames > 1) notes.push(`Arquivo com ${item.frames} imagens: convertida a primeira`);
      if (item.processed && item.processed.blob.size > item.file.size) {
        const fmt = item.processed.fileName.split('.').pop();
        notes.push(fmt === 'png'
          ? 'PNG guarda cada pixel sem perdas, por isso fica bem maior que o HEIC. Para fotos, JPG ou WebP'
          : `${fmt === 'webp' ? 'WebP' : 'JPG'} comprime menos que o HEIC, por isso fica maior. Baixe a qualidade${fmt === 'jpg' ? ' ou escolha WebP' : ''} para um arquivo mais leve`);
      }
      note.hidden = !notes.length;
      note.textContent = notes.join('. ');

      card.querySelector('.heic-card-action').innerHTML = item.processed
        ? `<a class="card-download dl-ico" data-ah-label="Baixar resultado" href="${item.downloadUrl}" download="${escapeHtml(item.processed.fileName)}">baixar</a>`
        : '<button class="card-download dl-ico" type="button" data-ah-label="Baixar resultado" disabled>baixar</button>';
    }

    // ── Download e limpeza ────────────────────────────────────────────

    async function downloadAll() {
      const done = images.filter((item) => item.processed);
      if (!done.length) return;
      const files = done.map((item) => ({ name: item.processed.fileName, blob: item.processed.blob }));
      downloadBtn.disabled = true;
      if (files.length > 1) downloadBtn.textContent = kompres.downloads.busyLabel();
      try {
        const result = await kompres.downloads.saveFiles(files, { zipName: 'fotos-convertidas-kompres.zip', store: true });
        if (result === 'folder') setStatus(`${files.length} fotos salvas na pasta escolhida.`);
      } catch { setStatus('Não foi possível salvar os arquivos. Tente outra forma de baixar na setinha ao lado do botão.', true); }
      finally { updateUI(); }
    }

    function removeImage(item) {
      const index = images.indexOf(item);
      if (index === -1) return;
      queue.release(item);
      images.splice(index, 1);
      item.card?.remove();
      item.card = null;
      updateUI();
    }

    function clearAll() {
      images.forEach(queue.release);
      images = [];
      grid.innerHTML = '';
      fileInput.value = '';
      if (!libNotice) setStatus('');
      updateUI();
    }

    function syncControls() {
      const { format } = settings();
      formatInputs.forEach((input) => input.closest('.fmt-btn')?.classList.toggle('active', input.checked));
      qualityGroup.classList.toggle('hidden', format === 'png'); // PNG é sem perdas: qualidade não se aplica
    }

    function updateUI() {
      const done = images.filter((item) => item.processed).length;
      const working = queue.busy && queue.pending().length > 0;
      clearBtn.disabled = !images.length;
      downloadBtn.disabled = working || !done;
      dl.update(done);
      if (working) downloadBtn.textContent = 'Convertendo…';
    }

    // O navegador pode restaurar o formulário ao voltar à página: alinha a tela com os valores.
    qualityVal.textContent = `${qualitySlider.value}%`;
    syncControls();
    updateUI();

    // Saiu da página: interrompe o lote e libera os object URLs. A heic2any fica carregada
    // (global) para a próxima visita não baixar de novo.
    signal.addEventListener('abort', () => {
      clearTimeout(qualityTimer);
    });
  });
})();
