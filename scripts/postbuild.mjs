/**
 * Depois do `astro build`: deixa os arquivos de /js e /css do site menores e seguros para cache longo.
 *
 * 1. Minifica cada .js e .css de dist/js e dist/css (os de /vendor e os *.min.js ficam como estão).
 * 2. Troca o `?v=...` de toda referência a esses arquivos (no HTML e dentro dos próprios .js,
 *    como os endereços dos workers) por um código tirado do conteúdo do arquivo.
 *
 * Com isso o `?v=` escrito à mão nas páginas deixa de importar em produção: se o arquivo muda,
 * o endereço muda sozinho. É o que permite o cache de um ano em netlify.toml (/js/* e /css/*)
 * sem o risco de alguém ficar com um arquivo antigo por esquecimento de subir a versão.
 * O build falha se sobrar alguma referência a /js ou /css sem esse código.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { transform } from 'esbuild';

const DIST = 'dist';
const posix = (file) => file.split(path.sep).join('/');

async function walk(dir, test, found = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, test, found);
    else if (test(entry.name)) found.push(full);
  }
  return found;
}

// Referência a um arquivo do site: "/js/x.js", "/css/x.css" ou, dentro de um worker, "./x.js".
// O grupo 1 é o caminho; o `?v=` antigo, se houver, é descartado.
const REF = /((?:\/(?:js|css)\/|\.\/)[\w./-]+\.(?:js|css))(?:\?v=[\w.-]+)?/g;

const assets = new Map();   // "/js/x.js" -> { file, text, done, hash }
for (const folder of ['js', 'css']) {
  for (const file of await walk(path.join(DIST, folder), (name) => /\.(js|css)$/.test(name))) {
    assets.set('/' + posix(path.relative(DIST, file)), { file, text: await readFile(file, 'utf8') });
  }
}

// 1. Minificar. Sem `format`, o esbuild não renomeia nada do escopo de cima: as funções globais
// que um arquivo usa de outro (theme.js, por exemplo) continuam com o mesmo nome.
let before = 0, after = 0;
for (const [url, asset] of assets) {
  before += Buffer.byteLength(asset.text);
  if (!url.includes('/vendor/') && !url.endsWith('.min.js')) {
    try {
      const css = url.endsWith('.css');
      asset.text = (await transform(asset.text, { loader: css ? 'css' : 'js', minify: true, target: css ? undefined : 'es2022', legalComments: 'none' })).code;
    } catch (error) {
      console.warn(`postbuild: ${url} ficou sem minificar (${error.message.split('\n')[0]})`);
    }
  }
  after += Buffer.byteLength(asset.text);
}

// 2. Código de cada arquivo, já com as referências dele resolvidas (um worker entra no código de quem o chama).
const resolve = (ref, from) => (ref.startsWith('./') ? posix(path.posix.join(path.posix.dirname(from), ref)) : ref);
function finish(url, trail = []) {
  const asset = assets.get(url);
  if (asset.done) return asset.hash;
  if (trail.includes(url)) throw new Error(`postbuild: referência em círculo: ${[...trail, url].join(' -> ')}`);
  asset.text = asset.text.replace(REF, (match, ref) => {
    const target = resolve(ref, url);
    if (!assets.has(target)) return match;   // não é arquivo do site (trecho de texto parecido)
    return `${ref}?v=${finish(target, [...trail, url])}`;
  });
  asset.hash = createHash('sha1').update(asset.text).digest('hex').slice(0, 10);
  asset.done = true;
  return asset.hash;
}
for (const url of assets.keys()) finish(url);
for (const asset of assets.values()) await writeFile(asset.file, asset.text);

// 3. HTML: toda referência a /js e /css passa a levar o código do arquivo.
const pages = await walk(DIST, (name) => name.endsWith('.html'));
const loose = [];
for (const file of pages) {
  const html = await readFile(file, 'utf8');
  const out = html.replace(/(\/(?:js|css)\/[\w./-]+\.(?:js|css))(?:\?v=[\w.-]+)?/g, (match, ref) => {
    if (!assets.has(ref)) { loose.push(`${posix(path.relative(DIST, file))}: ${ref}`); return match; }
    return `${ref}?v=${assets.get(ref).hash}`;
  });
  if (out !== html) await writeFile(file, out);
}
if (loose.length) throw new Error(`postbuild: referência a arquivo que não existe em dist:\n  ${[...new Set(loose)].join('\n  ')}`);

// Conferência: dentro dos .js não pode sobrar endereço de /js ou /css sem o código (ficaria em cache para sempre).
for (const [url, asset] of assets) {
  if (url.includes('/vendor/')) continue;
  for (const match of asset.text.matchAll(/["'`](\/(?:js|css)\/[^"'`\s]*)/g)) {
    if (!/\?v=[0-9a-f]{10}$/.test(match[1])) throw new Error(`postbuild: ${url} cita ${match[1]} sem código de versão. Escreva o endereço inteiro numa string só.`);
  }
}

const kb = (bytes) => `${(bytes / 1024).toFixed(0)} KB`;
console.log(`postbuild: ${assets.size} arquivos de /js e /css, ${kb(before)} -> ${kb(after)} minificados; ${pages.length} páginas com versão pelo conteúdo.`);
