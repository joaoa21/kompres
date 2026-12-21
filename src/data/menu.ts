/**
 * Menus suspensos do cabeçalho ("Imagem" e "PDF"): todas as páginas, em colunas por assunto,
 * a um clique de qualquer lugar do site. O build falha se uma página ficar fora do menu.
 */
import { pages, tagOf, type PageKey } from './pages';
import { toolGroups, icons } from './tools';

interface MenuColumn { title: string; keys: PageKey[] }
interface Menu { key: 'image' | 'pdf'; label: string; columns: MenuColumn[] }

const menuKeys: Menu[] = [
  {
    key: 'image', label: 'Imagem',
    columns: [
      { title: 'Com IA', keys: ['background', 'upscaleImage'] },
      { title: 'Fundo da foto', keys: ['bgSwap', 'bgProduct', 'bgDoc', 'bgLogo'] },
      { title: 'Criar', keys: ['splitImage', 'joinImages', 'qrCode', 'gifMaker', 'whatsappSticker', 'pngToIco'] },
      { title: 'Otimizar', keys: ['compress', 'compress100kb', 'fotoLattes', 'resize', 'compressGif'] },
      { title: 'Editar', keys: ['editor', 'cropImage', 'profilePhoto', 'rotateImage', 'blurImage', 'removeMetadata', 'watermarkImage', 'fotoDatada', 'textOnImage'] },
      { title: 'Converter', keys: ['heicToJpg', 'videoToGif', 'gifToMp4', 'pngToJpg', 'jpgToPng', 'webpToJpg', 'webpToPng', 'pngToWebp', 'jpgToWebp', 'svgToPng'] },
      { title: 'Vetorizar', keys: ['pngToSvg'] },
    ],
  },
  {
    key: 'pdf', label: 'PDF',
    columns: [
      { title: 'Organizar', keys: ['pdfMerge', 'pdfSplit', 'pdfOrganize', 'pdfRemove', 'pdfRotate'] },
      { title: 'Otimizar e editar', keys: ['pdfCompress', 'pdfCompress1mb', 'pdfSign', 'pdfNumber', 'pdfWatermark', 'pdfCrop'] },
      { title: 'Criar PDF', keys: ['resumeBuilder', 'lattesProofs', 'pdfFromImages', 'pngToPdf', 'svgToPdf'] },
      { title: 'Converter de PDF', keys: ['pdfToImages', 'pdfToText'] },
    ],
  },
];

const listed = new Set(menuKeys.flatMap((menu) => menu.columns.flatMap((column) => column.keys)));
const missing = (Object.keys(pages) as PageKey[]).filter((key) => !listed.has(key));
if (missing.length) throw new Error(`menu.ts: sem lugar no menu para ${missing.join(', ')}`);

// Ícone do cartão da ferramenta, quando ela tem um; as páginas de conversão usam o das setas.
const navItems = [...toolGroups.image, ...toolGroups.pdf];
const iconOf = (key: PageKey) => navItems.find((item) => item.key === key)?.icon ?? (key.startsWith('bg') ? icons.eraser : icons.convert);

export const menus = menuKeys.map((menu) => ({
  ...menu,
  columns: menu.columns.map((column) => ({
    title: column.title,
    items: column.keys.map((key) => ({ href: pages[key].path, label: pages[key].name, icon: iconOf(key), tag: tagOf(pages[key]) })),
  })),
}));
