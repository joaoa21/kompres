/**
 * Ilustrações das ferramentas e a galeria "O que você quer fazer?".
 *
 * Cada página tem uma ilustração (`artFor`) que mostra, com as fotos de exemplo de
 * /img/exemplo, o que a ferramenta faz: aparece no topo da página (Hero.astro), no
 * "Próximo passo" e nos cartões da galeria (ToolsGallery.astro). O desenho de cada
 * `kind` está em ToolArt.astro. O build falha se uma página ficar sem ilustração.
 */
import { pages, tagOf, type PageKey } from './pages';

type ArtKind =
  | 'compress' | 'resize' | 'upscale' | 'background' | 'crop' | 'rotate' | 'blur' | 'watermark'
  | 'convert' | 'svg' | 'favicon' | 'gif' | 'imgToPdf' | 'pdfToImg' | 'pdfToText' | 'pdfCompress'
  | 'circle' | 'qr' | 'grid' | 'collage' | 'text' | 'editor'
  | 'merge' | 'split' | 'organize' | 'remove' | 'pdfRotate' | 'sign' | 'number' | 'pdfWatermark' | 'pdfCrop' | 'resume' | 'proofs' | 'vector' | 'videoGif';

export interface Art {
  kind: ArtKind;
  /** Rótulos da ilustração (formato ou tamanho de antes e depois). */
  from?: string;
  to?: string;
  /** Botão de tocar sobre a foto: o arquivo é um vídeo. */
  play?: boolean;
  /** Par de fotos (antes e recorte) da ilustração de remover fundo; sem isso, o retrato. */
  photo?: 'produto' | 'logo';
  /** Frase curta sob a ilustração no topo da página: o que a ferramenta faz, sem termos técnicos. */
  caption: string;
}

const a = (kind: ArtKind, caption: string, from?: string, to?: string): Art => ({ kind, caption, from, to });

export const artFor: Record<PageKey, Art> = {
  compress: a('compress', 'A foto continua igual aos olhos, mas o arquivo fica bem menor.'),
  compress100kb: a('compress', 'Você diz o limite e a imagem sai dentro dele.', '2,4 MB', '100 KB'),
  fotoLattes: a('compress', 'A foto sai no tamanho que o Lattes aceita.', '1,8 MB', '70 KB'),
  resize: a('resize', 'A imagem inteira, só que na medida que você precisa.'),
  upscaleImage: a('upscale', 'A IA dobra a resolução e devolve a nitidez.'),
  background: a('background', 'A IA separa a pessoa ou o produto e apaga o resto.'),
  bgSwap: a('background', 'A IA recorta a pessoa e você escolhe o que fica atrás.'),
  bgProduct: { ...a('background', 'O produto sai centralizado sobre fundo branco.'), photo: 'produto' },
  bgDoc: a('background', 'Sai o fundo da foto e entra o branco, na proporção 3x4.'),
  bgLogo: { ...a('background', 'O fundo do logo some e fica só o desenho.'), photo: 'logo' },
  cropImage: a('crop', 'Fica só a parte da imagem que você escolher.'),
  rotateImage: a('rotate', 'A foto que saiu deitada volta para a posição certa.'),
  blurImage: a('blur', 'Você marca a área e ela fica ilegível.'),
  watermarkImage: a('watermark', 'Seu nome ou logo por cima das fotos.'),
  fotoDatada: a('watermark', 'A data em que a foto foi tirada, escrita na própria foto.', undefined, '07/12/2026'),
  heicToJpg: a('convert', 'A foto do iPhone passa a abrir em qualquer lugar.', 'HEIC', 'JPG'),
  pngToJpg: a('convert', 'A mesma imagem, em um formato mais leve e aceito em todo lugar.', 'PNG', 'JPG'),
  jpgToPng: a('convert', 'A mesma imagem, em PNG, sem nova perda de qualidade.', 'JPG', 'PNG'),
  webpToJpg: a('convert', 'A imagem WebP vira um JPG que qualquer programa abre.', 'WebP', 'JPG'),
  webpToPng: a('convert', 'A imagem WebP vira PNG e mantém a transparência.', 'WebP', 'PNG'),
  pngToWebp: a('convert', 'A mesma imagem, bem mais leve para sites.', 'PNG', 'WebP'),
  jpgToWebp: a('convert', 'A mesma foto, bem mais leve para sites.', 'JPG', 'WebP'),
  svgToPng: a('svg', 'O desenho vetorial vira uma imagem comum, na largura que quiser.'),
  pngToIco: a('favicon', 'Sua imagem vira o ícone que aparece na aba do site.'),
  gifMaker: a('gif', 'Várias fotos em sequência viram uma animação.'),
  gifToMp4: a('convert', 'O GIF vira um vídeo curto, bem mais leve.', 'GIF', 'MP4'),
  compressGif: a('compress', 'O mesmo GIF, com bem menos KB.', '4,8 MB', '1,2 MB'),
  whatsappSticker: a('convert', 'O vídeo vira figurinha animada para o WhatsApp.', 'MP4', 'WEBP'),
  enhanceVideo: { ...a('upscale', 'A IA dobra a resolução e limpa os contornos.'), play: true },
  compressVideo: { ...a('compress', 'O mesmo vídeo, leve o bastante para enviar.', '48 MB', '9 MB'), play: true },
  videoToGif: a('videoGif', 'Você escolhe um trecho do vídeo e ele vira um GIF.', 'MP4', 'GIF'),
  profilePhoto: a('circle', 'A foto fica redonda, pronta para o perfil.'),
  qrCode: a('qr', 'Um link ou texto vira um código para apontar a câmera.'),
  splitImage: a('grid', 'Uma imagem larga vira as páginas do carrossel.'),
  joinImages: a('collage', 'Duas ou mais fotos viram uma só.'),
  textOnImage: a('text', 'Você escreve por cima da foto.'),
  removeMetadata: a('compress', 'A foto fica igual; saem a localização, a data e os dados do aparelho.', 'Com GPS', 'Sem GPS'),
  editor: a('editor', 'Recortar, ajustar, escrever e trocar o fundo, sem sair da tela.'),
  pdfMerge: a('merge', 'Vários arquivos viram um PDF só, na ordem que você escolher.'),
  pdfSplit: a('split', 'Você salva só as páginas que interessam.'),
  pdfRemove: a('remove', 'As páginas que sobram saem do arquivo.'),
  pdfRotate: a('pdfRotate', 'As páginas que vieram de lado ficam em pé.'),
  pdfOrganize: a('organize', 'Arraste as páginas para mudar a ordem.'),
  pdfCompress: a('pdfCompress', 'O mesmo PDF, leve o bastante para enviar.', '8 MB', '1,2 MB'),
  pdfCompress1mb: a('pdfCompress', 'O PDF sai dentro do limite que o site exige.', '8 MB', '1 MB'),
  pdfFromImages: a('imgToPdf', 'Fotos e documentos fotografados viram páginas de um PDF.', 'JPG'),
  pngToPdf: a('imgToPdf', 'As imagens PNG viram páginas de um PDF.', 'PNG'),
  svgToPdf: a('imgToPdf', 'O desenho SVG vira uma página de PDF.', 'SVG'),
  pdfToImages: a('pdfToImg', 'Cada página do PDF vira uma imagem.', undefined, 'JPG'),
  pdfToText: a('pdfToText', 'O texto de dentro do PDF, pronto para copiar.'),
  pngToSvg: a('vector', 'Os pixels viram formas lisas, que ampliam sem serrilhar. Coruja do Twemoji (CC BY 4.0).', 'PNG', 'SVG'),
  resumeBuilder: a('resume', 'Seus dados viram um currículo em PDF, pronto para enviar.'),
  lattesProofs: a('proofs', 'Certificados e diplomas viram um PDF só, com índice e números.'),
  pdfSign: a('sign','Desenhe sua assinatura e coloque onde precisar.'),
  pdfNumber: a('number', 'Cada página ganha o seu número.'),
  pdfWatermark: a('pdfWatermark', 'Um texto ou logo atravessa todas as páginas.'),
  pdfCrop: a('pdfCrop', 'As margens em branco somem das páginas.'),
  pdfFill: a('number', 'O formulário sai preenchido, sem imprimir.', undefined, 'Nome: Ana'),
  pdfRedact: a('number', 'O dado tarjado sai do arquivo, não só da vista.', undefined, 'Tarjado'),
  pdfOcr: a('number', 'O PDF escaneado passa a aceitar busca e cópia.', undefined, 'Pesquisável'),
  pdfScan: a('number', 'A foto sai com papel branco, como de scanner.', undefined, 'Digitalizado'),
  pdfExtractImages: a('pdfToImg', 'As fotos de dentro do PDF, cada uma num arquivo.'),
  pdfCompare: a('number', 'O que saiu e o que entrou, página a página.', undefined, 'Diferenças'),
  pdfFromHtml: a('number', 'A página HTML em folhas A4.', undefined, 'HTML'),
  pdfProtect: a('number', 'O PDF só abre para quem tem a senha.', undefined, 'Com senha'),
  pdfUnlock: a('number', 'O PDF passa a abrir sem pedir senha.', undefined, 'Sem senha'),
  pdfRepair: a('number', 'O arquivo com erro volta a abrir.', undefined, 'Reparado'),
  pdfMetadata: a('number', 'Autor, programa e datas saem do arquivo.', undefined, 'Sem autor'),
  pdfGray: a('number', 'As páginas coloridas saem em tons de cinza.', undefined, 'P&B'),
  pdfNup: a('organize', 'Várias páginas dividem a mesma folha.'),
  pdfResize: a('number', 'Todas as páginas ficam do mesmo tamanho.', undefined, 'A4'),
  pdfToMarkdown: a('pdfToText', 'O texto do PDF com títulos e listas marcados.'),
};

const missingArt = (Object.keys(pages) as PageKey[]).filter((key) => !artFor[key]);
if (missingArt.length) throw new Error(`gallery.ts: sem ilustração para ${missingArt.join(', ')}`);

export function artForPath(path: string): Art | undefined {
  const key = (Object.keys(pages) as PageKey[]).find((k) => pages[k].path === path);
  return key ? artFor[key] : undefined;
}

export interface GalleryCard {
  key: PageKey;
  href: string;
  label: string;
  description: string;
  art: Art;
  /** Etiqueta ao lado do nome: Beta (em teste) ou Parceiro (site parceiro). */
  tag?: string;
  /** Palavras que a pessoa pode digitar na busca (além do nome e da descrição). */
  search: string;
}

const card = (key: PageKey, label: string, description: string, keywords: string): GalleryCard =>
  ({ key, href: pages[key].path, label, description, art: artFor[key], tag: tagOf(pages[key]), search: `${label} ${description} ${keywords}` });

/** Seções pelo que a pessoa quer fazer, e não por tipo de arquivo. */
export const gallery: { id: string; title: string; text: string; cards: GalleryCard[] }[] = [
  {
    id: 'ia', title: 'Com inteligência artificial', text: 'A IA roda no seu aparelho: nada é enviado.',
    cards: [
      card('background', 'Remover fundo', 'Recorte com IA e fundo novo', 'tirar fundo transparente sem fundo png recortar produto ia apagar trocar fundo branco'),
      card('bgSwap', 'Trocar fundo de foto', 'Branco, outra cor, degradê ou imagem', 'mudar trocar fundo foto colocar fundo branco cenario outro fundo ia'),
      card('bgProduct', 'Foto de produto com fundo branco', 'Quadrada e centralizada para a loja', 'produto fundo branco mercado livre shopee loja virtual marketplace anuncio quadrada'),
      card('bgDoc', 'Foto 3x4', 'Fundo branco e folha para imprimir', 'foto 3x4 documento curriculo fundo branco imprimir folha 10x15 a4 celular'),
      card('bgLogo', 'Logo com fundo transparente', 'PNG sem fundo, rente ao desenho', 'logo sem fundo transparente png logotipo marca tirar fundo branco'),
      card('upscaleImage', 'Melhorar qualidade com IA', 'Foto pequena ou borrada fica nítida', 'aumentar qualidade resolucao nitidez borrada pixelada ampliar hd 4k upscale melhorar foto'),
      card('enhanceVideo', 'Melhorar vídeo', 'Mais resolução e nitidez com IA', 'aumentar qualidade resolucao nitidez video borrado antigo whatsapp hd 4k 1080p upscale mp4 mov ia'),
    ],
  },
  {
    id: 'leve', title: 'Deixar o arquivo mais leve', text: 'Para enviar por WhatsApp, e-mail ou caber num formulário.',
    cards: [
      card('compress', 'Comprimir imagem', 'A mesma foto, com muito menos KB', 'diminuir reduzir tamanho peso foto leve kb mb otimizar compactar whatsapp email'),
      card('compress100kb', 'Comprimir até um limite', 'Deixe com 100 KB, 200 KB ou 1 MB', 'diminuir reduzir limite maximo formulario inscricao concurso 50kb 100kb 200kb 500kb'),
      card('resize', 'Redimensionar', 'Mude a largura e a altura da foto', 'tamanho pixels medida dimensao largura altura diminuir aumentar 1080 instagram'),
      card('compressVideo', 'Comprimir vídeo', 'O mesmo vídeo, com menos MB', 'diminuir reduzir tamanho peso video mp4 mov leve compactar whatsapp email mb celular iphone'),
      card('pdfCompress', 'Comprimir PDF', 'Reduza o PDF para enviar sem erro', 'diminuir reduzir tamanho peso leve compactar mb email'),
    ],
  },
  {
    id: 'editar', title: 'Editar a foto', text: 'Arrume a imagem antes de publicar ou enviar.',
    cards: [
      card('editor', 'Editor de fotos', 'Recorte, filtros, texto e retoque', 'editar foto ajustar brilho contraste filtro tudo junto clarear dentes suavizar pele mancha'),
      card('cropImage', 'Recortar', 'Corte as sobras ou use medidas prontas', 'cortar crop 3x4 quadrado perfil proporcao'),
      card('rotateImage', 'Girar e espelhar', 'Endireite a foto que saiu deitada', 'virar rotacionar inverter deitada de lado cabeca para baixo espelho'),
      card('blurImage', 'Desfocar', 'Esconda rostos, placas e dados pessoais', 'borrar pixelar censurar esconder rosto placa cpf documento tarja'),
      card('removeMetadata', 'Remover metadados', 'Apague localização, data e dados da câmera', 'exif gps localizacao metadados dados privacidade apagar tirar limpar camera data ia iptc xmp'),
      card('watermarkImage', "Marca d'água", 'Assine suas fotos com texto ou logo', 'logo assinatura nome copyright proteger foto'),
      card('profilePhoto', 'Foto de perfil redonda', 'Recorte circular para WhatsApp e redes', 'circulo circular redondo avatar perfil whatsapp instagram linkedin'),
      card('textOnImage', 'Texto em imagem', 'Escreva por cima da foto', 'escrever frase legenda titulo meme letras'),
    ],
  },
  {
    id: 'formato', title: 'Trocar o formato', text: 'Quando o site, o programa ou o celular não aceita o arquivo.',
    cards: [
      card('heicToJpg', 'Foto do iPhone para JPG', 'Abra fotos HEIC em qualquer lugar', 'heic heif iphone apple converter nao abre'),
      card('pngToJpg', 'PNG para JPG', 'Imagem mais leve e aceita em todo lugar', 'converter jpeg formato transformar'),
      card('webpToJpg', 'WebP para JPG', 'Para quando o programa não abre WebP', 'converter jpeg formato transformar nao abre'),
      card('svgToPng', 'SVG para PNG', 'Desenho vetorial vira imagem comum', 'converter vetor logo'),
      card('pngToSvg', 'PNG para SVG', 'Vetorize logos e desenhos', 'vetorizar vetor vetorizacao imagem jpg para svg logo cricut silhouette laser corel illustrator dxf eps'),
      card('pngToIco', 'Favicon (ICO)', 'O ícone que aparece na aba do site', 'icone site ico aba'),
      card('gifMaker', 'Criar GIF', 'Várias fotos viram uma animação', 'gif animado animacao fotos juntar'),
      card('videoToGif', 'Vídeo para GIF', 'Escolha um trecho e baixe animado', 'mp4 mov webm converter video em gif transformar animado trecho'),
      card('whatsappSticker', 'Figurinha para WhatsApp', 'Vídeo, GIF ou foto, com ou sem som', 'figurinha com som figurinha com audio sticker whatsapp animada video gif foto webp fazer criar'),
      card('gifToMp4', 'GIF para MP4', 'Vídeo para Instagram e status', 'gif em mp4 video converter instagram tiktok reels status transformar'),
      card('compressGif', 'Comprimir GIF', 'Mesmo GIF, arquivo mais leve', 'gif pesado reduzir diminuir tamanho otimizar compactar kb mb'),
      card('qrCode', 'Gerador de QR Code', 'Link, texto ou Wi-Fi vira código', 'qrcode qr codigo link wifi whatsapp pix cardapio'),
      card('pdfFromImages', 'Imagens para PDF', 'Fotos e documentos escaneados num PDF', 'jpg png foto para pdf converter transformar escanear documento'),
      card('pdfToImages', 'PDF para imagens', 'Cada página vira uma foto JPG ou PNG', 'converter pdf em jpg png foto transformar'),
      card('pdfExtractImages', 'Extrair imagens de PDF', 'Salve as fotos e figuras do PDF', 'extrair tirar salvar imagens fotos figuras do pdf png jpg'),
      card('pdfCompare', 'Comparar PDFs', 'Veja o que mudou entre duas versões', 'comparar diferencas diff versoes contrato alteracoes'),
      card('pdfFromHtml', 'HTML para PDF', 'Arquivo ou código HTML em PDF', 'html htm pagina web site codigo converter pdf'),
      card('pdfToText', 'PDF para texto', 'Copie o texto de dentro do PDF', 'extrair copiar texto txt word'),
      card('pdfToMarkdown', 'PDF para Markdown', 'Texto com títulos e listas, para IA', 'md markdown chatgpt claude ia notas obsidian notion converter'),
    ],
  },
  {
    id: 'montar', title: 'Montar e dividir', text: 'Para carrossel, antes e depois e montagens.',
    cards: [
      card('splitImage', 'Dividir para carrossel', 'Uma imagem vira várias partes iguais', 'cortar dividir partes carrossel instagram grade 3x3 panorama feed'),
      card('joinImages', 'Juntar imagens', 'Lado a lado, empilhadas ou em grade', 'unir colar colagem montagem antes e depois lado a lado combinar'),
    ],
  },
  {
    id: 'pdf', title: 'Arrumar um PDF', text: 'Junte, separe, assine e organize sem instalar nada.',
    cards: [
      card('pdfMerge', 'Juntar PDF', 'Vários arquivos viram um só', 'unir combinar mesclar juntar arquivos'),
      card('pdfSplit', 'Extrair ou dividir', 'Salve só as páginas que interessam', 'separar dividir extrair paginas cortar'),
      card('pdfOrganize', 'Organizar páginas', 'Arraste para mudar a ordem', 'ordem reordenar mover paginas'),
      card('pdfRemove', 'Remover páginas', 'Tire o que não precisa ir junto', 'excluir apagar deletar tirar paginas'),
      card('pdfRotate', 'Girar PDF', 'Endireite páginas que vieram de lado', 'virar rotacionar deitado de lado'),
      card('resumeBuilder', 'Criar currículo', 'Preencha e baixe pronto em PDF', 'curriculo cv modelo fazer montar emprego vaga primeiro emprego com foto simples pdf'),
      card('lattesProofs', 'Comprovantes do Lattes', 'Certificados em um PDF numerado', 'lattes comprovante certificado diploma mestrado doutorado edital indice curriculo'),
      card('pdfSign', 'Assinar PDF', 'Desenhe a assinatura e coloque na página', 'assinatura assinar contrato documento rubrica'),
      card('pdfFill', 'Preencher PDF', 'Escreva nome, CPF e datas na página', 'escrever digitar preencher formulario ficha editar texto x marcar'),
      card('pdfRedact', 'Tarjar PDF', 'Cubra CPF e dados e apague o texto de baixo', 'tarja ocultar esconder censurar anonimizar cpf dados sensiveis lgpd riscar'),
      card('pdfOcr', 'OCR de PDF', 'Deixe o PDF escaneado pesquisável', 'ocr reconhecer texto escaneado digitalizado pesquisavel copiar selecionar imagem em texto'),
      card('pdfScan', 'Digitalizar para PDF', 'Foto do documento com cara de scanner', 'escanear scanner digitalizar foto documento rg cnh frente verso celular camera'),
      card('pdfNumber', 'Numerar páginas', 'Coloque o número em cada página', 'numeracao numero pagina rodape'),
      card('pdfWatermark', "Marca d'água no PDF", 'Texto ou logo em todas as páginas', 'confidencial carimbo logo rascunho'),
      card('pdfCrop', 'Recortar margens', 'Tire as bordas brancas das páginas', 'cortar margem borda'),
      card('pdfProtect', 'Proteger com senha', 'Só abre quem tem a senha', 'senha proteger criptografar bloquear trancar seguranca'),
      card('pdfUnlock', 'Desbloquear PDF', 'Tire a senha de um PDF seu', 'tirar remover senha desbloquear destravar liberar copiar imprimir'),
      card('pdfRepair', 'Reparar PDF', 'Recupere um arquivo que não abre', 'corrompido danificado erro nao abre recuperar consertar'),
      card('pdfMetadata', 'Remover metadados', 'Apague autor, programa e datas', 'metadados autor propriedades privacidade limpar'),
      card('pdfGray', 'Preto e branco', 'Tons de cinza para gastar menos tinta', 'cinza pb preto branco monocromatico imprimir tinta'),
      card('pdfNup', 'Páginas por folha', '2, 4 ou mais páginas em cada folha', 'varias paginas por folha slides apostila imprimir 2 em 1 economizar papel'),
      card('pdfResize', 'Ajustar para A4', 'Todas as páginas no mesmo tamanho', 'a4 carta oficio tamanho redimensionar padronizar folha'),
    ],
  },
];
