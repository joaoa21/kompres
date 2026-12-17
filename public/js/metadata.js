/* Remover metadados de fotos (EXIF, GPS, XMP, IPTC, comentários) sem recomprimir a imagem.
 *
 * O arquivo tem duas partes:
 *  1. KompresMetadata: funções puras, sem DOM, que leem e reescrevem só o contêiner do arquivo
 *     (segmentos do JPEG, blocos do PNG e do WebP). Os dados da imagem são copiados byte a byte,
 *     então não há perda de qualidade. Testes em Node: tests/metadata.test.cjs.
 *  2. A ferramenta da página /remover-metadados/, registrada em kompres.register('metadata').
 *
 * Orientação: a foto de celular costuma ser gravada "deitada", com um campo EXIF dizendo como
 * girar. Tirar o EXIF inteiro faria a foto aparecer de lado. Por isso, quando a orientação é
 * diferente da normal, sai o EXIF original e entra um EXIF mínimo com esse único campo
 * (e as datas, se a pessoa pediu para manter). Nada é recodificado. */
(function (root) {
  'use strict';

  const LABELS = {
    exif: 'Dados da câmera (EXIF)',
    xmp: 'Dados de edição (XMP)',
    iptc: 'Legenda e autoria (IPTC/Photoshop)',
    com: 'Comentário',
    thumb: 'Miniatura embutida',
    mpf: 'Índice de imagens extras (MPF)',
    trailer: 'Dados depois do fim da imagem',
    c2pa: 'Credenciais de conteúdo (C2PA)',
    app: 'Outros dados de aplicativos',
    icc: 'Perfil de cor (ICC)',
    text: 'Textos embutidos',
    time: 'Data de modificação',
    other: 'Outros blocos de dados',
  };

  /* ---------- bytes e texto ---------- */

  const u16be = (b, o) => (b[o] << 8) | b[o + 1];
  const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

  function latin1(b, start, end) {
    let text = '';
    for (let i = start, stop = Math.min(end, b.length); i < stop; i++) text += String.fromCharCode(b[i]);
    return text;
  }
  function hasPrefix(b, offset, text) {
    if (offset + text.length > b.length) return false;
    for (let i = 0; i < text.length; i++) if (b[offset + i] !== text.charCodeAt(i)) return false;
    return true;
  }
  // UTF-8 quando é válido; senão, um byte por letra (Latin-1), como gravam as câmeras antigas.
  function decodeText(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return latin1(bytes, 0, bytes.length); }
  }
  // Texto para mostrar na tela: sem caracteres de controle e com tamanho limitado.
  function tidy(text, max = 200) {
    const clean = String(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
  }
  function concat(parts) {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let pos = 0;
    for (const part of parts) { out.set(part, pos); pos += part.length; }
    return out;
  }
  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes}\u00a0B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}\u00a0KB`;
    return `${(bytes / (1024 * 1024)).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\u00a0MB`;
  }

  /** Formato pelo começo do arquivo (não pela extensão): 'jpeg', 'png', 'webp' ou null. */
  function detect(b) {
    if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
    if (b.length >= 20 && hasPrefix(b, 0, '\x89PNG\r\n\x1a\n')) return 'png';
    if (b.length >= 20 && hasPrefix(b, 0, 'RIFF') && hasPrefix(b, 8, 'WEBP')) return 'webp';
    return null;
  }

  /* ---------- EXIF (estrutura TIFF) ---------- */

  const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
  // Campos de estrutura, que não dizem nada sobre a pessoa nem sobre o aparelho.
  const PLAIN_TAGS = new Set([0x0112, 0x011a, 0x011b, 0x0128, 0x0213, 0x8769, 0x8825, 0xa005, 0x9000, 0x9101, 0xa000, 0xa001, 0xa002, 0xa003]);
  const DATE_RE = /^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/;
  const ZONE_RE = /^[+-]\d{2}:\d{2}$/;

  /** Lê os campos que interessam de um bloco EXIF (começando em "II" ou "MM"). Nunca lança erro. */
  function readExif(t) {
    const ex = { ok: false, orientation: 0, tech: 0, software: '', gpsTagged: false, gps: null, thumbBytes: 0, makerBytes: 0 };
    if (!t || t.length < 14) return ex;
    const le = t[0] === 0x49 && t[1] === 0x49;
    if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return ex;
    const view = new DataView(t.buffer, t.byteOffset, t.byteLength);
    const u16 = (o) => view.getUint16(o, le), u32 = (o) => view.getUint32(o, le);
    if (u16(2) !== 42) return ex;

    const seen = new Set();
    function readIfd(offset) {
      if (!offset || seen.has(offset) || offset + 2 > t.length) return null;
      seen.add(offset);
      const count = Math.min(u16(offset), Math.floor((t.length - offset - 2) / 12));
      const tags = new Map();
      for (let i = 0; i < count; i++) {
        const at = offset + 2 + i * 12, type = u16(at + 2), n = u32(at + 4);
        const size = (TYPE_SIZE[type] || 0) * n;
        if (!size) continue;
        const pos = size <= 4 ? at + 8 : u32(at + 8);
        if (pos + size > t.length) continue;
        tags.set(u16(at), { type, count: n, pos, size });
      }
      const nextAt = offset + 2 + count * 12;
      return { tags, next: nextAt + 4 <= t.length ? u32(nextAt) : 0 };
    }
    const str = (e) => (e && e.type === 2 ? tidy(decodeText(t.subarray(e.pos, e.pos + e.count)).replace(/\0[\s\S]*$/, '')) : '');
    const num = (e) => (!e ? 0 : e.type === 3 ? u16(e.pos) : e.type === 4 ? u32(e.pos) : e.type === 1 ? t[e.pos] : 0);
    const rat = (e, i) => {
      const at = e.pos + i * 8, den = e.type === 10 ? view.getInt32(at + 4, le) : u32(at + 4);
      return den ? (e.type === 10 ? view.getInt32(at, le) : u32(at)) / den : NaN;
    };
    // Campos "XP" do Windows: texto em UTF-16 guardado como bytes.
    const xp = (e) => {
      if (!e || e.type !== 1) return '';
      let text = '';
      for (let i = e.pos; i + 1 < e.pos + e.count; i += 2) text += String.fromCharCode(t[i] | (t[i + 1] << 8));
      return tidy(text);
    };
    const used = new Set();
    const take = (ifd, tag) => { used.add(tag); return ifd.tags.get(tag); };
    const countTech = (ifd) => { for (const tag of ifd.tags.keys()) if (!used.has(tag) && !PLAIN_TAGS.has(tag)) ex.tech++; };

    const ifd0 = readIfd(u32(4));
    if (!ifd0) return ex;
    ex.ok = true;
    ex.orientation = num(take(ifd0, 0x0112));
    ex.make = str(take(ifd0, 0x010f));
    ex.model = str(take(ifd0, 0x0110));
    ex.software = str(take(ifd0, 0x0131));
    ex.dateTime = str(take(ifd0, 0x0132));
    ex.artist = str(take(ifd0, 0x013b)) || xp(take(ifd0, 0x9c9d));
    ex.copyright = str(take(ifd0, 0x8298));
    ex.description = str(take(ifd0, 0x010e)) || xp(take(ifd0, 0x9c9b)) || xp(take(ifd0, 0x9c9f));
    ex.comment = xp(take(ifd0, 0x9c9c));
    ex.keywords = xp(take(ifd0, 0x9c9e));
    const exifAt = num(take(ifd0, 0x8769)), gpsAt = num(take(ifd0, 0x8825));
    countTech(ifd0);

    const sub = exifAt ? readIfd(exifAt) : null;
    if (sub) {
      used.clear();
      ex.dateOriginal = str(take(sub, 0x9003));
      ex.dateDigitized = str(take(sub, 0x9004));
      ex.zoneOriginal = str(take(sub, 0x9011));
      ex.lens = str(take(sub, 0xa434));
      ex.serial = str(take(sub, 0xa431)) || str(take(sub, 0xa435));
      ex.owner = str(take(sub, 0xa430));
      const maker = take(sub, 0x927c);
      if (maker) ex.makerBytes = maker.size;
      const note = take(sub, 0x9286);
      if (note && note.count > 8) {
        // UserComment: os 8 primeiros bytes dizem a codificação.
        const body = t.subarray(note.pos + 8, note.pos + note.count);
        let text = '';
        if (hasPrefix(t, note.pos, 'UNICODE')) for (let i = 0; i + 1 < body.length; i += 2) text += String.fromCharCode(le ? body[i] | (body[i + 1] << 8) : (body[i] << 8) | body[i + 1]);
        else text = decodeText(body);
        ex.comment = ex.comment || tidy(text);
      }
      countTech(sub);
    }

    const gps = gpsAt ? readIfd(gpsAt) : null;
    if (gps && gps.tags.size) {
      ex.gpsTagged = true;
      const axis = (tag, refTag, negative) => {
        const e = gps.tags.get(tag);
        if (!e || (e.type !== 5 && e.type !== 10) || e.count < 1) return NaN;
        const part = (i) => { const v = i < e.count ? rat(e, i) : 0; return Number.isFinite(v) ? v : 0; };
        const degrees = rat(e, 0);
        if (!Number.isFinite(degrees)) return NaN;
        const value = degrees + part(1) / 60 + part(2) / 3600;
        return latin1(t, gps.tags.get(refTag)?.pos ?? 0, (gps.tags.get(refTag)?.pos ?? 0) + 1).toUpperCase() === negative ? -value : value;
      };
      const lat = axis(2, 1, 'S'), lon = axis(4, 3, 'W');
      if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0)) {
        ex.gps = { lat, lon, alt: null };
        const alt = gps.tags.get(6);
        if (alt && (alt.type === 5 || alt.type === 10)) {
          const meters = rat(alt, 0);
          if (Number.isFinite(meters)) ex.gps.alt = num(gps.tags.get(5)) === 1 ? -meters : meters;
        }
      }
    }

    // Segundo diretório: a miniatura (uma cópia pequena da foto dentro do EXIF).
    const ifd1 = ifd0.next ? readIfd(ifd0.next) : null;
    if (ifd1) {
      ex.thumbBytes = num(ifd1.tags.get(0x0202));
      const strips = ifd1.tags.get(0x0117);
      if (!ex.thumbBytes && strips) for (let i = 0; i < strips.count; i++) ex.thumbBytes += strips.type === 3 ? u16(strips.pos + i * 2) : u32(strips.pos + i * 4);
      if (!ex.thumbBytes && ifd1.tags.size) ex.thumbBytes = 1;
    }
    return ex;
  }

  /** Monta um EXIF pequeno (big-endian) só com orientação e, se pedido, as datas. */
  function buildExif({ orientation = 0, dateTime = '', dateOriginal = '', dateDigitized = '', zoneOriginal = '' }) {
    const ifd0 = [], sub = [];
    if (orientation) ifd0.push({ tag: 0x0112, type: 3, value: orientation });
    if (dateTime) ifd0.push({ tag: 0x0132, type: 2, value: dateTime });
    if (dateOriginal) sub.push({ tag: 0x9003, type: 2, value: dateOriginal });
    if (dateDigitized) sub.push({ tag: 0x9004, type: 2, value: dateDigitized });
    if (zoneOriginal) sub.push({ tag: 0x9011, type: 2, value: zoneOriginal });
    if (sub.length) ifd0.push({ tag: 0x8769, type: 4, value: 0 });   // o endereço entra depois
    if (!ifd0.length) return null;

    const extra = (e) => (e.type === 2 && e.value.length + 1 > 4 ? e.value.length + 1 + ((e.value.length + 1) & 1) : 0);
    const ifdSize = (list) => 2 + list.length * 12 + 4 + list.reduce((sum, e) => sum + extra(e), 0);
    const subAt = 8 + ifdSize(ifd0);
    const pointer = ifd0.find((e) => e.tag === 0x8769);
    if (pointer) pointer.value = subAt;
    const out = new Uint8Array(subAt + (sub.length ? ifdSize(sub) : 0));
    const view = new DataView(out.buffer);
    out.set([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8]);
    const writeIfd = (at, list) => {
      view.setUint16(at, list.length);
      let data = at + 2 + list.length * 12 + 4;
      list.forEach((e, i) => {
        const entry = at + 2 + i * 12;
        view.setUint16(entry, e.tag); view.setUint16(entry + 2, e.type);
        if (e.type === 2) {
          const count = e.value.length + 1;
          view.setUint32(entry + 4, count);
          const where = count > 4 ? data : entry + 8;
          if (count > 4) { view.setUint32(entry + 8, data); data += extra(e); }
          for (let c = 0; c < e.value.length; c++) out[where + c] = e.value.charCodeAt(c) & 0x7f;
        } else {
          view.setUint32(entry + 4, 1);
          if (e.type === 3) view.setUint16(entry + 8, e.value); else view.setUint32(entry + 8, e.value);
        }
      });
    };
    writeIfd(8, ifd0);
    if (sub.length) writeIfd(subAt, sub);
    return out;
  }

  // O que precisa continuar no arquivo depois da limpeza (ou null, se nada).
  function minimalExif(ex, opts) {
    if (!ex.ok) return null;
    const keep = { orientation: ex.orientation >= 2 && ex.orientation <= 8 ? ex.orientation : 0 };
    if (opts.keepDate) {
      if (DATE_RE.test(ex.dateTime || '')) keep.dateTime = ex.dateTime;
      if (DATE_RE.test(ex.dateOriginal || '')) keep.dateOriginal = ex.dateOriginal;
      if (DATE_RE.test(ex.dateDigitized || '')) keep.dateDigitized = ex.dateDigitized;
      if (keep.dateOriginal && ZONE_RE.test(ex.zoneOriginal || '')) keep.zoneOriginal = ex.zoneOriginal;
    }
    return buildExif(keep);
  }

  /* ---------- XMP e perfil de cor ---------- */

  const unescapeXml = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const AI_XMP = /trainedAlgorithmicMedia|algorithmicallyEnhanced|c2pa/i;

  function absorbXmp(info, text) {
    const pick = (re) => { const m = re.exec(text); return m ? tidy(unescapeXml(m[1] ?? m[2] ?? '')) : ''; };
    const first = (name) => pick(new RegExp(`<dc:${name}>[\\s\\S]{0,300}?<rdf:li[^>]*>([^<]+)<`));
    const tool = pick(/xmp:CreatorTool(?:\s*=\s*"([^"]*)"|>([^<]*)<)/);
    if (tool && !info.software.includes(tool)) info.software.push(tool);
    info.artist = info.artist || first('creator');
    info.copyright = info.copyright || first('rights');
    info.description = info.description || first('description');
    if (AI_XMP.test(text)) info.ai = true;
    const axis = (name, negative) => {
      const m = new RegExp(`exif:GPS${name}(?:\\s*=\\s*"|>)\\s*(\\d+),(\\d+(?:\\.\\d+)?)(?:,(\\d+(?:\\.\\d+)?))?([NSEW])`).exec(text);
      if (!m) return NaN;
      const value = Number(m[1]) + Number(m[2]) / 60 + Number(m[3] || 0) / 3600;
      return m[4] === negative ? -value : value;
    };
    if (/exif:GPSLatitude/.test(text)) {
      info.gpsTagged = true;
      const lat = axis('Latitude', 'S'), lon = axis('Longitude', 'W');
      if (!info.gps && Number.isFinite(lat) && Number.isFinite(lon)) info.gps = { lat, lon, alt: null };
    }
  }

  /** Nome do perfil de cor (ex.: "sRGB IEC61966-2.1", "Display P3"), lido da etiqueta 'desc'. */
  function iccName(p) {
    if (!p || p.length < 132) return '';
    const count = Math.min(u32be(p, 128), 100);
    for (let i = 0; i < count; i++) {
      const at = 132 + i * 12;
      if (at + 12 > p.length) break;
      if (!hasPrefix(p, at, 'desc')) continue;
      const off = u32be(p, at + 4), size = u32be(p, at + 8);
      if (off + Math.min(size, 20) > p.length || size < 16) return '';
      if (hasPrefix(p, off, 'desc')) return tidy(latin1(p, off + 12, off + 12 + Math.min(u32be(p, off + 8), 120)).replace(/\0[\s\S]*$/, ''), 80);
      if (hasPrefix(p, off, 'mluc') && off + 28 <= p.length) {
        const length = u32be(p, off + 20), start = off + u32be(p, off + 24);
        let text = '';
        for (let c = start; c + 1 < Math.min(start + length, p.length, start + 240); c += 2) text += String.fromCharCode((p[c] << 8) | p[c + 1]);
        return tidy(text, 80);
      }
      return '';
    }
    return '';
  }

  /* ---------- JPEG ---------- */

  /** Percorre o JPEG inteiro: segmentos, dados comprimidos de cada varredura, fim e sobras. */
  function jpegParts(b) {
    const parts = [], n = b.length;
    let pos = 2, ended = false;
    while (pos < n) {
      // Fora de um marcador: arquivo fora do padrão. O resto é copiado como está.
      if (b[pos] !== 0xff) { parts.push({ type: 'data', start: pos, end: n }); return parts; }
      let m = pos;
      while (m < n && b[m] === 0xff) m++;   // bytes de preenchimento antes do código
      if (m >= n) { parts.push({ type: 'data', start: pos, end: n }); return parts; }
      const code = b[m], start = pos;
      pos = m + 1;
      if (code === 0xd9) { parts.push({ type: 'eoi', start, end: pos }); ended = true; break; }
      if ((code >= 0xd0 && code <= 0xd8) || code === 0x01) { parts.push({ type: 'data', start, end: pos }); continue; }
      const length = pos + 2 <= n ? u16be(b, pos) : 0;
      if (length < 2 || pos + length > n) { parts.push({ type: 'data', start, end: n }); return parts; }
      const end = pos + length;
      parts.push({ type: 'seg', code, start, dataStart: pos + 2, end });
      pos = end;
      if (code === 0xda) {
        // Depois do SOS vêm os dados comprimidos, até o próximo marcador de verdade
        // (FF00 é dado, FFD0 a FFD7 são reinícios, FFFF é preenchimento).
        let p = pos;
        for (;;) {
          p = b.indexOf(0xff, p);
          if (p < 0 || p + 1 >= n) { p = n; break; }
          const next = b[p + 1];
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) { p += 2; continue; }
          if (next === 0xff) { p += 1; continue; }
          break;
        }
        parts.push({ type: 'data', start: pos, end: p });
        pos = p;
      }
    }
    if (ended && pos < n) parts.push({ type: 'trailer', start: pos, end: n });
    return parts;
  }

  /** 'keep' para o que a imagem precisa; senão, o tipo de metadado do segmento. */
  function jpegKind(b, part) {
    const { code, dataStart: at } = part;
    if (code === 0xfe) return 'com';
    if (code < 0xe0 || code > 0xef) return 'keep';
    if (code === 0xe0) return hasPrefix(b, at, 'JFXX\0') ? 'thumb' : 'keep';
    if (code === 0xee) return hasPrefix(b, at, 'Adobe') ? 'keep' : 'app';   // APP14: necessário para as cores
    if (code === 0xe1) {
      if (hasPrefix(b, at, 'Exif\0\0')) return 'exif';
      if (hasPrefix(b, at, 'http://ns.adobe.com/x')) return 'xmp';
      return 'app';
    }
    if (code === 0xe2) return hasPrefix(b, at, 'ICC_PROFILE\0') ? 'icc' : hasPrefix(b, at, 'MPF\0') ? 'mpf' : 'app';
    if (code === 0xed) return 'iptc';
    if (code === 0xeb && hasPrefix(b, at, 'JP')) return 'c2pa';
    return 'app';
  }

  function inspectJpeg(b, info) {
    let exifSeen = false, iccSeen = false;
    for (const part of jpegParts(b)) {
      const size = part.end - part.start;
      if (part.type === 'trailer') { info.extraBytes += size; continue; }
      if (part.type !== 'seg') continue;
      const kind = jpegKind(b, part);
      if (kind === 'exif') {
        info.exifBytes += size;
        if (!exifSeen) absorbExif(info, readExif(b.subarray(part.dataStart + 6, part.end)));
        exifSeen = true;
      } else if (kind === 'xmp') {
        info.xmpBytes += size;
        if (hasPrefix(b, part.dataStart, 'http://ns.adobe.com/xap/1.0/\0')) absorbXmp(info, decodeText(b.subarray(part.dataStart + 29, part.end)));
      } else if (kind === 'iptc') info.iptcBytes += size;
      else if (kind === 'com') { const text = tidy(decodeText(b.subarray(part.dataStart, part.end))); if (text) info.comments.push(text); info.commentBytes += size; }
      else if (kind === 'thumb') info.thumbBytes += size;
      else if (kind === 'mpf') info.extraBytes += size;
      else if (kind === 'c2pa') { info.ai = true; info.c2paBytes += size; }
      else if (kind === 'app') info.otherBytes += size;
      else if (kind === 'icc') {
        info.iccBytes += size;
        if (!iccSeen) info.iccName = iccName(b.subarray(part.dataStart + 14, part.end));
        iccSeen = true;
      }
    }
  }

  function jpegExifSegment(tiff) {
    const seg = new Uint8Array(10 + tiff.length);
    seg.set([0xff, 0xe1, (tiff.length + 8) >> 8, (tiff.length + 8) & 0xff, 0x45, 0x78, 0x69, 0x66, 0, 0]);
    seg.set(tiff, 10);
    return seg;
  }

  function stripJpeg(b, opts, note) {
    const out = [b.subarray(0, 2)];
    let exifDone = false;
    for (const part of jpegParts(b)) {
      const size = part.end - part.start, bytes = b.subarray(part.start, part.end);
      if (part.type === 'trailer') { note('trailer', size); continue; }
      if (part.type !== 'seg') { out.push(bytes); continue; }
      const kind = jpegKind(b, part);
      if (kind === 'keep' || (kind === 'icc' && opts.keepIcc)) { out.push(bytes); continue; }
      if (kind === 'exif' && !exifDone) {
        exifDone = true;
        const mini = minimalExif(readExif(b.subarray(part.dataStart + 6, part.end)), opts);
        if (mini) { const seg = jpegExifSegment(mini); out.push(seg); note('exif', size - seg.length); continue; }
      }
      note(kind, size);
    }
    return out;
  }

  /* ---------- PNG ---------- */

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
    return table;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function pngChunk(type, data) {
    const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  }

  // Blocos que mudam a aparência ou a animação: ficam sempre.
  const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'bKGD', 'hIST', 'pHYs', 'sPLT', 'acTL', 'fcTL', 'fdAT', 'cICP', 'mDCV', 'cLLI', 'oFFs', 'sTER']);
  function pngKind(type) {
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') return 'text';
    if (type === 'eXIf') return 'exif';
    if (type === 'tIME') return 'time';
    if (type === 'iCCP') return 'icc';
    if (type === 'caBX') return 'c2pa';
    // Letra maiúscula no começo: bloco essencial, mesmo que desconhecido.
    return PNG_KEEP.has(type) || /^[A-Z]/.test(type) ? 'keep' : 'other';
  }

  function pngChunks(b) {
    const list = [];
    let pos = 8, done = false;
    while (!done && pos + 12 <= b.length) {
      const length = u32be(b, pos), type = latin1(b, pos + 4, pos + 8), end = pos + 12 + length;
      if (end > b.length) break;
      list.push({ type, start: pos, dataStart: pos + 8, dataEnd: pos + 8 + length, end });
      pos = end;
      done = type === 'IEND';
    }
    if (!done) throw new Error('O arquivo PNG está incompleto ou danificado.');
    return { list, trailer: b.length - pos };
  }

  const AI_TEXT = /^(parameters|prompt|workflow|negative prompt|dream|sd-metadata|invokeai_metadata|invokeai_graph|generation_data|comfy|c2pa)/i;

  function absorbPngText(info, keyword, text, bytes) {
    const key = keyword.toLowerCase();
    if (key === 'xml:com.adobe.xmp') { info.xmpBytes += bytes; info.textBytes -= bytes; if (text) absorbXmp(info, text); return; }
    const value = tidy(text || '');
    if (AI_TEXT.test(key)) info.ai = true;
    else if (key === 'software') { if (value && !info.software.includes(value)) info.software.push(value); }
    else if (key === 'author' || key === 'artist') info.artist = info.artist || value;
    else if (key === 'copyright') info.copyright = info.copyright || value;
    else if (key === 'description' || key === 'title') info.description = info.description || value;
    else if (key === 'comment') { if (value) info.comments.push(value); }
    else if (key === 'creation time' || key.startsWith('date:')) info.dateText = info.dateText || value;
    else info.texts.push(tidy(keyword, 40));
  }

  function inspectPng(b, info) {
    const { list, trailer } = pngChunks(b);
    info.extraBytes += trailer;
    for (const chunk of list) {
      const kind = pngKind(chunk.type), size = chunk.end - chunk.start;
      const data = b.subarray(chunk.dataStart, chunk.dataEnd);
      if (kind === 'exif') { info.exifBytes += size; absorbExif(info, readExif(data)); }
      else if (kind === 'time') {
        info.timeBytes += size;
        if (data.length >= 7) info.modified = `${u16be(data, 0)}:${[data[2], data[3]].map((v) => String(v).padStart(2, '0')).join(':')} ${[data[4], data[5], data[6]].map((v) => String(v).padStart(2, '0')).join(':')}`;
      } else if (kind === 'icc') { info.iccBytes += size; info.iccName = tidy(latin1(data, 0, Math.min(data.indexOf(0) < 0 ? 0 : data.indexOf(0), 80)), 80); }
      else if (kind === 'c2pa') { info.ai = true; info.c2paBytes += size; }
      else if (kind === 'other') info.otherBytes += size;
      else if (kind === 'text') {
        info.textBytes += size;
        const zero = data.indexOf(0);
        const keyword = latin1(data, 0, zero < 0 ? Math.min(data.length, 79) : zero);
        let text = '';
        if (zero >= 0 && chunk.type === 'tEXt') text = latin1(data, zero + 1, Math.min(data.length, zero + 1 + 2000));
        else if (zero >= 0 && chunk.type === 'iTXt' && data[zero + 1] === 0) {
          // palavra-chave \0 compressão(2) idioma \0 palavra traduzida \0 texto em UTF-8
          const lang = data.indexOf(0, zero + 3), translated = lang < 0 ? -1 : data.indexOf(0, lang + 1);
          if (translated >= 0) text = decodeText(data.subarray(translated + 1, Math.min(data.length, translated + 1 + 200000)));
        }
        absorbPngText(info, keyword, text, size);
      }
    }
  }

  function stripPng(b, opts, note) {
    const { list, trailer } = pngChunks(b), out = [b.subarray(0, 8)];
    let exifDone = false;
    for (const chunk of list) {
      const kind = pngKind(chunk.type), size = chunk.end - chunk.start, bytes = b.subarray(chunk.start, chunk.end);
      if (kind === 'keep' || (kind === 'icc' && opts.keepIcc) || (kind === 'time' && opts.keepDate)) { out.push(bytes); continue; }
      if (kind === 'exif' && !exifDone) {
        exifDone = true;
        const mini = minimalExif(readExif(b.subarray(chunk.dataStart, chunk.dataEnd)), opts);
        if (mini) { const next = pngChunk('eXIf', mini); out.push(next); note('exif', size - next.length); continue; }
      }
      note(kind, size);
    }
    if (trailer) note('trailer', trailer);
    return out;
  }

  /* ---------- WebP ---------- */

  const WEBP_KEEP = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF']);
  const webpKind = (type) => (WEBP_KEEP.has(type) ? 'keep' : type === 'ICCP' ? 'icc' : type === 'EXIF' ? 'exif' : type === 'XMP ' ? 'xmp' : 'other');
  // Alguns programas gravam "Exif\0\0" antes do bloco, como no JPEG.
  const webpExif = (data) => (hasPrefix(data, 0, 'Exif\0\0') ? data.subarray(6) : data);

  function webpChunks(b) {
    const declared = u32le(b, 4) + 8, limit = declared > 12 && declared <= b.length ? declared : b.length;
    const list = [];
    let pos = 12;
    while (pos + 8 <= limit) {
      const size = u32le(b, pos + 4), dataEnd = pos + 8 + size;
      if (dataEnd > b.length) throw new Error('O arquivo WebP está incompleto ou danificado.');
      list.push({ type: latin1(b, pos, pos + 4), start: pos, dataStart: pos + 8, dataEnd, size });
      pos = dataEnd + (size & 1);
    }
    if (!list.length) throw new Error('O arquivo WebP está incompleto ou danificado.');
    return { list, trailer: Math.max(0, b.length - Math.max(pos, limit)) };
  }
  function webpChunk(type, data) {
    const out = new Uint8Array(8 + data.length + (data.length & 1)), view = new DataView(out.buffer);
    for (let i = 0; i < 4; i++) out[i] = type.charCodeAt(i);
    view.setUint32(4, data.length, true);
    out.set(data, 8);
    return out;
  }

  function inspectWebp(b, info) {
    const { list, trailer } = webpChunks(b);
    info.extraBytes += trailer;
    for (const chunk of list) {
      const kind = webpKind(chunk.type), size = 8 + chunk.size + (chunk.size & 1);
      const data = b.subarray(chunk.dataStart, chunk.dataEnd);
      if (kind === 'exif') { info.exifBytes += size; absorbExif(info, readExif(webpExif(data))); }
      else if (kind === 'xmp') { info.xmpBytes += size; absorbXmp(info, decodeText(data)); }
      else if (kind === 'icc') { info.iccBytes += size; info.iccName = iccName(data); }
      else if (kind === 'other') info.otherBytes += size;
    }
  }

  function stripWebp(b, opts, note) {
    const { list, trailer } = webpChunks(b);
    const extended = list[0].type === 'VP8X' && list[0].size >= 10;
    const header = b.slice(0, 12), out = [header];
    let flags = null, kept = { icc: false, exif: false }, exifDone = false;
    for (const chunk of list) {
      const kind = webpKind(chunk.type), size = 8 + chunk.size + (chunk.size & 1);
      // Reescreve o bloco com o byte de alinhamento, mesmo que o arquivo original não tivesse.
      const copy = () => (chunk.dataEnd + (chunk.size & 1) <= b.length ? b.subarray(chunk.start, chunk.start + size) : webpChunk(chunk.type, b.subarray(chunk.dataStart, chunk.dataEnd)));
      if (chunk === list[0] && extended) { flags = b.slice(chunk.start, chunk.start + size); out.push(flags); continue; }
      if (kind === 'keep') { out.push(copy()); continue; }
      if (kind === 'icc' && opts.keepIcc) { kept.icc = true; out.push(copy()); continue; }
      if (kind === 'exif' && !exifDone && extended) {
        exifDone = true;
        const mini = minimalExif(readExif(webpExif(b.subarray(chunk.dataStart, chunk.dataEnd))), opts);
        if (mini) { const next = webpChunk('EXIF', mini); kept.exif = true; out.push(next); note('exif', size - next.length); continue; }
      }
      note(kind, size);
    }
    if (trailer) note('trailer', trailer);
    // Cabeçalho VP8X: os bits dizem quais blocos existem (0x20 ICC, 0x08 EXIF, 0x04 XMP).
    if (flags) flags[8] = (flags[8] & ~0x2c) | (kept.icc ? 0x20 : 0) | (kept.exif ? 0x08 : 0);
    const total = out.reduce((sum, part) => sum + part.length, 0);
    new DataView(header.buffer).setUint32(4, total - 8, true);
    return out;
  }

  /* ---------- relatório em linguagem de leigo ---------- */

  function newInfo() {
    return {
      gps: null, gpsTagged: false, dateOriginal: '', dateTime: '', modified: '', dateText: '',
      make: '', model: '', lens: '', serial: '', owner: '', software: [],
      artist: '', copyright: '', description: '', keywords: '', comments: [], texts: [],
      orientation: 0, tech: 0, ai: false, iccName: '',
      exifBytes: 0, xmpBytes: 0, iptcBytes: 0, commentBytes: 0, thumbBytes: 0, extraBytes: 0,
      c2paBytes: 0, otherBytes: 0, iccBytes: 0, textBytes: 0, timeBytes: 0, makerBytes: 0,
    };
  }

  function absorbExif(info, ex) {
    if (!ex.ok) { info.tech++; return; }   // EXIF ilegível: conta como dado técnico desconhecido
    info.orientation = ex.orientation;
    info.gps = info.gps || ex.gps;
    info.gpsTagged = info.gpsTagged || ex.gpsTagged;
    info.dateOriginal = ex.dateOriginal || ex.dateDigitized || '';
    info.dateTime = ex.dateTime || '';
    info.zone = ex.zoneOriginal || '';
    for (const key of ['make', 'model', 'lens', 'serial', 'owner', 'artist', 'copyright', 'description', 'keywords']) info[key] = info[key] || ex[key] || '';
    if (ex.software && !info.software.includes(ex.software)) info.software.push(ex.software);
    if (ex.comment) info.comments.push(ex.comment);
    info.thumbBytes += ex.thumbBytes;
    info.makerBytes += ex.makerBytes;
    info.tech += ex.tech;
  }

  function niceDate(text) {
    const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?/.exec(text);
    return m ? `${m[3]}/${m[2]}/${m[1]} às ${m[4]}:${m[5]}` : tidy(text, 60);
  }

  /** Lista do que a foto guarda. level: 'alert' (localização), 'info' (dado pessoal ou do aparelho)
   *  ou 'plain' (não identifica ninguém: perfil de cor e orientação). */
  function describe(info) {
    const items = [];
    const add = (id, level, title, text) => items.push({ id, level, title, text });

    if (info.gps) {
      const { lat, lon, alt } = info.gps;
      add('gps', 'alert', 'Localização (GPS)', `Esta foto guarda onde foi tirada. Coordenadas: ${lat.toFixed(6)}, ${lon.toFixed(6)}${alt === null ? '' : ` (altitude de ${Math.round(alt)} m)`}.`);
    } else if (info.gpsTagged) add('gps', 'alert', 'Localização (GPS)', 'Há um bloco de GPS na foto, mas sem coordenadas completas.');

    const date = info.dateOriginal || info.dateTime || info.modified || info.dateText;
    if (date) add('date', 'info', 'Data e hora', `${info.dateOriginal ? 'Tirada em' : 'Gravada em'} ${niceDate(date)}${info.dateOriginal && info.zone ? ` (fuso ${info.zone})` : ''}.`);

    const device = [info.make && info.model.toLowerCase().startsWith(info.make.toLowerCase()) ? '' : info.make, info.model].filter(Boolean).join(' ');
    if (device || info.lens || info.serial || info.owner) {
      const bits = [device, info.lens && `lente ${info.lens}`, info.serial && `número de série ${info.serial}`, info.owner && `dono registrado: ${info.owner}`].filter(Boolean);
      add('device', 'info', 'Aparelho', `${bits.join(', ')}.`);
    }
    if (info.software.length) add('software', 'info', 'Programa usado', `${info.software.join(', ')}.`);
    if (info.thumbBytes) add('thumb', 'info', 'Miniatura embutida', `Uma cópia pequena da foto dentro do arquivo${info.thumbBytes > 1 ? ` (${formatBytes(info.thumbBytes)})` : ''}. Ela pode mostrar a imagem como era antes de um corte ou de uma edição.`);

    const words = [
      info.artist && `Autor: ${info.artist}`, info.copyright && `Direitos autorais: ${info.copyright}`,
      info.description && `Descrição: ${info.description}`, info.keywords && `Palavras-chave: ${info.keywords}`,
      ...info.comments.map((text) => `Comentário: ${text}`),
      info.texts.length && `Outros campos de texto: ${[...new Set(info.texts)].slice(0, 8).join(', ')}`,
    ].filter(Boolean);
    if (words.length) add('words', 'info', 'Comentários e direitos autorais', words.join(' · '));

    if (info.ai) add('ai', 'info', 'Marcas de imagem gerada por IA', 'Texto de geração (como o prompt) ou credenciais de conteúdo que dizem como a imagem foi criada.');
    if (info.xmpBytes || info.iptcBytes) add('edit', 'info', 'Dados de programas de edição', `Campos gravados por editores e bancos de imagens (XMP ou IPTC), ${formatBytes(info.xmpBytes + info.iptcBytes)}.`);
    if (info.tech || info.makerBytes) add('tech', 'info', 'Ajustes da câmera', `Dados técnicos do clique, como abertura, velocidade e ISO${info.makerBytes ? `, e anotações do fabricante (${formatBytes(info.makerBytes)})` : ''}.`);
    if (info.extraBytes) add('extra', 'info', 'Dados extras junto da foto', `Conteúdo guardado depois da imagem, como vídeo de foto com movimento, mapa de profundidade ou versão HDR (${formatBytes(info.extraBytes)}).`);
    if (info.otherBytes) add('other', 'info', 'Outros dados de aplicativos', `Blocos gravados por câmeras ou programas, sem efeito na imagem (${formatBytes(info.otherBytes)}).`);

    if (info.iccBytes) add('icc', 'plain', 'Perfil de cor', `${info.iccName ? `${info.iccName}. ` : ''}Não identifica você: serve para as cores aparecerem certas em qualquer tela.`);
    if (info.orientation >= 2 && info.orientation <= 8) add('orientation', 'plain', 'Orientação', 'A foto foi gravada de lado e o arquivo diz como girá-la. Essa indicação é mantida para a foto não aparecer deitada.');
    return items;
  }

  /** O que há dentro do arquivo. Lança erro se o formato não for JPG, PNG ou WebP, ou se estiver danificado. */
  function inspect(bytes) {
    const format = detect(bytes);
    if (!format) throw new Error('Formato não reconhecido. Use JPG, PNG ou WebP.');
    const info = newInfo();
    if (format === 'jpeg') inspectJpeg(bytes, info); else if (format === 'png') inspectPng(bytes, info); else inspectWebp(bytes, info);
    const items = describe(info);
    return { format, info, items, sensitive: items.some((item) => item.level !== 'plain'), empty: !items.length };
  }

  /** Remove os metadados. options: { keepIcc = true, keepDate = false }.
   *  Devolve { format, bytes, removed: [{ kind, label, bytes }], saved }. */
  function strip(bytes, options) {
    const opts = { keepIcc: true, keepDate: false, ...options };
    const format = detect(bytes);
    if (!format) throw new Error('Formato não reconhecido. Use JPG, PNG ou WebP.');
    const totals = new Map();
    const note = (kind, size) => { if (size > 0) totals.set(kind, (totals.get(kind) || 0) + size); };
    const parts = format === 'jpeg' ? stripJpeg(bytes, opts, note) : format === 'png' ? stripPng(bytes, opts, note) : stripWebp(bytes, opts, note);
    const out = concat(parts);
    return {
      format, bytes: out, saved: bytes.length - out.length,
      removed: [...totals].map(([kind, size]) => ({ kind, label: LABELS[kind], bytes: size })),
    };
  }

  root.KompresMetadata = { detect, inspect, strip, readExif, buildExif, formatBytes };
})(typeof globalThis !== 'undefined' ? globalThis : this);

/* ---------- a ferramenta da página ----------
 * Montada a cada exibição da página (src/scripts/app.ts); `document` é restrito à página
 * e `signal` é abortado quando o usuário navega para outra ferramenta. */
if (typeof kompres !== 'undefined') kompres.register('metadata', (signal, document) => {
  const M = globalThis.KompresMetadata;
  const $ = (id) => document.getElementById(id);
  const fileInput = $('metaFiles'), dropZone = $('metaDrop'), stage = $('metaStage'), cards = $('metaCards');
  const keepIcc = $('metaKeepIcc'), keepDate = $('metaKeepDate');
  const downloadBtn = $('metaDownload'), clearBtn = $('metaClear'), statusLine = $('metaStatus'), summary = $('metaSummary');

  const MAX_FILES = 20;
  const MAX_BYTES = 100 * 1024 * 1024;
  const FORMATS = {
    jpeg: { label: 'JPG', mime: 'image/jpeg', ext: 'jpg', accepts: /^(jpe?g|jpe|jfif)$/ },
    png: { label: 'PNG', mime: 'image/png', ext: 'png', accepts: /^png$/ },
    webp: { label: 'WebP', mime: 'image/webp', ext: 'webp', accepts: /^webp$/ },
  };

  let items = [];      // { id, file, format, report, removed, saved, after, blob, url, outUrl, name }
  let uid = 0, busy = false, saving = false, round = 0;

  const options = () => ({ keepIcc: keepIcc.checked, keepDate: keepDate.checked });
  function setStatus(message = '', error = false) {
    statusLine.textContent = message; statusLine.hidden = !message; statusLine.classList.toggle('error', error);
  }
  function outputName(file, format) {
    const dot = file.name.lastIndexOf('.');
    const original = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : '';
    const base = (dot > 0 ? file.name.slice(0, dot) : file.name).replace(/[\\/\x00-\x1f<>:"|?*]/g, '_').slice(0, 140) || 'foto';
    return `${base}-sem-metadados.${FORMATS[format].accepts.test(original) ? original : FORMATS[format].ext}`;
  }

  // Limpa uma foto com as opções atuais. A leitura é feita a cada vez: guardar os bytes de
  // 20 fotos grandes na memória pesaria no celular.
  async function clean(item) {
    const bytes = new Uint8Array(await item.file.arrayBuffer());
    const result = M.strip(bytes, options());
    return { removed: result.removed, saved: result.saved, after: M.inspect(result.bytes), blob: new Blob([result.bytes], { type: FORMATS[result.format].mime }) };
  }
  function apply(item, result) {
    if (item.outUrl) URL.revokeObjectURL(item.outUrl);
    Object.assign(item, result, { outUrl: URL.createObjectURL(result.blob) });
  }

  /* ---------- entrada ---------- */

  async function addFiles(files) {
    if (busy || !files.length) return;
    busy = true; updateUI();
    const errors = [];
    try {
      for (const file of files) {
        if (signal.aborted) return;
        if (items.length >= MAX_FILES) { errors.push(`O limite é de ${MAX_FILES} fotos por vez: as demais ficaram de fora.`); break; }
        if (file.size > MAX_BYTES) { errors.push(`${file.name}: o limite é de 100 MB por foto.`); continue; }
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const format = M.detect(bytes);
          if (!format) {
            errors.push(/\.(heic|heif)$/i.test(file.name) || /hei[cf]/.test(file.type)
              ? `${file.name}: fotos HEIC ainda não são aceitas aqui. Converta para JPG antes.`
              : `${file.name}: use fotos JPG, PNG ou WebP.`);
            continue;
          }
          const item = { id: ++uid, file, format, report: M.inspect(bytes), name: outputName(file, format), url: URL.createObjectURL(file) };
          const result = M.strip(bytes, options());
          apply(item, { removed: result.removed, saved: result.saved, after: M.inspect(result.bytes), blob: new Blob([result.bytes], { type: FORMATS[format].mime }) });
          items.push(item);
          render();
        } catch (error) {
          errors.push(`${file.name}: ${error?.message || 'não foi possível ler o arquivo.'}`);
        }
      }
      setStatus(errors.join(' '), errors.length > 0);
    } finally { busy = false; render(); }
  }

  fileInput.addEventListener('change', () => { const files = [...fileInput.files]; fileInput.value = ''; addFiles(files); });
  kompres.fileDrop({ signal, document, zone: dropZone, onFiles: (files) => addFiles(files) });

  // Opção mudou: refaz a limpeza de todas as fotos (a leitura do que havia dentro não muda).
  async function redo() {
    const turn = ++round;
    for (const item of [...items]) {
      try {
        const result = await clean(item);
        if (turn !== round || signal.aborted || !items.includes(item)) { if (turn !== round || signal.aborted) return; continue; }
        apply(item, result);
      } catch (error) {
        if (turn !== round) return;
        setStatus(`${item.file.name}: ${error?.message || 'não foi possível refazer a limpeza.'}`, true);
      }
    }
    if (turn === round) render();
  }
  keepIcc.addEventListener('change', redo);
  keepDate.addEventListener('change', redo);

  /* ---------- cartões ---------- */

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function foundBlock(item) {
    const block = el('div', 'meta-block');
    block.append(el('h3', '', 'O que esta foto guarda'));
    const { report } = item;
    if (report.empty) { block.append(el('p', 'meta-note meta-ok', 'Nenhum metadado encontrado. Esta foto já está limpa.')); return block; }
    if (!report.sensitive) block.append(el('p', 'meta-note meta-ok', 'Nada sensível: sem localização, data, dados do aparelho ou comentários.'));
    const list = el('ul', 'meta-list');
    for (const entry of report.items) {
      const row = el('li', `meta-item is-${entry.level}`);
      row.append(el('strong', '', entry.title), el('span', '', entry.text));
      list.append(row);
    }
    block.append(list);
    return block;
  }

  function resultBlock(item) {
    const block = el('div', 'meta-block meta-result');
    block.append(el('h3', '', 'Depois da limpeza'));
    if (item.removed.length) {
      const percent = item.file.size ? (item.saved / item.file.size) * 100 : 0;
      block.append(el('p', 'meta-note', `${M.formatBytes(Math.max(0, item.saved))} a menos (${percent < 0.1 ? 'menos de 0,1' : percent.toFixed(1).replace('.', ',')}% do arquivo). A imagem não foi recomprimida: os pixels são os mesmos.`));
      const list = el('ul', 'meta-removed');
      for (const entry of item.removed) {
        const row = el('li');
        row.append(el('span', '', entry.label), el('span', 'meta-size', M.formatBytes(entry.bytes)));
        list.append(row);
      }
      block.append(list);
    } else {
      block.append(el('p', 'meta-note', 'Não havia o que remover com as opções escolhidas. O arquivo sai igual ao original.'));
    }
    const left = item.after.items.map((entry) => entry.title.toLowerCase());
    block.append(el('p', 'meta-kept', left.length ? `Continua no arquivo: ${left.join(', ')}.` : 'Não sobrou nenhum metadado no arquivo.'));
    const link = el('a', 'meta-download dl-ico', 'Baixar foto limpa');
    link.href = item.outUrl; link.download = item.name;
    link.setAttribute('data-ah-label', 'Baixar foto limpa');
    link.setAttribute('aria-label', `Baixar ${item.name}`);
    block.append(link);
    return block;
  }

  function render() {
    cards.replaceChildren(...items.map((item) => {
      const card = el('article', 'meta-card');
      if (item.report.items.some((entry) => entry.level === 'alert')) card.classList.add('has-alert');

      const head = el('div', 'meta-head');
      const thumb = el('img', 'meta-thumb');
      thumb.src = item.url; thumb.alt = ''; thumb.loading = 'lazy'; thumb.decoding = 'async'; thumb.draggable = false;
      const title = el('div', 'meta-title');
      const name = el('strong', '', item.file.name); name.title = item.file.name;
      title.append(name, el('small', '', `${FORMATS[item.format].label} · ${M.formatBytes(item.file.size)}`));
      const remove = el('button', 'meta-remove', '×');
      remove.type = 'button';
      remove.innerHTML = '<span class="ico i-x" aria-hidden="true"></span>';
      remove.setAttribute('aria-label', `Tirar ${item.file.name} da lista`);
      remove.setAttribute('data-ah-label', 'Tirar foto da lista');
      remove.addEventListener('click', () => { dispose(item); items = items.filter((other) => other !== item); render(); });
      head.append(thumb, title, remove);

      const body = el('div', 'meta-body');
      body.append(foundBlock(item), resultBlock(item));
      card.append(head, body);
      return card;
    }));
    updateUI();
  }

  function dispose(item) { URL.revokeObjectURL(item.url); if (item.outUrl) URL.revokeObjectURL(item.outUrl); }

  function updateUI() {
    const count = items.length;
    stage.hidden = !count;
    clearBtn.disabled = busy || !count;
    downloadBtn.disabled = busy || saving || !count;
    dl.update(count);
    if (!count) { summary.textContent = ''; return; }
    const located = items.filter((item) => item.report.items.some((entry) => entry.level === 'alert')).length;
    const saved = items.reduce((sum, item) => sum + Math.max(0, item.saved), 0);
    summary.textContent = [
      `${count} ${count === 1 ? 'foto' : 'fotos'}`,
      located ? `${located} com localização (GPS)` : 'nenhuma com localização (GPS)',
      `${M.formatBytes(saved)} de metadados removidos`,
    ].join(' · ');
  }

  /* ---------- saída ---------- */

  async function downloadAll() {
    if (busy || saving || !items.length) return;
    const files = items.map((item) => ({ name: item.name, blob: item.blob }));
    saving = true; updateUI();
    if (files.length > 1) downloadBtn.textContent = kompres.downloads.busyLabel();
    try {
      // Imagens já são comprimidas: o ZIP sem recompressão sai mais rápido e do mesmo tamanho.
      const result = await kompres.downloads.saveFiles(files, { zipName: 'kompres-sem-metadados.zip', store: true });
      setStatus(result === 'folder' ? `${files.length} fotos salvas na pasta escolhida.` : '');
    } catch { setStatus('Não foi possível salvar os arquivos. Tente outra forma de baixar na setinha ao lado do botão.', true); }
    finally { saving = false; updateUI(); }
  }
  downloadBtn.addEventListener('click', downloadAll);
  // Várias fotos: separadas, numa pasta ou em ZIP (setinha ao lado do botão).
  const dl = kompres.downloads.attach({ signal, button: downloadBtn, onPick: () => downloadAll() });

  clearBtn.addEventListener('click', () => {
    if (busy) return;
    round++; items.forEach(dispose); items = [];
    setStatus(); render();
  });

  updateUI();

  // Saiu da página: descarta as leituras em andamento e libera os endereços das imagens.
  signal.addEventListener('abort', () => { round++; items.forEach(dispose); items = []; });
});
