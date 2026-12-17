/* Style guide: escreve ao lado de cada amostra o valor real do token e o contraste sobre o fundo. */
(() => {
  const root = document.documentElement;
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden';
  document.body.append(probe);
  const rgb = (value) => { probe.style.color = ''; probe.style.color = value; return getComputedStyle(probe).color; };
  // Converte qualquer cor CSS para sRGB pintando 1 pixel num canvas.
  const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const toRgb = (value) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
    .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const token = (name) => getComputedStyle(root).getPropertyValue(name).trim();
  const fmt = (n) => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });

  function render() {
    const bg = toRgb(rgb(token('--bg')));
    document.querySelectorAll('.sg-val').forEach((el) => { el.textContent = token(el.dataset.var); });
    document.querySelectorAll('.sg-contrast').forEach((el) => {
      const r = ratio(toRgb(rgb(token(el.dataset.fg))), bg);
      el.textContent = `${fmt(r)}:1 sobre o fundo`;
    });
    document.querySelectorAll('.sg-px[data-fs]').forEach((el) => {
      el.textContent = `${fmt(parseFloat(getComputedStyle(el.closest('li').querySelector('.sg-type-sample')).fontSize))}px agora`;
    });
    document.querySelectorAll('.sg-px[data-space]').forEach((el) => {
      el.textContent = `${fmt(el.previousElementSibling.getBoundingClientRect().width)}px`;
    });
  }
  render();
  new MutationObserver(render).observe(root, { attributes: true, attributeFilter: ['class'] });
  addEventListener('resize', render);
})();
