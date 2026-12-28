// VideoPiano: reproductor para estudiar las clases dobladas, con el acorde que se toca.
import { initMidi, reconectarMidi, onNoteOn, onNoteOff, onStateChange, getState } from './midi.js?v=16';
import { detectChord, rootName } from './chords.js?v=16';
import { leerCapitulos } from './mp4.js?v=16';
import { guardarClase as guardarCopia, tocarClase as tocarCopia, leerClase as leerCopia, claseReciente, estadoUltima } from './ultima.js?v=16';

const $ = (id) => document.getElementById(id);
const video = $('video');
const panel = $('panel');
const LOCAL = location.protocol === 'http:';   // en el Mac (servidor.py), no en GitHub Pages
const AYUDA_INICIO = $('ayuda-inicio').innerHTML;
// La versión (v5, v6…; «dev» en el Mac) también delante del título del vídeo.
$('version-cabecera').textContent = $('app-version').textContent;

// Registro: en el Mac lo manda a servidor.py (para leerlo allí); publicado, a la consola.
function log(texto) {
  console.log(texto);
  if (LOCAL) fetch('/registro', { method: 'POST', body: texto }).catch(() => {});
}
window.addEventListener('error', (e) => log(`ERROR JS: ${e.message} (${e.filename}:${e.lineno})`));
window.addEventListener('unhandledrejection', (e) => log(`ERROR promesa: ${e.reason}`));

// ---------- Datos guardados (en el iPad) ----------
const guardado = {
  leer(k, def) { try { const v = localStorage.getItem('vp:' + k); return v === null ? def : JSON.parse(v); } catch { return def; } },
  poner(k, v) { try { localStorage.setItem('vp:' + k, JSON.stringify(v)); } catch { /* lleno o sin permiso */ } },
};

// ---------- Estado de la clase abierta ----------
let clave = null;          // nombre del fichero: identifica la clase para recordar por dónde iba
let urlVideo = null;
let capitulos = [];
let marcaA = null, marcaB = null, bucle = false;
let empezado = false;      // se ha reproducido algo desde que se abrió
let restaurar = 0;         // segundo donde seguir al abrir
let fuente = null;         // el fichero de la clase abierta (para volver a cargarlo)
let listo = false;         // el vídeo ya cargó y está en su punto (si no, currentTime no vale)
let reintentos = 0;        // cargas fallidas seguidas (iOS a veces falla a la primera)
let liberado = false;      // pestaña escondida: se suelta el vídeo para no ocupar el iPad

function datosClase() { return guardado.leer('clase:' + clave, {}); }
function guardarClase() {
  if (!clave) return;
  guardado.poner('clase:' + clave, {
    pos: listo ? video.currentTime || 0 : restaurar, a: marcaA, b: marcaB, bucle, cuando: Date.now(),
  });
}

// ---------- Abrir un vídeo ----------
$('fichero').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';     // para poder volver a elegir el mismo fichero
  if (f) abrir(f);
});

// guardar: false cuando la clase ya viene de la copia guardada (no hace falta copiarla otra vez).
async function abrir(f, guardar = true) {
  guardarClase();          // la clase anterior, si la había
  clave = f.name;
  const d = datosClase();
  marcaA = d.a ?? null; marcaB = d.b ?? null; bucle = !!d.bucle && marcaA !== null && marcaB !== null;
  restaurar = d.pos || 0;
  empezado = false;
  capitulos = [];
  pintarCapitulos();

  fuente = f; reintentos = 0; liberado = false;
  $('inicio').hidden = true;
  $('reproductor').hidden = false;
  $('titulo').textContent = f.name.replace(/\.(mp4|m4v|mov)$/i, '');
  video.playbackRate = 1;
  $('velocidad').querySelector('.txt').textContent = '1×';
  $('velocidad').classList.remove('activo');
  cargarVideo();
  aviso('Cargando…');
  mostrarPanel();
  pintarBucle();
  log(`Abierta «${f.name}» (${(f.size / 1048576).toFixed(1)} MB), seguir en ${fmt(restaurar)}`);
  pedirPantallaEncendida();
  // La pestaña apunta en su dirección qué clase tiene (…/#nombre): al recargarse, abre esa.
  history.replaceState(null, '', location.pathname + location.search + '#' + encodeURIComponent(f.name));
  if (guardar) guardarCopia(f).then((r) => log(r.ok ? `Copia de la clase guardada (${r.modo}${r.error ? '; ' + r.error : ''})` : `No se pudo guardar la copia: ${r.error}`));
  else tocarCopia(f.name);   // recién usada: así no es la primera en borrarse

  try {
    capitulos = await leerCapitulos(f);
  } catch (err) {
    capitulos = [];
    log(`No se pudieron leer los capítulos: ${err}`);
  }
  if (clave === f.name) {
    log(`Capítulos: ${capitulos.length}`);
    pintarCapitulos();
  }
}

// Carga (o vuelve a cargar) el vídeo de la clase, para seguir en `restaurar`.
function cargarVideo() {
  listo = false;
  if (urlVideo) URL.revokeObjectURL(urlVideo);
  urlVideo = URL.createObjectURL(fuente);
  video.src = urlVideo;
  video.load();
}

video.addEventListener('loadedmetadata', () => {
  listo = true; reintentos = 0;
  if (restaurar > 3 && restaurar < video.duration - 5) video.currentTime = restaurar;
  aviso(restaurar > 3 ? `Toca para seguir (${fmt(restaurar)})` : 'Toca para empezar');
  actualizarTiempo();
  prepararPistas();
});
video.addEventListener('error', () => {
  if (liberado || !fuente) return;
  const e = video.error;
  const que = { 1: 'cancelado', 2: 'error al leer', 3: 'no se puede decodificar', 4: 'formato no compatible' }[e?.code] || 'error';
  log(`ERROR vídeo ${e?.code} ${e?.message || ''} (intento ${reintentos + 1})`);
  listo = false;
  // En el iPad a veces falla y a la segunda va (lo vio el usuario): se reintenta solo.
  if (reintentos < 4) {
    reintentos++;
    aviso('Cargando…');
    setTimeout(() => { if (!liberado && video.error) cargarVideo(); }, 400 * reintentos);
    return;
  }
  aviso(`No se puede reproducir este vídeo (${que}). Toca para reintentar`);
});

// ---------- Tocar = pausa / seguir ----------
$('zona').addEventListener('click', () => {
  if (fuente && video.error) { reintentos = 0; aviso('Cargando…'); cargarVideo(); return; }
  if (!video.src) return;
  if (video.paused) seguir(); else pausar();
});

function pausar() { video.pause(); }
function seguir() {
  video.play().catch((err) => { aviso('No arranca: ' + err.message); log('play() falló: ' + err.message); });
}
video.addEventListener('play', () => { empezado = true; aviso(''); panel.hidden = true; pintarBucle(); bucleTick(); });
video.addEventListener('pause', () => { mostrarPanel(); guardarClase(); });
video.addEventListener('ended', () => { mostrarPanel(); guardarClase(); });

function mostrarPanel() { actualizarTiempo(); panel.hidden = false; pintarBucle(); }

function aviso(t) { $('aviso').textContent = t; }

// ---------- Tiempo y línea de progreso ----------
function actualizarTiempo() {
  const d = video.duration;
  $('t-actual').textContent = fmt(video.currentTime);
  $('t-total').textContent = fmt(d);
  const f = isFinite(d) && d > 0 ? Math.min(1, video.currentTime / d) : 0;
  $('progreso-hecho').style.width = `${(f * 100).toFixed(3)}%`;
}
// Tocar o arrastrar sobre la línea mueve el vídeo a ese punto.
const progreso = $('progreso');
let arrastrando = false;
function irAPunto(e) {
  const d = video.duration;
  if (!isFinite(d) || d <= 0) return;
  const r = progreso.getBoundingClientRect();
  const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  video.currentTime = Math.min(d - 0.1, f * d);
  actualizarTiempo();
}
progreso.addEventListener('pointerdown', (e) => {
  arrastrando = true;
  try { progreso.setPointerCapture(e.pointerId); } catch { /* nada */ }
  irAPunto(e);
});
progreso.addEventListener('pointermove', (e) => { if (arrastrando) irAPunto(e); });
const soltar = () => { if (arrastrando) { arrastrando = false; guardarClase(); } };
progreso.addEventListener('pointerup', soltar);
progreso.addEventListener('pointercancel', soltar);

let ultimoGuardado = 0;
// `restaurar` sigue siempre el último punto bueno: si el vídeo se suelta o falla, se vuelve allí.
video.addEventListener('emptied', () => { listo = false; });
video.addEventListener('timeupdate', () => {
  if (listo) restaurar = video.currentTime;
  actualizarTiempo();   // la cabecera se ve siempre
  marcarCapitulo();
  const ahora = Date.now();
  if (!video.paused && ahora - ultimoGuardado > 3000) { ultimoGuardado = ahora; guardarClase(); }
});
video.addEventListener('seeked', () => { if (listo) restaurar = video.currentTime; actualizarTiempo(); marcarCapitulo(); });
// Pestaña escondida (otra pestaña de MIDIWeb, otra app, pantalla apagada): se pausa y se
// suelta el vídeo, para que con 2 o 3 pestañas abiertas no se queden todas con el suyo
// cargado. Al volver se carga otra vez en su punto, y se reconecta el MIDI.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    guardarClase();
    if (fuente && !liberado) {
      if (listo) restaurar = video.currentTime;
      video.pause();
      liberado = true; listo = false;
      video.removeAttribute('src');
      video.load();
    }
  } else {
    pedirPantallaEncendida();
    reconectarMidi();
    if (liberado) { liberado = false; reintentos = 0; cargarVideo(); }
  }
});
window.addEventListener('pagehide', guardarClase);

// ---------- Botones ----------
// Atrás / adelante 5 s (fuera del panel: se pueden usar sin pausar).
$('atras').addEventListener('click', () => {
  video.currentTime = Math.max(0, video.currentTime - 5);
  actualizarTiempo();
});

$('adelante').addEventListener('click', () => {
  if (!isFinite(video.duration)) return;
  video.currentTime = Math.min(video.duration - 0.1, video.currentTime + 5);
  actualizarTiempo();
});

const VELOCIDADES = [1, 0.75, 0.5];
$('velocidad').addEventListener('click', () => {
  const i = VELOCIDADES.indexOf(video.playbackRate);
  const v = VELOCIDADES[(i + 1) % VELOCIDADES.length];
  video.playbackRate = v;
  video.preservesPitch = true;
  $('velocidad').querySelector('.txt').textContent = String(v).replace('.', ',') + '×';
  $('velocidad').classList.toggle('activo', v !== 1);
});

// Bucle A-B
$('marcaA').addEventListener('click', () => {
  marcaA = video.currentTime;
  if (marcaB !== null && marcaB <= marcaA + 0.5) { marcaB = null; bucle = false; }
  pintarBucle(); guardarClase();
});
$('marcaB').addEventListener('click', () => {
  const t = video.currentTime;
  if (marcaA === null) { marcaA = 0; }
  if (t <= marcaA + 0.5) { aviso('B tiene que ir después de A'); setTimeout(() => aviso(''), 1800); return; }
  marcaB = t;
  bucle = true;               // al marcar B el bucle se activa solo
  pintarBucle(); guardarClase();
});
$('bucle').addEventListener('click', () => {
  if (marcaA === null || marcaB === null) { aviso('Marca primero A y B'); setTimeout(() => aviso(''), 1800); return; }
  bucle = !bucle;
  if (bucle && (video.currentTime < marcaA || video.currentTime > marcaB)) video.currentTime = marcaA;
  pintarBucle(); guardarClase(); actualizarTiempo();
});

function pintarBucle() {
  $('marcaA').querySelector('.txt').textContent = marcaA === null ? '' : fmt(marcaA);
  $('marcaB').querySelector('.txt').textContent = marcaB === null ? '' : fmt(marcaB);
  $('marcaA').classList.toggle('marcado', marcaA !== null);
  $('marcaB').classList.toggle('marcado', marcaB !== null);
  $('bucle').classList.toggle('activo', bucle);
  const m = $('bucle-marca');
  m.hidden = !(bucle && marcaA !== null && marcaB !== null);
  // Cabecera: versión · título solo en pausa; sonando, solo el bucle (y si no hay, nada).
  const cab = $('cabecera'), sonando = !video.paused;
  cab.classList.toggle('sonando', sonando);
  cab.hidden = sonando && m.hidden;
  m.querySelector('span').textContent = `${fmt(marcaA)} – ${fmt(marcaB)}`;
}

// Comprobación fina del bucle (timeupdate solo llega ~4 veces por segundo).
function bucleTick() {
  if (video.paused) return;
  if (bucle && marcaA !== null && marcaB !== null && video.currentTime >= marcaB) {
    video.currentTime = marcaA;
  }
  requestAnimationFrame(bucleTick);
}

// ---------- Pistas de audio (ES / EN) ----------
// En WebKit las pistas aparecen un poco después de loadedmetadata: se escucha addtrack.
function pistas() { return video.audioTracks ? [...video.audioTracks] : []; }
function idiomaDe(t) { return /^en/i.test(t?.language || '') ? 'en' : 'es'; }
function pistaActiva() { return pistas().find((t) => t.enabled) || pistas()[0]; }
function idiomaActual() { return idiomaDe(pistaActiva()); }

function prepararPistas() {
  const ts = pistas();
  if (ts.length >= 2) {
    const quiero = guardado.leer('idioma', 'es');
    if (idiomaActual() !== quiero) elegirIdioma(quiero, false);
  }
  pintarPista();
}
function elegirIdioma(idioma, recordar = true) {
  const ts = pistas();
  const destino = ts.find((t) => idiomaDe(t) === idioma);
  if (!destino) return;
  for (const t of ts) t.enabled = t === destino;
  if (recordar) guardado.poner('idioma', idioma);
  pintarPista();
}
function pintarPista() {
  const n = pistas().length;
  $('pista').hidden = n < 2;
  $('pista').querySelector('.txt').textContent = idiomaActual() === 'en' ? 'EN' : 'ES';
  pintarCapitulos();
}
$('pista').addEventListener('click', () => {
  elegirIdioma(idiomaActual() === 'en' ? 'es' : 'en');
  log(`Pista: ${idiomaActual()}`);
});
if (video.audioTracks) {
  video.audioTracks.addEventListener('addtrack', prepararPistas);
  video.audioTracks.addEventListener('change', pintarPista);
}

// ---------- Capítulos (debajo del vídeo) ----------
let capActual = -1;
function pintarCapitulos() {
  const cont = $('capitulos');
  const linea = $('linea');
  cont.hidden = capitulos.length === 0;
  if (!capitulos.length) return;
  const idioma = idiomaActual();
  linea.innerHTML = '';
  capitulos.forEach((c, i) => {
    const b = document.createElement('button');
    b.className = 'capitulo';
    b.innerHTML = '<span class="punto"></span><span class="min"></span><span class="nom"></span>';
    b.querySelector('.min').textContent = fmt(c.t);
    b.querySelector('.nom').textContent = idioma === 'en' ? c.en : c.es;
    b.addEventListener('click', () => irA(c.t));
    linea.appendChild(b);
  });
  capActual = -1;
  marcarCapitulo();
}
// Saltar a un capítulo. Si cae fuera del bucle, lo quita (si no, volvería a A al instante).
function irA(t) {
  video.currentTime = t;
  if (bucle && (t < marcaA || t >= marcaB)) { bucle = false; pintarBucle(); }
  actualizarTiempo(); marcarCapitulo(); guardarClase();
}
function indiceCapitulo(t) {
  let i = 0;
  while (i + 1 < capitulos.length && capitulos[i + 1].t <= t + 0.25) i++;
  return i;
}

function marcarCapitulo() {
  if (!capitulos.length) return;
  const i = indiceCapitulo(video.currentTime);
  if (i === capActual) return;
  capActual = i;
  const botones = $('linea').children;
  for (let k = 0; k < botones.length; k++) botones[k].classList.toggle('actual', k === i);
  botones[i]?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
}

// ---------- MIDI: acorde o nota arriba a la derecha ----------
const suenan = new Set();
// Dos notas: el intervalo (3M, 5J, 10m…), como en el TrainerPiano: M mayor, m menor, J justa,
// A aumentada; más de una octava, el compuesto; el tritono con sus tres nombres.
const INTERVALOS = ['8J', '2m', '2M', '3m', '3M', '4J', '4A', '5J', '6m', '6M', '7m', '7M'];
function nombreIntervalo(semis) {
  if (semis <= 0) return semis === 0 ? '1J' : '';
  const oct = Math.floor((semis - 1) / 12);
  const base = INTERVALOS[semis % 12];
  const num = semis % 12 === 0 ? 8 : Number(base[0]);
  if (semis % 12 === 6) return `${4 + 7 * oct}A/${5 + 7 * oct}D/TRI`;
  return (num + 7 * oct) + base.slice(1);
}
function pintarAcorde() {
  const box = $('acorde');
  box.hidden = false;
  const notas = [...suenan];
  if (!notas.length) { box.classList.add('suelto'); return; }   // se queda el último, en gris
  box.classList.remove('suelto', 'sin-midi');
  let nombre, detalle;
  if (notas.length === 1) {
    const m = notas[0];
    nombre = rootName(m % 12) + (Math.floor(m / 12) - 1);
    detalle = '';
  } else {
    const r = detectChord(notas);
    notas.sort((x, y) => x - y);
    const iv = notas.length === 2 ? nombreIntervalo(notas[1] - notas[0]) : '';
    nombre = iv || r.name || '?';
    detalle = r.notes;
  }
  box.classList.toggle('tri', nombre.includes('/'));   // «4A/5D/TRI», más pequeño para que quepa
  box.querySelector('.nombre').textContent = nombre;
  box.querySelector('.notas').textContent = detalle;
}
onNoteOn((n) => { suenan.add(n); pintarAcorde(); });
onNoteOff((n) => { suenan.delete(n); pintarAcorde(); });
if (new URLSearchParams(location.search).has('prueba')) {   // solo para pruebas/auto.html
  window.vpNota = (n, on) => { if (on) suenan.add(n); else suenan.delete(n); pintarAcorde(); };
}
// Si no llega el teclado, el cuadro lo dice (así se sabe por qué no sale el acorde).
function pintarEstadoMidi() {
  const st = getState(), box = $('acorde');
  const problema = st.supported === false ? (st.error && st.error.startsWith('No se pudo') ? 'no disponible' : 'este navegador no lo tiene')
    : st.supported && !st.inputs.length ? 'no hay teclado conectado' : '';
  if (problema) {
    box.hidden = false;
    box.classList.add('sin-midi');
    box.querySelector('.nombre').textContent = 'MIDI';
    box.querySelector('.notas').textContent = problema;
  } else if (box.classList.contains('sin-midi')) {
    box.classList.remove('sin-midi');
    box.hidden = true;
  }
}
onStateChange(pintarEstadoMidi);
initMidi().then(pintarEstadoMidi);

// ---------- Pantalla encendida mientras se estudia ----------
let wakeLock = null;
async function pedirPantallaEncendida() {
  try {
    if ('wakeLock' in navigator && !wakeLock && !document.hidden) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch { /* no disponible: no pasa nada */ }
}

// ---------- Sin conexión (solo en la versión publicada) ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
}

// ---------- Al arrancar: abrir la clase de esta pestaña (…/#nombre) o, si es nueva, la última ----------
// Pruebas en el Mac: index.html?prueba=<ruta del vídeo> abre ese vídeo del servidor.
const prueba = new URLSearchParams(location.search).get('prueba');
if (LOCAL && prueba) {
  fetch(prueba).then((r) => r.blob()).then((b) => abrir(new File([b], decodeURIComponent(prueba.split('/').pop()), { type: 'video/mp4' })));
} else {
  $('abrir-inicio').hidden = true;
  $('ayuda-inicio').textContent = 'Abriendo la clase…';
  (async () => {
    let deEstaPestana = '';
    try { deEstaPestana = decodeURIComponent(location.hash.slice(1)); } catch { /* dirección rara */ }
    const nombre = deEstaPestana || await claseReciente();
    const { file, motivo } = nombre ? await leerCopia(nombre) : { file: null, motivo: 'no hay copia de ninguna clase' };
    if (file && !clave) { log(`Clase ${deEstaPestana ? 'de esta pestaña' : 'más reciente'}: «${file.name}»`); abrir(file, false); return; }
    $('abrir-inicio').hidden = false;
    $('ayuda-inicio').innerHTML = AYUDA_INICIO;
    // Diagnóstico en letra pequeña: por qué no se ha abierto sola la última clase.
    const e = estadoUltima();
    let txt = `Sin clase: ${motivo}.`;
    if (e) {
      const hace = Math.round((Date.now() - e.cuando) / 60000);
      txt += ` Último guardado (hace ${hace} min, «${e.nombre}», ${e.mb} MB): ` +
        (e.ok ? `bien (${e.modo})` : `${e.error}`) + (e.persist === false ? ' · sin almacenamiento persistente' : '');
    }
    $('diagnostico').textContent = txt;
    log(txt);
  })();
}

function fmt(s) {
  if (s === null || !isFinite(s)) return '--:--';
  const m = Math.floor(s / 60), x = Math.floor(s % 60);
  return `${m}:${String(x).padStart(2, '0')}`;
}
