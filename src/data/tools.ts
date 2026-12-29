/**
 * Nome curto, descrição de uma linha e ícone de cada ferramenta (usados no
 * "Próximo passo"). Os caminhos vêm do registro de páginas. Os cartões com ilustração
 * da galeria ficam em gallery.ts.
 */
import { pages, type PageGroup, type PageKey } from './pages';

type ToolKey = PageKey;

export interface ToolNavItem {
  key: ToolKey;
  href: string;
  label: string;
  description: string;
  /** Conteúdo de um <svg viewBox="0 0 24 24"> em traço (ícones Lucide, MIT). */
  icon: string;
}

export const icons = {
  shrink: '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>',
  scaling: '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M14 15H9v-5"/><path d="M16 3h5v5"/><path d="M21 3 9 15"/>',
  eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
  // Dois quadrados preenchidos com setas recortadas: para o centro (juntar) ou para fora (dividir).
  merge: '<rect class="fill" x="0" y="0" width="12.5" height="12.5" rx="2.5"/><rect class="fill" x="11.5" y="11.5" width="12.5" height="12.5" rx="2.5"/><path class="cut" d="m2.8 2.8 6.6 6.6"/><polyline class="cut" points="9.4 5.4 9.4 9.4 5.4 9.4"/><path class="cut" d="m21.2 21.2-6.6-6.6"/><polyline class="cut" points="14.6 18.6 14.6 14.6 18.6 14.6"/>',
  split: '<rect class="fill" x="0" y="0" width="12.5" height="12.5" rx="2.5"/><rect class="fill" x="11.5" y="11.5" width="12.5" height="12.5" rx="2.5"/><path class="cut" d="m9.4 9.4-6.6-6.6"/><polyline class="cut" points="2.8 6.8 2.8 2.8 6.8 2.8"/><path class="cut" d="m14.6 14.6 6.6 6.6"/><polyline class="cut" points="21.2 17.2 21.2 21.2 17.2 21.2"/>',
  fileDown: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M12 18v-6"/><path d="m9 15 3 3 3-3"/>',
  images: '<path d="M18 22H4a2 2 0 0 1-2-2V6"/><path d="m22 13-1.296-1.296a2.41 2.41 0 0 0-3.408 0L11 18"/><circle cx="12" cy="8" r="2"/><rect width="16" height="16" x="6" y="2" rx="2"/>',
  fileMinus: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 15h6"/>',
  rotate: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  fileImage: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><circle cx="10" cy="12" r="2"/><path d="m20 17-1.296-1.296a2.41 2.41 0 0 0-3.408 0L9 22"/>',
  flip: '<path d="M8 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h3"/><path d="M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3"/><path d="M12 20v2"/><path d="M12 14v2"/><path d="M12 8v2"/><path d="M12 2v2"/>',
  crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>',
  stamp: '<path d="M5 22h14"/><path d="M19.27 13.73A2.5 2.5 0 0 0 17.5 13h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1.5c0-.66-.26-1.3-.73-1.77Z"/><path d="M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-6 0c0 2 1 2 1 3.5V13"/>',
  hash: '<line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/>',
  penTool: '<path d="M15.707 21.293a1 1 0 0 1-1.414 0l-1.586-1.586a1 1 0 0 1 0-1.414l5.586-5.586a1 1 0 0 1 1.414 0l1.586 1.586a1 1 0 0 1 0 1.414z"/><path d="m18 13-1.375-6.874a1 1 0 0 0-.746-.776L3.235 2.028a1 1 0 0 0-1.207 1.207L5.35 15.879a1 1 0 0 0 .776.746L13 18"/><path d="m2.3 2.3 7.286 7.286"/><circle cx="11" cy="11" r="2"/>',
  convert: '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>',
  sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/>',
  blur: '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
  film: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18"/><path d="M3 7.5h4"/><path d="M3 12h18"/><path d="M3 16.5h4"/><path d="M17 3v18"/><path d="M17 7.5h4"/><path d="M17 16.5h4"/>',
  phone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  appWindow: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 4v4"/><path d="M2 8h20"/><path d="M6 4v4"/>',
  pen: '<path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/>',
  fileText: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  fileUser: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 22a4 4 0 0 0-8 0"/><circle cx="12" cy="15" r="3"/>',
  userCircle: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="10" r="3"/><path d="M7 20.662V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.662"/>',
  qr: '<rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/><rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/><path d="M21 21v.01"/><path d="M12 7v3a2 2 0 0 1-2 2H7"/><path d="M3 12h.01"/><path d="M12 3h.01"/><path d="M12 16v.01"/><path d="M16 12h1"/><path d="M21 12v.01"/><path d="M12 21v-1"/>',
  columns: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="M15 3v18"/>',
  layout: '<rect width="18" height="7" x="3" y="3" rx="1"/><rect width="9" height="7" x="3" y="14" rx="1"/><rect width="5" height="7" x="16" y="14" rx="1"/>',
  type: '<polyline points="4 7 4 4 20 4 20 7"/><line x1="9" x2="15" y1="20" y2="20"/><line x1="12" x2="12" y1="4" y2="20"/>',
  sliders: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  eyeOff: '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
  scanText: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 8h8"/><path d="M7 12h10"/><path d="M7 16h6"/>',
  scanLine: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/>',
  columns2: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/>',
  codeXml: '<path d="m18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  lockOpen: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  contrast: '<circle cx="12" cy="12" r="10"/><path d="M12 18a6 6 0 0 0 0-12v12z"/>',
  fileCode: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="m10 13-2 2 2 2"/><path d="m14 17 2-2-2-2"/>',
  tag: '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>',
  grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
};

const item = (key: ToolKey, label: string, description: string, icon: keyof typeof icons): ToolNavItem =>
  ({ key, href: pages[key].path, label, description, icon: icons[icon] });

const toolGroups: Record<PageGroup, ToolNavItem[]> = {
  image: [
    item('compress', 'Comprimir e converter', 'Menos KB em WebP, PNG ou JPG', 'shrink'),
    item('resize', 'Redimensionar', 'Largura, altura ou medida exata', 'scaling'),
    item('upscaleImage', 'Melhorar com IA', 'Resolução 2x e mais nitidez', 'sparkles'),
    item('background', 'Remover fundo', 'Recorte com IA, PNG transparente', 'eraser'),
    item('rotateImage', 'Girar e espelhar', '90°, 180° ou espelho, em lote', 'flip'),
    item('cropImage', 'Recortar', 'Livre ou em proporções prontas', 'crop'),
    item('watermarkImage', "Marca d'água", 'Texto ou logo sobre as fotos', 'stamp'),
    item('blurImage', 'Desfocar', 'Esconda rostos, placas e dados', 'blur'),
    item('svgToPng', 'SVG para PNG', 'Na largura que quiser, transparente', 'convert'),
    item('pngToSvg', 'PNG para SVG', 'Vetorize com o Vetorik', 'penTool'),
    item('heicToJpg', 'HEIC para JPG/PNG', 'Fotos do iPhone em JPG ou PNG', 'phone'),
    item('pngToIco', 'Favicon (ICO)', 'Ícone de site em vários tamanhos', 'appWindow'),
    item('gifMaker', 'Criar GIF', 'Fotos viram um GIF animado', 'film'),
    item('compressGif', 'Comprimir GIF', 'O mesmo GIF, mais leve', 'shrink'),
    item('whatsappSticker', 'Figurinha para WhatsApp', 'Vídeo, GIF ou foto, com som', 'film'),
    item('profilePhoto', 'Foto de perfil redonda', 'Recorte circular para o perfil', 'userCircle'),
    item('textOnImage', 'Texto em imagem', 'Escreva sobre a foto', 'type'),
    item('splitImage', 'Dividir para carrossel', 'Uma imagem em várias partes', 'columns'),
    item('joinImages', 'Juntar imagens', 'Lado a lado ou em grade', 'layout'),
    item('removeMetadata', 'Remover metadados', 'Tire GPS, data e dados da câmera', 'shield'),
    item('qrCode', 'Gerador de QR Code', 'Link, texto ou Wi-Fi', 'qr'),
    item('editor', 'Editor de fotos', 'Várias edições na mesma imagem', 'sliders'),
  ],
  video: [
    item('compressVideo', 'Comprimir vídeo', 'O mesmo vídeo, com menos MB', 'shrink'),
    item('enhanceVideo', 'Melhorar vídeo', 'Mais resolução e nitidez com IA', 'sparkles'),
    item('videoToGif', 'Vídeo para GIF', 'Um trecho do vídeo vira GIF', 'film'),
    item('gifToMp4', 'GIF para MP4', 'O GIF vira vídeo para o Instagram', 'film'),
  ],
  pdf: [
    item('pdfMerge', 'Juntar', 'Vários PDFs em um só', 'merge'),
    item('pdfSplit', 'Extrair / dividir', 'Salve só algumas páginas', 'split'),
    item('pdfRemove', 'Remover páginas', 'Tire páginas do arquivo', 'fileMinus'),
    item('pdfRotate', 'Girar', 'Gire ou espelhe as páginas', 'rotate'),
    item('pdfOrganize', 'Organizar', 'Reordene, gire e exclua páginas', 'grid'),
    item('pdfCompress', 'Comprimir', 'Reduza o tamanho do arquivo', 'fileDown'),
    item('pdfFromImages', 'Imagens → PDF', 'JPG e PNG viram páginas', 'images'),
    item('pdfToImages', 'PDF → imagens', 'Páginas em JPG ou PNG', 'fileImage'),
    item('pdfToText', 'PDF → texto', 'Copie ou baixe o texto em .txt', 'fileText'),
    item('resumeBuilder', 'Criar currículo', 'Preencha e baixe em PDF', 'fileUser'),
    item('lattesProofs', 'Comprovantes do Lattes', 'Certificados em um PDF numerado', 'fileText'),
    item('pdfSign', 'Assinar', 'Desenhe ou envie sua assinatura', 'pen'),
    item('pdfWatermark', "Marca d'água", 'Texto ou imagem nas páginas', 'stamp'),
    item('pdfNumber', 'Numerar', 'Números de página', 'hash'),
    item('pdfCrop', 'Recortar', 'Corte as margens das páginas', 'crop'),
    item('pdfFill', 'Preencher', 'Escreva em cima do PDF', 'type'),
    item('pdfRedact', 'Tarjar', 'Oculte CPF e dados sensíveis', 'eyeOff'),
    item('pdfOcr', 'OCR', 'Texto pesquisável em PDF escaneado', 'scanText'),
    item('pdfScan', 'Digitalizar', 'Foto do documento vira PDF limpo', 'scanLine'),
    item('pdfExtractImages', 'Extrair imagens', 'Salve as fotos de dentro do PDF', 'images'),
    item('pdfCompare', 'Comparar', 'Veja o que mudou entre dois PDFs', 'columns2'),
    item('pdfFromHtml', 'HTML → PDF', 'Arquivo ou código HTML em PDF', 'codeXml'),
    item('pdfProtect', 'Proteger com senha', 'Senha para abrir o arquivo', 'lock'),
    item('pdfUnlock', 'Desbloquear', 'Tire a senha do PDF', 'lockOpen'),
    item('pdfRepair', 'Reparar', 'Recupere um PDF com erro', 'wrench'),
    item('pdfMetadata', 'Remover metadados', 'Apague autor, título e datas', 'tag'),
    item('pdfGray', 'Preto e branco', 'Tons de cinza para imprimir', 'contrast'),
    item('pdfNup', 'Páginas por folha', '2, 4 ou mais páginas na folha', 'grid'),
    item('pdfResize', 'Ajustar para A4', 'Todas as páginas no mesmo tamanho', 'scaling'),
    item('pdfToMarkdown', 'PDF → Markdown', 'Texto com títulos e listas', 'fileCode'),
  ],
};

/** Todas as ferramentas, de todas as abas. */
export const allTools = Object.values(toolGroups).flat();
