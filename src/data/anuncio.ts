/** Banner próprio no topo das páginas (AdBanner.astro). O Kompres não tem anúncios de terceiros. */
import type { PageKey } from './pages';
import { pages } from './pages';

export const anuncio = {
  /** Muda quando a campanha muda: quem fechou a anterior volta a ver. */
  id: 'ziga-1',
  title: 'Precisa de um site ou de uma ferramenta?',
  text: 'Preço e prazo definidos antes de começar',
  cta: 'Ver preços',
  /** Com utm_, o site da Ziga pula a animação de abertura. */
  url: 'https://zigaweb.com/?utm_source=kompres&utm_medium=banner#servicos',
};

/** Sem banner: páginas em que o próximo passo do próprio Kompres importa mais. */
const semBanner: PageKey[] = ['fotoLattes', 'lattesProofs', 'resumeBuilder'];
const paths = new Set(semBanner.map((key) => pages[key].path));
export const mostraAnuncio = (path?: string) => !!path && !paths.has(path);
