---
name: Kompres
description: Ferramentas de imagem e PDF que rodam no navegador. Fonte dos valores - public/css/tokens.css
colors:
  dark:
    bg: "oklch(0.214 0.004 128)"
    tool-bg: "oklch(0.236 0.004 128)"
    surface: "oklch(0.262 0.005 128)"
    surface2: "oklch(0.303 0.006 128)"
    border: "oklch(1 0 0 / 0.09)"
    text: "oklch(0.946 0.003 128)"
    muted: "oklch(0.692 0.004 128)"
    accent: "oklch(0.899 0.193 128.1)"
    accent-hover: "oklch(0.942 0.150 124.4)"
    on-accent: "oklch(0.155 0.002 128)"
    danger: "oklch(0.712 0.181 22.8)"
  light:
    bg: "oklch(0.883 0.006 128)"
    tool-bg: "oklch(0.907 0.005 128)"
    surface: "oklch(0.931 0.004 128)"
    surface2: "oklch(0.843 0.007 128)"
    border: "oklch(0 0 0 / 0.13)"
    text: "oklch(0.195 0.002 128)"
    muted: "oklch(0.427 0.005 128)"
    accent-ink: "oklch(0.45 0.13 133.6)"
    danger: "oklch(0.53 0.20 25.9)"
typography:
  families: { head: "Syne", text: "Inter", mono: "DM Mono" }
  scale:
    display: "clamp(2.8rem, 1.6rem + 4.2vw, 5.2rem)"
    h1: "clamp(2rem, 1.4rem + 2.6vw, 3.6rem)"
    h2: "clamp(1.45rem, 1rem + 1.6vw, 2.2rem)"
    h1-sm: "clamp(2rem, 0.5rem + 2.5vw, 2.75rem)"
    h3: "clamp(1.3rem, 1.2rem + 0.4vw, 1.5rem)"
    logo: "2rem"
    h4: "1.25rem"
    lead: "1.125rem"
    body: "1rem"
    ui: "0.875rem"
    small: "0.8125rem"
    caption: "0.75rem"
rounded: { xs: 4px, sm: 8px, md: 12px, lg: 16px, xl: 22px, pill: 999px }
spacing:
  base: 4px
  scale: [2, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64]
  inline: 8px
  tight: 12px
  stack: 16px
  group: "clamp(24px, 1.333rem + 0.741vw, 32px)"
  block: "clamp(40px, 2rem + 2.222vw, 64px)"
  section: "clamp(64px, 2.667rem + 5.926vw, 128px)"
  section-sm: "clamp(56px, 6vw, 88px)"
motion: { ease: "cubic-bezier(0.2, 0, 0, 1)", fast: 150ms, base: 250ms, slow: 400ms }
breakpoints: [400, 600, 768, 900, 1024, 1280]
components: [btn-primary, btn-outline, fmt-btn, control-group, range-head, check-row, file-meta, field-hint, kompres-select, stats-bar, image-card, card-remove, drop-zone, ico]
---

# DESIGN.md do Kompres

Página viva com tudo renderizado: `/style-guide/` (noindex, fora do sitemap e da navegação).
Valores: `public/css/tokens.css`. Este arquivo e a página mudam junto com ele.

## Overview

Kompres é um conjunto de ferramentas gratuitas de imagem e PDF que rodam no navegador, sem enviar arquivos.
Caráter: direto, exato, de oficina. Mundo: a bancada de quem prepara arquivo para mandar (formulário, site, WhatsApp).
O momento de cor é o resultado: o número de KB economizados e o botão que baixa. O resto fica quieto.
Assinatura: o verde-limão sobre grafite, usado só em ação e resultado.

## Colors

- Neutros com matiz 128 (o verde da marca) e croma abaixo de 0,01: superfícies não leem como cor.
- O claro e o escuro usam a mesma rampa; só a luminosidade (L) muda.
- Três papéis de texto: `--text`, `--muted` e, para o discreto, `--muted` em tamanho `small`.
- `--accent` (verde-limão) só para ação principal, seleção e o número que importa. Sobre ele, texto `--on-accent`.
- No tema claro o verde-limão não tem contraste com o fundo; o destaque vira `--accent-ink` (verde escuro). Em texto, borda e contorno use `--accent-text` (e `--danger-text` para erro): eles já trocam com o tema, sem regra `html.light`.
- `--danger` só para erro e remover.
- Bordas são fios (`--border`); sombras só para o que flutua (menus, diálogos).
- Cores fixas, que não mudam com o tema: `--white`, `--black`, `--ink-dark`, `--chip-dark`, `--paper-*`, `--checker`, `--pdf-red`.
- Véus e sombras em degraus: `--shade-1` a `--shade-8` (preto de 12% a 82%) e `--light-1` a `--light-5` (branco de 8% a 85%).
  Valores antigos foram para o degrau mais próximo. Destaque com transparência: `--accent-a*`, `--accent-light-a*` e `--accent-ink-a*`.
- Ficam no CSS da ferramenta as cores que são o próprio conteúdo: paletas para escolher cor, trilhos de temperatura e tom,
  fundos do editor de recorte e a marca do parceiro. A tinta da assinatura (`--ink-pen`, `--ink-pen-blue`) e as cores das ilustrações são tokens.

## Typography

- Syne 700 nos títulos (h1 a h3), Inter em todo o resto, DM Mono só em números e medidas: KB, MB, %, px, códigos de cor, contadores.
- Rótulos, nomes de arquivo, avisos e botões ficam em Inter.
- Tamanhos só da escala (`--fs-*`). Títulos fluidos; texto de interface fixo, porque a ferramenta é densa.
- Algarismos fixos (`tabular-nums`) em toda a área da ferramenta.
- `text-wrap: balance` nos títulos e `pretty` nos parágrafos; número e unidade unidos por espaço que não quebra.

## Layout

- Container `.page-inner`: até 1140px, 20px de margem em cada lado.
- Breakpoints: 400, 600, 768, 900, 1024 e 1280, mais `max-height: 800px` (notebook baixo).
  O 900 é exceção à lista padrão (480/768/1024/1280): é onde o menu e a galeria de ferramentas trocam de 2 para 3 colunas, e o JS usa o mesmo valor.
- Ferramenta: painel de ajustes ao lado (desktop) ou acima (celular) da área de arquivos.
- Espaço na grade de 4px pelos tokens `--space-*`, inclusive entre seções (`--space-section` e `--space-section-sm`). `--space-05` (2px) só dentro de selos e linhas coladas.
- Continuam literais, de propósito: 0, auto, %, em e cqw; margens negativas que centralizam alças e linhas; a ilustração `.art` (medida em cqw);
  a imitação da aba do navegador (`favicon.css`); o texto do PDF e da assinatura, na escala da página; e o banner `ad.css`, com medidas próprias.

## Elevation & Depth

- Plano por padrão. `--tool-shadow` só no tema claro, para o painel da ferramenta se separar do fundo.
- `--shadow-sm` para elementos pequenos que flutuam; `--shadow-md` para menus e diálogos.
- Exceção registrada: `.art-stack` (ilustração de páginas empilhadas nos cartões de ferramenta) usa sombra deslocada sem desfoque para desenhar a folha de trás. É desenho de papel, não decoração.

## Shapes

- `--r-sm` (8px) em botões e campos, `--r-md` (12px) em cartões, `--r-lg` (16px) no painel da ferramenta no celular e `--r-xl` (22px) no desktop, `--r-pill` em etiquetas e barras de progresso.
- Círculo só no botão de remover sobre a miniatura e em chaves.
- Raio interno = raio externo menos o padding.

## Components

- `.btn-primary`: verde-limão sólido, texto escuro. Um por área de ação.
- `.action-bar.is-pinned`: no desktop, a barra de ação da coluna de ajustes fica presa embaixo da tela e a coluna acompanha a página (sem rolagem interna). Para ferramentas com muitos ajustes, em que o botão principal sairia da tela. Em uso no Melhorar imagem.
- `.action-meta`: linha curta logo abaixo do botão principal com o dado que ele vai produzir (ex.: "Tamanho final: 2.048 × 1.536 px"); o valor vai em `<b>`, na fonte de números.
- Menu do cabeçalho (`SiteHeader.astro`): três abas (Imagem, Vídeo, PDF) e "Todas as ferramentas", que abaixo de 1024px mostra só "Todas". Painel `.nav-panel-card` em três colunas; aba com até dois assuntos usa `.is-short`. No celular, a barra de baixo tem as mesmas abas.
- `.progress-bar` com `.progress-fill`: progresso de trabalho demorado, com `role="progressbar"` e a porcentagem também no `.tool-status`.
- `.art-play`: botão de tocar sobre a ilustração das ferramentas de vídeo.
- `ClipFields.astro` (com `/js/clip-range.js`): início e fim de um trecho de vídeo, com controle deslizante e tempo digitável. Vai dentro de `.gif-video-fields`; `clock` mostra minutos e segundos.
- `ShareDone.astro` (com `/js/share-done.js`): aviso depois de baixar, com enviar e baixar de novo. Aceita um passo a passo dentro (`.share-done-steps`: lista numerada e uma observação em `small`), para quando a pessoa termina em outro aplicativo.
- `VideoTool.astro` (com `/js/video-tool.js`): ferramenta de um vídeo só. `mode="compress"` ou `mode="enhance"`; ferramenta nova desse tipo entra como outro `mode` e um script com `makePlan` e `create`.
- `.video-compare` (com `/js/video-compare.js`): antes e depois de um vídeo no mesmo quadro, com a linha `.up-compare` do Melhorar imagem. Precisa de `upscale.css`.
- `.action-meta[data-lift]`: no computador, sobe para o cabeçalho junto com o botão de baixar.
- `.btn-outline`: secundário (Limpar, Baixar ZIP, Cancelar).
- `.fmt-btn` em `.format-toggle`: escolha entre poucas opções; o ativo leva o destaque.
  Quebra linha sozinho, tem 44px ou mais de altura (`--control-h`, a mesma dos campos) e o rádio dentro dele continua alcançável pelo teclado.
- `.control-group` com `label`, campo e `.field-hint`. Texto, número, select, área de texto e cor já saem prontos dentro dele.
- `.range-head` com `.range-val`: rótulo de controle deslizante com o valor à direita.
- `.check-row`: caixa de marcar com o texto ao lado.
- `.file-meta` com `.file-change`: nome e medidas do arquivo aberto, com o botão de trocar.
- `ToolSection.astro` e `DropZone.astro`: caixa da ferramenta e área de upload.
- `select` vira `.kompres-select` (lista própria, acessível por teclado) via `/js/selects.js`.
- `.stats-bar`: rótulo em Inter, valor em DM Mono.
- `.card-remove` e demais botões de ícone usam `.ico` (máscara SVG, `currentColor`), nunca caractere.
- Ícones: `.ico .i-x`, `i-check`, `i-rotate-cw`, `i-chevron-left`, `i-chevron-right`, `i-grip`, `i-camera`, `i-undo`.

- Rodapé (`SiteFooter.astro`): marca numa linha, ferramentas em colunas por assunto com até 11 links. Nome comprido ganha `short` no `pages.ts`. No celular cada assunto é um `<details class="t-acc" data-acc="mobile">`, fechado; em tela larga fica sempre aberto (`motion.js`).

## Do's and Don'ts

- Faça: números em pt-BR (`323,3 KB`) com espaço que não quebra antes da unidade.
- Faça: hover dentro de `@media (hover: hover)`; foco visível com contorno no destaque.
- Faça: novos valores primeiro em `tokens.css`, depois no componente.
- Não: emoji ou caractere Unicode como ícone (✕ ✓ ↻ ⬇ 📷).
- Não: DM Mono em rótulos e textos; ela é só para dados.
- Não: cor fora da rampa; gradiente entre matizes; sombra colorida.
- Não: exclamação, travessão ou promessa que não dá para conferir.
- Faça: topo de página (`Hero.astro`) com `title` + `highlight` somando até uns 42 caracteres, sem ponto final. Eles correm numa frase só, equilibrada pelo `text-wrap: balance` (nunca `<br>`): até 2 linhas no desktop e 3 no celular.
- Faça: texto de apoio do topo (`text`) com até 125 caracteres (3 linhas no desktop). O detalhe vai para o guia da página. No celular o topo fica alinhado à esquerda, como o cabeçalho da ferramenta.
- Faça: separador `·` preso ao trecho anterior com espaço que não quebra (`selecionar · PNG`), para a linha nunca começar com ele.

## Exceções registradas (detector impeccable, 17/12/2026)

`npx impeccable@4.13.16 detect --json` rodado em 10 páginas. Corrigido: contraste das abas ativas no tema claro (currículo e editor), rótulos dos números com 10,4px (agora `--fs-caption`), linha longa no cabeçalho da ferramenta (68ch), texto pequeno no style guide. O que fica, de propósito:

- `hard-offset-shadow`, `repeating-stripes-gradient` e `low-contrast` nas ilustrações `.art` dos cartões: desenham papel (folha de trás, linhas de texto, carimbo translúcido de marca d'água). São `aria-hidden` e levam `data-impeccable-ignore`.
- `overused-font` (Inter): fonte da marca desde o início; Syne dá a personalidade nos títulos.
- `nested-cards`: o painel da ferramenta é a bancada e os grupos de ajuste são blocos dentro dela, como numa aplicação. Não são cartões de conteúdo.
- `low-contrast` nas categorias do editor antes de abrir uma imagem: estão desabilitadas (opacidade 0,45), e controle desabilitado não entra na regra de contraste.
- `em-dash-overuse` no /style-guide/: o detector conta os nomes de token (`--bg`, `--text`) como travessão.
