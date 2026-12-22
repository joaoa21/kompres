/* Fila de lote: uma imagem por vez, usada por Girar, Redimensionar, Marca d'água e Converter HEIC.
 *
 * const queue = kompres.batch({
 *   signal,
 *   items: () => images,           // lista atual da ferramenta
 *   work: async (item) => ({ blob, fileName, … }),
 *   onItem: (item) => {},          // saiu um resultado (item.processed) ou um erro (item.failed)
 *   onChange: () => {},            // a fila começou ou terminou
 *   ready: () => true,             // opcional: ajustes válidos para processar
 *   delay: 0,                      // opcional: espera entre schedule() e o processamento
 * });
 *
 * Cada item ganha `processed`, `downloadUrl` e `failed` (a mensagem do erro). discard() invalida o
 * resultado; o que estava em andamento para aquele item é jogado fora e refeito com os ajustes novos. */
kompres.batch = ({ signal, items, work, onItem, onChange, ready = () => true, delay = 0 }) => {
  let busy = false;
  let timer = null;

  const pending = () => items().filter((item) => !item.processed && !item.failed);

  /** Processa o que falta, depois da espera. Chamadas seguidas viram uma só. */
  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (!items().length || !ready()) return;
    if (delay && pending().length) timer = setTimeout(() => { timer = null; run(); }, delay);
    else run();
  }

  async function run() {
    if (busy) return; // a rodada em andamento já pega o que entrou
    if (!pending().length) { onChange(); return; }
    busy = true;
    onChange();
    // Com `timer` marcado, os ajustes ainda estão mudando: para aqui e ele retoma.
    while (!signal.aborted && !timer && ready()) {
      const item = pending()[0];
      if (!item) break;
      const { version } = item;
      let processed = null, failed = false;
      try { processed = await work(item); }
      catch (error) { failed = error?.message || 'Não foi possível processar.'; }
      if (signal.aborted) return;
      if (!items().includes(item) || item.version !== version) continue; // removida ou o ajuste mudou
      item.processed = processed;
      item.failed = failed;
      item.downloadUrl = processed ? URL.createObjectURL(processed.blob) : null;
      onItem(item);
    }
    if (signal.aborted) return;
    busy = false;
    onChange();
  }

  function discard(list = items()) {
    list.forEach((item) => {
      if (item.downloadUrl) URL.revokeObjectURL(item.downloadUrl);
      Object.assign(item, { processed: null, downloadUrl: null, failed: false, version: (item.version || 0) + 1 });
    });
  }

  /** Item saiu da lista: libera a memória da prévia e do resultado. */
  function release(item) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    if (item.downloadUrl) URL.revokeObjectURL(item.downloadUrl);
  }

  signal.addEventListener('abort', () => { clearTimeout(timer); items().forEach(release); });

  return { get busy() { return busy; }, pending, schedule, run, discard, release };
};
