/* Trava dos tokens: fonte, espaço, raio e cor saem de public/css/tokens.css (regras no DESIGN.md). */
const px = /(^|\s)\d*\.?\d+(px|rem)\b/;
const space = '/^(margin|padding|gap|row-gap|column-gap)/';

export default {
  reportNeedlessDisables: true,
  rules: {
    'block-no-empty': true,
    'color-no-invalid-hex': true,
    'declaration-block-no-duplicate-properties': [true, { ignore: ['consecutive-duplicates-with-different-values'] }],
    'declaration-block-no-shorthand-property-overrides': true,
    'media-feature-name-no-unknown': true,
    'no-duplicate-selectors': true,
    'property-no-unknown': true,
    'unit-no-unknown': true,
    'color-no-hex': true,
    'color-named': 'never',
    'function-disallowed-list': ['rgb', 'rgba', 'hsl', 'hsla'],
    'declaration-property-value-disallowed-list': [
      { 'font-size': [px], font: [px], 'border-radius': [px], [space]: [px] },
      { message: (prop, value) => `Use um token de tokens.css em "${prop}: ${value}"` },
    ],
  },
  overrides: [
    { files: ['public/css/tokens.css'], rules: { 'color-no-hex': null, 'function-disallowed-list': null } },
    // Banner da Ziga (medidas e cores da marca) e imitação da aba do navegador.
    {
      files: ['public/css/ad.css', 'public/css/favicon.css'],
      rules: { 'color-no-hex': null, 'function-disallowed-list': null, 'declaration-property-value-disallowed-list': null },
    },
    // Medidas que acompanham o desenho: ilustrações (cqw) e texto na escala da página do PDF.
    { files: ['public/css/gallery.css', 'public/css/pdf-sign.css'], rules: { 'declaration-property-value-disallowed-list': null } },
    // Cores que são o próprio conteúdo: paletas, trilhos de cor, fundos para testar o recorte e a marca parceira.
    {
      files: ['background-remover', 'editor', 'join-images', 'partner', 'pickers', 'resume'].map((name) => `public/css/${name}.css`),
      rules: { 'color-no-hex': null, 'function-disallowed-list': null },
    },
  ],
};
