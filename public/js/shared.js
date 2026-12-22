/* Funções comuns das ferramentas, carregadas em toda página antes dos outros scripts:
 *  - formatBytes(bytes): "323,3 KB" no formato brasileiro, com o número preso à unidade;
 *  - formatNumber(valor, casas) e clamp(valor, min, max);
 *  - escapeHtml(texto): nome de arquivo dentro de HTML;
 *  - decodeImage(arquivo): imagem pronta para o canvas, já na orientação certa;
 *  - canvasToBlob(canvas, tipo, qualidade, mensagem): arquivo do canvas, com erro se o navegador recusar;
 *  - downloadBlob(blob, nome): baixa sem sair da página;
 *  - statusOf(elemento): devolve setStatus(mensagem, erro) para a linha .tool-status. */
(() => {
  const NBSP = '\u00a0', KB = 1024, MB = 1024 * 1024;
  const fixed = (value, digits) => value.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits });

  Object.assign(kompres, {
    formatBytes(bytes) {
      if (bytes < KB) return `${bytes}${NBSP}B`;
      return bytes < MB ? `${fixed(bytes / KB, 1)}${NBSP}KB` : `${fixed(bytes / MB, 2)}${NBSP}MB`;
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
