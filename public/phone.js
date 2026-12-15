// Lógica de phone.html (separada del HTML para poder usar una CSP sin scripts en línea).
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const TEST = params.has('test'); // ?test=1 usa un patrón generado (para probar sin cámara)

// Código de emparejamiento: llega en el QR (#k=...), se guarda en este iPhone y se quita de la barra de direcciones.
const hashKey = new URLSearchParams(location.hash.slice(1)).get('k');
if (hashKey) {
  localStorage.camlibreKey = hashKey;
  history.replaceState(null, '', location.pathname + location.search);
}
const KEY = localStorage.camlibreKey || '';

let stream = null;
let micStream = null;
const outStream = new MediaStream(); // identidad común vídeo+audio: el receptor los sincroniza
let ws = null;
const pcs = new Map(); // viewerId -> RTCPeerConnection
let wakeLock = null;
let torchOn = false;
let standby = false;   // cámara apagada a la espera de que el PC la necesite
let demand = true;     // el PC (algún receptor) quiere imagen

// ---------- Cámara ----------
function wanted() {
  let [w, h] = $('res').value.split('x').map(Number);
  if ($('orient').value === 'portrait') [w, h] = [h, w];
  return { w, h, fps: Number($('fps').value) };
}

function testStream() {
  const { w, h, fps } = wanted();
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  let t = 0;
  (function draw() {
    t++;
    g.fillStyle = `hsl(${t % 360},60%,25%)`; g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff'; g.font = `${h / 8}px sans-serif`; g.textAlign = 'center';
    g.fillText('CamLibre TEST ' + t, w / 2, h / 2);
    g.fillRect((t * 8) % w, h * 0.7, h / 10, h / 10);
    requestAnimationFrame(draw);
  })();
  return c.captureStream(fps);
}

async function openCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop()); // iOS solo permite una cámara activa
  stream = null;
  const { w, h, fps } = wanted();
  if (TEST) {
    stream = testStream();
  } else {
    const deviceId = $('cam').value;
    const video = {
      width: { ideal: w }, height: { ideal: h },
      frameRate: { ideal: fps, max: fps },
    };
    if (deviceId) video.deviceId = { exact: deviceId };
    else video.facingMode = 'environment';
    stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
  }
  const track = stream.getVideoTracks()[0];
  track.contentHint = 'motion';
  $('preview').srcObject = stream;
  await fillCameras();
  setupZoom(track);
  showActual();
  for (const pc of pcs.values()) { await pc._v.sender.replaceTrack(track); await tuneSender(pc._v.sender); }
  torchOn = false; $('torch').classList.remove('on');
  // iOS puede cortar el micrófono al reabrir la cámara: si pasa, lo recuperamos.
  if ($('mic').value !== 'off' && (!micStream || micStream.getAudioTracks()[0].readyState === 'ended')) {
    try { await openMic(); } catch (e) { $('mic').value = 'off'; micLastError = e.name + ': ' + e.message; notify('Micrófono: ' + e.message); }
  }
}

// ---------- Micrófono ----------
let meterCtx = null, meterSrc = null, meterAn = null;
let micLastError = null;
async function openMic() {
  const mode = $('mic').value;
  if (micStream) micStream.getTracks().forEach((t) => t.stop());
  micStream = null;
  let track = null;
  if (mode !== 'off') {
    const voice = mode === 'voice';
    if (TEST) {
      // Tono de prueba en lugar del micrófono real
      const ctx = new AudioContext();
      const osc = ctx.createOscillator(); osc.frequency.value = 440;
      const dst = ctx.createMediaStreamDestination(); osc.connect(dst); osc.start();
      micStream = dst.stream;
    } else {
      micStream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: {
          echoCancellation: voice, noiseSuppression: voice, autoGainControl: voice,
          channelCount: 1, sampleRate: 48000,
        },
      });
    }
    track = micStream.getAudioTracks()[0];
    track.contentHint = voice ? 'speech' : 'music';
  }
  for (const pc of pcs.values()) { await pc._a.sender.replaceTrack(track); await tuneAudio(pc._a.sender); }
  startMeter();
}

function startMeter() {
  const bar = $('micMeter').firstElementChild;
  if (meterSrc) { try { meterSrc.disconnect(); } catch {} meterSrc = null; }
  if (!micStream) { bar.style.width = '0'; return; }
  meterCtx = meterCtx || new AudioContext();
  meterCtx.resume();
  meterAn = meterAn || meterCtx.createAnalyser();
  meterAn.fftSize = 512;
  meterSrc = meterCtx.createMediaStreamSource(micStream);
  meterSrc.connect(meterAn);
}
setInterval(() => {
  if (!meterSrc) return;
  const d = new Float32Array(meterAn.fftSize);
  meterAn.getFloatTimeDomainData(d);
  let peak = 0; for (const x of d) peak = Math.max(peak, Math.abs(x));
  $('micMeter').firstElementChild.style.width = Math.min(100, Math.round(Math.sqrt(peak) * 100)) + '%';
}, 100);

async function tuneAudio(sender) {
  const p = sender.getParameters();
  if (!p.encodings || !p.encodings.length) p.encodings = [{}];
  p.encodings[0].maxBitrate = $('mic').value === 'raw' ? 128000 : 64000;
  try { await sender.setParameters(p); } catch (e) { console.warn('audio setParameters', e); }
}

async function fillCameras() {
  if (TEST) { $('cam').innerHTML = '<option value="">Patrón de prueba</option>'; return; }
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  const current = stream && stream.getVideoTracks()[0].getSettings().deviceId;
  const sel = $('cam');
  const prev = sel.value || current;
  sel.innerHTML = '';
  devs.forEach((d, i) => {
    const o = document.createElement('option');
    o.value = d.deviceId;
    o.textContent = (d.label || `Cámara ${i + 1}`)
      .replace('Back Ultra Wide Camera', 'Trasera gran angular (0,5x)')
      .replace('Back Telephoto Camera', 'Trasera teleobjetivo')
      .replace('Back Dual Wide Camera', 'Trasera dual gran angular')
      .replace('Back Triple Camera', 'Trasera triple (auto)')
      .replace('Back Dual Camera', 'Trasera dual (auto)')
      .replace('Back Camera', 'Trasera principal (1x)')
      .replace('Front Camera', 'Frontal')
      .replace('Desk View Camera', 'Vista de escritorio');
    sel.appendChild(o);
  });
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}

function setupZoom(track) {
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  if (!caps.zoom) { $('zoomRow').hidden = true; return; }
  const z = $('zoom');
  z.min = caps.zoom.min; z.max = Math.min(caps.zoom.max, 10);
  z.step = caps.zoom.step || 0.1;
  z.value = track.getSettings().zoom || caps.zoom.min;
  $('zoomVal').textContent = Number(z.value).toFixed(1) + 'x';
  $('zoomRow').hidden = false;
}

function showActual() {
  const s = stream.getVideoTracks()[0].getSettings();
  $('actual').textContent = `${s.width}×${s.height} · ${Math.round(s.frameRate || 0)} fps`;
}

// ---------- WebRTC ----------
async function tuneSender(sender) {
  const p = sender.getParameters();
  if (!p.encodings || !p.encodings.length) p.encodings = [{}];
  p.encodings[0].maxBitrate = Number($('br').value);
  p.encodings[0].maxFramerate = Number($('fps').value);
  p.encodings[0].scaleResolutionDownBy = 1;
  p.encodings[0].priority = 'high';
  p.encodings[0].networkPriority = 'high';
  p.degradationPreference = 'maintain-resolution';
  try { await sender.setParameters(p); }
  catch (e) {
    delete p.degradationPreference; delete p.encodings[0].networkPriority; delete p.encodings[0].priority;
    try { await sender.setParameters(p); } catch (e2) { console.warn('setParameters', e2); }
  }
}

function preferCodecs(transceiver) {
  if (!RTCRtpSender.getCapabilities || !transceiver.setCodecPreferences) return;
  const codecs = RTCRtpSender.getCapabilities('video').codecs;
  // H.264 primero: el iPhone lo codifica por hardware (menos calor y batería).
  const rank = (c) => /h264/i.test(c.mimeType) ? (/42e01f|640c1f|42001f/.test(c.sdpFmtpLine || '') ? 0 : 1)
                    : /h265|hevc/i.test(c.mimeType) ? 2
                    : /vp8/i.test(c.mimeType) ? 3 : /vp9/i.test(c.mimeType) ? 4 : 5;
  try { transceiver.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b))); } catch {}
}

// Pide al receptor que deje subir el bitrate desde el principio.
function boostSdp(sdp) {
  const kbps = Math.round(Number($('br').value) / 1000);
  return sdp.replace(/(m=video[^\r\n]*\r\n(?:(?!m=)[^\r\n]*\r\n)*?c=[^\r\n]*\r\n)/, `$1b=AS:${kbps}\r\n`);
}

async function connectViewer(id) {
  closeViewer(id);
  const pc = new RTCPeerConnection({ iceServers: [] }); // solo red local
  pcs.set(id, pc);
  const track = stream.getVideoTracks()[0];
  const tr = pc.addTransceiver(track, { direction: 'sendonly', streams: [outStream] });
  preferCodecs(tr);
  const mic = micStream && micStream.getAudioTracks()[0];
  pc._v = tr;
  pc._a = pc.addTransceiver(mic || 'audio', { direction: 'sendonly', streams: [outStream] });
  pc.onicecandidate = (e) => send({ type: 'candidate', to: id, candidate: e.candidate });
  pc.onconnectionstatechange = () => { updateBadge(); if (pc.connectionState === 'connected') tuneSender(tr.sender); };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  send({ type: 'offer', to: id, sdp: pc.localDescription.sdp });
  await tuneSender(tr.sender);
  await tuneAudio(pc._a.sender);
}

function closeViewer(id) {
  const pc = pcs.get(id);
  if (pc) { pc.close(); pcs.delete(id); }
  updateBadge();
}

function updateBadge() {
  const n = [...pcs.values()].filter((p) => p.connectionState === 'connected').length;
  const b = $('badge');
  if (!ws || ws.readyState !== 1) { b.className = ''; $('badgeText').textContent = 'Sin conexión con el PC'; return; }
  if (n > 0) { b.className = 'on'; $('badgeText').textContent = `EN DIRECTO · ${n} receptor${n > 1 ? 'es' : ''}`; }
  else { b.className = 'wait'; $('badgeText').textContent = pcs.size ? 'Conectando vídeo…' : 'Esperando al PC…'; }
}

// ---------- Señalización ----------
function send(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

function connectWs() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  ws.onopen = () => { send({ type: 'hello', role: 'phone', key: KEY }); updateBadge(); lastSent = ''; pushState(true); };
  ws.onclose = () => {
    setDemand(false); // sin PC no hace falta la cámara
    for (const id of [...pcs.keys()]) closeViewer(id);
    updateBadge();
    if (!replaced) setTimeout(connectWs, 1500);
  };
  ws.onmessage = async (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'viewer-joined') { if (stream) connectViewer(msg.id); else pendingViewers.add(msg.id); }
    else if (msg.type === 'viewer-left') { pendingViewers.delete(msg.id); closeViewer(msg.from || msg.id); }
    else if (msg.type === 'answer') {
      const pc = pcs.get(msg.from);
      if (pc) await pc.setRemoteDescription({ type: 'answer', sdp: boostSdp(msg.sdp) });
    } else if (msg.type === 'candidate') {
      const pc = pcs.get(msg.from);
      if (pc && msg.candidate) try { await pc.addIceCandidate(msg.candidate); } catch {}
    } else if (msg.type === 'demand') {
      setDemand(msg.want !== false);
    } else if (msg.type === 'control') {
      applyRemote(msg);
    } else if (msg.type === 'replaced') {
      replaced = true;
      $('badgeText').textContent = 'Otro dispositivo tomó el control';
    } else if (msg.type === 'waiting-approval') {
      $('badgeText').textContent = 'Esperando permiso en el PC…';
      notify('Ya hay otro dispositivo usando CamLibre. Pulsa «Permitir» en el panel del PC.');
    } else if (msg.type === 'auth-error') {
      replaced = true; // no reintentar automáticamente
      const busy = { ocupado: 1, 'sin-permiso': 1, rechazado: 1 }[msg.reason];
      if (!busy) localStorage.removeItem('camlibreKey'); // el código ya no vale
      showPairing(
        msg.reason === 'nuevo-codigo' ? 'Se ha generado un código nuevo en el PC. Vuelve a escanear el QR del panel.'
        : msg.reason === 'rechazado' ? 'El PC ha rechazado este dispositivo.'
        : busy ? 'Otro dispositivo está usando CamLibre y no se ha dado permiso en el PC. Recarga la página para volver a intentarlo.'
        : 'Este iPhone no está emparejado. Escanea el QR del panel de CamLibre en tu PC.');
    }
  };
}
let replaced = false;

function showPairing(text) {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  if (micStream) micStream.getTracks().forEach((t) => t.stop());
  stream = micStream = null;
  for (const id of [...pcs.keys()]) closeViewer(id);
  let box = $('start');
  if (!box) { box = document.createElement('div'); box.id = 'start'; $('stage').appendChild(box); }
  box.innerHTML = '<h2 style="margin:0">CamLibre</h2><p></p>';
  box.querySelector('p').textContent = text;
  $('badge').className = ''; $('badgeText').textContent = 'Sin emparejar';
}
const pendingViewers = new Set();

async function keepAwake() {
  try {
    if ('wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') keepAwake();
});

// ---------- UI ----------
$('go').onclick = async () => {
  $('err').textContent = '';
  if (!TEST && !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) {
    $('err').textContent = 'Este navegador no permite usar la cámara aquí. Abre la dirección https:// en Safari.';
    return;
  }
  try {
    await openCamera(); // abre también el micrófono si estaba activado
    $('start').remove();
    idleSince = demand ? null : Date.now(); // el plazo de espera empieza ahora
    keepAwake();
    for (const id of pendingViewers) connectViewer(id);
    pendingViewers.clear();
  } catch (e) {
    $('err').textContent = 'No se pudo abrir la cámara: ' + (e.message || e.name);
  }
};

const reopen = async () => { if (!stream) return; try { await openCamera(); } catch (e) { notify(e.message); } };
$('cam').onchange = reopen;
$('res').onchange = reopen;
$('fps').onchange = reopen;
$('orient').onchange = reopen;
$('br').onchange = () => { for (const pc of pcs.values()) tuneSender(pc._v.sender); };
$('mic').onchange = async () => {
  if (!stream) return;
  try { await openMic(); }
  catch (e) { $('mic').value = 'off'; micLastError = e.name + ': ' + e.message; notify('No se pudo abrir el micrófono: ' + (e.message || e.name)); }
  save();
};

$('zoom').oninput = async () => {
  const v = Number($('zoom').value);
  $('zoomVal').textContent = v.toFixed(1) + 'x';
  try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ zoom: v }] }); } catch {}
};

$('torch').onclick = async () => {
  if (!stream) return;
  const track = stream.getVideoTracks()[0];
  torchOn = !torchOn;
  try { await track.applyConstraints({ advanced: [{ torch: torchOn }] }); $('torch').classList.toggle('on', torchOn); }
  catch { torchOn = false; notify('Esta cámara no tiene linterna (prueba con la trasera).'); }
};

$('hide').onclick = () => {
  const hidden = $('stage').classList.toggle('hidden');
  $('hide').textContent = hidden ? 'Mostrar vista' : 'Ocultar vista';
};

setInterval(() => { if (stream) showActual(); }, 2000);

// ---------- Modo espera ----------
// Si ningún programa del PC usa la cámara durante un rato, se apaga la cámara del iPhone y la
// pantalla se queda en negro (la página sigue abierta y conectada). En cuanto el PC la vuelve a
// necesitar, se enciende sola; si Safari no lo permite sin tocar la pantalla, basta un toque.
let idleSince = null;
let waking = false;
let wakeBlocked = false; // Safari pidió un toque: no reintentar solo hasta el siguiente aviso del PC
const standbyMs = () => {
  const min = Number($('espera').value); // 0 = nunca
  const s = TEST && params.get('espera_s'); // en pruebas, plazo en segundos
  return !min ? 0 : s ? Number(s) * 1000 : min * 60000;
};

function setDemand(want) {
  if (want && !demand) wakeBlocked = false; // aviso nuevo del PC: se puede reintentar
  demand = want;
  idleSince = want ? null : (idleSince || Date.now());
  if (want && standby) wake();
}

function showSleep(tap) {
  $('sleep').classList.add('show');
  $('sleep').classList.toggle('tap', !!tap);
  $('sleepText').textContent = tap
    ? 'Toca la pantalla para encender la cámara'
    : 'En espera · la cámara se encenderá sola cuando el PC la use (o toca la pantalla)';
}

function sleep() {
  if (standby || !stream) return;
  standby = true;
  stream.getTracks().forEach((t) => t.stop());
  stream = null;
  $('preview').srcObject = null;
  for (const pc of pcs.values()) pc._v.sender.replaceTrack(null).catch(() => {});
  // El micrófono sigue si está activado (Discord puede usarlo sin la cámara).
  showSleep(false);
  pushState(true);
}

async function wake(byTap) {
  if (waking || (!byTap && wakeBlocked)) return;
  waking = true;
  try {
    await openCamera();
    standby = false; wakeBlocked = false;
    idleSince = demand ? null : Date.now(); // al despertar a mano, otro rato antes de volver a dormir
    $('sleep').classList.remove('show');
    keepAwake();
    for (const id of pendingViewers) connectViewer(id);
    pendingViewers.clear();
  } catch (e) {
    wakeBlocked = true;
    showSleep(true);
    notify('Toca la pantalla del iPhone para encender la cámara');
  } finally { waking = false; pushState(true); }
}
$('sleep').onclick = () => wake(true);

setInterval(() => {
  // Sin PC, el micrófono tampoco hace falta (se vuelve a abrir al despertar).
  if (standby && (!ws || ws.readyState !== 1) && micStream) { micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
  const ms = standbyMs();
  if (!stream || standby || !ms || demand || !idleSince) return;
  if (Date.now() - idleSince >= ms) sleep();
}, 2000);
// Mueve un poco el texto para no marcar la pantalla.
setInterval(() => {
  $('sleepText').style.transform = `translate(${Math.round(Math.random() * 80 - 40)}px, ${Math.round(Math.random() * 200 - 100)}px)`;
}, 60000);

// ---------- Control remoto desde el panel del PC ----------
let toastTimer;
function notify(text) {
  const t = $('toast');
  t.textContent = text; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 4000);
  send({ type: 'state', ...getState(), error: text, errorAt: Date.now() });
}

function getState() {
  const track = stream && stream.getVideoTracks()[0];
  const set = track ? track.getSettings() : {};
  const caps = track && track.getCapabilities ? track.getCapabilities() : {};
  const n = [...pcs.values()].filter((p) => p.connectionState === 'connected').length;
  return {
    active: !!stream, standby,
    cameras: [...$('cam').options].map((o) => ({ id: o.value, label: o.textContent })),
    cam: $('cam').value, res: $('res').value, fps: $('fps').value, br: $('br').value,
    orient: $('orient').value, mic: $('mic').value,
    zoom: caps.zoom ? { min: caps.zoom.min, max: Math.min(caps.zoom.max, 10), step: caps.zoom.step || 0.1, value: Number($('zoom').value) } : null,
    torch: torchOn, torchAvailable: !!caps.torch,
    hidden: $('stage').classList.contains('hidden'),
    actual: track ? { w: set.width, h: set.height, fps: Math.round(set.frameRate || 0) } : null,
    receivers: n,
    micLevel: parseInt($('micMeter').firstElementChild.style.width) || 0,
    micDebug: (() => {
      const t = micStream && micStream.getAudioTracks()[0];
      return {
        track: t ? { state: t.readyState, muted: t.muted, enabled: t.enabled, label: t.label } : null,
        senders: [...pcs.values()].map((pc) => (pc._a && pc._a.sender.track ? pc._a.sender.track.readyState : 'sin pista')),
        meterCtx: meterCtx ? meterCtx.state : null,
        lastError: micLastError,
      };
    })(),
  };
}

let lastSent = '';
function pushState(force) {
  const st = getState();
  const key = JSON.stringify({ ...st, micLevel: Math.round(st.micLevel / 10) });
  if (!force && key === lastSent) return;
  lastSent = key;
  send({ type: 'state', ...st });
}
setInterval(() => pushState(false), 700);

const SELECTS = ['cam', 'res', 'fps', 'br', 'orient', 'mic'];
async function applyRemote(msg) {
  const set = msg.set || {};
  for (const id of SELECTS) {
    if (set[id] === undefined || $(id).value === String(set[id])) continue;
    if (![...$(id).options].some((o) => o.value === String(set[id]))) continue;
    $(id).value = String(set[id]);
    await $(id).onchange();
  }
  save();
  if (set.zoom !== undefined && !$('zoomRow').hidden) {
    $('zoom').value = set.zoom;
    await $('zoom').oninput();
  }
  if (set.torch !== undefined && set.torch !== torchOn) await $('torch').onclick();
  if (set.hidden !== undefined && set.hidden !== $('stage').classList.contains('hidden')) $('hide').onclick();
  const r = $('remote'); r.classList.add('show'); setTimeout(() => r.classList.remove('show'), 1500);
  pushState(true);
}

const SAVED = ['res', 'fps', 'br', 'orient', 'mic', 'espera'];
function save() { const o = {}; for (const id of SAVED) o[id] = $(id).value; localStorage.camlibre = JSON.stringify(o); }
try { const o = JSON.parse(localStorage.camlibre || '{}'); for (const id of SAVED) if (o[id]) $(id).value = o[id]; } catch {}
for (const id of ['res', 'fps', 'br', 'orient', 'espera']) $(id).addEventListener('change', save);
$('espera').onchange = () => { idleSince = demand ? null : Date.now(); };
if (TEST && params.get('mic')) $('mic').value = params.get('mic');
if (!KEY) showPairing('Este iPhone no está emparejado. Escanea el QR del panel de CamLibre en tu PC.');
else {
  connectWs();
  if (TEST) $('go').click();
}
