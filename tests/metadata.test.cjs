// Testes do removedor de metadados (public/js/metadata.js), sem navegador.
// Na pasta do projeto:  node tests/metadata.test.cjs
// Para gerar de novo a foto de exemplo com EXIF de teste:  node tests/metadata.test.cjs --exemplo
const fs = require('fs');
const vm = require('vm');
const assert = require('node:assert/strict');
const sharp = require('sharp');

const sandbox = { console, Uint8Array, Uint32Array, DataView, ArrayBuffer, TextDecoder, Math, Number, Map, Set, String, RegExp, Error, Object };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('public/js/metadata.js', 'utf8'), sandbox);
const M = sandbox.KompresMetadata;

const u8 = (buffer) => new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
const strip = (buffer, options) => { const result = M.strip(u8(buffer), options); return { ...result, buffer: Buffer.from(result.bytes) }; };
const inspect = (buffer) => M.inspect(u8(buffer));
const raw = (buffer, rotate = false) => { const image = sharp(buffer); return (rotate ? image.rotate() : image).raw().toBuffer({ resolveWithObject: true }); };
// Os vetores vêm de outro contexto (vm): copiar para um Array daqui antes de comparar.
const ids = (report) => [...report.items].map((item) => item.id);

// EXIF de teste: aparelho genérico, data e um GPS fictício (praia de Copacabana, lugar público).
const EXIF = {
  IFD0: { Make: 'Kompres', Model: 'Camera de exemplo', Software: 'Editor de exemplo 1.0', Copyright: 'Foto de exemplo do Kompres', ImageDescription: 'Foto com metadados de teste' },
  IFD2: { DateTimeOriginal: '2026:01:15 10:30:00' },
  IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '22/1 58/1 1596/100', GPSLongitudeRef: 'W', GPSLongitude: '43/1 10/1 5592/100', GPSAltitude: '5/1' },
};
const LAT = -(22 + 58 / 60 + 15.96 / 3600), LON = -(43 + 10 / 60 + 55.92 / 3600);
const XMP = '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreatorTool="Programa de teste 2.0"/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';

function gradient(width, height, channels) {
  const pixels = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * channels;
    pixels[at] = x * 3; pixels[at + 1] = y * 5; pixels[at + 2] = (x + y) * 2;
    if (channels === 4) pixels[at + 3] = x < width / 2 ? 255 : 120;
  }
  return sharp(pixels, { raw: { width, height, channels } });
}

/* Leitores independentes do código testado: listam os blocos de dados da imagem. */
function pngImageChunks(buffer) {
  const found = [];
  for (let pos = 8; pos < buffer.length;) {
    const length = buffer.readUInt32BE(pos), type = buffer.toString('latin1', pos + 4, pos + 8);
    if (['IHDR', 'PLTE', 'IDAT', 'tRNS', 'IEND'].includes(type)) found.push(buffer.subarray(pos, pos + 12 + length));
    pos += 12 + length;
  }
  return Buffer.concat(found);
}
function webpTypes(buffer) {
  const found = [];
  for (let pos = 12; pos + 8 <= buffer.length;) {
    const size = buffer.readUInt32LE(pos + 4);
    found.push({ type: buffer.toString('latin1', pos, pos + 4), data: buffer.subarray(pos + 8, pos + 8 + size) });
    pos += 8 + size + (size & 1);
  }
  return found;
}
// Coloca um segmento logo depois do JFIF (APP0) de um JPEG gerado pelo sharp.
function injectJpeg(buffer, marker, payload) {
  const at = buffer[2] === 0xff && buffer[3] === 0xe0 ? 4 + buffer.readUInt16BE(4) : 2;
  const head = Buffer.from([0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]);
  return Buffer.concat([buffer.subarray(0, at), head, payload, buffer.subarray(at)]);
}
// EXIF little-endian montado à mão: orientação 6, GPS, anotações do fabricante e miniatura.
function handExif() {
  const t = Buffer.alloc(214);
  t.write('II'); t.writeUInt16LE(42, 2); t.writeUInt32LE(8, 4);
  const entry = (at, tag, type, count, value) => { t.writeUInt16LE(tag, at); t.writeUInt16LE(type, at + 2); t.writeUInt32LE(count, at + 4); t.writeUInt32LE(value, at + 8); };
  t.writeUInt16LE(3, 8);                       // IFD0 em 8: 3 campos
  entry(10, 0x0112, 3, 1, 6);                  // orientação 6
  entry(22, 0x8769, 4, 1, 60);                 // diretório Exif em 60
  entry(34, 0x8825, 4, 1, 80);                 // diretório GPS em 80
  t.writeUInt32LE(150, 46);                    // próximo diretório (miniatura) em 150
  t.writeUInt16LE(1, 60); entry(62, 0x927c, 7, 4, 0x01020304); t.writeUInt32LE(0, 74);   // MakerNote de 4 bytes
  t.writeUInt16LE(4, 80);
  entry(82, 1, 2, 2, 0x4e);                    // 'N'
  entry(94, 2, 5, 3, 180);
  entry(106, 3, 2, 2, 0x45);                   // 'E'
  entry(118, 4, 5, 3, 180);                    // mesma posição: 10° 30' 0"
  t.writeUInt32LE(0, 130);
  t.writeUInt16LE(2, 150); entry(152, 0x0201, 4, 1, 204); entry(164, 0x0202, 4, 1, 10); t.writeUInt32LE(0, 176);
  [10, 1, 30, 1, 0, 1].forEach((value, i) => t.writeUInt32LE(value, 180 + i * 4));   // frações do GPS em 180..203; a miniatura fictícia (10 bytes) vem em 204
  return Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]);
}

async function example() {
  const out = 'public/exemplos/foto-exemplo-metadados.jpg';
  await sharp('public/exemplos/foto-exemplo-3.jpg').jpeg({ quality: 90 }).withExif(EXIF).withXmp(XMP).toFile(out);
  const report = inspect(fs.readFileSync(out));
  assert.ok(report.info.gps, 'exemplo sem GPS');
  console.log(`${out} gerado (${fs.statSync(out).size} bytes):`, ids(report).join(', '));
}

async function main() {
  let checks = 0;
  const ok = (value, message) => { assert.ok(value, message); checks++; };
  const equal = (a, b, message) => { assert.deepEqual(a, b, message); checks++; };

  /* ---- JPEG com EXIF, GPS, XMP e ICC ---- */
  const jpeg = await gradient(64, 48, 3).jpeg({ quality: 85 }).withExif(EXIF).withXmp(XMP).withIccProfile('srgb').toBuffer();
  let report = inspect(jpeg);
  ok(report.sensitive, 'JPEG: deveria ser sensível');
  ok(Math.abs(report.info.gps.lat - LAT) < 1e-6 && Math.abs(report.info.gps.lon - LON) < 1e-6, `JPEG: GPS lido errado (${JSON.stringify(report.info.gps)})`);
  equal(report.info.gps.alt, 5, 'JPEG: altitude');
  equal([report.info.make, report.info.model, report.info.copyright, report.info.dateOriginal], ['Kompres', 'Camera de exemplo', 'Foto de exemplo do Kompres', '2026:01:15 10:30:00'], 'JPEG: campos do EXIF');
  ok(report.info.software.includes('Editor de exemplo 1.0') && report.info.software.includes('Programa de teste 2.0'), 'JPEG: programa (EXIF e XMP)');
  for (const id of ['gps', 'date', 'device', 'software', 'words', 'edit', 'icc']) ok(ids(report).includes(id), `JPEG: faltou "${id}" no relatório`);
  ok(report.items.find((item) => item.id === 'gps').text.startsWith('Esta foto guarda onde foi tirada'), 'JPEG: aviso de GPS');

  let result = strip(jpeg);
  let meta = await sharp(result.buffer).metadata();
  ok(!meta.exif && !meta.xmp, 'JPEG: EXIF ou XMP não saiu');
  ok(meta.icc && meta.icc.equals((await sharp(jpeg).metadata()).icc), 'JPEG: o perfil de cor devia ficar igual');
  equal((await raw(result.buffer)).data, (await raw(jpeg)).data, 'JPEG: pixels mudaram');
  ok(result.saved > 0 && result.saved === jpeg.length - result.buffer.length, 'JPEG: economia');
  ok(result.removed.some((r) => r.kind === 'exif') && result.removed.some((r) => r.kind === 'xmp'), 'JPEG: lista do que saiu');
  equal(ids(inspect(result.buffer)), ['icc'], 'JPEG: só o perfil de cor devia sobrar');
  equal(strip(result.buffer).buffer, result.buffer, 'JPEG: limpar duas vezes devia dar o mesmo arquivo');

  // Sem o perfil de cor: o resultado tem de ser idêntico, byte a byte, ao JPEG que nunca teve metadados.
  const bare = await gradient(64, 48, 3).jpeg({ quality: 85 }).toBuffer();
  const icc = (await sharp(jpeg).metadata()).icc;
  const profiled = injectJpeg(bare, 0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01', 'latin1'), icc]));
  ok((await sharp(profiled).metadata()).icc, 'JPEG: perfil injetado');
  result = strip(profiled, { keepIcc: false });
  equal(result.buffer, bare, 'JPEG sem ICC: devia ser igual ao arquivo sem metadados');
  ok(!(await sharp(strip(jpeg, { keepIcc: false }).buffer).metadata()).icc, 'JPEG: perfil de cor não saiu');

  // Manter a data: fica um EXIF só com a data.
  result = strip(jpeg, { keepDate: true });
  report = inspect(result.buffer);
  equal(ids(report), ['date', 'icc'], 'JPEG com data: só data e perfil de cor');
  equal(report.info.dateOriginal, '2026:01:15 10:30:00', 'JPEG com data: valor');
  ok((await sharp(result.buffer).metadata()).exif, 'JPEG com data: o sharp devia ler o EXIF mínimo');
  equal((await raw(result.buffer)).data, (await raw(jpeg)).data, 'JPEG com data: pixels mudaram');

  /* ---- JPEG com orientação 6 (foto gravada de lado) ---- */
  const turned = await gradient(64, 48, 3).jpeg({ quality: 85 }).withExif({ IFD0: EXIF.IFD0, IFD3: EXIF.IFD3 }).withMetadata({ orientation: 6 }).toBuffer();
  equal((await sharp(turned).metadata()).orientation, 6, 'orientação de partida');
  result = strip(turned);
  meta = await sharp(result.buffer).metadata();
  equal(meta.orientation, 6, 'JPEG: a orientação devia continuar 6');
  ok(meta.exif.length < 60, `JPEG: EXIF mínimo grande demais (${meta.exif.length})`);
  equal(ids(inspect(result.buffer)), ['icc', 'orientation'], 'JPEG: só perfil de cor e orientação deviam sobrar');
  const before = await raw(turned, true), after = await raw(result.buffer, true);
  equal([after.info.width, after.info.height], [48, 64], 'JPEG: a foto girada devia ficar em pé');
  equal(after.data, before.data, 'JPEG: pixels (com a rotação aplicada) mudaram');
  equal(strip(result.buffer).buffer, result.buffer, 'JPEG girado: limpar duas vezes devia dar o mesmo arquivo');

  /* ---- JPEG com EXIF feito à mão (little-endian), comentário, miniatura e sobras no fim ---- */
  let crafted = injectJpeg(bare, 0xfe, Buffer.from('Comentario de teste', 'latin1'));
  crafted = injectJpeg(crafted, 0xed, Buffer.from('Photoshop 3.0\x008BIM\x04\x04\0\0\0\0\0\0', 'latin1'));
  crafted = injectJpeg(crafted, 0xe1, handExif());
  crafted = Buffer.concat([crafted, Buffer.from('VIDEO-EMBUTIDO-DE-TESTE')]);
  report = inspect(crafted);
  ok(Math.abs(report.info.gps.lat - 10.5) < 1e-9 && Math.abs(report.info.gps.lon - 10.5) < 1e-9, 'EXIF à mão: GPS');
  equal([report.info.orientation, report.info.thumbBytes, report.info.makerBytes, report.info.extraBytes], [6, 10, 4, 23], 'EXIF à mão: orientação, miniatura, fabricante e sobras');
  for (const id of ['gps', 'thumb', 'words', 'edit', 'tech', 'extra', 'orientation']) ok(ids(report).includes(id), `EXIF à mão: faltou "${id}"`);
  result = strip(crafted);
  equal([...result.removed].map((r) => r.kind).sort(), ['com', 'exif', 'iptc', 'trailer'], 'EXIF à mão: o que saiu');
  equal((await sharp(result.buffer).metadata()).orientation, 6, 'EXIF à mão: orientação mantida');
  equal((await raw(result.buffer)).data, (await raw(bare)).data, 'EXIF à mão: pixels mudaram');
  ok(!result.buffer.includes('VIDEO-EMBUTIDO') && !result.buffer.includes('Comentario'), 'EXIF à mão: sobrou texto');

  // JPEG progressivo (várias varreduras) e com marcadores de reinício.
  for (const options of [{ progressive: true }, { restartInterval: 2 }]) {
    const source = await gradient(64, 48, 3).jpeg({ quality: 85, ...options }).withExif(EXIF).toBuffer();
    result = strip(source);
    ok(!(await sharp(result.buffer).metadata()).exif, 'JPEG progressivo/reinício: EXIF não saiu');
    equal((await raw(result.buffer)).data, (await raw(source)).data, 'JPEG progressivo/reinício: pixels mudaram');
  }

  /* ---- PNG ---- */
  const png = await gradient(64, 48, 4).png().withExif(EXIF).withMetadata({ orientation: 6 }).withIccProfile('srgb').toBuffer();
  // Bloco de texto (tEXt) e data de modificação (tIME) colocados antes do IEND.
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(require('zlib').crc32(body), body.length + 4);
    return out;
  };
  const texted = Buffer.concat([png.subarray(0, png.length - 12), chunk('tEXt', Buffer.from('parameters\0um gato, steps 20', 'latin1')), chunk('tEXt', Buffer.from('Software\0Programa PNG', 'latin1')), chunk('tIME', Buffer.from([0x07, 0xea, 1, 15, 10, 30, 0])), png.subarray(png.length - 12)]);
  report = inspect(texted);
  ok(report.info.gps && report.info.ai && report.info.software.includes('Programa PNG'), 'PNG: GPS, texto de IA e programa');
  result = strip(texted);
  meta = await sharp(result.buffer).metadata();
  ok(meta.icc, 'PNG: o perfil de cor devia ficar');
  equal(pngImageChunks(result.buffer), pngImageChunks(texted), 'PNG: blocos da imagem mudaram');
  equal((await raw(result.buffer)).data, (await raw(texted)).data, 'PNG: pixels mudaram');
  equal(ids(inspect(result.buffer)), ['icc', 'orientation'], 'PNG: só perfil de cor e orientação deviam sobrar');
  equal(M.readExif(u8(meta.exif.subarray(meta.exif.indexOf('MM')))).orientation, 6, 'PNG: orientação no EXIF mínimo');
  ok(!result.buffer.includes('um gato') && !result.buffer.includes('tIME'), 'PNG: texto ou data sobraram');
  equal(strip(result.buffer).buffer, result.buffer, 'PNG: limpar duas vezes devia dar o mesmo arquivo');
  result = strip(texted, { keepIcc: false });
  ok(!(await sharp(result.buffer).metadata()).icc, 'PNG: perfil de cor não saiu');
  equal(pngImageChunks(result.buffer), pngImageChunks(texted), 'PNG sem ICC: blocos da imagem mudaram');
  ok(strip(texted, { keepDate: true }).buffer.includes('tIME'), 'PNG com data: tIME devia ficar');
  // PNG sem orientação: o EXIF sai inteiro.
  const plainPng = await gradient(64, 48, 4).png().withExif(EXIF).toBuffer();
  result = strip(plainPng);
  ok(!(await sharp(result.buffer).metadata()).exif, 'PNG: EXIF não saiu');
  ok(inspect(result.buffer).empty, 'PNG: devia ficar sem nenhum metadado');

  /* ---- WebP (com perdas e sem perdas) ---- */
  for (const lossless of [false, true]) {
    const webp = await gradient(64, 48, 4).webp({ lossless, quality: 80 }).withExif(EXIF).withXmp(XMP).withIccProfile('srgb').toBuffer();
    report = inspect(webp);
    ok(report.info.gps && Math.abs(report.info.gps.lat - LAT) < 1e-6, 'WebP: GPS');
    result = strip(webp);
    meta = await sharp(result.buffer).metadata();
    ok(!meta.exif && !meta.xmp && meta.icc, 'WebP: EXIF e XMP deviam sair e o perfil de cor ficar');
    equal(result.buffer.readUInt32LE(4), result.buffer.length - 8, 'WebP: tamanho do RIFF');
    let types = webpTypes(result.buffer);
    equal(types[0].data[0] & 0x2c, 0x20, 'WebP: bits do VP8X (só ICC)');
    equal(types.filter((c) => /VP8 |VP8L|ALPH/.test(c.type)), webpTypes(webp).filter((c) => /VP8 |VP8L|ALPH/.test(c.type)), 'WebP: dados da imagem mudaram');
    equal((await raw(result.buffer)).data, (await raw(webp)).data, 'WebP: pixels mudaram');
    equal(ids(inspect(result.buffer)), ['icc'], 'WebP: só o perfil de cor devia sobrar');
    equal(strip(result.buffer).buffer, result.buffer, 'WebP: limpar duas vezes devia dar o mesmo arquivo');
    result = strip(webp, { keepIcc: false });
    types = webpTypes(result.buffer);
    ok(!(await sharp(result.buffer).metadata()).icc && !types.some((c) => /ICCP|EXIF|XMP /.test(c.type)), 'WebP: perfil de cor não saiu');
    equal(types[0].data[0] & 0x2c, 0, 'WebP sem ICC: bits do VP8X');
    equal(result.buffer.readUInt32LE(4), result.buffer.length - 8, 'WebP sem ICC: tamanho do RIFF');
    equal(types.filter((c) => /VP8 |VP8L|ALPH/.test(c.type)), webpTypes(webp).filter((c) => /VP8 |VP8L|ALPH/.test(c.type)), 'WebP sem ICC: dados da imagem mudaram');
    ok(inspect(result.buffer).empty, 'WebP sem ICC: devia ficar sem nenhum metadado');
  }
  // WebP com orientação 6: fica o EXIF mínimo e o bit de EXIF ligado.
  const turnedWebp = await gradient(64, 48, 3).webp({ quality: 80 }).withExif({ IFD0: EXIF.IFD0, IFD3: EXIF.IFD3 }).withMetadata({ orientation: 6 }).toBuffer();
  result = strip(turnedWebp);
  equal(webpTypes(result.buffer)[0].data[0] & 0x2c, 0x28, 'WebP girado: bits de ICC e EXIF');
  equal((await sharp(result.buffer).metadata()).orientation, 6, 'WebP girado: orientação');
  equal(ids(inspect(result.buffer)), ['icc', 'orientation'], 'WebP girado: só perfil de cor e orientação deviam sobrar');
  equal((await raw(result.buffer, true)).data, (await raw(turnedWebp, true)).data, 'WebP girado: pixels mudaram');

  /* ---- arquivos sem metadados e entradas inválidas ---- */
  ok(inspect(bare).empty, 'JPEG limpo: devia estar vazio');
  result = strip(bare);
  equal([result.buffer.equals(bare), result.saved, result.removed.length], [true, 0, 0], 'JPEG limpo: devia sair igual');
  assert.throws(() => M.inspect(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])), /Formato/); checks++;
  assert.throws(() => M.strip(u8(png.subarray(0, 200))), /PNG/); checks++;
  // JPEG cortado no meio e EXIF com lixo: não pode travar nem lançar erro.
  M.strip(u8(jpeg.subarray(0, 300))); M.inspect(u8(jpeg.subarray(0, 300)));
  M.inspect(u8(injectJpeg(bare, 0xe1, Buffer.concat([Buffer.from('Exif\0\0II*\0', 'latin1'), Buffer.alloc(40, 0xff)])))); checks++;

  console.log(`metadata.test: ${checks} verificações passaram.`);
}

(process.argv.includes('--exemplo') ? example() : main()).catch((error) => { console.error(error); process.exit(1); });
