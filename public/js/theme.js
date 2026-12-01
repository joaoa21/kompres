(function initTheme() {
  let saved;
  try { saved = localStorage.getItem('kompres-theme'); } catch {}
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isLight = saved ? saved === 'light' : !prefersDark;

  if (isLight) {
    document.documentElement.classList.add('light');
  }
})();

function setThemeColor() {
  const isLight = document.documentElement.classList.contains('light');
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
    const media = meta.getAttribute('media') || '';
    if (isLight && media.includes('light')) meta.setAttribute('content', '#f2f0eb');
    if (!isLight && media.includes('dark')) meta.setAttribute('content', '#0c0c0d');
  });
}

// Parte verde do controle deslizante, do início até o círculo.
function updateRangeFill(range) {
  const min = Number(range.min || 0);
  const max = Number(range.max || 100);
  const value = Number(range.value || 0);
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  const track = getComputedStyle(document.documentElement).getPropertyValue('--surface2').trim();
  const fill = document.documentElement.classList.contains('light') ? '#3d7000' : '#b8f55a';
  // Controle que vai para os dois lados (de -100 a 100): pinta do zero até o valor, não da ponta.
  if (min < 0 && max > 0) {
    const zero = ((0 - min) / (max - min)) * 100, from = Math.min(zero, pct), to = Math.max(zero, pct);
    range.style.background = `linear-gradient(to right, ${track} 0%, ${track} ${from}%, ${fill} ${from}%, ${fill} ${to}%, ${track} ${to}%, ${track} 100%)`;
    return;
  }
  range.style.background = `linear-gradient(to right, ${fill} 0%, ${fill} ${pct}%, ${track} ${pct}%, ${track} 100%)`;
}

function updateAllRangeFills() {
  document.querySelectorAll('input[type="range"]').forEach(updateRangeFill);
}

function toggleTheme() {
  const isLight = document.documentElement.classList.toggle('light');
  try { localStorage.setItem('kompres-theme', isLight ? 'light' : 'dark'); } catch {}
  setThemeColor();
  updateAllRangeFills();
}

window.toggleTheme = toggleTheme;
window.updateAllRangeFills = updateAllRangeFills;

// O cabeçalho é trocado a cada navegação: religa o botão e reaplica cores na página nova.
kompres.register('theme', (signal, document) => {
  document.getElementById('theme-switch')?.addEventListener('click', toggleTheme, { signal });
  // Qualquer controle deslizante de qualquer ferramenta: o preenchimento acompanha o círculo,
  // sem depender de cada ferramenta lembrar de atualizar.
  document.addEventListener('input', (event) => {
    if (event.target instanceof HTMLInputElement && event.target.type === 'range') updateRangeFill(event.target);
  }, { signal });
  setThemeColor();
  updateAllRangeFills();
});
