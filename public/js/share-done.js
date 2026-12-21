/* Peças comuns das ferramentas que entregam um arquivo pronto (GIFs, figurinha, MP4):
 *  - kompres.files.download(blob, nome): baixa sem sair da página;
 *  - kompres.files.canShare(file) / share(file): menu de compartilhar do aparelho (WhatsApp...);
 *  - kompres.shareDone({ signal, box, onError }): liga o aviso ShareDone.astro e devolve
 *    { show(blob, nome, textos), hide() }. textos = { share, noShare }: o que dizer com e sem
 *    o botão de enviar. */
kompres.files = {
  download(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = name; link.setAttribute('data-ah-label', 'Arquivo baixado');
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  },
  canShare(file) { try { return !!navigator.canShare?.({ files: [file] }); } catch { return false; } },
  /** true se abriu; false se a pessoa desistiu; lança erro se o aparelho recusou. */
  async share(file) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (err) { if (err?.name === 'AbortError') return false; throw err; }
  },
};

/** Linha de metadados "186 KB · 320 × 240 px · 3 quadros": cada trecho num span que não quebra,
 *  com o separador junto do anterior, para a linha só quebrar entre os trechos. */
kompres.files.metaLine = (el, parts) => {
  el.replaceChildren(...parts.filter(Boolean).map((part, i, all) => {
    const span = document.createElement('span');
    span.className = 'meta-part';
    span.textContent = i < all.length - 1 ? `${part} · ` : part;
    return span;
  }));
};

kompres.shareDone = ({ signal, box, onError }) => {
  const text = box.querySelector('[data-done-text]');
  const shareBtn = box.querySelector('[data-done-share]');
  const againBtn = box.querySelector('[data-done-again]');
  let current = null;
  const fileOf = () => new File([current.blob], current.name, { type: current.blob.type });
  shareBtn.addEventListener('click', async () => {
    if (!current) return;
    try { await kompres.files.share(fileOf()); } catch { onError?.(); }
  }, { signal });
  againBtn.addEventListener('click', () => { if (current) kompres.files.download(current.blob, current.name); }, { signal });
  return {
    show(blob, name, messages) {
      current = { blob, name };
      shareBtn.hidden = !kompres.files.canShare(fileOf());
      text.textContent = shareBtn.hidden ? messages.noShare : messages.share;
      box.hidden = false;
    },
    hide() { box.hidden = true; current = null; },
  };
};
