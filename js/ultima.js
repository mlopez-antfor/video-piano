// Copias de las ÚLTIMAS 3 CLASES abiertas dentro de la app (IndexedDB), para que
// cada pestaña, al recargarse, vuelva a abrir SU clase sin elegirla en Archivos
// (el usuario tiene 2 o 3 pestañas de VideoPiano con clases distintas).
// Al guardar una cuarta se borra la más antigua: como mucho ≈ 3 × 90 MB.
// Si iOS las borra por falta de espacio, la app vuelve a «Abrir clase».
//
// Dos formas de guardar, por compatibilidad:
//   1) el vídeo entero como Blob (lo normal), comprobado leyéndolo de vuelta;
//   2) si falla, en trozos de 8 MB como ArrayBuffer (algunos WebKit dentro de
//      apps no guardan Blobs en IndexedDB).
// El resultado del último guardado queda en localStorage («vp:ultima-estado»)
// para poder explicar en pantalla por qué no se abrió sola.
//
//   guardarClase(file)  -> Promise<{ok, modo, error}>   (y borra las que sobren)
//   tocarClase(nombre)  -> la marca como recién usada (para no borrarla la primera)
//   leerClase(nombre)   -> Promise<{file|null, motivo}>
//   claseReciente()     -> Promise<string|null>  nombre de la última usada
//   estadoUltima()      -> último resultado de guardado (o null)

const BD = 'videopiano';
const FICHAS = 'clases';      // nombre -> {nombre, tipo, size, cuando, blob? | trozos?}
const TROZOS = 'trozos';      // `${nombre}#${i}` -> ArrayBuffer
const MAXIMO = 3;
const TROZO = 8 * 1024 * 1024;

function abrirBD() {
  return new Promise((ok, mal) => {
    if (!('indexedDB' in self) || !indexedDB) { mal(new Error('sin IndexedDB')); return; }
    const r = indexedDB.open(BD, 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      // Versión 1 (hasta la v13 de la app): una sola copia en «ultima». Se descarta.
      if (db.objectStoreNames.contains('ultima')) db.deleteObjectStore('ultima');
      if (!db.objectStoreNames.contains(FICHAS)) db.createObjectStore(FICHAS);
      if (!db.objectStoreNames.contains(TROZOS)) db.createObjectStore(TROZOS);
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => mal(r.error || new Error('no se abre IndexedDB'));
    r.onblocked = () => mal(new Error('IndexedDB bloqueada (¿otra pestaña con una versión vieja?)'));
  });
}

/** Ejecuta fn(fichas, trozos) en una transacción; devuelve el resultado de la petición que devuelva fn. */
function operar(modo, fn) {
  return abrirBD().then((db) => new Promise((ok, mal) => {
    let tx, r;
    try {
      tx = db.transaction([FICHAS, TROZOS], modo);
      r = fn(tx.objectStore(FICHAS), tx.objectStore(TROZOS));
    } catch (e) { db.close(); mal(e); return; }
    tx.oncomplete = () => { db.close(); ok(r && r.result); };
    tx.onerror = tx.onabort = () => { db.close(); mal(tx.error || new Error('transacción abortada')); };
  }));
}

const textoError = (e) => (e && (e.name ? `${e.name}: ${e.message}` : String(e))) || 'error desconocido';

function anotar(estado) {
  try { localStorage.setItem('vp:ultima-estado', JSON.stringify({ ...estado, cuando: Date.now() })); } catch { /* nada */ }
}
export function estadoUltima() {
  try { return JSON.parse(localStorage.getItem('vp:ultima-estado')); } catch { return null; }
}

/** Borra la ficha y los trozos de una clase (dentro de una transacción ya abierta). */
function borrarEn(fichas, trozos, ficha) {
  fichas.delete(ficha.nombre);
  for (let i = 0; i < (ficha.trozos || 0); i++) trozos.delete(`${ficha.nombre}#${i}`);
}

async function todasLasFichas() {
  const lista = await operar('readonly', (f) => f.getAll());
  // getAll devuelve también los Blobs, pero en WebKit no se cargan en memoria hasta leerlos.
  return (lista || []).sort((a, b) => (b.cuando || 0) - (a.cuando || 0));
}

/** Deja solo las MAXIMO más recientes. */
async function recortar() {
  const lista = await todasLasFichas();
  const sobran = lista.slice(MAXIMO);
  if (sobran.length) await operar('readwrite', (f, t) => { for (const s of sobran) borrarEn(f, t, s); });
}

export async function guardarClase(file) {
  const base = { nombre: file.name, mb: +(file.size / 1048576).toFixed(1) };
  let persist = null;
  try { if (navigator.storage && navigator.storage.persist) persist = await navigator.storage.persist(); } catch { /* nada */ }
  anotar({ ...base, ok: false, error: 'guardando… (no terminó)', persist });

  const meta = { nombre: file.name, tipo: file.type || 'video/mp4', size: file.size };
  // Antes de nada, quitar la copia anterior de esta misma clase (si la hay).
  try {
    const vieja = await operar('readonly', (f) => f.get(file.name));
    if (vieja) await operar('readwrite', (f, t) => borrarEn(f, t, vieja));
  } catch { /* seguimos */ }

  let error1;
  // 1) Entero, como Blob («vp:forzar-trozos» = 1 lo salta: solo para la prueba automática)
  try {
    if (localStorage.getItem('vp:forzar-trozos') === '1') throw new Error('forzado a trozos (prueba)');
    const blob = file.slice(0, file.size, meta.tipo);
    await operar('readwrite', (f) => f.put({ ...meta, cuando: Date.now(), blob }, file.name));
    // Comprobar que se puede leer de vuelta (algunos WebKit dicen «guardado» y luego no lo dan).
    const vuelta = await operar('readonly', (f) => f.get(file.name));
    if (!vuelta || !vuelta.blob || vuelta.blob.size !== file.size) throw new Error('al leerlo de vuelta no está entero');
    const cabeza = new Uint8Array(await vuelta.blob.slice(0, 8).arrayBuffer());
    if (cabeza.length !== 8) throw new Error('al leerlo de vuelta no se puede leer');
    await recortar();
    const r = { ...base, ok: true, modo: 'entero', persist };
    anotar(r);
    return r;
  } catch (e) {
    error1 = textoError(e);
    try { await operar('readwrite', (f) => f.delete(file.name)); } catch { /* nada */ }
  }
  // 2) En trozos de 8 MB
  const n = Math.ceil(file.size / TROZO);
  try {
    for (let i = 0; i < n; i++) {
      const buf = await file.slice(i * TROZO, Math.min(file.size, (i + 1) * TROZO)).arrayBuffer();
      await operar('readwrite', (f, t) => t.put(buf, `${file.name}#${i}`));
    }
    // La ficha va al final: si se corta a medias, no queda una copia incompleta a la vista.
    await operar('readwrite', (f) => f.put({ ...meta, cuando: Date.now(), trozos: n }, file.name));
    await recortar();
    const r = { ...base, ok: true, modo: 'trozos', error: 'entero falló: ' + error1, persist };
    anotar(r);
    return r;
  } catch (e) {
    try { await operar('readwrite', (f, t) => borrarEn(f, t, { nombre: file.name, trozos: n })); } catch { /* nada */ }
    const r = { ...base, ok: false, error: `entero: ${error1} · trozos: ${textoError(e)}`, persist };
    anotar(r);
    return r;
  }
}

export async function tocarClase(nombre) {
  try {
    const d = await operar('readonly', (f) => f.get(nombre));
    if (d) await operar('readwrite', (f) => f.put({ ...d, cuando: Date.now() }, nombre));
  } catch { /* no pasa nada */ }
}

export async function claseReciente() {
  try {
    const lista = await todasLasFichas();
    return lista.length ? lista[0].nombre : null;
  } catch {
    return null;
  }
}

export async function leerClase(nombre) {
  try {
    const d = await operar('readonly', (f) => f.get(nombre));
    if (!d) return { file: null, motivo: `no hay copia de «${nombre}» (se guardan las ${MAXIMO} últimas clases)` };
    let blob;
    if (d.blob) {
      blob = d.blob;
    } else if (d.trozos) {
      const partes = [];
      for (let i = 0; i < d.trozos; i++) {
        const b = await operar('readonly', (f, t) => t.get(`${nombre}#${i}`));
        if (!b) return { file: null, motivo: `falta el trozo ${i + 1} de ${d.trozos}` };
        partes.push(b);
      }
      blob = new Blob(partes, { type: d.tipo });
    } else {
      return { file: null, motivo: 'copia sin datos' };
    }
    if (!blob.size || (d.size && blob.size !== d.size)) return { file: null, motivo: `copia incompleta (${blob.size} de ${d.size} bytes)` };
    return { file: new File([blob], d.nombre, { type: d.tipo }), motivo: '' };
  } catch (e) {
    return { file: null, motivo: 'error al leer: ' + textoError(e) };
  }
}
