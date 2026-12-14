// Guarda una copia de la ÚLTIMA clase abierta dentro de la app (IndexedDB), para
// que al volver a abrir la app se cargue sola, sin elegirla en Archivos.
// Solo se guarda una (la anterior se sustituye): ≈ 50–90 MB. Si iOS la borra
// por falta de espacio, la app vuelve a la pantalla de «Abrir clase».
//
//   guardarUltima(file) -> Promise<boolean>
//   leerUltima()        -> Promise<File|null>

const BD = 'videopiano';
const ALMACEN = 'ultima';

function abrirBD() {
  return new Promise((ok, mal) => {
    const r = indexedDB.open(BD, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ALMACEN);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => mal(r.error);
  });
}

function operar(modo, fn) {
  return abrirBD().then((db) => new Promise((ok, mal) => {
    const tx = db.transaction(ALMACEN, modo);
    const r = fn(tx.objectStore(ALMACEN));
    tx.oncomplete = () => { db.close(); ok(r && r.result); };
    tx.onerror = tx.onabort = () => { db.close(); mal(tx.error); };
  }));
}

export async function guardarUltima(file) {
  try {
    // Pedir que iOS no la borre por su cuenta (si lo permite).
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    // Se guarda como Blob + nombre (algunos WebKit no guardan bien objetos File).
    const blob = file.slice(0, file.size, file.type || 'video/mp4');
    await operar('readwrite', (s) => s.put({ nombre: file.name, tipo: file.type || 'video/mp4', blob }, 'clase'));
    return true;
  } catch {
    return false;
  }
}

export async function leerUltima() {
  try {
    const d = await operar('readonly', (s) => s.get('clase'));
    if (!d || !d.blob || !d.blob.size) return null;
    return new File([d.blob], d.nombre, { type: d.tipo });
  } catch {
    return null;
  }
}
