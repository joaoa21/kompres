/* Funções comuns das ferramentas, carregadas em toda página antes dos outros scripts:
 *  - formatBytes(bytes): "323,3 KB" no formato brasileiro, com o número preso à unidade;
 *  - formatNumber(valor, casas) e clamp(valor, min, max);
 *  - escapeHtml(texto): nome de arquivo dentro de HTML;
 *  - decodeImage(arquivo): imagem pronta para o canvas, já na orientação certa;
 *  - canvasToBlob(canvas, tipo, qualidade, mensagem): arquivo do canvas, com erro se o navegador recusar;
 *  - imageKind(bitmap): 'graphic' (print, logo, desenho), 'photo' ou null quando não dá para dizer;
 *  - downloadBlob(blob, nome): baixa sem sair da página;
 *  - statusOf(elemento): devolve setStatus(mensagem, erro) para a linha .tool-status. */
(() => {
  const NBSP = '\u00a0', KB = 1024, MB = 1024 * 1024;
  const fixed = (value, digits) => value.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits });

  Object.assign(kompres, {
    formatBytes(bytes) {
      if (bytes < KB) return `${bytes}${NBSP}B`;
      if (bytes < MB) return `${fixed(bytes / KB, 1)}${NBSP}KB`;
      return bytes < 1000 * MB ? `${fixed(bytes / MB, 2)}${NBSP}MB` : `${fixed(bytes / MB / 1024, 2)}${NBSP}GB`;
    },
    formatNumber: (value, digits = 1) => value.toLocaleString('pt-BR', { maximumFractionDigits: digits }),
    clamp: (value, min, max) => Math.min(max, Math.max(min, value)),
    escapeHtml: (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]),

    async decodeImage(file) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* tenta pela tag de imagem */ }
      const url = URL.createObjectURL(file);
      try {
        return await new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = () => reject(new Error('Imagem inválida.'));
          image.src = url;
        });
      } finally { URL.revokeObjectURL(url); }
    },

    canvasToBlob: (canvas, type = 'image/png', quality, message = 'Não foi possível gerar a imagem.') => new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(message))), type, quality);
    }),

    // Print, logo e desenho têm áreas lisas e bordas duras; foto quase não repete a cor do ponto
    // vizinho. Mede cinco trechos em tamanho real (os quatro quadrantes e o meio). Sem reduzir:
    // reduzir suaviza as bordas e todo print passaria por foto. Um trecho só engana (um céu liso
    // no meio da foto), por isso vale o valor do meio dos cinco.
    imageKind(bitmap) {
      const side = Math.min(128, bitmap.width, bitmap.height);
      if (side < 32) return null;
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = side;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const shares = [];
      for (const [fx, fy] of [[0.25, 0.25], [0.75, 0.25], [0.5, 0.5], [0.25, 0.75], [0.75, 0.75]]) {
        const sx = Math.max(0, Math.min(bitmap.width - side, Math.round(bitmap.width * fx - side / 2)));
        const sy = Math.max(0, Math.min(bitmap.height - side, Math.round(bitmap.height * fy - side / 2)));
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, side, side);
        ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, side, side);
        const data = ctx.getImageData(0, 0, side, side).data;
        let same = 0, pairs = 0;
        for (let y = 0; y < side; y++) for (let x = 1; x < side; x++) {
          const i = (y * side + x) * 4;
          if (data[i] === data[i - 4] && data[i + 1] === data[i - 3] && data[i + 2] === data[i - 2]) same++;
          pairs++;
        }
        shares.push(same / pairs);
      }
      canvas.width = canvas.height = 0;
      // Desenhos e prints ficam acima de 0,7; fotos, abaixo de 0,35.
      const flat = shares.sort((x, y) => x - y)[2];
      return flat > 0.55 ? 'graphic' : flat < 0.3 ? 'photo' : null;
    },

    downloadBlob(blob, name) {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.setAttribute('data-ah-label', 'Arquivo baixado');
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    },

    statusOf: (line) => (message = '', error = false) => {
      if (!line) return;
      line.textContent = message;
      line.hidden = !message;
      line.classList.toggle('error', error);
    },
  });
})();
