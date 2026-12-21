/* "Seus últimos GIFs": os GIFs criados ficam guardados no próprio navegador (IndexedDB),
 * para baixar ou mandar de novo depois, sem refazer. Nada é enviado a servidor.
 * Usado pelo Criar GIF e pelo Vídeo para GIF (lista em #gifRecent, GifTool.astro).
 * Roda uma vez por sessão; a lista é desenhada a cada página que tem o bloco. */
(() => {
  const DB = 'kompres-gifs', STORE = 'gifs';
  const MAX_ITEMS = 8, MAX_BYTES = 30 * 1024 * 1024; // passa disso, os mais antigos saem
  let urls = [];

  function open() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) { reject(new Error('sem IndexedDB')); return; }
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async function run(mode, work) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode), store = tx.objectStore(STORE);
        let result;
        Promise.resolve(work(store)).then((value) => { result = value; });
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }
  const all = () => run('readonly', (store) => new Promise((resolve) => {
    const request = store.getAll();
    request.onsuccess = () => resolve((request.result || []).sort((a, b) => b.created - a.created));
  }));

  async function save(blob, info = {}) {
    try {
      const items = await all();
      const item = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, blob, created: Date.now(), size: blob.size, ...info };
      // Mantém os mais novos dentro do limite de quantidade e de espaço.
      const keep = [item];
      let bytes = blob.size;
      for (const old of items) {
        if (keep.length >= MAX_ITEMS || bytes + old.size > MAX_BYTES) break;
        keep.push(old); bytes += old.size;
      }
      const drop = items.filter((old) => !keep.includes(old));
      await run('readwrite', (store) => { store.put(item); drop.forEach((old) => store.delete(old.id)); });
      render();
    } catch (err) { console.warn('Não deu para guardar o GIF neste aparelho', err); }
  }
  async function remove(id) {
    try { await run('readwrite', (store) => (id ? store.delete(id) : store.clear())); } catch {}
    render();
  }

  const fmtSize = (bytes) => (bytes < 1024 * 1024
    ? `${(bytes / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}\u00a0KB`
    : `${(bytes / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}\u00a0MB`);
  const fmtDate = (time) => {
    const date = new Date(time), today = new Date();
    const sameDay = date.toDateString() === today.toDateString();
    return sameDay
      ? `hoje, ${date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
      : date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  };
  const fileOf = (item) => new File([item.blob], 'kompres-animado.gif', { type: 'image/gif' });
  const canShare = (file) => { try { return !!navigator.canShare?.({ files: [file] }); } catch { return false; } };

  function download(item) {
    const url = URL.createObjectURL(item.blob);
    const link = document.createElement('a');
    link.href = url; link.download = 'kompres-animado.gif';
    link.setAttribute('data-ah-label', 'Baixar GIF guardado');
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async function render() {
    const box = document.getElementById('gifRecent');
    if (!box) return;
    const list = box.querySelector('.gif-recent-list');
    let items = [];
    try { items = await all(); } catch { box.hidden = true; return; }
    urls.forEach((url) => URL.revokeObjectURL(url));
    urls = [];
    list.replaceChildren();
    items.forEach((item) => {
      const url = URL.createObjectURL(item.blob);
      urls.push(url);
      const li = document.createElement('li');
      li.className = 'gif-recent-item';
      li.innerHTML = `
        <img alt="GIF criado" loading="lazy" decoding="async">
        <span class="gif-recent-meta"></span>
        <span class="gif-recent-actions">
          <button type="button" class="btn btn-outline" data-act="download" data-ah-label="Baixar GIF guardado">Baixar</button>
          <button type="button" class="btn btn-outline" data-act="share" data-ah-label="Enviar GIF guardado" hidden>Enviar</button>
          <button type="button" class="gif-recent-remove" data-act="remove" data-ah-label="Apagar GIF guardado" aria-label="Apagar este GIF"><span class="ico i-x" aria-hidden="true"></span></button>
        </span>`;
      li.querySelector('img').src = url;
      li.querySelector('.gif-recent-meta').textContent = `${fmtDate(item.created)} · ${fmtSize(item.size)}`;
      li.querySelector('[data-act="share"]').hidden = !canShare(fileOf(item));
      li.addEventListener('click', async (event) => {
        const act = event.target.closest('[data-act]')?.dataset.act;
        if (act === 'download') download(item);
        else if (act === 'remove') remove(item.id);
        else if (act === 'share') { try { await navigator.share({ files: [fileOf(item)] }); } catch {} }
      });
      list.append(li);
    });
    box.hidden = !items.length;
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('#gifRecentClear');
    if (!button) return;
    // Dois toques: o primeiro pede confirmação no próprio botão, por alguns segundos.
    if (button.dataset.confirm !== '1') {
      button.dataset.confirm = '1';
      button.textContent = 'Toque de novo para apagar todos';
      setTimeout(() => { button.dataset.confirm = ''; button.textContent = 'Apagar todos'; }, 4000);
      return;
    }
    button.dataset.confirm = ''; button.textContent = 'Apagar todos';
    remove(null);
  });
  document.addEventListener('astro:page-load', render);

  window.kompres.recentGifs = { save, render };
})();
