/* Arrastar para reordenar cartões (Pointer Events), usado por Criar GIF, Juntar imagens e Organizar PDF.
 *
 * const reorder = kompres.reorder({
 *   signal, box, indicator,        // lista dos cartões e barra que mostra onde o cartão vai entrar
 *   card, grip, thumb,             // seletores: cartão, alça e miniatura
 *   cards: () => [...],            // cartões na ordem atual
 *   locked: () => busy,            // não deixa começar
 *   ghost: (card) => elemento,     // cópia que segue o ponteiro, já na página
 *   onEnd: (from, to) => {},       // soltou; `to` é null quando não havia destino
 * });
 * reorder.cancel() desfaz um arrasto em andamento (também ao sair da página).
 *
 * Mouse e caneta arrastam pela miniatura; no toque só pela alça, para o dedo continuar rolando a página. */
kompres.reorder = ({ signal, box, indicator, card, grip, thumb, cards, locked, ghost, onEnd }) => {
  const EDGE = 60, MAX_SCROLL = 14, THRESHOLD = 6;
  let drag = null; // { pointerId, el, startX, startY, x, y, ghost, target, raf }

  box.addEventListener('pointerdown', (event) => {
    if (drag || event.button !== 0 || locked() || event.target.closest('button, input')) return;
    const el = event.target.closest(card);
    if (!el) return;
    const onGrip = !!event.target.closest(grip);
    if (!onGrip && (event.pointerType === 'touch' || !event.target.closest(thumb))) return;
    if (onGrip) event.preventDefault();
    drag = { pointerId: event.pointerId, el, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, ghost: null, target: null, raf: 0 };
    try { el.setPointerCapture(event.pointerId); } catch { /* sem captura: o window ainda recebe os eventos */ }
  }, { signal });

  window.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.x = event.clientX; drag.y = event.clientY;
    const dx = drag.x - drag.startX, dy = drag.y - drag.startY;
    if (!drag.ghost) {
      if (Math.hypot(dx, dy) < THRESHOLD) return;
      drag.ghost = ghost(drag.el);
      drag.el.classList.add('dragging');
      box.classList.add('is-dragging');
      drag.raf = requestAnimationFrame(autoScroll);
    }
    event.preventDefault();
    drag.ghost.style.transform = `translate(${dx}px, ${dy}px)`;
    findTarget();
  }, { signal, passive: false });

  window.addEventListener('pointerup', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { el, ghost: moved, target } = drag;
    const from = cards().indexOf(el);
    cancel();
    if (!moved || from < 0) return;
    if (!target) { onEnd(from, null); return; }
    const to = target.before ? target.position : target.position + 1;
    onEnd(from, from < to ? to - 1 : to);
  }, { signal });

  window.addEventListener('pointercancel', (event) => { if (event.pointerId === drag?.pointerId) cancel(); }, { signal });
  signal.addEventListener('abort', cancel);

  // Perto da borda da janela, rola a página para alcançar cartões fora da tela.
  function autoScroll() {
    if (!drag) return;
    const below = window.innerHeight - drag.y;
    let dy = 0;
    if (drag.y < EDGE) dy = -MAX_SCROLL * (1 - Math.max(0, drag.y) / EDGE);
    else if (below < EDGE) dy = MAX_SCROLL * (1 - Math.max(0, below) / EDGE);
    if (dy) { window.scrollBy(0, dy); findTarget(); }
    drag.raf = requestAnimationFrame(autoScroll);
  }

  // Cartão mais próximo do ponteiro na mesma linha; acima ou abaixo da lista, o primeiro ou o último.
  function findTarget() {
    const others = cards().map((el, position) => ({ el, position, rect: el.getBoundingClientRect() })).filter(({ el }) => el !== drag.el);
    let target = null, best = Infinity;
    others.forEach(({ position, rect }) => {
      if (drag.y < rect.top - 8 || drag.y > rect.bottom + 8) return;
      const center = rect.left + rect.width / 2, distance = Math.abs(drag.x - center);
      if (distance < best) { best = distance; target = { position, before: drag.x < center, rect }; }
    });
    if (!target && others.length) {
      const first = others[0], last = others[others.length - 1];
      if (drag.y < first.rect.top) target = { ...first, before: true };
      else if (drag.y > last.rect.bottom) target = { ...last, before: false };
    }
    drag.target = target;
    indicator.hidden = !target;
    if (!target) return;
    const { rect, before } = target;
    const wrap = indicator.parentElement.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(box).columnGap) || 0;
    const x = (before ? rect.left - gap / 2 : rect.right + gap / 2) - wrap.left;
    Object.assign(indicator.style, { left: `${x - 1.5}px`, top: `${rect.top - wrap.top}px`, height: `${rect.height}px` });
  }

  function cancel() {
    if (!drag) return;
    const { el, pointerId, raf, ghost: moved } = drag;
    drag = null;
    cancelAnimationFrame(raf);
    moved?.remove();
    el.classList.remove('dragging');
    box.classList.remove('is-dragging');
    indicator.hidden = true;
    try { el.releasePointerCapture(pointerId); } catch { /* já liberado */ }
  }

  return { cancel };
};

/** Cópia do cartão inteiro, solta na página, para seguir o ponteiro. */
kompres.reorder.copy = (card, className) => {
  const rect = card.getBoundingClientRect();
  const copy = card.cloneNode(true);
  copy.classList.add(className);
  copy.removeAttribute('data-id');
  copy.setAttribute('aria-hidden', 'true');
  copy.querySelectorAll('button, input').forEach((control) => { control.tabIndex = -1; });
  Object.assign(copy.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  card.parentElement.parentElement.append(copy);
  return copy;
};
