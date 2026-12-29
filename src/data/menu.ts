/**
 * Menus suspensos do cabeçalho ("Imagem", "Vídeo" e "PDF"): todas as páginas, em colunas por assunto,
 * a um clique de qualquer lugar do site. O build falha se uma página ficar fora do menu.
 */
import { pages, tagOf, type PageGroup, type PageKey } from './pages';
import { allTools, icons } from './tools';

interface MenuColumn { title: string; keys: PageKey[] }
interface Menu { key: PageGroup; label: string; columns: MenuColumn[] }

const menuKeys: Menu[] = [
  {
    key: 'image', label: 'Imagem',
    columns: [
      { title: 'Com IA', keys: ['background', 'upscaleImage'] },
      { title: 'Fundo da foto', keys: ['bgSwap', 'bgProduct', 'bgDoc', 'bgLogo'] },
      { title: 'Criar', keys: ['splitImage', 'joinImages', 'qrCode', 'gifMaker', 'whatsappSticker', 'pngToIco'] },
      { title: 'Otimizar', keys: ['compress', 'compress100kb', 'fotoLattes', 'resize', 'compressGif'] },
      { title: 'Editar', keys: ['editor', 'cropImage', 'profilePhoto', 'rotateImage', 'blurImage', 'removeMetadata', 'watermarkImage', 'fotoDatada', 'textOnImage'] },
      { title: 'Converter', keys: ['heicToJpg', 'pngToJpg', 'jpgToPng', 'webpToJpg', 'webpToPng', 'pngToWebp', 'jpgToWebp', 'svgToPng'] },
      { title: 'Vetorizar', keys: ['pngToSvg'] },
    ],
  },
  {
    key: 'video', label: 'Vídeo',
    columns: [
      { title: 'Otimizar', keys: ['compressVideo', 'enhanceVideo'] },
      { title: 'Converter', keys: ['videoToGif', 'gifToMp4'] },
    ],
  },
  {
    key: 'pdf', label: 'PDF',
    columns: [
      { title: 'Organizar', keys: ['pdfMerge', 'pdfSplit', 'pdfOrganize', 'pdfRemove', 'pdfRotate'] },
      { title: 'Otimizar e editar', keys: ['pdfCompress', 'pdfCompress1mb', 'pdfSign', 'pdfFill', 'pdfNumber', 'pdfWatermark', 'pdfCrop', 'pdfGray', 'pdfOcr', 'pdfCompare'] },
      { title: 'Proteger e imprimir', keys: ['pdfProtect', 'pdfUnlock', 'pdfRedact', 'pdfMetadata', 'pdfRepair', 'pdfNup', 'pdfResize'] },
      { title: 'Criar PDF', keys: ['resumeBuilder', 'lattesProofs', 'pdfScan', 'pdfFromImages', 'pdfFromHtml', 'pngToPdf', 'svgToPdf'] },
      { title: 'Converter de PDF', keys: ['pdfToImages', 'pdfExtractImages', 'pdfToText', 'pdfToMarkdown'] },
    ],
  },
];

const listed = new Set(menuKeys.flatMap((menu) => menu.columns.flatMap((column) => column.keys)));
const missing = (Object.keys(pages) as PageKey[]).filter((key) => !listed.has(key));
if (missing.length) throw new Error(`menu.ts: sem lugar no menu para ${missing.join(', ')}`);

// Ícone do cartão da ferramenta, quando ela tem um; as páginas de conversão usam o das setas.
const iconOf = (key: PageKey) => allTools.find((item) => item.key === key)?.icon ?? (key.startsWith('bg') ? icons.eraser : icons.convert);

export const menus = menuKeys.map((menu) => ({
  ...menu,
  columns: menu.columns.map((column) => ({
    title: column.title,
    items: column.keys.map((key) => ({ href: pages[key].path, label: pages[key].name, icon: iconOf(key), tag: tagOf(pages[key]) })),
  })),
}));
