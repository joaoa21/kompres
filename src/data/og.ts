/**
 * Texto das imagens de compartilhamento (Open Graph), uma por página.
 * As imagens são geradas no build por src/pages/og/[slug].png.ts.
 */
import { pages, type PageKey } from './pages';
import { icons } from './tools';

export interface OgCard {
  slug: string;
  headline: string;
  subline: string;
  icon: keyof typeof icons;
}

/** /pdf/girar/ → pdf-girar; / → inicio. */
export const ogSlug = (path: string) => path.replace(/^\/|\/$/g, '').replace(/\//g, '-') || 'inicio';

const cards: Record<PageKey, Omit<OgCard, 'slug'>> = {
  compress: { headline: 'Imagens e PDFs, direto no navegador', subline: 'Comprima, converta, recorte e edite. Grátis e sem enviar arquivos.', icon: 'shrink' },
  resize: { headline: 'Redimensionar imagens', subline: 'Por largura, altura, porcentagem ou medida exata, em lote.', icon: 'scaling' },
  bgSwap: { headline: 'Trocar fundo de foto', subline: 'A IA recorta e você escolhe: branco, outra cor, degradê ou uma imagem sua.', icon: 'eraser' },
  bgProduct: { headline: 'Foto de produto com fundo branco', subline: 'Centralizada e quadrada, pronta para o anúncio. Em lote e sem enviar arquivos.', icon: 'eraser' },
  bgDoc: { headline: 'Foto 3x4 online', subline: 'Fundo branco com IA e folha 10x15 ou A4 pronta para imprimir.', icon: 'eraser' },
  bgLogo: { headline: 'Logo com fundo transparente', subline: 'Tire o fundo do logo e baixe em PNG, cortado rente ao desenho.', icon: 'eraser' },
  background: { headline: 'Remover fundo', subline: 'Recorte com IA: PNG transparente ou fundo novo (branco, cor, degradê ou imagem).', icon: 'eraser' },
  rotateImage: { headline: 'Girar e espelhar imagens', subline: '90°, 180° ou espelho, em várias fotos de uma vez.', icon: 'flip' },
  cropImage: { headline: 'Recortar imagem', subline: 'Livre ou em 1:1, 4:5, 16:9 e outras proporções prontas.', icon: 'crop' },
  fotoDatada: { headline: 'Foto datada para concurso', subline: 'A data de hoje na própria foto, legível e no canto que você escolher.', icon: 'stamp' },
  watermarkImage: { headline: "Marca d'água em imagens", subline: 'Texto ou logo em várias fotos, com posição e opacidade.', icon: 'stamp' },
  pngToJpg: { headline: 'PNG para JPG', subline: 'Converta em lote, com ajuste de qualidade.', icon: 'convert' },
  webpToJpg: { headline: 'WebP para JPG', subline: 'JPG compatível com qualquer programa, em lote.', icon: 'convert' },
  webpToPng: { headline: 'WebP para PNG', subline: 'Mantém a transparência. Em lote e sem upload.', icon: 'convert' },
  pngToSvg: { headline: 'PNG para SVG', subline: 'Vetorize logos e desenhos com o Vetorik, ferramenta parceira do Kompres.', icon: 'penTool' },
  svgToPng: { headline: 'SVG para PNG', subline: 'Na largura que você escolher, com fundo transparente.', icon: 'convert' },
  upscaleImage: { headline: 'Melhorar qualidade da foto com IA', subline: 'Aumente a resolução em 2x ou 4x e recupere a nitidez, sem enviar a foto.', icon: 'sparkles' },
  blurImage: { headline: 'Desfocar imagem', subline: 'Desfoque ou pixele rostos, placas e dados de prints.', icon: 'blur' },
  heicToJpg: { headline: 'HEIC para JPG/PNG', subline: 'Fotos do iPhone em JPG, PNG ou WebP, em lote.', icon: 'phone' },
  pngToIco: { headline: 'Favicon ICO', subline: 'Ícone de site em vários tamanhos, a partir de PNG ou SVG.', icon: 'appWindow' },
  gifMaker: { headline: 'Criar GIF', subline: 'Junte fotos em um GIF animado, com ordem e velocidade.', icon: 'film' },
  gifToMp4: { headline: 'GIF para MP4', subline: 'O GIF vira vídeo para postar no Instagram e no status, bem mais leve.', icon: 'film' },
  compressGif: { headline: 'Comprimir GIF', subline: 'GIF mais leve escolhendo largura, cores e quadros, com o antes e depois.', icon: 'shrink' },
  whatsappSticker: { headline: 'Figurinha animada para WhatsApp', subline: 'GIF ou foto viram figurinha de 512 px, dentro do limite do WhatsApp.', icon: 'film' },
  enhanceVideo: { headline: 'Melhorar vídeo com IA', subline: 'Mais resolução e nitidez em vídeos pequenos ou comprimidos, sem enviar o vídeo.', icon: 'sparkles' },
  compressVideo: { headline: 'Comprimir vídeo', subline: 'MP4 e MOV com menos MB para o WhatsApp e o e-mail, sem enviar o vídeo.', icon: 'shrink' },
  videoToGif: { headline: 'Vídeo para GIF', subline: 'Escolha um trecho de até 15 segundos e baixe em GIF, sem enviar o vídeo.', icon: 'film' },
  jpgToPng: { headline: 'JPG para PNG', subline: 'Converta em lote, sem perder qualidade a cada edição.', icon: 'convert' },
  pngToWebp: { headline: 'PNG para WebP', subline: 'Imagens mais leves para sites, com transparência.', icon: 'convert' },
  compress100kb: { headline: 'Comprimir imagem para 100 KB', subline: 'Ou 50 KB, 200 KB, 1 MB: no limite do formulário, em um clique.', icon: 'shrink' },
  fotoLattes: { headline: 'Foto do Currículo Lattes', subline: 'Reduza para 70 KB sem enviar a foto a nenhum servidor.', icon: 'shrink' },
  jpgToWebp: { headline: 'JPG para WebP', subline: 'Fotos bem mais leves, sem perda visível.', icon: 'convert' },
  pdfMerge: { headline: 'Juntar PDF', subline: 'Vários PDFs em um só, na ordem que você quiser.', icon: 'merge' },
  pdfCompress: { headline: 'Comprimir PDF', subline: 'Reduza o tamanho mantendo o texto selecionável.', icon: 'fileDown' },
  pdfFromImages: { headline: 'JPG para PDF', subline: 'Transforme imagens em um PDF, com A4 e margem.', icon: 'images' },
  pdfCompress1mb: { headline: 'Comprimir PDF para 1 MB', subline: 'Para caber no limite de formulários e e-mails.', icon: 'fileDown' },
  pdfSplit: { headline: 'Dividir PDF', subline: 'Extraia páginas ou separe uma por arquivo.', icon: 'split' },
  pdfRemove: { headline: 'Remover páginas de PDF', subline: 'Apague só as páginas de que você não precisa.', icon: 'fileMinus' },
  pdfRotate: { headline: 'Girar PDF', subline: 'Corrija páginas de lado ou de cabeça para baixo.', icon: 'rotate' },
  pdfToImages: { headline: 'PDF para JPG', subline: 'Páginas em JPG ou PNG, até 200 DPI.', icon: 'fileImage' },
  pdfWatermark: { headline: "Marca d'água em PDF", subline: 'Texto ou imagem em todas as páginas ou só em algumas.', icon: 'stamp' },
  pdfNumber: { headline: 'Numerar páginas de PDF', subline: 'Escolha posição, formato e número inicial.', icon: 'hash' },
  pdfOrganize: { headline: 'Organizar PDF', subline: 'Reordene, gire e exclua páginas pelas miniaturas.', icon: 'grid' },
  pngToPdf: { headline: 'PNG para PDF', subline: 'Prints e imagens em um PDF, na ordem que quiser.', icon: 'images' },
  svgToPdf: { headline: 'SVG para PDF', subline: 'Logos e ilustrações em PDF, em alta resolução.', icon: 'images' },
  resumeBuilder: { headline: 'Criar currículo em PDF', subline: 'Preencha, veja a prévia e baixe. Grátis, sem cadastro e sem enviar seus dados.', icon: 'fileUser' },
  lattesProofs: { headline: 'Comprovantes do Lattes em um PDF', subline: 'Certificados e diplomas em um PDF único, com índice e numeração.', icon: 'fileText' },
  pdfSign: { headline: 'Assinar PDF', subline: 'Desenhe ou envie sua assinatura e posicione na página.', icon: 'pen' },
  profilePhoto: { headline: 'Foto de perfil redonda', subline: 'Recorte circular para WhatsApp, Instagram e LinkedIn.', icon: 'userCircle' },
  qrCode: { headline: 'Gerador de QR Code', subline: 'Link, texto, Wi-Fi ou WhatsApp, em PNG ou SVG, sem validade.', icon: 'qr' },
  splitImage: { headline: 'Dividir imagem para carrossel', subline: 'Partes iguais para o carrossel do Instagram ou grade 3x3.', icon: 'columns' },
  removeMetadata: { headline: 'Remover metadados de fotos', subline: 'Apague localização (GPS), data e dados da câmera, sem perder qualidade.', icon: 'shield' },
  joinImages: { headline: 'Juntar imagens', subline: 'Duas ou mais fotos em uma: lado a lado, empilhadas ou em grade.', icon: 'layout' },
  textOnImage: { headline: 'Texto em imagem', subline: 'Escreva sobre fotos com fonte, cor e contorno à sua escolha.', icon: 'type' },
  editor: { headline: 'Editor de fotos', subline: 'Recorte, filtros, texto, retoque de pele, remover fundo e melhorar com IA, tudo na mesma tela.', icon: 'sliders' },
  pdfToText: { headline: 'PDF para texto', subline: 'Copie ou baixe o texto do PDF em .txt.', icon: 'fileText' },
  pdfCrop: { headline: 'Recortar PDF', subline: 'Corte as margens de todas as páginas.', icon: 'crop' },
  pdfFill: { headline: 'Preencher PDF', subline: 'Escreva nome, CPF e datas direto na página.', icon: 'type' },
  pdfRedact: { headline: 'Tarjar PDF', subline: 'Cubra dados sensíveis e apague o texto de baixo.', icon: 'eyeOff' },
  pdfOcr: { headline: 'OCR de PDF', subline: 'Deixe o PDF escaneado pesquisável, no navegador.', icon: 'scanText' },
  pdfScan: { headline: 'Digitalizar para PDF', subline: 'A foto do documento vira PDF limpo, como de scanner.', icon: 'scanLine' },
  pdfExtractImages: { headline: 'Extrair imagens de PDF', subline: 'Salve as fotos e figuras de dentro do PDF.', icon: 'images' },
  pdfCompare: { headline: 'Comparar PDFs', subline: 'Veja o que mudou entre duas versões.', icon: 'columns2' },
  pdfFromHtml: { headline: 'HTML para PDF', subline: 'Arquivo ou código HTML em folhas A4.', icon: 'codeXml' },
  pdfProtect: { headline: 'Proteger PDF com senha', subline: 'Criptografia AES de 256 bits, sem enviar o arquivo.', icon: 'lock' },
  pdfUnlock: { headline: 'Desbloquear PDF', subline: 'Tire a senha de um PDF que você sabe abrir.', icon: 'lockOpen' },
  pdfRepair: { headline: 'Reparar PDF', subline: 'Recupere um arquivo que não abre ou dá erro.', icon: 'wrench' },
  pdfMetadata: { headline: 'Remover metadados de PDF', subline: 'Apague autor, programa e datas antes de enviar.', icon: 'tag' },
  pdfGray: { headline: 'PDF em preto e branco', subline: 'Tons de cinza para gastar menos tinta.', icon: 'contrast' },
  pdfNup: { headline: 'Várias páginas por folha', subline: '2, 4, 6, 9 ou 16 páginas em cada folha.', icon: 'grid' },
  pdfResize: { headline: 'Ajustar PDF para A4', subline: 'Todas as páginas no mesmo tamanho, sem cortar.', icon: 'scaling' },
  pdfToMarkdown: { headline: 'PDF para Markdown', subline: 'Texto com títulos e listas, pronto para IA.', icon: 'fileCode' },
};

export const ogCards: OgCard[] = (Object.keys(cards) as PageKey[]).map((key) => ({
  slug: ogSlug(pages[key].path),
  ...cards[key],
}));
