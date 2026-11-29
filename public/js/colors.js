/* Seletor de cor comum, no jeito de ferramentas para leigos (como o Canva). Adaptado do
 * color-panel.js do Gerador de e-mail, do mesmo dono.
 *
 * Todo <input type="color"> da página vira um botão com a cor atual; o clique abre um painel com
 * as cores usadas por último, uma paleta pronta e "+" para uma cor qualquer (quadro de tom, barra
 * de matiz, código e conta-gotas). O campo original continua na página, escondido: é nele que o
 * valor é gravado e é ele que dispara `input` e `change`, então as ferramentas não mudam nada.
 * Campos criados depois (painéis montados por script) também são transformados.
 * Montado a cada página exibida (src/scripts/app.ts). */
kompres.register('colors', (signal, document) => {
  const PALETTE = [
    ['#111111', 'Preto'], ['#343a40', 'Grafite'], ['#6c757d', 'Cinza'], ['#ced4da', 'Cinza claro'],
    ['#f1f3f5', 'Gelo'], ['#ffffff', 'Branco'], ['#f4f1ea', 'Areia'], ['#fff8e1', 'Creme'],
    ['#c92a2a', 'Vermelho'], ['#e8590c', 'Laranja'], ['#f59f00', 'Amarelo'], ['#2b8a3e', 'Verde'],
    ['#0b7285', 'Azul-petróleo'], ['#1e5aa8', 'Azul'], ['#5f3dc4', 'Roxo'], ['#c2255c', 'Rosa'],
    ['#862e3c', 'Vinho'], ['#8a5a1c', 'Caramelo'], ['#5c6b1e', 'Verde-oliva'], ['#1b4332', 'Verde-escuro'],
    ['#0f2c4c', 'Azul-marinho'], ['#2b2d42', 'Ardósia'], ['#3b0764', 'Roxo-escuro'], ['#5c3d2e', 'Marrom'],
    ['#ffe3e3', 'Rosa claro'], ['#ffe8cc', 'Pêssego'], ['#fff3bf', 'Amarelo claro'], ['#d3f9d8', 'Verde claro'],
    ['#c5f6fa', 'Água'], ['#d0ebff', 'Azul claro'], ['#e5dbff', 'Lilás'], ['#f3d9fa', 'Lavanda'],
  ];
  const NAMES = Object.fromEntries(PALETTE);
  const RECENT_KEY = 'kompres-cores';

  /* ---------- contas de cor ---------- */
  function norm(hex) {
    hex = String(hex || '').trim().toLowerCase();
    if (/^#[0-9a-f]{3}$/.test(hex)) hex = `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
    return /^#[0-9a-f]{6}$/.test(hex) ? hex : null;
  }
  const toRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const toHex = (r, g, b) => `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
  /** Matiz 0–360, saturação e brilho 0–1 (o quadro de tom trabalha nesses três números). */
  function toHsv(hex) {
    const c = toRgb(hex).map((v) => v / 255);
    const max = Math.max(...c), d = max - Math.min(...c);
    const h = d === 0 ? 0 : max === c[0] ? ((c[1] - c[2]) / d + 6) % 6 : max === c[1] ? (c[2] - c[0]) / d + 2 : (c[0] - c[1]) / d + 4;
    return { h: h * 60, s: max === 0 ? 0 : d / max, v: max };
  }
  function fromHsv(h, s, v) {
    const f = (n) => { const k = (n + h / 60) % 6; return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255; };
    return toHex(f(5), f(3), f(1));
  }
  function luminance(hex) {
    const c = toRgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }

  function readRecent() {
    try { const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(list) ? list.map(norm).filter(Boolean) : []; }
    catch { return []; }
  }
  function remember(hex) {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify([hex, ...readRecent().filter((c) => c !== hex)].slice(0, 7))); } catch {}
  }

  const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text) node.textContent = text; return node; };
  const labelOf = (input) => input.getAttribute('aria-label') || input.title
    || (input.id && document.querySelector(`label[for="${CSS.escape(input.id)}"]`)?.textContent.trim())
    || input.closest('label')?.textContent.trim() || 'Cor';

  /* ---------- painel (um só, reaproveitado) ---------- */
  let panel = null, owner = null, chipOf = null, hsv = { h: 0, s: 0, v: 0 }, current = '#000000';

  function closePanel(focusBack) {
    if (!panel) return;
    panel.remove(); panel = null;
    chipOf?.setAttribute('aria-expanded', 'false');
    if (focusBack) chipOf?.focus();
    owner = chipOf = null;
  }

  function commit(hex, final) {
    current = hex;
    if (owner.value !== hex) owner.value = hex;
    owner.dispatchEvent(new Event('input', { bubbles: true }));
    if (final) { owner.dispatchEvent(new Event('change', { bubbles: true })); remember(hex); }
    paintChip(chipOf, hex);
  }

  function paintChip(chip, hex) {
    chip.style.setProperty('--kc', hex);
    chip.classList.toggle('is-light', luminance(hex) > 0.8);
    chip.setAttribute('aria-label', `${chip.dataset.label}: ${hex.toUpperCase()}. Trocar a cor`);
  }

  function swatch(hex, name) {
    const button = el('button', 'kc-swatch');
    button.type = 'button'; button.dataset.color = hex; button.style.background = hex;
    button.setAttribute('aria-label', `${name} ${hex.toUpperCase()}`); button.title = `${name} · ${hex.toUpperCase()}`;
    button.setAttribute('aria-pressed', String(hex === current));
    if (luminance(hex) > 0.8) button.classList.add('is-light');
    return button;
  }
  function group(title, colors) {
    const box = el('div', 'kc-group');
    box.append(el('p', 'kc-label', title));
    const grid = el('div', 'kc-grid');
    colors.forEach(([hex, name]) => grid.append(swatch(hex, name)));
    box.append(grid);
    return box;
  }

  function openPanel(input, chip) {
    closePanel();
    owner = input; chipOf = chip;
    current = norm(input.value) || '#000000';
    hsv = toHsv(current);
    panel = el('div', 'kc-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', `Escolher cor: ${chip.dataset.label}`);

    const groups = el('div', 'kc-groups');
    const recent = readRecent().filter((hex) => !NAMES[hex]).map((hex) => [hex, 'Usada antes']);
    const first = group(recent.length ? 'Usadas por último' : 'Outra cor', recent);
    const plus = el('button', 'kc-plus');
    plus.type = 'button'; plus.title = 'Outra cor';
    first.querySelector('.kc-grid').prepend(plus);
    groups.append(first, group('Paleta', PALETTE));

    const custom = el('div', 'kc-custom');
    custom.innerHTML = `
      <div class="kc-square" role="slider" tabindex="0" aria-label="Tom: para a direita fica mais viva, para baixo mais escura" aria-valuemin="0" aria-valuemax="100"><span class="kc-knob"></span></div>
      <input type="range" class="kc-hue" min="0" max="359" aria-label="Matiz: escolhe a cor de base">
      <div class="kc-code"><span class="kc-chip-now" aria-hidden="true"></span>
        <input type="text" class="kc-hex" maxlength="7" spellcheck="false" autocomplete="off" aria-label="Código da cor, por exemplo #1E5AA8">
        ${window.EyeDropper ? '<button type="button" class="kc-drop" aria-label="Pegar uma cor da tela" title="Conta-gotas: pegar uma cor da tela"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6.5l3 3M4 20l1.5-4.5L15 6l3 3-9.5 9.5z"/><path d="M14 3.5l6.5 6.5-1.8 1.8-6.5-6.5z"/></svg></button>' : ''}
      </div>`;
    panel.append(groups, custom);

    const square = custom.querySelector('.kc-square'), knob = custom.querySelector('.kc-knob');
    const hue = custom.querySelector('.kc-hue'), hexIn = custom.querySelector('.kc-hex'), now = custom.querySelector('.kc-chip-now');
    const listed = () => !!groups.querySelector(`.kc-swatch[data-color="${current}"]`);

    function paint() {
      square.style.background = `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))`;
      knob.style.left = `${hsv.s * 100}%`; knob.style.top = `${(1 - hsv.v) * 100}%`; knob.style.background = current;
      square.setAttribute('aria-valuenow', Math.round(hsv.s * 100));
      square.setAttribute('aria-valuetext', `intensidade ${Math.round(hsv.s * 100)}%, brilho ${Math.round(hsv.v * 100)}%`);
      hue.value = Math.round(hsv.h);
      now.style.background = current;
      if (document.activeElement !== hexIn) hexIn.value = current.toUpperCase();
      groups.querySelectorAll('.kc-swatch').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.color === current)));
      // "+" mostra a cor atual quando ela não está em nenhuma amostra.
      plus.classList.toggle('is-custom', !listed());
      plus.style.setProperty('--kc', current);
      plus.setAttribute('aria-label', listed() ? 'Outra cor' : `Outra cor ${current.toUpperCase()}, escolhida. Ajustar`);
      plus.setAttribute('aria-expanded', String(!custom.hidden));
    }
    function pick(hex, final, fromCustom) {
      if (!fromCustom) { const keep = hsv.h; hsv = toHsv(hex); if (hsv.s === 0) hsv.h = keep; } // cinza não tem matiz: a barra não pula
      commit(hex, final);
      paint();
    }
    const pickCustom = (final) => pick(fromHsv(hsv.h, hsv.s, hsv.v), final, true);
    function fromPointer(event, final) {
      const rect = square.getBoundingClientRect();
      hsv.s = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      hsv.v = 1 - Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
      pickCustom(final);
    }

    panel.addEventListener('click', (event) => {
      const sw = event.target.closest('.kc-swatch');
      if (sw) { pick(sw.dataset.color, true); return; }
      if (event.target.closest('.kc-plus')) { custom.hidden = !custom.hidden; paint(); place(); if (!custom.hidden) square.focus(); return; }
      if (event.target.closest('.kc-drop')) {
        new window.EyeDropper().open().then((result) => { const hex = norm(result.sRGBHex); if (hex && owner) pick(hex, true); }, () => {});
      }
    });
    square.addEventListener('pointerdown', (event) => { square.setPointerCapture(event.pointerId); fromPointer(event, false); });
    square.addEventListener('pointermove', (event) => { if (event.buttons === 1) fromPointer(event, false); });
    square.addEventListener('pointerup', (event) => fromPointer(event, true));
    square.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? 0.1 : 0.02;
      const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[event.key];
      if (!move) return;
      event.preventDefault();
      hsv.s = Math.min(1, Math.max(0, hsv.s + move[0])); hsv.v = Math.min(1, Math.max(0, hsv.v + move[1]));
      pickCustom(true);
    });
    hue.addEventListener('input', () => {
      hsv.h = Number(hue.value);
      if (!hsv.s) hsv.s = 0.6; // num cinza a matiz não aparece: dá cor ao mexer na barra
      if (!hsv.v) hsv.v = 0.6;
      pickCustom(false);
    });
    hue.addEventListener('change', () => pickCustom(true));
    hexIn.addEventListener('input', () => {
      const text = hexIn.value.trim(), hex = norm(text.startsWith('#') ? text : `#${text}`);
      hexIn.toggleAttribute('aria-invalid', !hex && text.length >= 6);
      if (hex && text.replace('#', '').length === 6) pick(hex, true);
    });
    hexIn.addEventListener('blur', () => { hexIn.value = current.toUpperCase(); hexIn.removeAttribute('aria-invalid'); });

    // Abaixo do botão; acima quando não cabe. Em tela estreita, centralizado.
    function place() {
      const rect = chip.getBoundingClientRect(), width = panel.offsetWidth, height = panel.offsetHeight;
      const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
      const below = rect.bottom + 8;
      panel.style.left = `${Math.max(8, left)}px`;
      panel.style.top = `${below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 8) : below}px`;
    }

    // Cor fora das amostras: já abre a cor livre.
    custom.hidden = listed();
    document.body.append(panel);
    paint(); place();
    chip.setAttribute('aria-expanded', 'true');
    (groups.querySelector('.kc-swatch[aria-pressed="true"]') || plus).focus({ preventScroll: true });
  }

  /* ---------- campos ---------- */
  function enhance(input) {
    if (input.dataset.kc || input.closest('.kc-panel')) return;
    input.dataset.kc = '1';
    const chip = el('button', 'kc-chip');
    chip.type = 'button';
    chip.dataset.label = labelOf(input);
    chip.setAttribute('aria-haspopup', 'dialog'); chip.setAttribute('aria-expanded', 'false');
    chip.title = chip.dataset.label;
    chip.disabled = input.disabled;
    input.classList.add('kc-native');
    input.tabIndex = -1;
    input.setAttribute('aria-hidden', 'true');
    input.after(chip);
    paintChip(chip, norm(input.value) || '#000000');
    chip.addEventListener('click', () => (panel && owner === input ? closePanel(true) : openPanel(input, chip)));
    // A ferramenta mudou o valor (ou a pessoa usou outra amostra da página): o botão acompanha.
    const sync = () => { paintChip(chip, norm(input.value) || '#000000'); chip.disabled = input.disabled; chip.hidden = input.hidden; };
    input.addEventListener('input', sync, { signal });
    input.addEventListener('change', sync, { signal });
    input._kcSync = sync;
    // Ferramentas ligam e desligam o campo (sem imagem, por exemplo): o botão acompanha na hora.
    const watcher = new MutationObserver(sync);
    watcher.observe(input, { attributes: true, attributeFilter: ['disabled', 'hidden'] });
    signal.addEventListener('abort', () => watcher.disconnect());
  }
  const enhanceAll = (root) => root.querySelectorAll?.('input[type="color"]').forEach(enhance);
  enhanceAll(document);

  // Painéis montados por script depois da carga.
  const observer = new MutationObserver((records) => {
    for (const record of records) record.addedNodes.forEach((node) => { if (node.nodeType === 1) { if (node.matches?.('input[type="color"]')) enhance(node); else enhanceAll(node); } });
  });
  observer.observe(document.querySelector('main') || document.body, { childList: true, subtree: true });

  // Valor trocado por código não dispara evento: confere depois de cada clique na página.
  const resync = () => setTimeout(() => document.querySelectorAll('input[type="color"][data-kc]').forEach((input) => input._kcSync?.()), 0);
  document.addEventListener('click', (event) => {
    if (panel && !panel.contains(event.target) && !event.target.closest('.kc-chip')) closePanel();
    resync();
  }, { signal });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && panel) { event.stopPropagation(); closePanel(true); } }, { signal, capture: true });
  window.addEventListener('resize', () => closePanel(), { signal });
  signal.addEventListener('abort', () => { observer.disconnect(); closePanel(); });
});
