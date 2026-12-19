/** Banner próprio abaixo do menu (AdBanner.astro). O Kompres não tem anúncios de terceiros. */
import type { PageKey } from './pages';
import { pages } from './pages';

export const anuncio = {
  /** Muda quando a campanha muda: quem fechou a anterior volta a ver. */
  id: 'ziga-2',
  title: 'Precisa de',
  /** Três cenas: o banner troca de uma para a outra e termina na primeira. Com outra quantidade,
   *  refaça as porcentagens de `ad-cena-*` no journey.css. */
  cenas: [
    { item: 'um site?', text: 'Preço e prazo definidos antes de começar' },
    { item: 'uma landing page?', text: 'A partir de R$\u00a01.000, no ar em 5\u00a0dias úteis' },
    { item: 'uma ferramenta?', text: 'Como esta, que também é da Ziga' },
  ],
  cta: 'Ver preços',
  /** Com utm_, o site da Ziga pula a animação de abertura. */
  url: 'https://zigaweb.com/?utm_source=kompres&utm_medium=banner#servicos',
};

/** Sem banner: páginas em que o próximo passo do próprio Kompres importa mais. */
const semBanner: PageKey[] = ['fotoLattes', 'lattesProofs', 'resumeBuilder'];
const paths = new Set(semBanner.map((key) => pages[key].path));
export const mostraAnuncio = (path?: string) => !!path && !paths.has(path);
