/* GIF para MP4 (/converter/gif-para-mp4/), Comprimir GIF (/comprimir-gif/) e Figurinha animada
 * para WhatsApp (/figurinha-animada-whatsapp/). O modo vem de data-mode no .gif-convert
 * (GifConvertTool.astro). Tudo no navegador:
 *  - o GIF é aberto quadro a quadro com ImageDecoder ou, sem ele (Safari), com gifuct-js;
 *  - MP4: WebCodecs (H.264) e mp4-muxer;
 *  - GIF: gifenc no mesmo worker do Criar GIF (gif-worker.js);
 *  - figurinha: cada quadro vira WebP pelo canvas (ou @jsquash/webp, onde o canvas não gera WebP)
 *    e os quadros são juntados num WebP animado aqui mesmo. De um vídeo (video-file.js), usa um trecho
 *    de até 10 s; com som, sai um MP4, porque WebP não guarda áudio: é o WhatsApp que faz a figurinha. */
kompres.register('gif-tools', (signal, document) => {
  const { formatNumber } = kompres;
  const $ = (id) => document.getElementById(id);
  const root = document.querySelector('.gif-convert');
  const mode = root.dataset.mode;
  const fileInput = $('gtFile'), dropZone = $('gtDrop'), stage = $('gtStage');
  const runBtn = $('gtRun'), clearBtn = $('gtClear'), statusLine = $('gtStatus');
  const setStatus = kompres.statusOf(statusLine);
  const before = $('gtBefore'), beforeInfo = $('gtBeforeInfo');
  const afterBox = $('gtAfterBox'), afterImg = $('gtAfter'), afterVideo = $('gtAfterVideo'), afterInfo = $('gtAfterInfo');
  // Depois de baixar: enviar direto ou baixar de novo (ShareDone.astro + share-done.js).
  const done = kompres.shareDone({ signal, box: $('gtDone'), onError: () => setStatus('Não deu para abrir o compartilhamento. O arquivo já está na pasta de downloads.', true) });

  const GIFUCT = 'https://cdn.jsdelivr.net/npm/gifuct-js@2.1.2/+esm';
  const MP4_MUXER = 'https://cdn.jsdelivr.net/npm/mp4-muxer@5.2.1/+esm';
  const JSQUASH_WEBP = 'https://cdn.jsdelivr.net/npm/@jsquash/webp@1.5.0/encode.js/+esm';
  const WORKER_URL = '/js/gif-worker.js?v=2';
  const MAX_FRAMES = 400;
  const STICKER = 512, STICKER_MAX = 500 * 1024, STICKER_STATIC_MAX = 100 * 1024, STICKER_SECONDS = 10;

  let source = null;   // { file, url, width, height, frames: [{ bitmap, delay }], animated }
  let result = null;   // { blob, name }
  let busy = false, job = 0;
  let afterUrl = '';
  const RUN_LABEL = runBtn.textContent;

  // Só na figurinha: vídeo, com trecho e som.
  const beforeVideo = $('gtBeforeVideo'), clipBox = $('gtClip'), clipHint = $('gtClipHint'), clipPlay = $('gtClipPlay');
  const soundGroup = root.querySelector('input[name="gtSound"]')?.closest('.control-group'), soundSteps = $('gtSoundSteps');
  const FIRST_CLIP_SECONDS = 5, VIDEO_SIDE = 720;
  let conversion = null;

  const checked = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value;
  const size = (bytes) => (bytes < 1024 * 1024 ? `${formatNumber(bytes / 1024, 0)}\u00a0KB` : `${formatNumber(bytes / 1048576, 2)}\u00a0MB`);
  const tick = () => new Promise((resolve) => setTimeout(resolve));
  const baseName = (name) => name.replace(/\.[^.]+$/, '').replace(/[^\w\-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'kompres';

  /* ---------- abrir o GIF ---------- */

  const isGif = (file) => file.type === 'image/gif' || /\.gif$/i.test(file.name);
  const isImage = (file) => /^image\/(png|jpeg|webp)$/.test(file.type);

  fileInput.addEventListener('change', () => { const files = [...fileInput.files]; fileInput.value = ''; load(files); }, { signal });
  kompres.fileDrop({ signal, document, zone: dropZone, onFiles: (files) => load(files) });

  async function load(files) {
    const file = files.find((item) => isGif(item) || (mode === 'sticker' && (isImage(item) || kompres.videoFile.isVideo(item))));
    if (!file) {
      setStatus(mode === 'sticker' ? 'Escolha um vídeo, um GIF ou uma foto (PNG, JPG ou WebP).' : 'Escolha um arquivo GIF.', true);
      return;
    }
    const mine = ++job;
    clearSource();
    update();
    setStatus('Abrindo o arquivo…');
    try {
      if (mode === 'sticker' && kompres.videoFile.isVideo(file)) { await loadVideo(file, mine); update(); return; }
      const opened = isGif(file) ? await decodeGif(file, () => mine !== job || signal.aborted) : await decodeImage(file);
      if (mine !== job || signal.aborted) { opened.frames.forEach((f) => f.bitmap.close()); return; }
      source = { file, url: URL.createObjectURL(file), ...opened };
      before.src = source.url;
      const seconds = source.frames.reduce((sum, f) => sum + f.delay, 0) / 1000;
      kompres.files.metaLine(beforeInfo, [size(file.size), `${source.width} × ${source.height} px`,
        source.animated && `${source.frames.length} quadros`, source.animated && `${formatNumber(seconds, 1)} s`]);
      if (mode === 'mp4') suggestRepeats(seconds);
      stage.hidden = false;
      setStatus(opened.note || '');
    } catch (err) {
      if (mine !== job) return;
      if (!err.friendly) console.error(err);
      setStatus(err.friendly || `Não deu para abrir este arquivo. Ele pode estar corrompido ou ${mode === 'sticker' ? 'num formato que o navegador não lê' : 'não ser um GIF de verdade'}.`, true);
    }
    update();
  }

  async function loadVideo(file, mine) {
    if (typeof VideoDecoder !== 'function') throw kompres.videoFile.friendly('Este navegador não consegue ler os quadros do vídeo. Use uma versão recente do Chrome, do Edge ou do Safari.');
    const video = await kompres.videoFile.open(file);
    if (mine !== job || signal.aborted) { video.input.dispose(); return; }
    source = { file, url: URL.createObjectURL(file), width: video.width, height: video.height, frames: [], animated: true, video };
    before.hidden = true; beforeVideo.hidden = clipBox.hidden = false;
    beforeVideo.src = `${source.url}#t=0.01`; // no celular, sem isto o vídeo parado aparece vazio
    kompres.files.metaLine(beforeInfo, [size(file.size), `${source.width} × ${source.height} px`, `${formatNumber(video.seconds, 1)} s`]);
    soundGroup.hidden = !video.sound;
    clip.open(video.seconds, FIRST_CLIP_SECONDS);
    showClip();
    stage.hidden = false;
    setStatus();
  }

  const clip = clipBox && kompres.clipRange({
    signal, prefix: 'gtClip', min: 0.5, max: STICKER_SECONDS, clock: true,
    onChange(moved) {
      beforeVideo.pause();
      beforeVideo.currentTime = moved === 'end' ? Math.max(0, clip.end - 0.05) : clip.start;
      showClip(); dropResult();
    },
  });
  if (clip) kompres.clipPlayer({ signal, video: beforeVideo, button: clipPlay, range: clip });
  function showClip() {
    clipHint.textContent = `Trecho de ${formatNumber(clip.length, 1)}\u00a0s. A figurinha pode ter até ${STICKER_SECONDS}\u00a0s; quanto mais curta, mais nítida ela fica.`;
  }

  async function decodeImage(file) {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { width: bitmap.width, height: bitmap.height, frames: [{ bitmap, delay: 100 }], animated: false };
  }

  // Tempo de um quadro em ms; GIF sem tempo (ou abaixo de 20 ms) toca a 100 ms nos navegadores.
  const gifDelay = (ms) => (ms >= 20 ? Math.round(ms / 10) * 10 : 100);

  async function decodeGif(file, stale) {
    const data = await file.arrayBuffer();
    let supported = typeof ImageDecoder === 'function';
    if (supported) { try { supported = await ImageDecoder.isTypeSupported('image/gif'); } catch { supported = false; } }
    return supported ? decodeWithImageDecoder(data, stale) : decodeWithGifuct(data, stale);
  }

  async function decodeWithImageDecoder(data, stale) {
    const decoder = new ImageDecoder({ data, type: 'image/gif' });
    const frames = [];
    try {
      await decoder.tracks.ready;
      await decoder.completed;
      const total = decoder.tracks.selectedTrack.frameCount, count = Math.min(total, MAX_FRAMES);
      let width = 0, height = 0;
      for (let i = 0; i < count; i++) {
        if (stale()) break;
        if (count > 20 && i % 10 === 0) setStatus(`Abrindo quadro ${i + 1} de ${count}…`);
        const { image } = await decoder.decode({ frameIndex: i });
        try {
          width = image.displayWidth; height = image.displayHeight;
          frames.push({ bitmap: await createImageBitmap(image), delay: gifDelay((image.duration || 0) / 1000) });
        } finally { image.close(); }
      }
      const note = total > count ? `O GIF tem ${total} quadros: só os ${count} primeiros foram usados.` : '';
      return { width, height, frames, animated: frames.length > 1, note };
    } finally { decoder.close(); }
  }

  // Sem ImageDecoder: gifuct-js entrega os pedaços de cada quadro, montados aqui respeitando o descarte.
  async function decodeWithGifuct(data, stale) {
    const { parseGIF, decompressFrames } = await import(GIFUCT);
    const gif = parseGIF(data);
    const parts = decompressFrames(gif, true).slice(0, MAX_FRAMES);
    const width = gif.lsd.width, height = gif.lsd.height;
    const full = new OffscreenCanvasOr(width, height), fctx = full.getContext('2d');
    const patch = new OffscreenCanvasOr(1, 1), pctx = patch.getContext('2d');
    const frames = [];
    let saved = null;
    for (let i = 0; i < parts.length; i++) {
      if (stale()) break;
      const part = parts[i], { left, top, width: w, height: h } = part.dims;
      if (part.disposalType === 3) saved = fctx.getImageData(0, 0, width, height);
      patch.width = w; patch.height = h;
      pctx.putImageData(new ImageData(new Uint8ClampedArray(part.patch), w, h), 0, 0);
      fctx.drawImage(patch, left, top);
      frames.push({ bitmap: await createImageBitmap(full), delay: gifDelay(part.delay) });
      if (part.disposalType === 2) fctx.clearRect(left, top, w, h);
      else if (part.disposalType === 3 && saved) { fctx.putImageData(saved, 0, 0); saved = null; }
    }
    return { width, height, frames, animated: frames.length > 1, note: '' };
  }
  function OffscreenCanvasOr(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    return canvas;
  }

  /* ---------- MP4 ---------- */

  // O vídeo não repete sozinho: escolhe repetições para chegar a pelo menos 3 s (mínimo do Instagram).
  function suggestRepeats(seconds) {
    const options = [...document.querySelectorAll('input[name="gtRepeat"]')];
    const pick = options.find((input) => Number(input.value) * seconds >= 3) || options[options.length - 1];
    pick.checked = true;
  }

  const even = (value) => Math.max(2, Math.round(value / 2) * 2);

  async function toMp4(mine) {
    if (typeof VideoEncoder !== 'function') {
      throw Object.assign(new Error('sem VideoEncoder'), { friendly: 'Este navegador não consegue gerar vídeo MP4. Use uma versão recente do Chrome, do Edge ou do Safari.' });
    }
    const wanted = Number(checked('gtWidth')) || source.width;
    const scale = Math.min(1, wanted / source.width, 1920 / source.width, 1920 / source.height);
    const width = even(source.width * scale), height = even(source.height * scale);
    const repeats = Number(checked('gtRepeat')) || 1;
    const codecs = ['avc1.42001f', 'avc1.4d0028', 'avc1.640028', 'avc1.640033'];
    let config = null;
    for (const codec of codecs) {
      const candidate = { codec, width, height, bitrate: Math.min(8e6, Math.max(6e5, width * height * 4)), framerate: 30, avc: { format: 'avc' } };
      try { if ((await VideoEncoder.isConfigSupported(candidate)).supported) { config = candidate; break; } } catch {}
    }
    if (!config) throw Object.assign(new Error('codec'), { friendly: 'Este navegador não gera vídeo H.264 neste tamanho. Tente uma largura menor ou outro navegador.' });

    const { Muxer, ArrayBufferTarget } = await import(MP4_MUXER);
    const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width, height }, fastStart: 'in-memory' });
    let failure = null;
    const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (err) => { failure = err; } });
    encoder.configure(config);
    const canvas = OffscreenCanvasOr(width, height), ctx = canvas.getContext('2d');
    const total = source.frames.length * repeats;
    let time = 0, lastKey = -Infinity;
    for (let r = 0; r < repeats; r++) {
      for (let i = 0; i < source.frames.length; i++) {
        if (mine !== job || signal.aborted) { encoder.close(); return null; }
        if (failure) throw failure;
        const n = r * source.frames.length + i;
        if (n % 10 === 0) { setStatus(`Convertendo: quadro ${n + 1} de ${total}…`); await tick(); }
        const frame = source.frames[i];
        // Vídeo não tem transparência: o fundo vira branco.
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, width, height);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(frame.bitmap, 0, 0, width, height);
        const duration = frame.delay * 1000;
        const video = new VideoFrame(canvas, { timestamp: time, duration });
        const keyFrame = time - lastKey >= 2e6;
        if (keyFrame) lastKey = time;
        encoder.encode(video, { keyFrame });
        video.close();
        time += duration;
        // Não deixa a fila do codificador crescer sem limite.
        while (encoder.encodeQueueSize > 8) await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
    await encoder.flush();
    encoder.close();
    if (failure) throw failure;
    muxer.finalize();
    const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
    return { blob, name: `${baseName(source.file.name)}.mp4`, info: `${width} × ${height} px · ${formatNumber(time / 1e6, 1)} s` };
  }

  /* ---------- comprimir GIF ---------- */

  function gifEncoder() {
    const worker = new Worker(WORKER_URL, { type: 'module' });
    let pending = null;
    worker.onmessage = ({ data }) => { const p = pending; pending = null; if (p) (data.type === 'error' ? p.reject(new Error(data.message)) : p.resolve(data)); };
    worker.onerror = (event) => { event.preventDefault(); const p = pending; pending = null; p?.reject(new Error('worker')); };
    return {
      send: (message, transfer = []) => new Promise((resolve, reject) => { pending = { resolve, reject }; worker.postMessage(message, transfer); }),
      close: () => worker.terminate(),
    };
  }

  async function compressGif(mine) {
    const wanted = Number(checked('gtWidth')) || source.width;
    const scale = Math.min(1, wanted / source.width);
    const width = Math.max(1, Math.round(source.width * scale)), height = Math.max(1, Math.round(source.height * scale));
    const colors = Number(checked('gtColors'));
    // Metade dos quadros: cada quadro mantido fica também com o tempo do que saiu.
    let list = source.frames.map((frame) => ({ bitmap: frame.bitmap, delay: frame.delay }));
    if (checked('gtFrames') === 'half' && list.length > 2) {
      const kept = [];
      list.forEach((frame, i) => { if (i % 2 === 0) kept.push({ ...frame }); else kept[kept.length - 1].delay += frame.delay; });
      list = kept;
    }
    const canvas = OffscreenCanvasOr(width, height), ctx = canvas.getContext('2d', { willReadFrequently: true });
    const draw = (frame) => { ctx.clearRect(0, 0, width, height); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(frame.bitmap, 0, 0, width, height); return ctx.getImageData(0, 0, width, height).data; };
    // Transparência: o GIF original tinha pixels vazados?
    const first = draw(list[0]);
    let transparent = false;
    for (let a = 3; a < first.length; a += 16) if (first[a] < 128) { transparent = true; break; }
    // Paleta única, amostrando todos os quadros.
    setStatus('Preparando as cores…'); await tick();
    const total = width * height, step = Math.max(1, Math.ceil(total * list.length / 400000));
    const samples = new Uint8Array(Math.ceil(total / step) * list.length * 4);
    let o = 0;
    list.forEach((frame, i) => {
      const data = draw(frame);
      for (let p = i % step; p < total; p += step) {
        const k = p * 4;
        if (transparent && data[k + 3] < 128) continue;
        samples[o] = data[k]; samples[o + 1] = data[k + 1]; samples[o + 2] = data[k + 2]; samples[o + 3] = 255; o += 4;
      }
    });
    if (!o) { samples[3] = 255; o = 4; }
    const encoder = gifEncoder();
    try {
      await encoder.send({ type: 'start', samples: samples.slice(0, o), colors, repeat: 0, transparent });
      for (let i = 0; i < list.length; i++) {
        if (mine !== job || signal.aborted) return null;
        if (i % 5 === 0) setStatus(`Comprimindo: quadro ${i + 1} de ${list.length}…`);
        const pixels = draw(list[i]);
        await encoder.send({ type: 'frame', pixels, width, height, delay: list[i].delay }, [pixels.buffer]);
      }
      const { bytes } = await encoder.send({ type: 'finish' });
      const blob = new Blob([bytes], { type: 'image/gif' });
      return { blob, name: `${baseName(source.file.name)}-comprimido.gif`, info: `${width} × ${height} px · ${list.length} quadros · ${colors} cores` };
    } finally { encoder.close(); }
  }

  /* ---------- figurinha (WebP animado 512 × 512) ---------- */

  let webpFallback = null;
  async function encodeWebp(canvas, quality) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
    if (blob && blob.type === 'image/webp') return new Uint8Array(await blob.arrayBuffer());
    // Safari e outros que não geram WebP pelo canvas: codificador em WebAssembly, baixado só agora.
    webpFallback ||= (await import(JSQUASH_WEBP)).default;
    const ctx = canvas.getContext('2d');
    const buffer = await webpFallback(ctx.getImageData(0, 0, canvas.width, canvas.height), { quality: Math.round(quality * 100), alpha_quality: 90 });
    return new Uint8Array(buffer);
  }

  // Blocos de um WebP parado (RIFF): o que interessa é ALPH, VP8 e VP8L.
  function webpChunks(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), chunks = [];
    for (let pos = 12; pos + 8 <= bytes.length;) {
      const type = String.fromCharCode(...bytes.subarray(pos, pos + 4)), length = view.getUint32(pos + 4, true);
      if (type === 'ALPH' || type === 'VP8 ' || type === 'VP8L') chunks.push(bytes.subarray(pos, pos + 8 + length + (length & 1)));
      pos += 8 + length + (length & 1);
    }
    return chunks;
  }
  const u24 = (value) => [value & 255, (value >> 8) & 255, (value >> 16) & 255];
  const u32 = (value) => [value & 255, (value >> 8) & 255, (value >> 16) & 255, (value >>> 24) & 255];
  const chunk = (type, payload) => {
    const pad = payload.length & 1;
    const out = new Uint8Array(8 + payload.length + pad);
    out.set([...type].map((c) => c.charCodeAt(0)), 0);
    out.set(u32(payload.length), 4);
    out.set(payload, 8);
    return out;
  };
  const concat = (parts) => {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    parts.forEach((part) => { out.set(part, at); at += part.length; });
    return out;
  };

  // Junta quadros WebP num WebP animado (VP8X + ANIM + um ANMF por quadro).
  // `partial`: cada quadro traz só o que mudou e entra por cima do anterior.
  function muxAnimatedWebp(frames, width, height, partial) {
    const vp8x = new Uint8Array([0x12, 0, 0, 0, ...u24(width - 1), ...u24(height - 1)]); // animação + alfa
    const anim = new Uint8Array([0, 0, 0, 0, 0, 0]); // fundo transparente, repetir sempre
    const anmf = frames.map(({ chunks, delay }) => {
      const head = new Uint8Array([...u24(0), ...u24(0), ...u24(width - 1), ...u24(height - 1), ...u24(Math.min(0xffffff, delay)), partial ? 0 : 0x02]); // 0x02: sem mistura, cada quadro substitui o anterior
      return chunk('ANMF', concat([head, ...chunks]));
    });
    const body = concat([new TextEncoder().encode('WEBP'), chunk('VP8X', vp8x), chunk('ANIM', anim), ...anmf]);
    return concat([new TextEncoder().encode('RIFF'), new Uint8Array(u32(body.length)), body]);
  }

  /** Quadros do trecho escolhido, já na medida da figurinha. Trecho longo leva menos quadros por segundo. */
  async function readClip(mine, fill) {
    const { CanvasSink } = await kompres.videoFile.library();
    const fps = clip.length <= 4 ? 15 : clip.length <= 7 ? 12 : 10, count = Math.max(1, Math.round(clip.length * fps));
    const scale = (fill ? Math.max : Math.min)(STICKER / source.width, STICKER / source.height);
    const sink = new CanvasSink(source.video.video, { width: Math.round(source.width * scale), height: Math.round(source.height * scale), fit: 'fill', poolSize: 1 });
    const at = (i) => Math.round((i * 1000) / fps), first = await source.video.video.getFirstTimestamp();
    const frames = [];
    let i = 0;
    for await (const shot of sink.canvasesAtTimestamps(Array.from({ length: count }, (_, n) => first + clip.start + n / fps))) {
      if (mine !== job || signal.aborted) break;
      if (i % 10 === 0) setStatus(`Lendo o vídeo: quadro ${i + 1} de ${count}…`);
      const delay = at(i + 1) - at(i);
      if (shot) frames.push({ bitmap: await createImageBitmap(shot.canvas), delay });
      else if (frames.length) frames.at(-1).delay += delay;
      i++;
    }
    return frames;
  }

  /** Codifica só os blocos que mudaram desde a última vez que foram mostrados. É o que faz um vídeo
   *  caber em 500 KB: num WebP animado, cada quadro inteiro custaria uma foto. Cor e transparência vão
   *  em imagens separadas: apagar os blocos parados direto no quadro deixaria uma linha escura em volta
   *  dos outros, então por baixo deles fica uma versão borrada da própria cena. Devolve null se nada mudou. */
  function changeEncoder() {
    const BLOCK = 16, layer = (side) => OffscreenCanvasOr(side, side).getContext('2d', { willReadFrequently: true });
    const color = layer(STICKER), mask = layer(STICKER), soft = layer(STICKER / BLOCK);
    let shown = null;

    return async (canvas, quality) => {
      const data = canvas.getContext('2d').getImageData(0, 0, STICKER, STICKER).data, tolerance = 10 - quality * 8;
      const changed = [];
      for (let by = 0; by < STICKER; by += BLOCK) {
        for (let bx = 0; bx < STICKER; bx += BLOCK) {
          let diff = 0;
          for (let y = by; shown && y < by + BLOCK; y += 2) {
            for (let x = bx; x < bx + BLOCK; x += 2) {
              const p = (y * STICKER + x) * 4;
              diff += (data[p] - shown[p]) ** 2 + (data[p + 1] - shown[p + 1]) ** 2 + (data[p + 2] - shown[p + 2]) ** 2;
            }
          }
          if (!shown || Math.sqrt(diff / (BLOCK * BLOCK * 0.75)) > tolerance) changed.push([bx, by]);
        }
      }
      if (!changed.length) return null;
      if (!shown) shown = data.slice();
      soft.clearRect(0, 0, STICKER / BLOCK, STICKER / BLOCK);
      soft.drawImage(canvas, 0, 0, STICKER / BLOCK, STICKER / BLOCK);
      color.fillStyle = '#fff'; color.fillRect(0, 0, STICKER, STICKER);
      color.drawImage(soft.canvas, 0, 0, STICKER, STICKER);
      mask.clearRect(0, 0, STICKER, STICKER);
      for (const [x, y] of changed) {
        color.drawImage(canvas, x, y, BLOCK, BLOCK, x, y, BLOCK, BLOCK);
        mask.drawImage(canvas, x, y, BLOCK, BLOCK, x, y, BLOCK, BLOCK);
        for (let row = y; row < y + BLOCK; row++) {
          const from = (row * STICKER + x) * 4;
          shown.set(data.subarray(from, from + BLOCK * 4), from);
        }
      }
      mask.globalCompositeOperation = 'source-in';
      mask.fillStyle = '#000'; mask.fillRect(0, 0, STICKER, STICKER);
      mask.globalCompositeOperation = 'source-over';
      const alpha = webpChunks(await encodeWebp(mask.canvas, 0.5)).filter((part) => part[0] === 65); // só o ALPH
      const picture = webpChunks(await encodeWebp(color.canvas, quality)).filter((part) => part[0] !== 65);
      return concat([...alpha, ...picture]);
    };
  }

  /** Um quadro a cada `step`; o que fica dura também o tempo dos que saíram. */
  function thin(list, step) {
    const kept = [];
    list.forEach((frame, i) => { if (i % step === 0) kept.push({ ...frame }); else kept[kept.length - 1].delay += frame.delay; });
    return kept;
  }

  async function toSticker(mine) {
    if (!source.video) return encodeSticker(mine, source.frames);
    if (withSound()) return toSoundVideo(mine);
    const frames = await readClip(mine, checked('gtFit') === 'fill');
    try { return mine === job && !signal.aborted ? await encodeSticker(mine, frames) : null; }
    finally { frames.forEach((frame) => frame.bitmap.close()); }
  }

  async function encodeSticker(mine, frames) {
    const canvas = OffscreenCanvasOr(STICKER, STICKER), ctx = canvas.getContext('2d', { willReadFrequently: true });
    const fill = checked('gtFit') === 'fill', fromVideo = !!source.video;
    const draw = ({ width, height }, bitmap) => {
      ctx.clearRect(0, 0, STICKER, STICKER);
      const scale = (fill ? Math.max : Math.min)(STICKER / width, STICKER / height);
      const w = width * scale, h = height * scale;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, (STICKER - w) / 2, (STICKER - h) / 2, w, h);
    };
    const notes = [];
    // Até 10 s: o que passa fica de fora.
    const all = [];
    let total = 0;
    for (const frame of frames) {
      if (total + frame.delay > STICKER_SECONDS * 1000 && all.length) { notes.push(`A figurinha pode ter até ${STICKER_SECONDS} s: o final do GIF ficou de fora.`); break; }
      all.push(frame); total += frame.delay;
    }
    const animated = all.length > 1;
    const limit = animated ? STICKER_MAX : STICKER_STATIC_MAX;
    // Tenta qualidades cada vez menores; se nem assim couber, usa menos quadros.
    for (const step of fromVideo ? [1, 2, 3] : [1, 2]) {
      if (step > 1 && all.length < step * 2) break;
      const list = thin(all, step);
      for (const quality of fromVideo ? [0.75, 0.6, 0.45, 0.32, 0.22] : [0.8, 0.65, 0.5, 0.38, 0.28, 0.2]) {
        const encoded = [];
        const encodeChanges = fromVideo && changeEncoder();
        let sum = 0;
        for (let i = 0; i < list.length && sum <= limit; i++) {
          if (mine !== job || signal.aborted) return null;
          if (i % 4 === 0) { setStatus(`Criando a figurinha: quadro ${i + 1} de ${list.length}…`); await tick(); }
          draw(list[i].bitmap, list[i].bitmap);
          const bytes = fromVideo ? await encodeChanges(canvas, quality) : await encodeWebp(canvas, quality);
          if (!bytes) { encoded.at(-1).delay += list[i].delay; continue; }
          encoded.push({ chunks: fromVideo ? [bytes] : webpChunks(bytes), bytes, delay: list[i].delay });
          sum += bytes.length;
        }
        if (sum > limit) continue;
        const bytes = animated || fromVideo ? muxAnimatedWebp(encoded, STICKER, STICKER, fromVideo) : encoded[0].bytes;
        if (bytes.length <= limit) {
          if (step > 1) notes.push(`Para caber no limite do WhatsApp, a figurinha ficou com ${step === 2 ? 'metade' : 'um terço'} dos quadros.`);
          const blob = new Blob([bytes], { type: 'image/webp' });
          return { blob, name: `${baseName(source.file.name)}-figurinha.webp`, info: `512 × 512 px · ${animated ? `${list.length} quadros` : 'parada'}`, notes };
        }
      }
    }
    throw Object.assign(new Error('grande'), { friendly: fromVideo
      ? 'Mesmo na qualidade mais baixa a figurinha passou de 500 KB. Escolha um trecho mais curto ou com menos movimento.'
      : `Mesmo na qualidade mais baixa a figurinha passou de ${animated ? '500' : '100'} KB. Tente um GIF mais curto ou com menos movimento; o <a href="/comprimir-gif/">Comprimir GIF</a> pode ajudar.` });
  }

  /** Trecho em MP4 com som, para o editor de figurinhas do WhatsApp. Inteira mantém a proporção do vídeo. */
  async function toSoundVideo(mine) {
    const { friendly, flattenHdr, library } = kompres.videoFile;
    const { Conversion, Output, Mp4OutputFormat, BufferTarget, Quality } = await library();
    if (mine !== job || signal.aborted) return null;
    const fill = checked('gtFit') === 'fill', side = fill ? Math.min(source.width, source.height) : Math.max(source.width, source.height);
    const scale = Math.min(1, VIDEO_SIDE / side);
    const width = even((fill ? side : source.width) * scale), height = even((fill ? side : source.height) * scale);
    const target = new BufferTarget();
    const current = await Conversion.init({
      input: source.video.input, tracks: 'primary', showWarnings: false, trim: { start: clip.start, end: clip.end }, tags: {},
      output: new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target }),
      video: {
        codec: 'avc', forceTranscode: true, width, height, fit: 'cover', allowTransformationMetadata: false,
        quality: new Quality({ bitrate: Math.max(8e5, width * height * 5) }),
        ...(source.video.hdr && { process: flattenHdr({ width, height }), processedWidth: width, processedHeight: height }),
      },
      audio: { codec: 'aac' },
    });
    if (mine !== job || signal.aborted) return null;
    if (current.discardedTracks.some(({ track }) => track.type === 'audio')) throw friendly('Este navegador não conseguiu converter o som deste vídeo. Tente no Chrome, no Edge ou no Safari, ou crie a figurinha sem som.');
    if (!current.isValid) throw friendly('Este navegador não consegue converter este vídeo. Tente em outro navegador.');
    conversion = current;
    current.onProgress = (value) => { if (mine === job) setStatus(`Preparando o vídeo com som: ${Math.min(99, Math.floor(value * 100))}%`); };
    try { await current.execute(); } finally { conversion = null; }
    if (mine !== job || signal.aborted) return null;
    return { blob: new Blob([target.buffer], { type: 'video/mp4' }), name: `${baseName(source.file.name)}-figurinha-com-som.mp4`, info: `${width} × ${height} px · ${formatNumber(clip.length, 1)} s`, sound: true };
  }

  /* ---------- rodar, mostrar e baixar ---------- */

  async function runTool() {
    if (busy || !source) return;
    const mine = ++job;
    busy = true; done.hide(); update();
    try {
      const made = await (mode === 'mp4' ? toMp4(mine) : mode === 'compress' ? compressGif(mine) : toSticker(mine));
      if (!made || mine !== job) return;
      if (mode === 'compress' && made.blob.size >= source.file.size) {
        setStatus(`O resultado (${size(made.blob.size)}) não ficou menor que o original (${size(source.file.size)}): esse GIF já estava bem comprimido. Tente menos cores, uma largura menor ou metade dos quadros.`, true);
        return;
      }
      result = made;
      showAfter(made);
      kompres.downloadBlob(made.blob, made.name);
      const saved = 1 - made.blob.size / source.file.size;
      const summary = made.sound ? `Vídeo com som pronto: ${size(made.blob.size)}. O download começou.` : mode === 'sticker'
        ? `Figurinha criada: ${size(made.blob.size)}. O download começou.`
        : `${mode === 'mp4' ? 'MP4 criado' : 'GIF comprimido'}: ${size(made.blob.size)}${saved > 0.01 ? `, ${formatNumber(saved * 100, 0)}% menor que o GIF` : ''}. O download começou.`;
      setStatus([summary, ...(made.notes || [])].join(' '));
      if (soundSteps) soundSteps.hidden = !made.sound;
      done.show(made.blob, made.name, made.sound ? SOUND_TEXT : DONE_TEXT);
    } catch (err) {
      if (mine !== job) return;
      console.error(err);
      if (err.friendly) { statusLine.innerHTML = err.friendly; statusLine.hidden = false; statusLine.classList.add('error'); }
      else setStatus(/fetch|import|module|network/i.test(String(err?.message)) ? 'Não foi possível carregar o codificador. Verifique a conexão e tente de novo.' : 'Não deu para converter este arquivo. Tente de novo ou com outro GIF.', true);
    } finally {
      if (mine === job) { busy = false; update(); }
    }
  }

  function showAfter(made) {
    if (afterUrl) URL.revokeObjectURL(afterUrl);
    afterUrl = URL.createObjectURL(made.blob);
    const asVideo = made.blob.type === 'video/mp4';
    if (afterImg) afterImg.hidden = asVideo;
    if (afterVideo) afterVideo.hidden = !asVideo;
    if (mode === 'sticker') afterImg.parentElement.classList.toggle('gt-checker', !asVideo);
    if (!asVideo) afterImg.src = afterUrl;
    else { afterVideo.src = afterUrl; if (afterVideo.autoplay) afterVideo.play().catch(() => {}); }
    kompres.files.metaLine(afterInfo, [size(made.blob.size), ...made.info.split(' · ')]);
    afterBox.hidden = false;
  }

  const DONE_TEXT = mode === 'sticker'
    ? { share: 'A figurinha foi para a pasta de downloads. Toque em Enviar e escolha o WhatsApp para mandar como figurinha.',
        noShare: 'A figurinha foi para a pasta de downloads. No celular Android, compartilhe o arquivo com o WhatsApp para enviar como figurinha.' }
    : { share: 'O arquivo foi para a pasta de downloads. Também dá para mandar direto para uma conversa.',
        noShare: 'O arquivo foi para a pasta de downloads.' };

  const SOUND_TEXT = {
    save: 'Falta um passo no WhatsApp. Toque em Salvar nas Fotos, escolha Salvar Vídeo e siga:',
    noShare: 'O vídeo foi para a pasta de downloads. Falta transformá-lo em figurinha no WhatsApp do celular:',
  };

  function withSound() { return !!source?.video?.sound && checked('gtSound') === 'keep'; }

  /** Mudou um ajuste ou o trecho: o resultado mostrado deixa de valer. */
  function dropResult() {
    if (!result) return;
    afterVideo?.pause();
    afterBox.hidden = true; done.hide(); result = null; setStatus();
  }

  function clearSource() {
    source?.video?.input.dispose();
    source?.frames.forEach((frame) => frame.bitmap.close());
    if (source?.url) URL.revokeObjectURL(source.url);
    if (afterUrl) URL.revokeObjectURL(afterUrl);
    source = null; result = null; afterUrl = '';
    before.removeAttribute('src');
    if (beforeVideo) {
      beforeVideo.removeAttribute('src'); beforeVideo.load();
      before.hidden = false; beforeVideo.hidden = clipBox.hidden = soundGroup.hidden = true;
    }
    afterImg?.removeAttribute('src');
    if (afterVideo) { afterVideo.removeAttribute('src'); afterVideo.load(); }
    afterBox.hidden = true; stage.hidden = true; done.hide();
  }

  function update() {
    runBtn.disabled = busy || !source;
    runBtn.textContent = busy ? { mp4: 'Convertendo…', compress: 'Comprimindo…', sticker: withSound() ? 'Preparando vídeo…' : 'Criando figurinha…' }[mode] : withSound() ? 'Criar e baixar vídeo com som' : RUN_LABEL;
    clearBtn.disabled = busy || !source;
    if (clip) [...clip.inputs, clipPlay, ...root.querySelectorAll('.controls input')].forEach((control) => { control.disabled = busy; });
  }

  runBtn.addEventListener('click', runTool, { signal });
  clearBtn.addEventListener('click', () => { job++; clearSource(); setStatus(); update(); }, { signal });
  // Mudou um ajuste depois de converter: o resultado mostrado deixa de valer.
  root.addEventListener('change', (event) => { if (event.target.matches('input[type="radio"]')) { dropResult(); update(); } }, { signal });
  signal.addEventListener('abort', () => { job++; conversion?.cancel().catch(() => {}); clearSource(); });
  update();
});
