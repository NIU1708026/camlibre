// CamLibre: usa la cámara del iPhone como webcam del PC, sin límites de calidad.
//
// Dos servidores:
// - HTTP  127.0.0.1:8080  -> SOLO accesible desde este PC: panel, receptor, QR.
// - HTTPS 0.0.0.0:8443    -> accesible en la red local, pero SOLO sirve la página del iPhone
//                            (Safari exige HTTPS para usar la cámara).
// - WebSocket /ws en ambos para la señalización WebRTC. El vídeo va directo iPhone -> PC
//   por la red local; no pasa por ningún servidor externo.
//
// Seguridad:
// - El iPhone se empareja con un código secreto aleatorio (128 bits) que va dentro del QR.
//   Sin él nadie de la red puede emitir ni sustituir la imagen. Un iPhone nuevo desde otra IP
//   necesita permiso en el panel para sustituir al conectado.
// - Ver la cámara, leer el código y controlar el iPhone exige además un SECRETO LOCAL que solo
//   conocen las ventanas de CamLibre (otros programas o usuarios del PC no pueden).
// - Se comprueban Host y Origin para que una web maliciosa no pueda conectarse (ni con DNS rebinding).
// - Las conexiones de la red tienen límites, tiempo máximo para identificarse y latido.
//
// Opciones: node server.js --nuevo-codigo   (invalida el emparejamiento anterior)
//           node server.js --abrir-panel    (abre el panel en el navegador al arrancar; modo OBS)

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const selfsigned = require('selfsigned');
const QRCode = require('qrcode');

const HTTP_PORT = Number(process.env.HTTP_PORT || 8080);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 8443);
const PUBLIC = path.join(__dirname, 'public');
// Certificado y códigos: privados, NO subir a git.
// La app instalada los guarda en la carpeta del usuario (CAMLIBRE_DATA), no junto al programa.
const DATA_DIR = process.env.CAMLIBRE_DATA || path.join(__dirname, 'cert');
const TOKEN_FILE = path.join(DATA_DIR, 'codigo.txt');
const LOCAL_KEY_FILE = path.join(DATA_DIR, 'local.txt');
const MAX_MSG = 256 * 1024;

// Límites de la red local (el servidor HTTPS es lo único expuesto).
const HELLO_TIMEOUT_MS = 5000;       // tiempo para identificarse tras conectar
const PING_INTERVAL_MS = 10000;      // latido para detectar conexiones muertas
const LAN_MAX_CONNECTIONS = 32;
const LAN_MAX_PER_IP = 6;
const AUTH_FAILS_MAX = 5;            // intentos fallidos por IP…
const AUTH_FAILS_WINDOW_MS = 60000;  // …en este tiempo -> bloqueo temporal
const AUTH_BLOCK_MS = 60000;
const APPROVAL_TIMEOUT_MS = 60000;   // espera del permiso para un iPhone nuevo

// Rutas permitidas (lista cerrada: no se sirve ningún otro archivo del disco).
const HTML = 'text/html; charset=utf-8';
const JS = 'text/javascript; charset=utf-8';
const LOCAL_ROUTES = {
  '/': ['index.html', HTML], '/viewer': ['viewer.html', HTML], '/obs': ['viewer.html', HTML], '/phone': ['phone.html', HTML],
  '/index.js': ['index.js', JS], '/viewer.js': ['viewer.js', JS], '/phone.js': ['phone.js', JS],
};
const LAN_ROUTES = {
  '/phone': ['phone.html', HTML], '/m': ['phone.html', HTML], '/': ['phone.html', HTML], '/phone.js': ['phone.js', JS],
};

function securityHeaders(req, secure) {
  const host = String(req.headers.host || '');
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'SAMEORIGIN',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'geolocation=(), payment=(), usb=(), bluetooth=()',
    // Sin scripts en línea: todo el JavaScript viene de archivos de CamLibre.
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data: blob:; media-src 'self' blob: mediastream:; " +
      `connect-src 'self' ${secure ? 'wss' : 'ws'}://${host}; ` +
      "frame-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'; form-action 'none'",
  };
}

// ---------- Red y certificado ----------
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('169.254.')) continue; // sin red real
      out.push({ name, address: a.address });
    }
  }
  // Primero las redes domésticas típicas; las virtuales (VirtualBox 192.168.56.x, etc.) al final.
  const score = (x) => {
    const n = x.name.toLowerCase();
    let s = 0;
    if (/virtual|vbox|vmware|hyper-v|vethernet|wsl|docker|vpn|openvpn|tap|tun/.test(n)) s += 10;
    if (x.address.startsWith('192.168.56.')) s += 10;
    if (x.address.startsWith('172.20.10.')) s -= 5; // iPhone por USB (Compartir Internet)
    if (x.address.startsWith('192.168.') || x.address.startsWith('10.')) s -= 1;
    return s;
  };
  return out.sort((a, b) => score(a) - score(b));
}

async function loadCert(ips) {
  const keyFile = path.join(DATA_DIR, 'key.pem');
  const certFile = path.join(DATA_DIR, 'cert.pem');
  const ipsFile = path.join(DATA_DIR, 'ips.json');
  const want = JSON.stringify([...ips].sort());
  if (fs.existsSync(keyFile) && fs.existsSync(certFile) && fs.existsSync(ipsFile) &&
      fs.readFileSync(ipsFile, 'utf8') === want) {
    return { key: fs.readFileSync(keyFile, 'utf8'), cert: fs.readFileSync(certFile, 'utf8') };
  }
  const notAfter = new Date();
  notAfter.setFullYear(notAfter.getFullYear() + 5);
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'CamLibre' }], {
    keySize: 2048,
    notAfterDate: notAfter,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' },
          ...ips.map((ip) => ({ type: 7, ip })),
        ],
      },
    ],
  });
  fs.writeFileSync(keyFile, pems.private, { mode: 0o600 });
  fs.writeFileSync(certFile, pems.cert);
  fs.writeFileSync(ipsFile, want);
  return { key: pems.private, cert: pems.cert };
}

// ---------- Secretos ----------
let token; // código de emparejamiento del iPhone (va en el QR)
function newToken() {
  token = crypto.randomBytes(16).toString('base64url');
  fs.writeFileSync(TOKEN_FILE, token, { mode: 0o600 });
}
function loadToken() {
  if (!process.argv.includes('--nuevo-codigo') && fs.existsSync(TOKEN_FILE)) {
    token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (/^[A-Za-z0-9_-]{20,}$/.test(token)) return;
  }
  newToken();
}

// Secreto local: la app de escritorio genera uno nuevo en cada arranque (CAMLIBRE_LOCAL_KEY);
// en el modo OBS se guarda en la carpeta de datos para que obs.js pueda ponerlo en la URL del receptor.
function loadLocalKey() {
  const env = process.env.CAMLIBRE_LOCAL_KEY;
  if (env && /^[A-Za-z0-9_-]{20,}$/.test(env)) return env;
  if (fs.existsSync(LOCAL_KEY_FILE)) {
    const k = fs.readFileSync(LOCAL_KEY_FILE, 'utf8').trim();
    if (/^[A-Za-z0-9_-]{20,}$/.test(k)) return k;
  }
  const k = crypto.randomBytes(24).toString('base64url');
  fs.writeFileSync(LOCAL_KEY_FILE, k, { mode: 0o600 });
  return k;
}
let localKey;

function safeEqual(given, secret) {
  if (typeof given !== 'string' || typeof secret !== 'string') return false;
  const a = Buffer.from(given), b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const tokenOk = (given) => safeEqual(given, token);
const localKeyOk = (given) => safeEqual(given, localKey);

// ---------- Comprobaciones de origen ----------
const LOCAL_HOSTS = new Set([`localhost:${HTTP_PORT}`, `127.0.0.1:${HTTP_PORT}`, `[::1]:${HTTP_PORT}`]);
function localHostOk(req) {
  return LOCAL_HOSTS.has(String(req.headers.host || '').toLowerCase());
}
function localOriginOk(req) {
  const o = req.headers.origin;
  if (!o) return true; // clientes sin navegador: igualmente necesitan el secreto local
  try { const u = new URL(o); return LOCAL_HOSTS.has(u.host.toLowerCase()) && u.protocol === 'http:'; }
  catch { return false; }
}
function lanOriginOk(req) {
  const o = req.headers.origin;
  if (!o) return true;
  try { const u = new URL(o); return u.protocol === 'https:' && u.host === req.headers.host; }
  catch { return false; }
}

// ---------- Límites de la red local ----------
const lanConns = new Map();  // ip -> nº de conexiones abiertas
let lanTotal = 0;
const authFails = new Map(); // ip -> { n, since, blockedUntil }
const badLog = new Map();    // ip -> último aviso (para no llenar la consola)

function ipOf(req) { return String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''); }
function isBlocked(ip) {
  const f = authFails.get(ip);
  return !!f && f.blockedUntil > Date.now();
}
function noteAuthFail(ip) {
  const now = Date.now();
  let f = authFails.get(ip);
  if (!f || now - f.since > AUTH_FAILS_WINDOW_MS) f = { n: 0, since: now, blockedUntil: 0 };
  f.n += 1;
  if (f.n >= AUTH_FAILS_MAX) f.blockedUntil = now + AUTH_BLOCK_MS;
  authFails.set(ip, f);
}
setInterval(() => { // limpieza para que estas tablas no crezcan sin fin
  const now = Date.now();
  for (const [ip, f] of authFails) if (f.blockedUntil < now && now - f.since > AUTH_FAILS_WINDOW_MS) authFails.delete(ip);
  for (const [ip, t] of badLog) if (now - t > 10 * 60000) badLog.delete(ip);
}, 60000).unref();

// ---------- Estado del iPhone (solo campos conocidos, con tamaños acotados) ----------
const str = (v, max = 100) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
function sanitizeState(m) {
  const z = m.zoom && typeof m.zoom === 'object' ? m.zoom : null;
  const a = m.actual && typeof m.actual === 'object' ? m.actual : null;
  return {
    type: 'state', connected: true,
    active: bool(m.active),
    cameras: Array.isArray(m.cameras)
      ? m.cameras.slice(0, 12).map((c) => ({ id: str(c && c.id, 200) || '', label: str(c && c.label, 120) || '' })) : [],
    cam: str(m.cam, 200), res: str(m.res), fps: str(m.fps), br: str(m.br), orient: str(m.orient), mic: str(m.mic),
    zoom: z ? { min: num(z.min), max: num(z.max), step: num(z.step), value: num(z.value) } : null,
    torch: bool(m.torch), torchAvailable: bool(m.torchAvailable), hidden: bool(m.hidden),
    actual: a ? { w: num(a.w), h: num(a.h), fps: num(a.fps) } : null,
    receivers: num(m.receivers), micLevel: num(m.micLevel), standby: bool(m.standby),
    error: str(m.error, 300), errorAt: num(m.errorAt),
  };
}

// ---------- Señalización ----------
// Un único emisor (iPhone) y N receptores (app, OBS, vista previa...) + paneles de control.
let phone = null;
let pendingPhone = null; // iPhone nuevo (otra IP) esperando permiso en el panel
const viewers = new Map(); // id -> ws
const controls = new Set();
let phoneState = { type: 'state', connected: false };
let nextId = 1;

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function broadcast(msg) {
  for (const c of controls) send(c, msg);
}
function kickPhone(reason) {
  if (!phone) return;
  send(phone, { type: 'auth-error', reason });
  phone.close();
}
function pendingInfo() {
  return pendingPhone ? { type: 'phone-request', ip: pendingPhone.ip, current: phone ? phone.ip : null } : { type: 'phone-request', ip: null };
}

// Modo espera: el iPhone apaga la cámara si ningún receptor la necesita. Un receptor la necesita
// salvo que diga lo contrario (la app solo cuando algún programa usa la cámara «CamLibre»).
let lastDemand = null;
function updateDemand(force) {
  const want = [...viewers.values()].some((v) => v.want !== false);
  if (!force && want === lastDemand) return;
  lastDemand = want;
  send(phone, { type: 'demand', want });
}

function acceptPhone(ws) {
  if (phone && phone !== ws) { send(phone, { type: 'replaced' }); phone.close(); }
  phone = ws;
  ws.role = 'phone';
  console.log(`📱 iPhone conectado (${ws.ip})`);
  updateDemand(true);
  for (const id of viewers.keys()) send(phone, { type: 'viewer-joined', id });
  for (const v of viewers.values()) send(v, { type: 'phone-joined' });
}

function approvePending() {
  const ws = pendingPhone;
  if (!ws) return false;
  clearTimeout(ws.approvalTimer);
  pendingPhone = null;
  broadcast(pendingInfo());
  if (ws.readyState !== 1) return false;
  console.log(`✅ Permitido el nuevo dispositivo (${ws.ip})`);
  acceptPhone(ws);
  return true;
}
function rejectPending(reason = 'rechazado') {
  const ws = pendingPhone;
  if (!ws) return;
  clearTimeout(ws.approvalTimer);
  pendingPhone = null;
  broadcast(pendingInfo());
  send(ws, { type: 'auth-error', reason });
  ws.close();
}

function makeOnConnection(isLocal) {
  return (ws, req) => {
    ws.role = null;
    ws.ip = ipOf(req);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    if (!isLocal) {
      lanTotal += 1;
      lanConns.set(ws.ip, (lanConns.get(ws.ip) || 0) + 1);
    }
    // Quien no se identifica a tiempo, fuera.
    const helloTimer = setTimeout(() => { if (!ws.role && ws !== pendingPhone) ws.terminate(); }, HELLO_TIMEOUT_MS);

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'hello') {
        if (ws.role || ws === pendingPhone) return; // un solo saludo por conexión
        clearTimeout(helloTimer);
        if (msg.role === 'phone') {
          if (!tokenOk(msg.key)) {
            noteAuthFail(ws.ip);
            const now = Date.now();
            if (!badLog.has(ws.ip) || now - badLog.get(ws.ip) > 60000) {
              badLog.set(ws.ip, now);
              console.log(`⛔ Intento de conexión con código incorrecto desde ${ws.ip} (¿una pestaña antigua de Safari?)`);
            }
            send(ws, { type: 'auth-error', reason: 'codigo' });
            return ws.close();
          }
          // Mismo dispositivo (misma IP) que reconecta, o no hay nadie: entra directamente.
          if (!phone || phone.readyState !== 1 || phone.ip === ws.ip) return acceptPhone(ws);
          // Otro dispositivo con el código: necesita permiso en el panel del PC.
          if (pendingPhone) rejectPending('ocupado');
          if (!controls.size) { send(ws, { type: 'auth-error', reason: 'ocupado' }); return ws.close(); }
          pendingPhone = ws;
          ws.approvalTimer = setTimeout(() => rejectPending('sin-permiso'), APPROVAL_TIMEOUT_MS);
          console.log(`❓ Otro dispositivo (${ws.ip}) quiere usar la cámara: permítelo en el panel`);
          send(ws, { type: 'waiting-approval' });
          broadcast(pendingInfo());
        } else if (isLocal && (msg.role === 'control' || msg.role === 'viewer') && localKeyOk(msg.local)) {
          if (msg.role === 'control') {
            ws.role = 'control';
            controls.add(ws);
            send(ws, phoneState);
            send(ws, pendingInfo());
          } else {
            ws.role = 'viewer';
            ws.id = String(nextId++);
            viewers.set(ws.id, ws);
            console.log(`🖥️  Receptor #${ws.id} conectado`);
            send(ws, { type: 'welcome', id: ws.id, phone: !!phone });
            if (phoneState.mic) send(ws, { type: 'mic-mode', mode: phoneState.mic });
            if (phone) send(phone, { type: 'viewer-joined', id: ws.id });
            updateDemand();
          }
        } else {
          ws.close(); // desde la red solo se puede ser emisor; en local hace falta el secreto
        }
        return;
      }

      // Solo se reenvían los mensajes que cada papel necesita.
      if (ws.role === 'phone') {
        if (msg.type === 'state') {
          const prevMic = phoneState.mic;
          phoneState = sanitizeState(msg);
          broadcast(phoneState);
          // Los receptores ajustan el volumen según el modo del micrófono.
          if (phoneState.mic !== prevMic) for (const v of viewers.values()) send(v, { type: 'mic-mode', mode: phoneState.mic });
        } else if ((msg.type === 'offer' || msg.type === 'candidate') && msg.to) {
          send(viewers.get(String(msg.to)), msg.type === 'offer'
            ? { type: 'offer', sdp: str(msg.sdp, 200000) }
            : { type: 'candidate', candidate: msg.candidate });
        }
      } else if (ws.role === 'viewer') {
        if (msg.type === 'demand') { ws.want = msg.want !== false; updateDemand(); }
        else if (msg.type === 'answer') send(phone, { type: 'answer', sdp: str(msg.sdp, 200000), from: ws.id });
        else if (msg.type === 'candidate') send(phone, { type: 'candidate', candidate: msg.candidate, from: ws.id });
      } else if (ws.role === 'control') {
        if (msg.type === 'control' && msg.set && typeof msg.set === 'object') send(phone, { type: 'control', set: msg.set });
        else if (msg.type === 'approve-phone') approvePending();
        else if (msg.type === 'reject-phone') rejectPending();
      }
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (!isLocal) {
        lanTotal -= 1;
        const n = (lanConns.get(ws.ip) || 1) - 1;
        if (n > 0) lanConns.set(ws.ip, n); else lanConns.delete(ws.ip);
      }
      if (ws === pendingPhone) {
        clearTimeout(ws.approvalTimer);
        pendingPhone = null;
        broadcast(pendingInfo());
      }
      if (ws === phone) {
        phone = null;
        console.log('📱 iPhone desconectado');
        phoneState = { type: 'state', connected: false };
        broadcast(phoneState);
        for (const v of viewers.values()) send(v, { type: 'phone-left' });
      } else if (ws.role === 'control') {
        controls.delete(ws);
      } else if (ws.role === 'viewer') {
        viewers.delete(ws.id);
        console.log(`🖥️  Receptor #${ws.id} desconectado`);
        send(phone, { type: 'viewer-left', id: ws.id });
        updateDemand();
      }
    });
  };
}

// ---------- HTTP ----------
function serveFile(req, res, [name, type], secure) {
  fs.readFile(path.join(PUBLIC, name), (err, data) => {
    if (err) { res.writeHead(404, securityHeaders(req, secure)); return res.end('No encontrado'); }
    res.writeHead(200, { ...securityHeaders(req, secure), 'Content-Type': type });
    res.end(data);
  });
}

function makeLocalHandler(getInfo) {
  return async (req, res) => {
    const H = securityHeaders(req, false);
    // Bloquea DNS rebinding: solo se aceptan peticiones dirigidas a localhost.
    if (!localHostOk(req)) { res.writeHead(403, H); return res.end('Prohibido'); }
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const keyed = () => localKeyOk(req.headers['x-camlibre-key'] || url.searchParams.get('s'));

    if (p === '/info.json') {
      if (!keyed()) { res.writeHead(403, H); return res.end('Prohibido'); }
      res.writeHead(200, { ...H, 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(getInfo()));
    }
    if (p === '/qr.svg') {
      if (!keyed()) { res.writeHead(403, H); return res.end('Prohibido'); }
      const info = getInfo();
      const wanted = url.searchParams.get('t');
      // Solo se generan QR de las direcciones de CamLibre, no de cualquier texto.
      const text = info.phoneUrls.includes(wanted) ? wanted : info.phoneUrls[0] || '';
      const svg = await QRCode.toString(text, { type: 'svg', margin: 1, width: 260 });
      res.writeHead(200, { ...H, 'Content-Type': 'image/svg+xml' });
      return res.end(svg);
    }
    if (p === '/api/nuevo-codigo') {
      if (req.method !== 'POST' || !req.headers.origin || !localOriginOk(req) || !keyed()) {
        res.writeHead(403, H); return res.end('Prohibido');
      }
      newToken();
      kickPhone('nuevo-codigo');
      rejectPending('nuevo-codigo');
      console.log('🔑 Código de emparejamiento renovado: vuelve a escanear el QR en el iPhone.');
      res.writeHead(200, { ...H, 'Content-Type': 'application/json' });
      return res.end('{"ok":true}');
    }
    const route = LOCAL_ROUTES[p];
    if (!route || req.method !== 'GET') { res.writeHead(404, H); return res.end('No encontrado'); }
    serveFile(req, res, route, false);
  };
}

function lanHandler(req, res) {
  const p = new URL(req.url, 'https://x').pathname;
  const route = LAN_ROUTES[p];
  if (!route || req.method !== 'GET') { res.writeHead(404, securityHeaders(req, true)); return res.end('No encontrado'); }
  serveFile(req, res, route, true);
}

(async () => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  loadToken();
  localKey = loadLocalKey();

  const startIps = lanAddresses().map((x) => x.address);
  const { key, cert } = await loadCert(startIps);
  const fingerprint = new crypto.X509Certificate(cert).fingerprint256;

  const getInfo = () => {
    const lans = lanAddresses();
    return {
      phoneUrls: lans.map((x) => `https://${x.address}:${HTTPS_PORT}/phone#k=${token}`),
      viewerUrl: `http://127.0.0.1:${HTTP_PORT}/viewer#s=${localKey}`,
      interfaces: lans.map((x) => ({ ...x, usb: x.address.startsWith('172.20.10.') })),
      fingerprint,
    };
  };

  const httpServer = http.createServer(makeLocalHandler(getInfo));
  const httpsServer = https.createServer({ key, cert }, lanHandler);
  httpsServer.headersTimeout = 10000;
  httpsServer.requestTimeout = 15000;

  const servers = [
    { srv: httpServer, isLocal: true, verify: (req) => localHostOk(req) && localOriginOk(req) },
    {
      srv: httpsServer, isLocal: false,
      verify: (req) => {
        const ip = ipOf(req);
        return lanOriginOk(req) && !isBlocked(ip) &&
          lanTotal < LAN_MAX_CONNECTIONS && (lanConns.get(ip) || 0) < LAN_MAX_PER_IP;
      },
    },
  ];
  for (const { srv, isLocal, verify } of servers) {
    srv.on('error', (e) => {
      if (e.code === 'EADDRINUSE') {
        console.log('\nCamLibre ya está abierto en otra ventana. Usa esa (o ciérrala y vuelve a abrir este).');
        process.exit(1);
      }
      throw e;
    });
    const wss = new WebSocketServer({
      server: srv,
      path: '/ws',
      maxPayload: MAX_MSG,
      verifyClient: ({ req }) => verify(req),
    });
    wss.on('connection', makeOnConnection(isLocal));
    wss.on('error', () => {}); // el error del puerto ya se gestiona arriba
    // Latido: cierra las conexiones que ya no responden (iPhone sin red, Safari congelado…).
    setInterval(() => {
      for (const ws of wss.clients) {
        if (!ws.isAlive) { ws.terminate(); continue; }
        ws.isAlive = false;
        try { ws.ping(); } catch {}
      }
    }, PING_INTERVAL_MS).unref();
  }

  httpServer.listen(HTTP_PORT, '127.0.0.1');
  httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
    const panelUrl = `http://127.0.0.1:${HTTP_PORT}/#s=${localKey}`;
    console.log('\n=== CamLibre en marcha ===\n');
    if (!process.env.CAMLIBRE_APP) {
      console.log(`Panel (con el QR para el iPhone): ${panelUrl}`);
      console.log('  (la dirección incluye una clave privada: no la compartas)');
    }
    console.log(`Huella del certificado: ${fingerprint}\n`);
    if (process.argv.includes('--abrir-panel')) {
      require('child_process').spawn('cmd', ['/c', 'start', '""', panelUrl.replace(/&/g, '^&')], { detached: true, stdio: 'ignore' }).unref();
    }
  });
})();
