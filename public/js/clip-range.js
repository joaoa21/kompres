/* Trecho de um vídeo (ClipFields.astro), usado pelo Criar GIF, Vídeo para GIF e Comprimir vídeo:
 *  - numberField({ signal, input, parse, apply }): campo digitado, que vale ao sair dele ou com Enter;
 *  - clipRange({ signal, prefix, min, max, clock, onChange }): mantém início e fim válidos. Devolve
 *    { open(duração, fim), sync(), start, end, length, whole, inputs }. onChange(lado) recebe
 *    'start' ou 'end' quando a pessoa mexe;
 *  - clipPlayer({ signal, video, button, range, handled }): "Ver trecho", que toca do início ao fim
 *    escolhidos. handled(), opcional, devolve true se já cuidou do clique. */
(() => {
  const plain = (value) => value.toLocaleString('pt-BR', { maximumFractionDigits: 2, useGrouping: false });
  const seconds = (text) => parseFloat(text.replace(',', '.'));
  const asClock = (value) => {
    const tenths = Math.round(value * 10), rest = (tenths % 600) / 10;
    return `${Math.floor(tenths / 600)}:${rest < 10 ? '0' : ''}${plain(rest)}`;
  };
  // "1:30", "1:02:05" ou só segundos.
  const fromClock = (text) => text.split(':').reduce((total, part) => total * 60 + seconds(part || '0'), 0);

  // `apply` recebe o número, ou null se o texto não serve, e deve reescrever o campo com o valor que ficou.
  kompres.numberField = ({ signal, input, parse, apply }) => {
    input.addEventListener('focus', () => input.select(), { signal });
    input.addEventListener('change', () => {
      const value = parse(input.value.trim());
      apply(Number.isFinite(value) && value >= 0 ? value : null);
    }, { signal });
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur(); }, { signal });
  };

  kompres.clipRange = ({ signal, prefix, min: shortest, max: longest = Infinity, clock = false, onChange }) => {
    const $ = (suffix) => document.getElementById(prefix + suffix);
    const startRange = $('Start'), endRange = $('End'), startNum = $('StartNum'), endNum = $('EndNum');
    const format = clock ? asClock : plain;

    // Fim depois do início e trecho dentro do limite: o lado que a pessoa mexe empurra o outro.
    function sync(moved) {
      const max = Number(endRange.max), min = Math.min(shortest, max);
      let start = Number(startRange.value), end = Number(endRange.value);
      if (moved === 'end') {
        start = Math.max(0, Math.min(start, end - min), end - longest);
        if (end - start < min) end = start + min;
      } else {
        end = Math.min(max, Math.max(end, start + min), start + longest);
        if (end - start < min) start = Math.max(0, end - min);
      }
      startRange.value = start.toFixed(2); endRange.value = end.toFixed(2);
      window.updateAllRangeFills?.();
      startNum.value = format(range.start);
      endNum.value = format(range.end);
    }
    const change = (moved) => { sync(moved); onChange(moved); };

    const range = {
      inputs: [startRange, endRange, startNum, endNum],
      get start() { return Number(startRange.value); },
      get end() { return Number(endRange.value); },
      get length() { return range.end - range.start; },
      get whole() { return range.start === 0 && range.end >= Number(endRange.max); },
      sync,
      open(duration, end = duration) {
        const max = Math.max(0.1, Math.floor(duration * 100) / 100);
        startRange.max = endRange.max = max;
        startRange.value = 0;
        endRange.value = Math.min(max, end).toFixed(2);
        sync();
      },
    };

    [[startRange, startNum, 'start'], [endRange, endNum, 'end']].forEach(([input, field, side]) => {
      input.addEventListener('input', () => change(side), { signal });
      kompres.numberField({
        signal, input: field, parse: clock ? fromClock : seconds,
        apply(value) { if (value == null) sync(); else { input.value = value; change(side); } },
      });
    });
    return range;
  };

  kompres.clipPlayer = ({ signal, video, button, range, handled }) => {
    let playing = false;
    button.addEventListener('click', () => {
      if (handled?.()) return;
      if (playing) { video.pause(); return; }
      video.currentTime = range.start;
      playing = true;
      video.play().catch(() => { playing = false; });
    }, { signal });
    video.addEventListener('timeupdate', () => { if (playing && video.currentTime >= range.end) video.pause(); }, { signal });
    video.addEventListener('play', () => { if (playing) button.textContent = 'Parar'; }, { signal });
    video.addEventListener('pause', () => { playing = false; button.textContent = 'Ver trecho'; }, { signal });
  };
})();
