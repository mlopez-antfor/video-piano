// Lee los capítulos que TraductorVideos guarda dentro del MP4.
//
// Van en la etiqueta «capitulos» (metadatos de QuickTime: moov/udta/meta con
// keys + ilst), como JSON:  [{"t": segundos, "es": "…", "en": "…"}, …]
// Solo se leen las cabeceras de las cajas y la caja moov (≈1 MB); el vídeo
// no se carga en memoria.
//
// Interfaz:
//   leerCapitulos(file) -> Promise<Array<{t, es, en}>>  ([] si no hay)
//   capitulosDeMoov(bytes) -> idem, a partir de la caja moov ya leída (para pruebas)

const td = new TextDecoder('utf-8');
const MAX_MOOV = 64 * 1024 * 1024;

function tipo(b, o) {
  return String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
}

/** Recorre las cajas hijas de b[desde..hasta]: cb(tipo, inicioDatos, fin). */
function hijas(b, dv, desde, hasta, cb) {
  let o = desde;
  while (o + 8 <= hasta) {
    let size = dv.getUint32(o);
    let h = 8;
    if (size === 1) { size = Number(dv.getBigUint64(o + 8)); h = 16; }
    else if (size === 0) size = hasta - o;
    if (size < h || o + size > hasta) break;
    if (cb(tipo(b, o), o + h, o + size) === false) return;
    o += size;
  }
}

function buscar(b, dv, desde, hasta, nombre) {
  let r = null;
  hijas(b, dv, desde, hasta, (t, i, f) => {
    if (t === nombre) { r = [i, f]; return false; }
  });
  return r;
}

/** Metadatos de una caja meta (mdta): { clave: texto } */
function leerMeta(b, dv, inicio, fin) {
  // meta puede ser «full box» (4 bytes de versión) o no; se nota en si empieza por hdlr.
  let desde = inicio;
  if (fin - inicio >= 8 && tipo(b, inicio) !== 'hdlr') desde += 4;
  const claves = [];
  const out = {};
  const keys = buscar(b, dv, desde, fin, 'keys');
  if (keys) {
    let o = keys[0] + 8; // versión+flags (4) y número de claves (4)
    while (o + 8 <= keys[1]) {
      const sz = dv.getUint32(o);
      if (sz < 8) break;
      claves.push(td.decode(b.subarray(o + 8, o + sz)));
      o += sz;
    }
  }
  const ilst = buscar(b, dv, desde, fin, 'ilst');
  if (ilst) {
    // Cada hija de ilst: su «tipo» es el número de clave (1, 2…), y dentro va una caja data.
    let o = ilst[0];
    while (o + 8 <= ilst[1]) {
      const sz = dv.getUint32(o);
      if (sz < 8) break;
      const idx = dv.getUint32(o + 4);
      const data = buscar(b, dv, o + 8, o + sz, 'data');
      if (data && claves[idx - 1] !== undefined) {
        out[claves[idx - 1]] = td.decode(b.subarray(data[0] + 8, data[1])); // tipo (4) + idioma (4)
      }
      o += sz;
    }
  }
  return out;
}

function limpiar(lista) {
  if (!Array.isArray(lista)) return [];
  return lista
    .filter((c) => c && isFinite(c.t))
    .map((c) => ({ t: Number(c.t), es: String(c.es || c.en || ''), en: String(c.en || c.es || '') }))
    .sort((a, b) => a.t - b.t);
}

export function capitulosDeMoov(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // b es la caja moov entera (con su cabecera).
  let metas = [];
  hijas(b, dv, 8, b.length, (t, i, f) => {
    if (t === 'meta') metas.push([i, f]);
    if (t === 'udta') hijas(b, dv, i, f, (t2, i2, f2) => { if (t2 === 'meta') metas.push([i2, f2]); });
  });
  for (const [i, f] of metas) {
    const m = leerMeta(b, dv, i, f);
    if (m.capitulos) {
      try { return limpiar(JSON.parse(m.capitulos)); } catch { return []; }
    }
  }
  return [];
}

async function leerTrozo(file, desde, n) {
  return new Uint8Array(await file.slice(desde, desde + n).arrayBuffer());
}

export async function leerCapitulos(file) {
  let o = 0;
  while (o + 8 <= file.size) {
    const h = await leerTrozo(file, o, 16);
    const dv = new DataView(h.buffer);
    let size = dv.getUint32(0);
    if (size === 1) size = Number(dv.getBigUint64(8));
    else if (size === 0) size = file.size - o;
    if (size < 8) return [];
    if (tipo(h, 0) === 'moov') {
      if (size > MAX_MOOV) return [];
      return capitulosDeMoov(await leerTrozo(file, o, size));
    }
    o += size;
  }
  return [];
}
