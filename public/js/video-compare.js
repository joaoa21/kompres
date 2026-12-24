/* Antes e depois de um vídeo no mesmo quadro, com a linha de comparação do Melhorar imagem
 * (.up-compare, upscale.css). kompres.videoCompare({ signal, box }) devolve { open, close, toggle, shown }.
 * open({ url, original, start, width, height, label }): `start` é o segundo do original em que o
 * resultado começa. O som é o do resultado; o original toca mudo, acompanhando. */
kompres.videoCompare = ({ signal, box }) => {
  const find = (selector) => box.querySelector(selector);
  const viewer = find('.up-viewer'), area = find('.up-compare'), handle = find('.up-handle');
  const before = find('.up-before'), after = find('.up-after'), label = find('.up-label-after');
  const playBtn = find('[data-compare-play]');
  const PLAY_LABEL = playBtn.textContent, MAX_DRIFT = 0.07; // segundos de diferença tolerados
  let start = 0, pos = 50, dragging = false, ticking = 0;

  function setPos(value) {
    pos = Math.min(100, Math.max(0, value));
    area.style.setProperty('--pos', `${pos}%`);
    const left = Math.round(pos);
    handle.setAttribute('aria-valuenow', left);
    handle.setAttribute('aria-valuetext', `${left}% antes, ${100 - left}% depois`);
  }

  const align = () => { before.currentTime = start + after.currentTime; };
  function tick() {
    if (Math.abs(before.currentTime - start - after.currentTime) > MAX_DRIFT) align();
    ticking = requestAnimationFrame(tick);
  }
  function toggle() {
    if (!after.paused) { after.pause(); return; }
    if (after.ended) after.currentTime = 0;
    align();
    before.play().catch(() => {});
    after.play().catch(() => {});
  }

  playBtn.addEventListener('click', toggle, { signal });
  after.addEventListener('play', () => { playBtn.textContent = 'Pausar'; cancelAnimationFrame(ticking); tick(); }, { signal });
  after.addEventListener('pause', () => { playBtn.textContent = PLAY_LABEL; cancelAnimationFrame(ticking); before.pause(); align(); }, { signal });
  before.addEventListener('loadedmetadata', align, { signal });

  const fromPointer = (event) => {
    const { left, width } = area.getBoundingClientRect();
    setPos(((event.clientX - left) / width) * 100);
  };
  area.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    dragging = true; fromPointer(event);
    area.setPointerCapture(event.pointerId);
  }, { signal });
  area.addEventListener('pointermove', (event) => { if (dragging) fromPointer(event); }, { signal });
  area.addEventListener('lostpointercapture', () => { dragging = false; }, { signal });
  handle.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 10 : 2;
    const next = { ArrowLeft: pos - step, ArrowDown: pos - step, ArrowRight: pos + step, ArrowUp: pos + step, Home: 0, End: 100 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setPos(next);
  }, { signal });

  function close() {
    cancelAnimationFrame(ticking);
    box.hidden = true;
    [before, after].forEach((video) => { video.pause(); video.removeAttribute('src'); video.load(); });
  }
  return {
    get shown() { return !box.hidden; },
    toggle, close,
    open(result) {
      ({ start } = result);
      label.textContent = result.label;
      viewer.style.setProperty('--ratio', result.width / result.height);
      before.src = `${result.original}#t=${start + 0.01}`;
      after.src = `${result.url}#t=0.01`;
      setPos(50);
      box.hidden = false;
    },
  };
};
