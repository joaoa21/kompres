/* /compartilhar/: arquivos que chegaram pelo "Compartilhar" do celular (public/sw.js os guarda
 * num cache local). Mostra miniaturas e as ferramentas que recebem esse tipo de arquivo; ao
 * escolher, os arquivos seguem junto (kompres.journey.carry) e o cache é apagado. */
kompres.register('share-target', (signal, document) => {
  const CACHE = 'kompres-compartilhado';
  const lead = document.getElementById('shareLead'), thumbs = document.getElementById('shareThumbs'), tools = document.getElementById('shareTools');
  const urls = [];

  // Ferramentas por tipo de arquivo, na ordem em que aparecem.
  const OPTIONS = {
    gif: [
      ['/figurinha-animada-whatsapp/', 'Figurinha para WhatsApp', 'O GIF vira figurinha animada'],
      ['/converter/gif-para-mp4/', 'GIF para MP4', 'Vídeo para Instagram e status'],
      ['/comprimir-gif/', 'Comprimir GIF', 'O mesmo GIF, mais leve'],
      ['/criar-gif/', 'Editar no Criar GIF', 'Mudar ordem, velocidade e texto'],
    ],
    image: [
      ['/criar-gif/', 'Criar GIF', 'As fotos viram uma animação'],
      ['/', 'Comprimir', 'Fotos mais leves para enviar'],
      ['/resizer/', 'Redimensionar', 'Na medida que você precisa'],
      ['/remover-fundo/', 'Remover fundo', 'Recorte com IA'],
      ['/pdf/jpg-para-pdf/', 'Imagens para PDF', 'Todas num PDF só'],
      ['/figurinha-animada-whatsapp/', 'Figurinha para WhatsApp', 'Uma foto vira figurinha'],
    ],
    heic: [['/converter/heic-para-jpg/', 'HEIC para JPG', 'Fotos do iPhone em JPG ou PNG']],
    video: [
      ['/comprimir-video/', 'Comprimir vídeo', 'O mesmo vídeo, com menos MB'],
      ['/melhorar-video/', 'Melhorar vídeo', 'Mais resolução e nitidez com IA'],
      ['/converter/video-para-gif/', 'Vídeo para GIF', 'Escolha um trecho e baixe animado'],
      ['/figurinha-animada-whatsapp/', 'Figurinha para WhatsApp', 'Um trecho vira figurinha, com ou sem som'],
    ],
    pdf: [
      ['/pdf/comprimir/', 'Comprimir PDF', 'PDF mais leve'],
      ['/pdf/', 'Juntar PDF', 'Vários PDFs em um'],
    ],
  };
  const kindOf = (file) => (file.type === 'image/gif' ? 'gif' : /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name) ? 'heic' : file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : file.type === 'application/pdf' ? 'pdf' : 'other');

  async function read() {
    if (!('caches' in window)) return [];
    const cache = await caches.open(CACHE);
    const keys = await cache.keys();
    const files = [];
    for (const request of keys) {
      const response = await cache.match(request);
      const blob = await response.blob();
      files.push(new File([blob], decodeURIComponent(response.headers.get('x-nome') || 'arquivo'), { type: blob.type }));
    }
    return files;
  }

  read().then((files) => {
    if (signal.aborted) return;
    if (!files.length) {
      lead.textContent = 'Nenhum arquivo chegou. Abra uma ferramenta abaixo e escolha os arquivos por ela.';
      return;
    }
    lead.textContent = files.length === 1 ? '1 arquivo recebido. Escolha a ferramenta: ele vai junto.' : `${files.length} arquivos recebidos. Escolha a ferramenta: eles vão junto.`;
    files.slice(0, 12).forEach((file) => {
      const li = document.createElement('li');
      if (file.type.startsWith('image/')) {
        const img = document.createElement('img');
        const url = URL.createObjectURL(file); urls.push(url);
        img.src = url; img.alt = ''; li.append(img);
      } else {
        li.textContent = file.type === 'application/pdf' ? 'PDF' : file.type.startsWith('video/') ? 'Vídeo' : 'Arquivo';
      }
      thumbs.append(li);
    });
    // Ferramentas do tipo que mais apareceu.
    const counts = {};
    files.forEach((file) => { const kind = kindOf(file); counts[kind] = (counts[kind] || 0) + 1; });
    const kind = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    const options = OPTIONS[kind] || [];
    if (!options.length) lead.textContent = 'Este tipo de arquivo não é aceito pelas ferramentas do Kompres. Veja abaixo todas as ferramentas.';
    options.forEach(([href, label, text]) => {
      const link = document.createElement('a');
      link.href = href;
      link.setAttribute('data-ah-label', `Compartilhado: ${label}`);
      link.append(Object.assign(document.createElement('strong'), { textContent: label }), Object.assign(document.createElement('small'), { textContent: text }));
      link.addEventListener('click', () => {
        kompres.journey?.carry(files.filter((file) => kindOf(file) === kind));
        caches.delete(CACHE).catch(() => {});
      });
      tools.append(link);
    });
  }).catch(() => { lead.textContent = 'Não deu para abrir os arquivos compartilhados. Abra uma ferramenta abaixo e escolha os arquivos por ela.'; });

  signal.addEventListener('abort', () => urls.forEach((url) => URL.revokeObjectURL(url)));
});
