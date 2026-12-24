/* Comprimir vídeo (/comprimir-video/): quanto e em que tamanho. O resto está em video-tool.js. */
kompres.register('video-compress', (signal, document) => {
  const { formatNumber, formatBytes } = kompres;
  // side: maior lado do vídeo; density: bits por ponto de cada quadro; share: teto em relação ao original.
  const LEVELS = {
    light: { side: 1280, density: 0.055, share: 0.45, fps: 30 },
    balanced: { side: 1920, density: 0.07, share: 0.6, fps: 60 },
    high: { side: 3840, density: 0.12, share: 0.8, fps: 60 },
  };
  const MIN_DENSITY = 0.03; // abaixo disto a imagem vira blocos: melhor diminuir a resolução

  const tool = kompres.videoTool({
    signal, document, makePlan, create, clipNote,
    words: {
      running: 'Comprimindo', canceled: 'Compressão cancelada.',
      unsupported: 'Este navegador não consegue comprimir vídeo. Use uma versão recente do Chrome, do Edge, do Safari ou do Firefox.',
      failed: 'Não deu para comprimir este vídeo até o fim. Tente de novo ou escolha uma qualidade mais leve.',
      offline: 'Não foi possível carregar o compressor. Verifique a conexão e tente de novo.',
    },
  });

  /** Taxa e resolução para os ajustes escolhidos, dentro do limite de tamanho se houver. */
  function makePlan(source, seconds, extra = 1) {
    const { checked, even, sides, minVideoRate } = tool;
    const level = LEVELS[checked('vcLevel')], limit = Number(checked('vcLimit')) * 1e6;
    const longest = Math.max(source.width, source.height), muted = checked('vcSound') === 'remove';
    // Metade do peso para os quadros acima de 30 por segundo: eles mudam pouco de um para o outro.
    const fps = Math.min(source.fps, level.fps), weight = Math.min(fps, 30) + Math.max(0, fps - 30) / 2;
    const pixels = (side) => source.width * source.height * (side / longest) ** 2;
    let side = Math.min(level.side, longest);
    let videoRate = Math.min(level.density * pixels(side) * weight, source.videoRate * level.share);
    let soundRate = muted ? 0 : source.soundRate, lowerSound = false;
    if (limit) {
      const budget = (limit * 8 * 0.95 * extra) / seconds;
      const { lowSoundRate } = source;
      if (lowSoundRate && soundRate > lowSoundRate && soundRate > budget * 0.25) { soundRate = lowSoundRate; lowerSound = true; }
      videoRate = Math.min(videoRate, budget - soundRate);
      for (const next of sides) {
        if (videoRate >= MIN_DENSITY * pixels(side) * weight) break;
        if (next < side) side = next;
      }
      if (videoRate < minVideoRate) return { problem: 'Longo demais para esse limite. Corte o vídeo ou escolha um tamanho maior.' };
    }
    const scale = side / longest;
    return {
      side, limit, muted, soundRate, lowerSound, videoRate: Math.round(videoRate), fps: source.fps > fps + 1 ? fps : 0,
      width: even(source.width * scale), height: even(source.height * scale),
      bytes: ((videoRate + soundRate) * seconds) / 8,
    };
  }

  // O limite obrigou a baixar de 720p: cortar é o que mais ajuda.
  function clipNote(plan, source) {
    const small = plan.limit && Math.max(plan.width, plan.height) < Math.min(1280, source.width, source.height);
    return small ? ` Para caber em ${plan.limit / 1e6}\u00a0MB a imagem cai para ${plan.width}\u00a0×\u00a0${plan.height}\u00a0px: um trecho mais curto sai com mais qualidade.` : '';
  }

  async function create(mine, trim) {
    const { file } = tool.source;
    let plan = tool.plan();
    let made = await tool.encode(plan, mine, trim);
    // Passou do limite (a taxa pedida é uma média): mais uma vez, com a folga que faltou.
    if (made && plan.limit && made.blob.size > plan.limit) {
      plan = tool.plan((plan.limit / made.blob.size) * 0.95);
      made = plan.problem ? null : await tool.encode(plan, mine, trim);
      if (tool.current(mine) && (!made || made.blob.size > plan.limit)) throw tool.friendly('Não deu para chegar nesse tamanho. Escolha um limite maior ou um trecho mais curto.');
    }
    if (!made || !tool.current(mine)) return;
    const { blob, lostSound } = made;
    if (blob.size >= file.size) {
      tool.setStatus(`O resultado (${formatBytes(blob.size)}) não ficou menor que o original (${formatBytes(file.size)}): esse vídeo já estava bem comprimido, então nada foi baixado.`, true);
      return;
    }
    tool.showResult(made, 'Depois', tool.clip.length, tool.clip.start);
    tool.deliver(blob, 'comprimido');
    const summary = trim
      ? `Trecho de ${tool.duration(tool.clip.length)} pronto: ${formatBytes(blob.size)}.`
      : `Vídeo comprimido: ${formatBytes(blob.size)}, ${formatNumber((1 - blob.size / file.size) * 100, 0)}% menor.`;
    tool.setStatus(`${summary} O download começou.${lostSound ? tool.LOST_SOUND : ''}`, lostSound);
  }
});
