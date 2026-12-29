/* Peças comuns das ferramentas que entregam um arquivo pronto (GIFs, figurinha, MP4):
 *  - kompres.files.canShare(file) / share(file): menu de compartilhar do aparelho (WhatsApp...);
 *  - kompres.shareDone({ signal, box, onError }): liga o aviso ShareDone.astro e devolve
 *    { show(blob, nome, textos), hide() }. textos = { share, noShare }: o que dizer com e sem
 *    o botão de enviar. Quando enviar direto não serve, { save, noShare }: `save` só aparece no
 *    iPhone e no iPad, onde o arquivo baixado não vai para as Fotos, e o botão vira "Salvar nas Fotos". */
kompres.files = {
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
  const label = box.querySelector('[data-done-label]'), SEND = label.textContent;
  const isApple = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
  let current = null;
  const fileOf = () => new File([current.blob], current.name, { type: current.blob.type });
  shareBtn.addEventListener('click', async () => {
    if (!current) return;
    try { await kompres.files.share(fileOf()); } catch { onError?.(); }
  }, { signal });
  againBtn.addEventListener('click', () => { if (current) kompres.downloadBlob(current.blob, current.name); }, { signal });
  return {
    show(blob, name, messages) {
      current = { blob, name };
      shareBtn.hidden = !kompres.files.canShare(fileOf()) || (!!messages.save && !isApple);
      label.textContent = messages.save ? 'Salvar nas Fotos' : SEND;
      text.textContent = shareBtn.hidden ? messages.noShare : messages.save || messages.share;
      box.hidden = false;
    },
    hide() { box.hidden = true; current = null; },
  };
};
