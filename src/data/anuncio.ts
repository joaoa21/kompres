/**
 * Anúncio da Ziga no aviso "Arquivo baixado" (journey.js), só nas páginas de quem costuma ter site ou loja.
 * Aparece uma vez por visita, no lugar do pedido de Pix, e some de vez neste navegador se a pessoa fechar.
 * Para desligar, deixe a lista vazia.
 */
import { pages, type PageKey } from './pages';

const keys: PageKey[] = ['compress', 'resize', 'jpgToWebp', 'pngToWebp', 'svgToPng', 'pngToIco', 'bgProduct', 'bgLogo', 'watermarkImage', 'qrCode'];

export const anuncioPaths = new Set(keys.map((key) => pages[key].path));
/** Com utm_, o site da Ziga pula a animação de abertura e a pessoa cai direto no conteúdo. */
export const anuncioUrl = 'https://zigaweb.com/?utm_source=kompres&utm_medium=aviso-download';
