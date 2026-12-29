/* Jornada do visitante, compartilhada por todas as ferramentas (estilos em /css/style.css e /css/gallery.css):
 *   1. "Teste com um exemplo": botão abaixo da área de arrastar, para quem chegou sem arquivo.
 *   2. Depois de um download: aviso com o próximo passo. O arquivo baixado segue junto para
 *      a ferramenta escolhida, sem a pessoa precisar enviar de novo.
 *   3. "Você usou por último" e a busca da galeria no fim da página.
 * Tudo acontece no navegador: nenhum arquivo sai do aparelho.
 * Este script roda uma vez por sessão (a navegação não recarrega a página). */
(() => {
  const SAMPLE_PHOTOS = ['/exemplos/foto-exemplo.jpg', '/exemplos/foto-exemplo-2.jpg', '/exemplos/foto-exemplo-3.jpg'];
  const SAMPLE_PDF = '/exemplos/documento-exemplo.pdf';
  // Páginas de PDF que recebem imagens (as outras de /pdf/ recebem PDF).
  const IMAGE_TO_PDF = ['/pdf/jpg-para-pdf/', '/pdf/png-para-pdf/', '/pdf/svg-para-pdf/'];
  // Páginas que recebem um GIF pronto.
  const GIF_PAGES = ['/criar-gif/', '/converter/gif-para-mp4/', '/comprimir-gif/', '/figurinha-animada-whatsapp/'];
  // Páginas que recebem um vídeo pronto.
  const VIDEO_PAGES = ['/comprimir-video/', '/melhorar-video/', '/converter/video-para-gif/', '/criar-gif/', '/figurinha-animada-whatsapp/'];
  const RECENT_KEY = 'kompres-recentes';
  const USES_KEY = 'kompres-usos';   // downloads feitos neste aparelho: o convite para instalar vem do segundo em diante
  const MAX_SHOWS = 2;        // vezes que o aviso de download aparece por visita à página

  let pending = null;         // arquivos a entregar na ferramenta que vai abrir
  let batch = [];             // últimos arquivos baixados nesta página
  let batchAt = 0;
  let shows = 0;
  let showTimer = 0, hideTimer = 0;
  let installEvent = null;

  const pagePath = () => document.body.dataset.page || '';
  const isPdf = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

  /** O campo de arquivo (atributo accept) aceita este arquivo? */
  function accepts(accept, file) {
    if (!accept) return true;
    const name = file.name.toLowerCase();
    return accept.split(',').map((rule) => rule.trim().toLowerCase()).filter(Boolean).some((rule) => (
      rule.startsWith('.') ? name.endsWith(rule) : rule.endsWith('/*') ? file.type.startsWith(rule.slice(0, -1)) : file.type === rule
    ));
  }

  /** Estimativa, pelo endereço, de que a ferramenta de destino recebe o arquivo (a checagem
   *  de verdade é feita lá, pelo accept do campo). Serve para prometer só o que vai acontecer. */
  function willCarry(path, file) {
    if (isPdf(file)) return path.startsWith('/pdf/') && !IMAGE_TO_PDF.includes(path);
    if (/^video\//.test(file.type)) return VIDEO_PAGES.includes(path);
    if (!/^image\//.test(file.type)) return false;
    if (file.type === 'image/gif') return GIF_PAGES.includes(path);
    if (IMAGE_TO_PDF.includes(path)) return /jpeg|png|svg/.test(file.type);
    if (path.startsWith('/pdf/') || path === '/converter/heic-para-jpg/') return false;
    return /jpeg|png|webp/.test(file.type);
  }

  // ── 1. Entrada de arquivos (chamado por kompres.fileDrop em input.js) ──
  function attach({ signal, zone, onFiles }) {
    // Espera a ferramenta terminar de montar: algumas definem o accept do campo depois.
    setTimeout(() => {
      if (signal?.aborted || !zone?.isConnected) return;
      const input = zone.querySelector('input[type="file"]');
      const accept = input?.accept || '';
      if (pending) {
        const files = pending.filter((file) => accepts(accept, file));
        pending = null;
        if (files.length) { liftDownload(zone); onFiles(input && !input.multiple ? files.slice(0, 1) : files, 'handoff'); return; }
      }
      liftDownload(zone);
      addSampleButton({ signal, zone, onFiles, accept });
    }, 0);
  }

  /** Computador: o botão de baixar sobe para o cabeçalho da ferramenta, à direita do título
   *  (como "Baixar" nos editores), e passa a ser o botão principal. No celular fica onde está,
   *  perto dos resultados. O botão é movido, não copiado: os eventos da ferramenta seguem nele. */
  function liftDownload(zone) {
    if (!matchMedia('(min-width: 901px)').matches) return;
    const section = zone.closest('.tool-section');
    const header = section?.querySelector(':scope > .tool-header');
    const bar = section?.querySelector('.tool-side .action-bar');
    if (!header || !bar || header.querySelector('.tool-topbar-actions')) return;
    const button = [...bar.querySelectorAll('button')].find((item) => /baixar/i.test(item.textContent));
    if (!button) return;
    const holder = document.createElement('div');
    holder.className = 'tool-topbar-actions';
    // Com a setinha das formas de baixar, o que se move é o conjunto.
    holder.append(button.closest('.dl-split') || button);
    // Linha com o dado do resultado (.action-meta) que acompanha o botão.
    const meta = bar.querySelector('.action-meta[data-lift]');
    if (meta) holder.append(meta);
    header.append(holder);
    button.classList.replace('btn-outline', 'btn-primary');
    holder.querySelector('.dl-caret')?.classList.replace('btn-outline', 'btn-primary');
    // Onde o processamento já é automático, "refazer" deixa de disputar com o download.
    bar.querySelector('#btn-compress, #processBtn')?.classList.replace('btn-primary', 'btn-outline');
  }

  function sampleFor(accept) {
    const rule = accept.toLowerCase();
    if (rule.includes('pdf')) {
      // Juntar precisa de pelo menos dois arquivos.
      const merge = document.querySelector('#pdfControls')?.dataset.mode === 'merge';
      // Comprovantes: dois arquivos, para a ordem e o índice fazerem sentido.
      return { pdf: true, urls: merge || pagePath() === '/pdf/comprovantes-lattes/' ? [SAMPLE_PDF, SAMPLE_PDF] : [SAMPLE_PDF] };
    }
    if (rule.startsWith('image/gif')) return { pdf: false, gif: true, urls: ['/exemplos/gif-exemplo.gif'], thumb: 'praia' };
    if (rule.startsWith('video/')) return { pdf: false, video: true, urls: [pagePath() === '/comprimir-video/' ? '/exemplos/video-exemplo-hd.mp4' : '/exemplos/video-exemplo.mp4'], thumb: 'praia' };
    if (rule.includes('image/jpeg') || rule.includes('image/*')) {
      if (pagePath() === '/criar-gif/') return { pdf: false, urls: SAMPLE_PHOTOS, thumb: 'praia' };
      // Remover metadados: a foto de exemplo precisa ter o que remover (GPS, data e aparelho de teste).
      if (pagePath() === '/remover-metadados/') return { pdf: false, urls: ['/exemplos/foto-exemplo-metadados.jpg'], thumb: 'praia' };
      // Páginas de uso pronto do removedor de fundo: o exemplo é do assunto da página.
      if (pagePath() === '/remover-fundo/foto-de-produto-fundo-branco/') return { pdf: false, urls: ['/exemplos/produto-exemplo.jpg'], thumb: 'produto' };
      if (pagePath() === '/remover-fundo/logo-fundo-transparente/') return { pdf: false, urls: ['/exemplos/logo-exemplo.jpg'], thumb: 'logo' };
      // O retrato só onde a pessoa é o assunto (tirar o fundo, esconder o rosto); no resto, a praia.
      if (pagePath().startsWith('/remover-fundo/') || ['/desfocar/', '/foto-de-perfil/', '/editor/'].includes(pagePath())) return { pdf: false, urls: [SAMPLE_PHOTOS[0]], thumb: 'retrato' };
      return { pdf: false, urls: [SAMPLE_PHOTOS[2]], thumb: 'praia' };
    }
    return null;
  }

  function addSampleButton({ signal, zone, onFiles, accept }) {
    const sample = sampleFor(accept);
    if (!sample || zone.querySelector('.sample-btn')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sample-btn';
    button.setAttribute('data-ah-label', 'Testar com exemplo');
    button.innerHTML = `${sample.pdf ? '<span class="sample-doc" aria-hidden="true">PDF</span>' : `<img src="/img/exemplo/${sample.thumb}.webp" alt="" width="32" height="32">`}<span>Sem arquivo agora? Teste com um exemplo</span>`;
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const files = await Promise.all(sample.urls.map(async (url, index) => {
          const response = await fetch(url);
          if (!response.ok) throw new Error(String(response.status));
          const blob = await response.blob();
          if (sample.video) return new File([blob], 'video-exemplo.mp4', { type: 'video/mp4' });
          if (sample.gif) return new File([blob], 'gif-exemplo.gif', { type: 'image/gif' });
          const name = `${sample.pdf ? 'documento' : 'foto'}-exemplo${index ? `-${index + 1}` : ''}.${sample.pdf ? 'pdf' : 'jpg'}`;
          return new File([blob], name, { type: sample.pdf ? 'application/pdf' : 'image/jpeg' });
        }));
        if (!signal?.aborted) onFiles(files, 'sample');
      } catch {
        button.querySelector('span:last-child').textContent = 'Não deu para carregar o exemplo. Tente de novo.';
      }
      button.disabled = false;
    }, { signal });
    // Dentro da área de soltar, logo abaixo do texto: ícone, texto e convite formam um bloco só, centralizado.
    // Em ferramentas como o Recortar, a zona recebida envolve a área de soltar; o convite vai para dentro dela.
    (zone.matches('.drop-zone') ? zone : zone.querySelector('.drop-zone') || zone).append(button);
    // Chegou arquivo (por qualquer caminho, inclusive o seletor do próprio campo): o convite some.
    const hide = () => { button.hidden = true; };
    zone.addEventListener('kompres:files', hide, { signal });
    zone.addEventListener('change', (event) => { if (event.target.matches?.('input[type="file"]')) hide(); }, { signal });
  }

  // ── 2. Depois do download ──
  function noteDownload(anchor) {
    const href = anchor.href || '', name = anchor.download || '';
    if (!href.startsWith('blob:')) return;
    const now = Date.now();
    const fresh = now - batchAt > 4000;
    if (fresh) batch = [];
    batchAt = now;
    rememberPage(fresh);
    // ZIP não segue para outra ferramenta; os demais ficam guardados para o próximo passo.
    if (!/\.zip$/i.test(name)) {
      fetch(href).then((response) => response.blob()).then((blob) => {
        if (batch.length >= 30 || batch.some((file) => file.name === name && file.size === blob.size)) return;
        batch.push(new File([blob], name, { type: blob.type }));
        refreshHints();
      }).catch(() => {});
    }
    clearTimeout(showTimer);
    showTimer = setTimeout(showBar, 700);
  }

  // Downloads disparados por código em links fora da página não geram evento de clique no documento.
  const nativeClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function click() {
    if (this.hasAttribute('download') && !this.isConnected) noteDownload(this);
    return nativeClick.call(this);
  };
  document.addEventListener('click', (event) => {
    const anchor = event.target.closest?.('a[download]');
    if (anchor) noteDownload(anchor);
  }, true);

  // O currículo leva uma foto só: a última baixada.
  const RESUME_PATH = '/criar-curriculo/';
  const carried = (path) => {
    const files = batch.filter((file) => willCarry(path, file));
    return path === RESUME_PATH ? files.slice(-1) : files;
  };

  function refreshHints() {
    document.querySelectorAll('.done-next a').forEach((link) => {
      const small = link.querySelector('small');
      const count = carried(link.pathname).length;
      if (small) small.textContent = count ? (count > 1 ? 'Os arquivos vão junto' : 'O arquivo vai junto') : link.dataset.text;
    });
  }

  function closeBar() {
    clearTimeout(hideTimer);
    document.querySelector('.done-bar')?.remove();
  }

  function showBar() {
    if (shows >= MAX_SHOWS || document.querySelector('.done-bar')) return;
    shows++;
    const next = [...document.querySelectorAll('.related-list a')].slice(0, 3);
    const bar = document.createElement('div');
    bar.className = 'done-bar';
    bar.setAttribute('role', 'status');
    bar.setAttribute('data-ah-label', 'Aviso de download');
    bar.innerHTML = `
      <div class="done-head">
        <span class="done-check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg></span>
        <span class="done-title"><strong>Arquivo baixado</strong>${next.length ? '<span>Quer fazer mais alguma coisa com ele?</span>' : ''}</span>
        <button type="button" class="done-close" aria-label="Fechar aviso" data-ah-label="Fechar aviso de download"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
      </div>
      <div class="done-next"></div>
      <div class="done-keep"></div>`;
    const list = bar.querySelector('.done-next');
    next.forEach((source) => {
      const link = document.createElement('a');
      const label = source.dataset.label || source.querySelector('strong')?.textContent || '';
      link.href = source.getAttribute('href');
      link.dataset.text = source.querySelector('small')?.textContent || '';
      link.setAttribute('data-ah-label', `Depois de baixar: ${label}`);
      link.append(Object.assign(document.createElement('strong'), { textContent: label }), document.createElement('small'));
      // O arquivo baixado segue para a ferramenta escolhida.
      link.addEventListener('click', (event) => {
        const files = carried(link.pathname);
        // O Criar currículo não tem área de envio: a foto vai pelo mesmo caminho do botão "Criar currículo com a foto".
        if (link.pathname === RESUME_PATH && files.length && kompres.downloads?.toResume) {
          if (event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          const from = document.querySelector('[data-to-resume]')?.dataset.toResume || '';
          kompres.downloads.toResume(files[0], from).catch(() => window.location.assign(link.href));
          return;
        }
        pending = files.length ? files : null;
      });
      list.append(link);
    });
    if (!next.length) list.remove();

    const keep = bar.querySelector('.done-keep');
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    const returning = uses() >= 2;
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (installEvent && !standalone && returning) {
      keep.innerHTML = '<span>Vai precisar de novo?</span><button type="button" class="done-install" data-ah-label="Instalar aplicativo">Instalar o Kompres neste aparelho</button>';
      keep.querySelector('button').addEventListener('click', async () => {
        const prompt = installEvent; installEvent = null;
        try { await prompt.prompt(); } catch {}
        keep.remove();
      });
    } else if (ios && !standalone && returning) {
      // iPhone e iPad não têm botão de instalar: o caminho é pelo menu Compartilhar do Safari.
      keep.innerHTML = '<span>Vai precisar de novo? No Safari, toque em <strong>Compartilhar</strong> e em <strong>Adicionar à Tela de Início</strong>: o Kompres fica como um app.</span>';
    } else if (!standalone && matchMedia('(hover: hover) and (pointer: fine)').matches) {
      const key = /Mac/i.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl';
      keep.innerHTML = `<span>Vai precisar de novo? Aperte <kbd>${key}</kbd> + <kbd>D</kbd> para salvar o Kompres nos favoritos.</span>`;
    } else {
      keep.remove();
    }

    bar.querySelector('.done-close').addEventListener('click', () => { shows = MAX_SHOWS; closeBar(); });
    document.body.append(bar);
    refreshHints();
    // Some sozinho se a pessoa não estiver com o mouse ou o foco nele.
    const arm = () => { clearTimeout(hideTimer); hideTimer = setTimeout(() => (bar.matches(':hover, :focus-within') ? arm() : closeBar()), 25000); };
    arm();
  }

  window.addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); installEvent = event; });

  // ── 3. Usadas por último e busca da galeria ──
  function readRecent() {
    try { const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(list) ? list.filter((path) => typeof path === 'string') : []; }
    catch { return []; }
  }
  /** Conta como "usou" quando a pessoa baixa um resultado. */
  function uses() {
    try { return Number(localStorage.getItem(USES_KEY)) || 0; } catch { return 0; }
  }
  function rememberPage(fresh) {
    // Um lote de downloads seguidos conta como um uso só.
    if (fresh) { try { localStorage.setItem(USES_KEY, String(uses() + 1)); } catch {} }
    const path = pagePath();
    if (!path) return;
    try { localStorage.setItem(RECENT_KEY, JSON.stringify([path, ...readRecent().filter((item) => item !== path)].slice(0, 5))); } catch {}
  }
  function renderRecent() {
    const box = document.getElementById('gallery-recent');
    const list = box?.querySelector('.gallery-recent-list');
    if (!box || !list) return;
    list.innerHTML = '';
    readRecent().filter((path) => path !== pagePath()).slice(0, 4).forEach((path) => {
      // O nome vem do cartão da galeria; página sem cartão (ou que saiu do ar) fica de fora.
      const card = [...document.querySelectorAll('.gallery-card')].find((item) => item.getAttribute('href') === path);
      if (!card) return;
      const link = document.createElement('a');
      link.href = path;
      link.textContent = card.querySelector('strong')?.textContent || '';
      link.setAttribute('data-ah-label', `Recente: ${link.textContent}`);
      list.append(link);
    });
    box.hidden = !list.children.length;
  }

  const STOP = new Set(['de', 'do', 'da', 'dos', 'das', 'em', 'um', 'uma', 'para', 'pra', 'com', 'meu', 'minha', 'no', 'na', 'como']);
  const plain = (text) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  function filterGallery(query) {
    const terms = plain(query).split(/[^a-z0-9]+/).filter((term) => term.length > 1 && !STOP.has(term));
    // Ficam os cartões que batem com mais palavras: "tirar o fundo da foto" acha Remover fundo
    // mesmo sem a palavra "foto" no cartão.
    const cards = [...document.querySelectorAll('.gallery-card')];
    const scores = cards.map((card) => {
      const text = plain(card.dataset.search || '');
      return terms.filter((term) => text.includes(term)).length;
    });
    const best = Math.max(0, ...scores);
    let visible = 0;
    cards.forEach((card, index) => {
      card.hidden = terms.length > 0 && (best === 0 || scores[index] < best);
      if (!card.hidden) visible++;
    });
    document.querySelectorAll('.gallery-group').forEach((group) => { group.hidden = !group.querySelector('.gallery-card:not([hidden])'); });
    const empty = document.getElementById('gallery-empty');
    if (empty) empty.hidden = visible > 0;
    const recent = document.getElementById('gallery-recent');
    if (recent && terms.length) recent.hidden = true; else renderRecent();
  }
  document.addEventListener('input', (event) => { if (event.target.id === 'gallery-search') filterGallery(event.target.value); });
  // Enter na busca abre a ferramenta se sobrou só uma.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.target.id !== 'gallery-search') return;
    const cards = [...document.querySelectorAll('.gallery-card:not([hidden])')];
    if (cards.length === 1) cards[0].click();
  });
  // "Todas as ferramentas": no computador, o cursor já cai na busca.
  document.addEventListener('click', (event) => {
    if (!event.target.closest?.('a[href="#ferramentas"]') || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    setTimeout(() => document.getElementById('gallery-search')?.focus({ preventScroll: true }), 450);
  });

  // ── 4. Menus suspensos do cabeçalho ──
  // Abrem ao passar o mouse (computador) ou ao clicar/tocar; fecham ao sair, com Esc ou clicando fora.
  let menuOpenedAt = 0, menuQuietUntil = 0;
  const setMenu = (drop, open) => {
    drop.classList.toggle('open', open);
    drop.querySelector('.nav-drop-btn')?.setAttribute('aria-expanded', String(open));
    if (open) menuOpenedAt = Date.now();
  };
  const closeMenus = (except) => document.querySelectorAll('.nav-drop.open').forEach((drop) => { if (drop !== except) setMenu(drop, false); });
  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('.nav-drop-btn');
    if (!button) { if (!event.target.closest?.('.nav-panel')) closeMenus(); return; }
    const drop = button.parentElement;
    // O mouse acabou de abrir: o clique que vem junto não deve fechar.
    if (drop.classList.contains('open') && Date.now() - menuOpenedAt < 400) return;
    closeMenus(drop);
    setMenu(drop, !drop.classList.contains('open'));
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const open = document.querySelector('.nav-drop.open');
    if (!open) return;
    closeMenus();
    open.querySelector('.nav-drop-btn')?.focus();
  });
  function setupMenus() {
    // Depois de trocar de página o mouse ainda está sobre o cabeçalho: não reabre sozinho.
    menuQuietUntil = Date.now() + 500;
    document.querySelectorAll('.nav-drop').forEach((drop) => {
      let timer = 0;
      drop.addEventListener('mouseenter', () => {
        if (Date.now() < menuQuietUntil || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
        clearTimeout(timer);
        closeMenus(drop);
        if (!drop.classList.contains('open')) setMenu(drop, true);
      });
      drop.addEventListener('mouseleave', () => { timer = setTimeout(() => setMenu(drop, false), 180); });
    });
  }

  document.addEventListener('astro:page-load', () => {
    setupMenus();
    batch = []; batchAt = 0; shows = 0;
    clearTimeout(showTimer); clearTimeout(hideTimer);
    renderRecent();
    // Ferramenta que não pegou o arquivo trazido: não deixa para a página seguinte.
    setTimeout(() => { pending = null; }, 1500);
  });

  /** Barra de presets (PresetBar.astro). `apply(nome)` preenche os ajustes da ferramenta;
   *  qualquer mudança feita pela pessoa em `controls` volta a marcar "Personalizado".
   *  Mudanças feitas por código (eventos não confiáveis) não contam. */
  kompres.presetBar = ({ signal, bar, controls, apply }) => {
    if (!bar) return;
    const hint = bar.querySelector('.use-hint');
    const mark = (name) => bar.querySelectorAll('.use-btn').forEach((button) => {
      const on = button.dataset.use === name;
      button.classList.toggle('active', on);
      button.setAttribute('aria-pressed', String(on));
      if (on && hint) hint.textContent = button.dataset.hint || '';
    });
    bar.addEventListener('click', (event) => {
      const name = event.target.closest('.use-btn')?.dataset.use;
      if (!name) return;
      mark(name);
      if (name !== 'custom') apply(name);
    }, { signal });
    const outside = (event) => !!event.target.closest?.('[data-preset-ignore]');
    const custom = (event) => { if (event.isTrusted && !outside(event)) mark('custom'); };
    controls?.addEventListener('change', custom, { signal });
    controls?.addEventListener('input', custom, { signal });
    // Botões de alternância e os seletores próprios do site não disparam change confiável.
    controls?.addEventListener('click', (event) => {
      if (event.isTrusted && !outside(event) && event.target.closest('.fmt-btn, .kompres-select-option')) mark('custom');
    }, { signal });
  };

  /** Arquivos que chegaram por fora (o "Compartilhar" do celular, em /compartilhar/) seguem
   *  para a próxima ferramenta aberta, como no "Próximo passo". */
  function carry(files) { pending = files?.length ? files : null; }

  // Service worker só para receber arquivos compartilhados com o app instalado (public/sw.js).
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); }, { once: true });
  }

  kompres.journey = { attach, carry };
})();
