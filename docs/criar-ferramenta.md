# Como criar uma ferramenta no Kompres

Projeto: `C:\Users\joaoa\OneDrive\Área de Trabalho\Arquivos\Dev\kompres` — Astro 7 estático, ferramentas de imagem e PDF que rodam 100% no navegador (nada é enviado a servidor). Idioma de interface, textos e comentários: **português do Brasil**. Leia `CONTEXTO.md` antes.

## Peças compartilhadas
- `src/components/ToolSection.astro` (caixa da ferramenta) e `src/components/DropZone.astro` (área de upload). Toda ferramenta usa os dois; as opções estão no topo de cada arquivo.
- `src/data/pages.ts` (registro: título, descrição, `path`, `updated`), `src/data/tools.ts` (nome curto e categoria; `ToolKey` = chave de `pages`), `src/data/gallery.ts` (ilustração e cartão da galeria), `src/data/og.ts`, `src/layouts/Base.astro`, `src/layouts/CompressorPage.astro`, `src/scripts/app.ts`, `public/css/style.css`, `public/css/gallery.css`, `public/js/journey.js`, `public/js/input.js`, `public/js/png-client.js`, `public/js/theme.js`. São compartilhados por todas as ferramentas: mexa neles só quando a mudança vale para todas.
- Antes de criar a página, registre a rota em `src/data/pages.ts`, o cartão (com categoria) em `src/data/tools.ts`, a ilustração em `artFor` e o cartão numa seção de `gallery` em `src/data/gallery.ts` (ilustração nova: um `kind` em `ToolArt.astro` + CSS em `gallery.css`), e o texto da imagem de compartilhamento em `src/data/og.ts`. Sitemap, `llms.txt`, imagem OG e links "Todas as ferramentas" saem daí sozinhos.
- Valide com `node --check arquivo.js`, `npm run lint` (recusa fonte, espaço, raio e cor fora dos tokens), `npm run build` e teste no navegador com arquivos gerados na própria página (canvas ou `PDFLib`, injetados num `DataTransfer` atribuído a `input.files`).

## Como uma ferramenta funciona
- Script em `public/js/<nome>.js`: `kompres.register('<nome>', (signal, document) => { ... })`. `document` é um Proxy restrito à página (use `document.getElementById`/`querySelector`); `signal` aborta ao navegar para outra página: todo listener em `document`/`window` recebe `{ signal }`, e no `signal.addEventListener('abort', ...)` libere object URLs, bitmaps, workers.
- Entrada de arquivos: `kompres.fileDrop({ signal, document, zone, onFiles })` (arrastar em qualquer ponto e colar com Ctrl+V) + o `<input type="file">` dentro da `.drop-zone`. Arquivo não suportado → mensagem em `.tool-status` (`hidden` quando vazio).
- PNG sem perdas otimizado: `await kompres.pngFromCanvas(canvas, 1)`. JPEG: `canvas.toBlob(cb, 'image/jpeg', q)` sobre fundo branco. Decodifique imagens com `createImageBitmap(file, { imageOrientation: 'from-image' })` (respeita EXIF).
- Funções comuns em `public/js/shared.js` (já carregado em todas as páginas): `formatBytes`, `formatNumber`, `clamp`, `escapeHtml`, `decodeImage`, `canvasToBlob`, `downloadBlob` e `statusOf(linha)`, que devolve o `setStatus`. Pegue com `const { formatBytes, clamp } = kompres;` no começo da ferramenta e não escreva outra versão.
- Lote de imagens, uma por vez: `kompres.batch` (`public/js/batch.js`, incluído na página antes do script da ferramenta). Cuida da fila, de refazer quando o ajuste muda, de remover no meio e de liberar a memória. Modelo: `resizer.js`. O compressor tem fila própria por causa do Cancelar e do modo tamanho máximo.
- Arrastar cartões para reordenar: `kompres.reorder` (`public/js/reorder.js`, também incluído na página). Modelo: `join-images.js`.
- Download em lote: use `kompres.downloads` (`public/js/downloads.js`, já carregado em todas as páginas). `const dl = kompres.downloads.attach({ signal, button, onPick: () => baixar() })` cria a setinha com as formas (Baixar todas, Salvar numa pasta, ZIP); no `updateUI`, `dl.update(quantidade)` ajusta o texto; para baixar, `await kompres.downloads.saveFiles([{ name, blob }], { zipName })`. O JSZip carrega sozinho só quando alguém pede um ZIP (não ponha a tag na página); para um ZIP próprio, use `const JSZip = await kompres.downloads.loadZip()`.
- Bibliotecas externas: só de `cdnjs.cloudflare.com` ou `cdn.jsdelivr.net/npm/` com **versão exata** (confira que existe: `curl -sI <url>` deve dar 200). Carregue sob demanda quando for pesada.
- Elementos que mostram nome de arquivo do usuário levam `data-ah-mask` (privacidade do analytics).
- Nomes no analytics (cartão "Mais clicados" do Trackik): botões só com ícone precisam de `aria-label`, campos de `<label for>`; onde o texto não serve (rótulo com valor, como "Intensidade 50%"; botões gerados dentro de `data-ah-mask`), use `data-ah-label="Nome"`. A `.tool-side`, a `.tool-main` e a `.tool-section` já levam `data-ah-label` (copie da página modelo).

## Página (`src/pages/.../index.astro`)
Use como modelo `src/pages/girar/index.astro` (ferramenta de imagem em lote) ou `src/pages/recortar/index.astro` (editor de uma imagem). Estrutura obrigatória:

```astro
<Base page={pages.CHAVE} section="image|pdf" tool="<nome>" styles={['/css/<nome>.css?v=1']}>
  <Hero title="..." highlight="..." text="..." />            <!-- único h1; a ilustração ao lado vem de gallery.ts -->
  <ToolSection heading="..." intro="...">                    <!-- caixa, cabeçalho e as duas colunas -->
    <Fragment slot="side">                                   <!-- coluna esquerda no desktop -->
      <div class="controls page-inner">  ...control-group...  </div>
      <div class="action-bar page-inner"> botão .btn.btn-primary + .btn.btn-outline </div>
      <!-- muitos ajustes: .action-bar.is-pinned prende a barra embaixo da tela; p.action-meta mostra o dado do resultado sob o botão -->
    </Fragment>

    <p class="tool-status page-inner" id="..." role="status" aria-live="polite" hidden></p>
    <DropZone id="..." inputId="..." accept="..." multiple label="Selecionar imagens para ..." title="Arraste as imagens aqui" formats="PNG, WebP, JPEG" />
    <!-- Lote: <div class="image-grid page-inner" data-ah-mask></div> com cartões .image-card (ver girar).
         Editor de um arquivo: <div class="tool-stage page-inner" hidden> ... </div>; tire o hidden quando o arquivo carregar. -->
  </ToolSection>
  <Guide title="Como ..." current={pages.CHAVE.path} faqs={[ 5 a 6 perguntas úteis e específicas; HTML permitido com links internos ]} />
  <script slot="scripts" is:inline src="/js/<nome>.js?v=1"></script>
</Base>
```
- O CSS compartilhado já faz: no desktop (≥901px) duas colunas (ajustes à esquerda, pré-visualização grande à direita); no celular uma coluna. Quando há `.image-grid > *` ou `.tool-stage:not([hidden])`, a área de arrastar vira um botão "+" verde e a coluna da direita vira um "palco". Não recrie isso.
- Classes prontas em `style.css`: `.control-group` (com `<label>`), `.format-toggle` + `.fmt-btn` (rádios dentro de `label.fmt-btn`), `.field-hint`, `.btn`, `.btn-primary`, `.btn-outline`, `.image-grid`, `.image-card`, `.card-thumb-wrap`, `.card-thumb`, `.card-body`, `.card-name`, `.card-remove`, `.card-download`, `.stats-bar`, `.hidden`. `input[type=range]` já é estilizado (o preenchimento verde é automático).
- Processamento automático ao soltar os arquivos e ao mudar ajustes (quando fizer sentido), como em `public/js/rotate.js` / `resizer.js`.
- CSS próprio em `public/css/<nome>.css`, só variáveis de tema (`--bg --surface --surface2 --border --border-hover --accent --accent-dim --text --muted`); destaque como texto ou borda: `--accent-text`, que já troca com o tema. Precisa funcionar no celular (≤768px) e sem rolagem horizontal.
- Acessibilidade: `aria-label` em botões só com ícone, foco visível, textos de status em `role="status"`.
- Sem bibliotecas além das indicadas na tarefa. Código limpo, comentários curtos em português explicando o porquê.

