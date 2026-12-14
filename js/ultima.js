// Guarda una copia de la ÚLTIMA clase abierta dentro de la app (IndexedDB), para
// que al volver a abrir la app se cargue sola, sin elegirla en Archivos.
// Solo se guarda una (la anterior se sustituye): ≈ 50–90 MB. Si iOS la borra
// por falta de espacio, la app vuelve a la pantalla de «Abrir clase».
//
// Dos formas de guardar, por compatibilidad:
//   1) el vídeo entero como Blob (lo normal);
//   2) si falla, en trozos de 8 MB como ArrayBuffer (lo más compatible: algunos
//      WebKit dentro de apps no guardan Blobs en IndexedDB).
// El resultado de cada intento queda en localStorage («vp:ultima-estado») para
// poder explicar en pantalla por qué no se abrió sola.
//
//   guardarUltima(file) -> Promise<{ok, modo, error}>
//   leerUltima()        -> Promise<{file|null, motivo}>
//   estadoUltima()      -> último resultado guardado (o null)

const BD = 'videopiano';
const ALMACEN = 'ultima';
const TROZO = 8 * 1024 * 1024;

function abrirBD() {
  return new Promise((ok, mal) => {
    if (!('indexedDB' in self) || !indexedDB) { mal(new Error('sin IndexedDB')); return; }
    const r = indexedDB.open(BD, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ALMACEN);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => mal(r.error || new Error('no se abre IndexedDB'));
    r.onblocked = () => mal(new Error('IndexedDB bloqueada'));
  });
}

/** Ejecuta fn(store) en una transacción; devuelve lo que diga la última petición. */
function operar(modo, fn) {
  return abrirBD().then((db) => new Promise((ok, mal) => {
    let tx;
    try { tx = db.transaction(ALMACEN, modo); } catch (e) { db.close(); mal(e); return; }
    let r;
    try { r = fn(tx.objectStore(ALMACEN)); } catch (e) { db.close(); mal(e); return; }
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

export async function guardarUltima(file) {
  const base = { nombre: file.name, mb: +(file.size / 1048576).toFixed(1) };
  let persist = null;
  try { if (navigator.storage && navigator.storage.persist) persist = await navigator.storage.persist(); } catch { /* nada */ }
  anotar({ ...base, ok: false, error: 'guardando… (no terminó)', persist });

  const meta = { nombre: file.name, tipo: file.type || 'video/mp4', size: file.size };
  let error1;
  // 1) Entero, como Blob («vp:forzar-trozos» = 1 lo salta: solo para la prueba automática)
  try {
    if (localStorage.getItem('vp:forzar-trozos') === '1') throw new Error('forzado a trozos (prueba)');
    const blob = file.slice(0, file.size, meta.tipo);
    await operar('readwrite', (s) => { s.clear(); return s.put({ ...meta, blob }, 'clase'); });
    // Comprobar que se puede leer de vuelta (algunos WebKit dicen «guardado» y luego no lo dan).
    const vuelta = await operar('readonly', (s) => s.get('clase'));
    if (!vuelta || !vuelta.blob || vuelta.blob.size !== file.size) throw new Error('al leerlo de vuelta no está entero');
    const cabeza = new Uint8Array(await vuelta.blob.slice(0, 8).arrayBuffer());
    if (cabeza.length !== 8) throw new Error('al leerlo de vuelta no se puede leer');
    const r = { ...base, ok: true, modo: 'entero', persist };
    anotar(r);
    return r;
  } catch (e) {
    error1 = textoError(e);
  }
  // 2) En trozos de 8 MB
  try {
    await operar('readwrite', (s) => s.clear());
    const n = Math.ceil(file.size / TROZO);
    for (let i = 0; i < n; i++) {
      const buf = await file.slice(i * TROZO, Math.min(file.size, (i + 1) * TROZO)).arrayBuffer();
      await operar('readwrite', (s) => s.put(buf, 'trozo-' + i));
    }
    // La ficha va al final: si se corta a medias, no queda una copia incompleta.
    await operar('readwrite', (s) => s.put({ ...meta, trozos: n }, 'clase'));
    const r = { ...base, ok: true, modo: 'trozos', error: 'entero falló: ' + error1, persist };
    anotar(r);
    return r;
  } catch (e) {
    try { await operar('readwrite', (s) => s.clear()); } catch { /* nada */ }
    const r = { ...base, ok: false, error: `entero: ${error1} · trozos: ${textoError(e)}`, persist };
    anotar(r);
    return r;
  }
}

export async function leerUltima() {
  try {
    const d = await operar('readonly', (s) => s.get('clase'));
    if (!d) return { file: null, motivo: 'no hay copia guardada' };
    let blob;
    if (d.blob) {
      blob = d.blob;
    } else if (d.trozos) {
      const partes = [];
      for (let i = 0; i < d.trozos; i++) {
        const b = await operar('readonly', (s) => s.get('trozo-' + i));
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
