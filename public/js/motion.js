/* Movimento compartilhado (padrões do transitions.dev, nos tokens de tokens.css).
 * Carregado uma vez no Base.astro; os ouvintes ficam no document, então valem também
 * para as páginas trocadas pela navegação interna. */
(() => {
  const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Lê um token de duração em milissegundos. Aceita "250ms" e ".25s" (o minificador troca um pelo outro).
  const ms = (name, fallback) => {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const value = parseFloat(raw);
    if (!Number.isFinite(value)) return fallback;
    return /ms$/.test(raw) ? value : /s$/.test(raw) ? value * 1000 : value;
  };

  /* ── Accordion em <details class="t-acc">: abre e fecha deslizando (grid 0fr → 1fr).
   * Continua sendo um <details> de verdade (busca da página, teclado e leitores de tela);
   * o atributo `open` só sai depois da animação de fechar. */
  document.addEventListener('click', (event) => {
    const summary = event.target.closest('details.t-acc > summary');
    if (!summary) return;
    const details = summary.parentElement;
    event.preventDefault();
    if (details.dataset.acc === 'mobile' && !narrow.matches) return;
    clearTimeout(details._accTimer);
    if (details.dataset.open !== 'true') {
      details.open = true;
      void details.offsetHeight; // parte do fechado antes de abrir
      details.dataset.open = 'true';
      // Aberto de vez: libera o corte do miolo, para o anel de foco dos campos não ficar cortado.
      details._accTimer = setTimeout(() => { if (details.dataset.open === 'true') details.dataset.settled = 'true'; }, reduce() ? 0 : ms('--dur-open', 250));
    } else {
      delete details.dataset.settled;
      details.dataset.open = 'false';
      if (reduce()) { details.open = false; return; }
      details._accTimer = setTimeout(() => { if (details.dataset.open === 'false') details.open = false; }, ms('--dur-open', 250));
    }
  });
  // Aberto por outro caminho (busca da página, script): acompanha o estado sem animar.
  document.addEventListener('toggle', (event) => {
    const details = event.target;
    if (!(details instanceof HTMLDetailsElement) || !details.classList.contains('t-acc')) return;
    if (details.open && details.dataset.open !== 'true') { details.dataset.open = 'true'; details.dataset.settled = 'true'; }
    if (!details.open && details.dataset.open === 'true') { details.dataset.open = 'false'; delete details.dataset.settled; }
  }, true);

  /* Acordeão só no celular (<details data-acc="mobile">, como no rodapé): em tela larga fica
   * sempre aberto e o título vira texto comum, fora da ordem do teclado. */
  const narrow = window.matchMedia('(max-width: 767px)');
  function syncMobileAccordions() {
    document.querySelectorAll('details[data-acc="mobile"]').forEach((details) => {
      const open = !narrow.matches;
      clearTimeout(details._accTimer);
      details.open = open;
      details.dataset.open = String(open);
      details.toggleAttribute('data-settled', open);
      if (open) details.dataset.settled = 'true';
      details.querySelector('summary').tabIndex = open ? -1 : 0;
    });
  }
  narrow.addEventListener('change', syncMobileAccordions);
  document.addEventListener('astro:page-load', syncMobileAccordions);

  /* ── Número que muda sem chamar atenção (placar): só os dígitos que mudaram trocam,
   * subindo quando o valor cresce e descendo quando diminui. Texto sem número (—,
   * "aguardando") troca direto. Ao terminar, volta a ser texto simples. */
  const numberOf = (text) => {
    const match = String(text).match(/-?[\d.]+(?:,\d+)?/);
    return match ? parseFloat(match[0].replace(/\./g, '').replace(',', '.')) : NaN;
  };
  function setNumber(el, next) {
    next = String(next);
    const prev = el.dataset.value ?? el.textContent;
    if (prev === next) return;
    el.dataset.value = next;
    const a = numberOf(prev), b = numberOf(next);
    clearTimeout(el._numTimer);
    if (reduce() || !Number.isFinite(a) || !Number.isFinite(b) || !el.isConnected) { el.textContent = next; return; }
    el.classList.add('t-subtle-number');
    el.classList.remove('is-animating');
    el.style.setProperty('--subtle-dir', b >= a ? '1' : '-1');
    const sameLength = prev.length === next.length;
    el.replaceChildren();
    [...next].forEach((ch, i) => {
      if (sameLength && prev[i] === ch) { el.append(ch); return; }
      const slot = document.createElement('span');
      slot.className = 't-subtle-slot';
      if (sameLength && ch !== ' ') {
        const old = document.createElement('span');
        old.className = 't-subtle-old';
        old.setAttribute('aria-hidden', 'true');
        old.textContent = prev[i];
        slot.append(old);
      }
      const fresh = document.createElement('span');
      fresh.className = 't-subtle-new';
      fresh.textContent = ch;
      slot.append(fresh);
      el.append(slot);
    });
    void el.offsetHeight; // reinicia a animação
    el.classList.add('is-animating');
    el._numTimer = setTimeout(() => { if (el.dataset.value === next) { el.classList.remove('is-animating'); el.textContent = next; } }, ms('--dur-number', 450) + 50);
  }

  /* ── Destaque deslizando nos botões de opção (.format-toggle): ao trocar de opção, uma
   * peça com o estilo de "ativo" sai da opção anterior e desliza até a nova. A peça só
   * existe durante o movimento; depois some e fica o estilo normal do botão ativo, então
   * mudanças feitas por script (presets) continuam certas, só sem animação. */
  const activeIn = (group) => group.querySelector('.fmt-btn.active, .fmt-btn:has(input:checked)');
  const boxIn = (group, el) => {
    const g = group.getBoundingClientRect(), r = el.getBoundingClientRect();
    return { x: r.left - g.left - group.clientLeft, y: r.top - g.top - group.clientTop, w: r.width, h: r.height };
  };
  const place = (pill, box) => {
    pill.style.transform = `translate(${box.x}px, ${box.y}px)`;
    pill.style.width = `${box.w}px`;
    pill.style.height = `${box.h}px`;
  };
  document.addEventListener('click', (event) => {
    const button = event.target.closest('.format-toggle .fmt-btn');
    if (!button || reduce()) return;
    const group = button.closest('.format-toggle');
    const before = activeIn(group);
    if (!before || before === button || !before.offsetWidth) return;
    const from = boxIn(group, before);
    // Depois dos ouvintes da ferramenta (e da troca do rádio), vê qual ficou ativo.
    setTimeout(() => {
      const after = activeIn(group);
      if (!after || after === before || !after.offsetWidth) return;
      group._pill?.remove();
      clearTimeout(group._pillTimer);
      const pill = document.createElement('span');
      pill.className = 't-tabs-pill';
      pill.setAttribute('aria-hidden', 'true');
      pill.style.transition = 'none';
      place(pill, from);
      group.append(pill);
      group._pill = pill;
      group.classList.add('is-sliding');
      void pill.offsetWidth;
      pill.style.transition = '';
      place(pill, boxIn(group, after));
      // Chegou: o botão volta ao visual de ativo (com a própria transição) e a peça sai depois.
      group._pillTimer = setTimeout(() => {
        if (group._pill !== pill) { pill.remove(); return; }
        group.classList.remove('is-sliding');
        group._pillTimer = setTimeout(() => { pill.remove(); if (group._pill === pill) group._pill = null; }, ms('--dur-close', 150));
      }, ms('--dur-open', 250));
    }, 0);
  }, true);

  /* ── Texto de botão que muda ("Baixar" ↔ "Preparando ZIP…"): o texto novo entra subindo
   * de 4px, com um leve desfoque (transitions.dev "text states swap", só a entrada, porque
   * as ferramentas trocam o texto direto). O ícone do botão fica parado. */
  function watchLabel(button, signal) {
    let last = button.textContent;
    const observer = new MutationObserver(() => {
      const text = button.textContent;
      if (text === last) return;
      last = text;
      if (reduce() || button.querySelector(':scope > .t-text-swap') || !text.trim()) return;
      const nodes = [...button.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      if (nodes.length !== 1) return;
      const span = document.createElement('span');
      span.className = 't-text-swap';
      nodes[0].replaceWith(span);
      span.append(nodes[0]);
    });
    observer.observe(button, { childList: true, characterData: true, subtree: true });
    signal?.addEventListener('abort', () => observer.disconnect());
  }

  window.kompres = window.kompres || {};
  kompres.motion = { reduce, ms, setNumber, watchLabel };
})();
