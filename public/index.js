// Lógica de index.html (separada del HTML para poder usar una CSP sin scripts en línea).

// Clave local: solo la conocen las ventanas de CamLibre (va en la parte # de la dirección).
const KEY = new URLSearchParams(location.hash.slice(1)).get('s') || '';
const APP = new URLSearchParams(location.search).get('app') === '1';
const authed = (opts = {}) => ({ ...opts, headers: { ...(opts.headers || {}), 'X-CamLibre-Key': KEY } });
if (!KEY) {
  document.body.innerHTML = '';
  const p = document.createElement('p');
  p.style.cssText = 'font:16px system-ui;color:#ddd;padding:40px';
  p.textContent = 'Abre el panel desde CamLibre (icono de la bandeja → Abrir panel) o con la dirección completa que muestra la ventana de CamLibre.';
  document.body.appendChild(p);
  throw new Error('Falta la clave local');
}

// ---------- QR (oculto por defecto) ----------
const qrBox = document.getElementById('qrBox');
let qrTimer;
function hideQr() { qrBox.classList.add('oculto'); clearTimeout(qrTimer); if (typeof show === 'function') show(); }
document.getElementById('showQr').onclick = () => {
  qrBox.classList.remove('oculto');
  clearTimeout(qrTimer);
  qrTimer = setTimeout(hideQr, 60000);
  show();
};

const sel = document.getElementById('ip');
let lastKey = '';
function show() {
  // La dirección lleva el código: solo se ve entera mientras el QR está a la vista.
  const hidden = qrBox.classList.contains('oculto');
  document.getElementById('phoneUrl').textContent = hidden ? sel.value.replace(/#k=.*/, '#k=•••• (pulsa «Mostrar código QR»)') : sel.value;
  const qr = document.getElementById('qr');
  // Oculto: ni siquiera se descarga la imagen (un desenfoque se podría revertir).
  if (hidden) qr.removeAttribute('src');
  else qr.src = '/qr.svg?t=' + encodeURIComponent(sel.value) + '&s=' + encodeURIComponent(KEY);
}
sel.onchange = () => { sel.dataset.manual = '1'; show(); };
async function refresh() {
  const info = await fetch('/info.json', authed()).then((r) => r.json());
  document.getElementById('viewerUrl').textContent = info.viewerUrl;
  document.getElementById('fp').textContent = info.fingerprint.split(':').slice(0, 8).join(' ') + ' …';
  const key = info.phoneUrls.join();
  if (key === lastKey) return;
  const hadUsb = lastKey.includes('172.20.10.');
  lastKey = key;
  const prev = sel.value;
  sel.innerHTML = '';
  info.phoneUrls.forEach((u, i) => {
    const it = info.interfaces[i];
    const o = document.createElement('option');
    o.value = u; o.textContent = `${it.address} (${it.usb ? 'USB · cable' : it.name})`;
    sel.appendChild(o);
  });
  const usb = info.interfaces.find((x) => x.usb);
  // Si aparece el cable USB, se selecciona solo.
  if (usb && !hadUsb) sel.selectedIndex = info.interfaces.indexOf(usb);
  else if (sel.dataset.manual && info.phoneUrls.includes(prev)) sel.value = prev;
  show();
}
refresh(); setInterval(refresh, 3000);

document.getElementById('rotate').onclick = async () => {
  if (!confirm('El iPhone emparejado dejará de funcionar hasta que vuelva a escanear el QR. ¿Continuar?')) return;
  await fetch('/api/nuevo-codigo', authed({ method: 'POST' }));
  lastKey = ''; refresh();
};

// ---------- Control remoto del iPhone ----------
const R = (id) => document.getElementById('r-' + id);
const SELECTS = ['cam', 'res', 'orient', 'fps', 'br', 'mic'];
let cws, state = { connected: false };

function sendControl(set) {
  if (cws && cws.readyState === 1) cws.send(JSON.stringify({ type: 'control', set }));
}

function render() {
  const st = document.getElementById('status'), txt = document.getElementById('statusText');
  const ready = state.connected && state.active;
  if (!state.connected) { st.className = ''; txt.textContent = 'iPhone no conectado — escanea el QR'; }
  else if (state.standby) { st.className = 'wait'; txt.textContent = 'iPhone en espera: la cámara se enciende sola al usarla'; }
  else if (!state.active) { st.className = 'wait'; txt.textContent = 'Pulsa «Activar cámara» en el iPhone'; }
  else { st.className = 'on'; txt.textContent = 'iPhone en directo' + (state.receivers ? ` · ${state.receivers} receptor${state.receivers > 1 ? 'es' : ''}` : ''); }
  document.getElementById('actualR').textContent = state.actual
    ? `Captando ${state.actual.w}×${state.actual.h} a ${state.actual.fps} fps` : '';

  for (const el of document.querySelectorAll('#ctl select, #ctl input, #ctl button')) el.disabled = !state.connected;
  if (!state.connected) return;

  // Lista de cámaras del iPhone
  const cam = R('cam');
  const list = (state.cameras || []);
  const key = list.map((c) => c.id + c.label).join();
  if (cam.dataset.key !== key) {
    cam.innerHTML = '';
    for (const c of list) { const o = document.createElement('option'); o.value = c.id; o.textContent = c.label; cam.appendChild(o); }
    if (!list.length) cam.innerHTML = '<option>Activa la cámara en el iPhone</option>';
    cam.dataset.key = key;
  }
  for (const id of SELECTS) {
    const el = R(id);
    if (document.activeElement !== el && state[id] !== undefined && el.dataset.pending === undefined) el.value = state[id];
    if (el.dataset.pending !== undefined && el.dataset.pending === String(state[id])) delete el.dataset.pending;
  }
  R('cam').disabled = R('torch').disabled = !ready;

  const zb = document.getElementById('zoomBox'), z = R('zoom');
  zb.style.display = state.zoom ? '' : 'none';
  if (state.zoom) {
    z.min = state.zoom.min; z.max = state.zoom.max; z.step = state.zoom.step;
    if (document.activeElement !== z) z.value = state.zoom.value;
    document.getElementById('zoomTxt').textContent = Number(z.value).toFixed(1) + 'x';
  }
  R('torch').classList.toggle('on', !!state.torch);
  R('torch').style.display = state.active && !state.torchAvailable ? 'none' : '';
  R('hidden').textContent = state.hidden ? 'Encender pantalla del iPhone' : 'Apagar vista en el iPhone';
  document.querySelector('#levelR i').style.width = (state.mic !== 'off' ? state.micLevel || 0 : 0) + '%';
  if (state.error && Date.now() - (state.errorAt || 0) < 6000) document.getElementById('errR').textContent = state.error;
}
setInterval(() => { document.getElementById('errR').textContent = state.error && Date.now() - (state.errorAt || 0) < 6000 ? state.error : ''; }, 1000);

for (const id of SELECTS) {
  R(id).addEventListener('change', (e) => {
    e.target.dataset.pending = e.target.value; // evita que un estado antiguo "rebote" el valor elegido
    setTimeout(() => delete e.target.dataset.pending, 4000);
    sendControl({ [id]: e.target.value });
    e.target.blur();
  });
}
let zoomTimer;
R('zoom').addEventListener('input', (e) => {
  document.getElementById('zoomTxt').textContent = Number(e.target.value).toFixed(1) + 'x';
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => sendControl({ zoom: Number(e.target.value) }), 60);
});
R('zoom').addEventListener('change', (e) => { sendControl({ zoom: Number(e.target.value) }); e.target.blur(); });
R('torch').onclick = () => sendControl({ torch: !state.torch });
R('hidden').onclick = () => sendControl({ hidden: !state.hidden });

function connectControl() {
  cws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  let gotState = false;
  cws.onopen = () => {
    cws.send(JSON.stringify({ type: 'hello', role: 'control', local: KEY }));
    // Un servidor de una versión anterior no responde al panel de control.
    setTimeout(() => {
      if (!gotState && cws.readyState === 1) {
        document.getElementById('statusText').textContent =
          'CamLibre se abrió con una versión anterior: cierra su ventana y vuelve a abrir «Iniciar CamLibre.bat»';
      }
    }, 3000);
  };
  cws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'state') {
      gotState = true;
      if (m.connected && !state.connected) hideQr(); // ya emparejado: el QR no hace falta a la vista
      state = m; render();
    } else if (m.type === 'phone-request') showRequest(m);
  };
  cws.onclose = () => { state = { connected: false }; render(); setTimeout(connectControl, 1500); };
}
connectControl();

// ---------- Permiso para un dispositivo nuevo ----------
function showRequest(m) {
  const box = document.getElementById('req');
  box.hidden = !m.ip;
  if (m.ip) {
    document.getElementById('reqText').textContent =
      `Un dispositivo desde ${m.ip} tiene el código y quiere sustituir al iPhone conectado${m.current ? ` (${m.current})` : ''}. ` +
      'Si no eres tú, pulsa «Rechazar» y genera un código nuevo.';
  }
}
document.getElementById('reqOk').onclick = () => cws && cws.send(JSON.stringify({ type: 'approve-phone' }));
document.getElementById('reqNo').onclick = () => cws && cws.send(JSON.stringify({ type: 'reject-phone' }));

// ---------- Vista previa ----------
// No abre otra conexión con el iPhone (eso le haría codificar el vídeo dos veces):
// - en la app, muestra la cámara virtual «CamLibre»;
// - en el modo OBS (navegador), carga el receptor solo mientras el panel está a la vista.
const box = document.getElementById('previewBox');
const pv = document.getElementById('pv');
document.getElementById(APP ? 'appNote' : 'obsNote').hidden = false;
let pvStream = null, pvStarting = false;

async function startPreview() {
  if (APP) {
    if (pvStream || pvStarting) return;
    pvStarting = true;
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const cam = devs.find((d) => d.kind === 'videoinput' && /^CamLibre/i.test(d.label));
      if (!cam) return;
      pvStream = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: { exact: cam.deviceId }, width: 1920, height: 1080 }, audio: false,
      });
      if (document.hidden) return stopPreview();
      pv.srcObject = pvStream;
    } catch (e) {
      console.warn('Vista previa no disponible: ' + e.message);
    } finally { pvStarting = false; }
  } else if (!box.querySelector('iframe')) {
    pv.hidden = true;
    const f = document.createElement('iframe');
    f.className = 'preview'; f.title = 'Vista previa';
    f.src = '/viewer?stats=1#s=' + encodeURIComponent(KEY);
    box.appendChild(f);
  }
}
function stopPreview() {
  if (pvStream) { pvStream.getTracks().forEach((t) => t.stop()); pvStream = null; pv.srcObject = null; }
  const f = box.querySelector('iframe');
  if (f) f.remove();
}
document.addEventListener('visibilitychange', () => (document.hidden ? stopPreview() : startPreview()));
if (!document.hidden) startPreview();
