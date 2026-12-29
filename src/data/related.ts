/**
 * "Próximo passo": três ferramentas sugeridas depois de usar cada página, com o motivo
 * no contexto dela. Aparece logo abaixo da ferramenta (RelatedTools.astro) e ajuda a
 * pessoa a seguir para a tarefa seguinte, além de ligar as páginas entre si.
 * O build falha se uma página ficar sem sugestões ou apontar para si mesma.
 */
import { pages, type PageKey } from './pages';

export interface RelatedItem { key: PageKey; text: string }

const r = (key: PageKey, text: string): RelatedItem => ({ key, text });

const related: Record<PageKey, RelatedItem[]> = {
  compress: [
    r('resize', 'Diminua a largura e a altura, não só o peso'),
    r('compress100kb', 'Precisa caber num limite? Escolha 100 KB, 200 KB ou 1 MB'),
    r('pdfFromImages', 'Junte as imagens comprimidas num PDF'),
  ],
  resize: [
    r('compress', 'Depois de redimensionar, reduza ainda mais os KB'),
    r('cropImage', 'Corte as bordas em vez de esticar a imagem'),
    r('upscaleImage', 'Precisa aumentar? Dobre a resolução com IA'),
  ],
  background: [
    r('bgProduct', 'Foto de produto com fundo branco, pronta para a loja'),
    r('bgDoc', 'Precisa de foto 3x4? Fundo branco e folha para imprimir'),
    r('upscaleImage', 'Foto pequena ou borrada? Melhore a qualidade com IA'),
  ],
  bgSwap: [
    r('background', 'Só quer o PNG transparente? Use o removedor de fundo'),
    r('bgDoc', 'Precisa de foto 3x4 com fundo branco?'),
    r('compress', 'Deixe a foto final mais leve para enviar'),
  ],
  bgProduct: [
    r('compress', 'Deixe as fotos leves para o anúncio carregar rápido'),
    r('watermarkImage', 'Proteja as fotos com a marca da loja'),
    r('bgLogo', 'Tire também o fundo do logo da loja'),
  ],
  bgDoc: [
    r('compress100kb', 'O formulário pede até 100 KB? Comprima a foto'),
    r('resumeBuilder', 'Monte o currículo em PDF com a foto'),
    r('bgSwap', 'Quer outro fundo? Troque por cor, degradê ou imagem'),
  ],
  bgLogo: [
    r('svgToPng', 'O logo está em SVG? Converta para PNG'),
    r('pngToIco', 'Transforme o logo em favicon do site'),
    r('pngToSvg', 'Precisa do logo em vetor? Converta para SVG'),
  ],
  pngToJpg: [
    r('compress', 'Reduza o peso do JPG que você acabou de gerar'),
    r('pngToPdf', 'Transforme os PNG num PDF, sem converter antes'),
    r('pngToWebp', 'Para sites, WebP fica ainda menor que JPG'),
  ],
  webpToJpg: [
    r('compress', 'Diminua o peso do JPG'),
    r('webpToPng', 'Precisa de fundo transparente? Use PNG'),
    r('pdfFromImages', 'Junte as imagens num PDF'),
  ],
  webpToPng: [
    r('compress', 'O PNG ficou pesado? Comprima sem perder a transparência'),
    r('webpToJpg', 'Sem transparência, JPG fica bem menor'),
    r('pngToIco', 'Transforme o PNG em favicon ICO'),
  ],
  rotateImage: [
    r('cropImage', 'Depois de endireitar, corte as bordas'),
    r('compress', 'Diminua o peso das fotos giradas'),
    r('pdfRotate', 'A foto está dentro de um PDF? Gire as páginas'),
  ],
  cropImage: [
    r('resize', 'Deixe o recorte numa medida exata em pixels'),
    r('background', 'Tire o fundo da imagem recortada'),
    r('compress', 'Diminua o peso antes de enviar'),
  ],
  resumeBuilder: [
    r('bgDoc', 'Foto com fundo branco para o currículo'),
    r('upscaleImage', 'Foto pequena ou borrada? Melhore com IA'),
    r('pdfMerge', 'Junte o currículo com certificados'),
  ],
  fotoDatada: [
    r('compress100kb', 'O sistema pede um limite? Deixe a foto em 500 KB ou 1 MB'),
    r('cropImage', 'Centralize o rosto antes de pôr a data'),
    r('heicToJpg', 'Foto do iPhone em HEIC? Converta para JPG'),
  ],
  watermarkImage: [
    r('compress', 'Diminua o peso das fotos marcadas'),
    r('resize', 'Padronize o tamanho de todas as fotos'),
    r('pdfWatermark', "Marca d'água em PDF também"),
  ],
  pngToSvg: [
    r('bgLogo', 'Tire o fundo do logo antes de vetorizar'),
    r('upscaleImage', 'Logo pequeno ou borrado? Melhore antes'),
    r('svgToPng', 'Já tem o SVG? Gere um PNG no tamanho que quiser'),
  ],
  svgToPng: [
    r('compress', 'Diminua o peso do PNG sem perder a transparência'),
    r('pngToSvg', 'O caminho inverso: vetorize um PNG em SVG'),
    r('svgToPdf', 'Precisa de PDF? Converta o SVG direto para PDF'),
  ],
  upscaleImage: [
    r('compress', 'Diminua o peso da imagem ampliada'),
    r('cropImage', 'Recorte a área que importa'),
    r('background', 'Tire o fundo da imagem'),
  ],
  blurImage: [
    r('cropImage', 'Corte o que não precisa aparecer'),
    r('watermarkImage', "Proteja a imagem com marca d'água"),
    r('compress', 'Diminua o peso antes de compartilhar'),
  ],
  heicToJpg: [
    r('compress', 'Diminua o peso das fotos do iPhone'),
    r('rotateImage', 'Foto de lado? Gire em lote'),
    r('pdfFromImages', 'Junte as fotos num PDF'),
  ],
  pngToIco: [
    r('svgToPng', 'Seu logo está em SVG? Converta para PNG primeiro'),
    r('background', 'Tire o fundo do logo antes'),
    r('cropImage', 'Deixe o logo quadrado'),
  ],
  gifMaker: [
    r('whatsappSticker', 'Transforme o GIF em figurinha do WhatsApp'),
    r('gifToMp4', 'Vai postar no Instagram? Converta para MP4'),
    r('compressGif', 'GIF pesado? Deixe o arquivo mais leve'),
  ],
  enhanceVideo: [
    r('compressVideo', 'Ficou pesado? Comprima antes de enviar'),
    r('videoToGif', 'Transforme um trecho em GIF'),
    r('upscaleImage', 'Melhore também as fotos com IA'),
  ],
  compressVideo: [
    r('videoToGif', 'Só um trecho curto? Transforme em GIF'),
    r('whatsappSticker', 'Faça uma figurinha com som para o WhatsApp'),
    r('compress', 'Diminua também as fotos antes de enviar'),
  ],
  videoToGif: [
    r('compressGif', 'GIF pesado? Deixe o arquivo mais leve'),
    r('whatsappSticker', 'Do mesmo vídeo, uma figurinha com som'),
    r('gifMaker', 'Monte um GIF com fotos, na ordem que quiser'),
  ],
  gifToMp4: [
    r('compressGif', 'Precisa continuar em GIF? Deixe mais leve'),
    r('gifMaker', 'Monte outro GIF com fotos, com texto por cima'),
    r('videoToGif', 'O caminho contrário: trecho de vídeo em GIF'),
  ],
  compressGif: [
    r('whatsappSticker', 'Transforme o GIF em figurinha do WhatsApp'),
    r('gifToMp4', 'MP4 fica ainda menor e o Instagram aceita'),
    r('gifMaker', 'Monte outro GIF com fotos, com texto por cima'),
  ],
  whatsappSticker: [
    r('gifMaker', 'Monte o GIF com fotos e texto antes'),
    r('videoToGif', 'O mesmo trecho de vídeo, em GIF'),
    r('compressGif', 'GIF muito pesado? Comprima primeiro'),
  ],
  jpgToPng: [
    r('background', 'Quer fundo transparente? Remova o fundo'),
    r('compress', 'O PNG ficou pesado? Comprima sem perdas visíveis'),
    r('pdfFromImages', 'Junte as imagens num PDF, sem converter antes'),
  ],
  pngToWebp: [
    r('compress', 'Compare WebP, PNG e JPG na mesma ferramenta'),
    r('resize', 'Para sites, ajuste também a largura'),
    r('webpToPng', 'Precisa voltar para PNG? Converta de volta'),
  ],
  jpgToWebp: [
    r('resize', 'Para sites, ajuste também a largura'),
    r('compress', 'Compare WebP, PNG e JPG na mesma ferramenta'),
    r('webpToJpg', 'Precisa voltar para JPG? Converta de volta'),
  ],
  compress100kb: [
    r('resize', 'Ainda não coube? Diminua as dimensões'),
    r('pdfCompress1mb', 'É um PDF? Comprima para caber em 1 MB'),
    r('fotoLattes', 'Foto do Currículo Lattes com até 70 KB'),
  ],
  fotoLattes: [
    r('lattesProofs', 'Vai disputar uma vaga? Junte os comprovantes'),
    r('background', 'Troque um fundo poluído por um liso'),
    r('resumeBuilder', 'Precisa do currículo comum? Monte em PDF'),
  ],
  lattesProofs: [
    r('pdfCompress', 'Passou do limite do edital? Comprima o PDF'),
    r('pdfMerge', 'Junte o currículo na frente dos comprovantes'),
    r('fotoLattes', 'Deixe a foto do Lattes com até 70 KB'),
  ],
  pdfMerge: [
    r('pdfCompress', 'O PDF juntado ficou grande? Comprima'),
    r('pdfNumber', 'Numere as páginas do arquivo final'),
    r('pdfOrganize', 'Reordene e exclua páginas'),
  ],
  pdfCompress: [
    r('pdfCompress1mb', 'Precisa caber em 1 MB? Defina o limite'),
    r('pdfSplit', 'Ainda grande? Divida em partes'),
    r('pdfRemove', 'Tire as páginas que não precisam ir'),
  ],
  pdfCompress1mb: [
    r('pdfSplit', 'Não coube? Divida o PDF em partes'),
    r('pdfRemove', 'Tire páginas para diminuir o arquivo'),
    r('compress100kb', 'É uma imagem? Comprima para 100 KB'),
  ],
  pdfFromImages: [
    r('pdfCompress', 'Fotos geram PDF pesado: comprima depois'),
    r('pdfMerge', 'Junte com outros PDFs'),
    r('pdfNumber', 'Numere as páginas'),
  ],
  pdfSplit: [
    r('pdfMerge', 'Junte as partes com outros PDFs'),
    r('pdfCompress', 'Diminua o tamanho de cada parte'),
    r('pdfToImages', 'Precisa da página como imagem? Converta para JPG'),
  ],
  pdfRemove: [
    r('pdfOrganize', 'Reordene as páginas que ficaram'),
    r('pdfNumber', 'Numere de novo as páginas'),
    r('pdfCompress', 'Diminua o tamanho do arquivo'),
  ],
  pdfRotate: [
    r('pdfOrganize', 'Gire só algumas e reordene arrastando'),
    r('pdfCrop', 'Corte as margens das páginas'),
    r('pdfCompress', 'Diminua o tamanho do arquivo'),
  ],
  pdfToImages: [
    r('compress', 'Diminua o peso das imagens geradas'),
    r('cropImage', 'Recorte só o trecho da página que importa'),
    r('pdfToText', 'Precisa do texto, não da imagem? Extraia o texto'),
  ],
  pdfWatermark: [
    r('pdfSign', 'Assine o documento'),
    r('pdfNumber', 'Numere as páginas'),
    r('pdfCompress', 'Diminua o tamanho do arquivo'),
  ],
  pdfNumber: [
    r('pdfMerge', 'Junte os arquivos antes de numerar'),
    r('pdfSign', 'Assine o documento'),
    r('pdfWatermark', "Marca d'água em todas as páginas"),
  ],
  pdfOrganize: [
    r('pdfNumber', 'Numere as páginas na nova ordem'),
    r('pdfMerge', 'Junte com outros PDFs'),
    r('pdfCompress', 'Diminua o tamanho do arquivo'),
  ],
  pdfCrop: [
    r('pdfRotate', 'Corrija a orientação das páginas'),
    r('pdfToImages', 'Transforme as páginas em JPG'),
    r('pdfCompress', 'Diminua o tamanho do arquivo'),
  ],
  pngToPdf: [
    r('pdfCompress', 'O PDF ficou pesado? Comprima'),
    r('pdfMerge', 'Junte com outros PDFs'),
    r('pngToJpg', 'Precisa das imagens em JPG? Converta'),
  ],
  svgToPdf: [
    r('svgToPng', 'Precisa do desenho como imagem? Converta para PNG'),
    r('pdfMerge', 'Junte o PDF com outros documentos'),
    r('pdfCompress', 'O PDF ficou pesado? Comprima'),
  ],
  pdfSign: [
    r('pdfMerge', 'Junte o documento assinado com anexos'),
    r('pdfCompress', 'Diminua o tamanho para enviar'),
    r('pdfFromImages', 'Tem o documento em foto? Transforme em PDF'),
  ],
  profilePhoto: [
    r('background', 'Tire o fundo antes de recortar em círculo'),
    r('upscaleImage', 'Foto pequena? Melhore a qualidade com IA'),
    r('editor', 'Ajuste cores e escreva na mesma imagem'),
  ],
  qrCode: [
    r('textOnImage', 'Escreva uma chamada ao lado do código'),
    r('pdfFromImages', 'Coloque o QR Code num PDF para imprimir'),
    r('resize', 'Deixe na medida exata da arte'),
  ],
  splitImage: [
    r('resize', 'Deixe a imagem na medida do carrossel antes de dividir'),
    r('joinImages', 'Faça o caminho contrário: junte fotos numa só'),
    r('compress', 'Diminua o peso das partes'),
  ],
  removeMetadata: [
    r('blurImage', 'Esconda rostos, placas e documentos que aparecem na foto'),
    r('compress', 'Deixe a foto limpa mais leve para enviar'),
    r('heicToJpg', 'Foto do iPhone em HEIC? Converta para JPG antes'),
  ],
  joinImages: [
    r('splitImage', 'Divida uma imagem larga para o carrossel'),
    r('textOnImage', 'Escreva um título sobre a montagem'),
    r('compress', 'Deixe a montagem leve para enviar'),
  ],
  textOnImage: [
    r('watermarkImage', "Precisa assinar várias fotos? Use a marca d'água"),
    r('cropImage', 'Corte as sobras antes de escrever'),
    r('editor', 'Recorte, ajuste e escreva na mesma tela'),
  ],
  editor: [
    r('background', 'Recorte em lote com IA, até 10 imagens'),
    r('compress', 'Deixe o resultado mais leve'),
    r('upscaleImage', 'Dobre a resolução antes de editar'),
  ],
  pdfFill: [
    r('pdfSign', 'Falta assinar? Desenhe a assinatura'),
    r('pdfCompress', 'Diminua o tamanho para enviar'),
    r('pdfMerge', 'Junte com os outros documentos'),
  ],
  pdfRedact: [
    r('pdfMetadata', 'Tire também autor e datas do arquivo'),
    r('pdfProtect', 'Coloque senha no documento'),
    r('pdfCompress', 'Diminua o tamanho para enviar'),
  ],
  pdfOcr: [
    r('pdfToText', 'Copie o texto do PDF'),
    r('pdfToMarkdown', 'Leve o texto para Markdown'),
    r('pdfCompress', 'Diminua o tamanho do PDF escaneado'),
  ],
  pdfScan: [
    r('pdfOcr', 'Deixe o texto do documento pesquisável'),
    r('pdfCompress', 'Diminua o tamanho para enviar'),
    r('pdfRedact', 'Cubra o CPF e outros dados antes de enviar'),
  ],
  pdfExtractImages: [
    r('pdfToImages', 'Quer a página inteira? Converta em JPG'),
    r('pdfToText', 'Copie também o texto do PDF'),
    r('pdfCompress', 'Diminua o tamanho do PDF'),
  ],
  pdfCompare: [
    r('pdfMerge', 'Junte as versões num arquivo só'),
    r('pdfToText', 'Copie o texto do PDF'),
    r('pdfSign', 'Conferiu? Assine o documento'),
  ],
  pdfFromHtml: [
    r('pdfCompress', 'Diminua o tamanho do PDF'),
    r('pdfNumber', 'Numere as páginas'),
    r('pdfMerge', 'Junte com outros PDFs'),
  ],
  pdfProtect: [
    r('pdfCompress', 'Vai enviar por e-mail? Comprima antes de proteger'),
    r('pdfMetadata', 'Apague autor e datas guardados no arquivo'),
    r('pdfWatermark', 'Marque as páginas como confidencial'),
  ],
  pdfUnlock: [
    r('pdfMerge', 'Agora dá para juntar com outros PDFs'),
    r('pdfToText', 'Copie o texto do PDF liberado'),
    r('pdfProtect', 'Coloque uma senha nova'),
  ],
  pdfRepair: [
    r('pdfCompress', 'Diminua o tamanho do arquivo recuperado'),
    r('pdfOrganize', 'Confira as páginas e tire as que vieram em branco'),
    r('pdfToImages', 'Salve as páginas como imagem por garantia'),
  ],
  pdfMetadata: [
    r('pdfProtect', 'Coloque senha antes de enviar'),
    r('removeMetadata', 'Fotos também guardam dados: limpe as imagens'),
    r('pdfCompress', 'Diminua o tamanho do arquivo'),
  ],
  pdfGray: [
    r('pdfNup', 'Imprima várias páginas em cada folha'),
    r('pdfCompress', 'Diminua o tamanho do arquivo'),
    r('pdfCrop', 'Corte as margens antes de imprimir'),
  ],
  pdfNup: [
    r('pdfGray', 'Imprima em preto e branco e gaste menos tinta'),
    r('pdfNumber', 'Numere as folhas'),
    r('pdfCompress', 'Diminua o tamanho do arquivo'),
  ],
  pdfResize: [
    r('pdfMerge', 'Junte com outros PDFs do mesmo tamanho'),
    r('pdfNumber', 'Numere as páginas'),
    r('pdfCrop', 'Corte as margens que sobraram'),
  ],
  pdfToMarkdown: [
    r('pdfToText', 'Prefere texto simples? Extraia em .txt'),
    r('pdfSplit', 'Salve só as páginas que importam'),
    r('pdfToImages', 'PDF escaneado? Converta as páginas em JPG'),
  ],
  pdfToText: [
    r('pdfToImages', 'PDF escaneado? Converta as páginas em JPG'),
    r('pdfSplit', 'Salve só as páginas que importam'),
    r('pdfCompress', 'Diminua o tamanho do PDF'),
  ],
};

for (const [key, items] of Object.entries(related) as [PageKey, RelatedItem[]][]) {
  if (!items.length) throw new Error(`related.ts: ${key} sem sugestões`);
  for (const item of items) {
    if (item.key === key) throw new Error(`related.ts: ${key} sugere a si mesma`);
    if (!pages[item.key]) throw new Error(`related.ts: ${key} sugere página inexistente ${item.key}`);
  }
}
for (const key of Object.keys(pages) as PageKey[]) {
  if (!related[key]) throw new Error(`related.ts: ${key} sem sugestões`);
}

export function relatedFor(path: string): RelatedItem[] {
  const key = (Object.keys(pages) as PageKey[]).find((k) => pages[k].path === path);
  return key ? related[key] : [];
}
