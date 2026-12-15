// CamLibre: usa la cámara del iPhone como webcam del PC, sin límites de calidad.
//
// Dos servidores:
// - HTTP  127.0.0.1:8080  -> SOLO accesible desde este PC: panel, receptor para OBS, QR.
// - HTTPS 0.0.0.0:8443    -> accesible en la red local, pero SOLO sirve la página del iPhone
//                            (Safari exige HTTPS para usar la cámara).
// - WebSocket /ws en ambos para la señalización WebRTC. El vídeo va directo iPhone -> PC
//   por la red local; no pasa por ningún servidor externo.
//
// Seguridad:
// - El iPhone se empareja con un código secreto aleatorio (128 bits) que va dentro del QR.
//   Sin él nadie de la red puede emitir ni sustituir la imagen.
// - Ver la cámara (receptor) y controlar el iPhone (panel) solo es posible desde este PC.
// - Se comprueban Host y Origin para que una web maliciosa abierta en tu navegador
//   no pueda conectarse a CamLibre (ni con DNS rebinding).
//
// Opciones: node server.js --nuevo-codigo   (invalida el emparejamiento anterior)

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
// Certificado y código de emparejamiento: privados, NO subir a git.
// La app instalada los guarda en la carpeta del usuario (CAMLIBRE_DATA), no junto al programa.
const DATA_DIR = process.env.CAMLIBRE_DATA || path.join(__dirname, 'cert');
const TOKEN_FILE = path.join(DATA_DIR, 'codigo.txt');
const MAX_MSG = 256 * 1024;

// Rutas permitidas (lista cerrada: no se sirve ningún otro archivo del disco).
const LOCAL_ROUTES = { '/': 'index.html', '/viewer': 'viewer.html', '/obs': 'viewer.html', '/phone': 'phone.html' };
const LAN_ROUTES = { '/phone': 'phone.html', '/m': 'phone.html', '/': 'phone.html' };

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; media-src 'self' blob: mediastream:; connect-src 'self' ws: wss:; " +
    "frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
};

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

// ---------- Código de emparejamiento ----------
let token;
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
function tokenOk(given) {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given), b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- Comprobaciones de origen ----------
const LOCAL_HOSTS = new Set([`localhost:${HTTP_PORT}`, `127.0.0.1:${HTTP_PORT}`, `[::1]:${HTTP_PORT}`]);
function localHostOk(req) {
  return LOCAL_HOSTS.has(String(req.headers.host || '').toLowerCase());
}
function localOriginOk(req) {
  const o = req.headers.origin;
  if (!o) return true; // clientes sin navegador (no pueden ser una web maliciosa)
  try { return LOCAL_HOSTS.has(new URL(o).host.toLowerCase()) && new URL(o).protocol === 'http:'; }
  catch { return false; }
}
function lanOriginOk(req) {
  const o = req.headers.origin;
  if (!o) return true;
  try { const u = new URL(o); return u.protocol === 'https:' && u.host === req.headers.host; }
  catch { return false; }
}

// ---------- Señalización ----------
// Un único emisor (iPhone) y N receptores (OBS, vista previa...) + paneles de control.
let phone = null;
const viewers = new Map(); // id -> ws
const controls = new Set();
let phoneState = { type: 'state', connected: false };
let nextId = 1;
const badLog = new Map(); // ip -> último aviso (para no llenar la consola)

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function broadcastState() {
  for (const c of controls) send(c, phoneState);
}
function kickPhone(reason) {
  if (!phone) return;
  send(phone, { type: 'auth-error', reason });
  phone.close();
}

function makeOnConnection(isLocal) {
  return (ws, req) => {
    ws.role = null;
    const who = req.socket.remoteAddress;

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'hello') {
        if (ws.role) return; // un solo saludo por conexión
        if (msg.role === 'phone') {
          if (!tokenOk(msg.key)) {
            const now = Date.now();
            if (!badLog.has(who) || now - badLog.get(who) > 60000) {
              badLog.set(who, now);
              console.log(`⛔ Intento de conexión con código incorrecto desde ${who} (¿una pestaña antigua de Safari?)`);
            }
            send(ws, { type: 'auth-error', reason: 'codigo' });
            return ws.close();
          }
          if (phone && phone !== ws) { send(phone, { type: 'replaced' }); phone.close(); }
          phone = ws;
          ws.role = 'phone';
          console.log(`📱 iPhone conectado (${who})`);
          for (const id of viewers.keys()) send(phone, { type: 'viewer-joined', id });
          for (const v of viewers.values()) send(v, { type: 'phone-joined' });
        } else if (isLocal && msg.role === 'control') {
          ws.role = 'control';
          controls.add(ws);
          send(ws, phoneState);
        } else if (isLocal && msg.role === 'viewer') {
          ws.role = 'viewer';
          ws.id = String(nextId++);
          viewers.set(ws.id, ws);
          console.log(`🖥️  Receptor #${ws.id} conectado`);
          send(ws, { type: 'welcome', id: ws.id, phone: !!phone });
          if (phone) send(phone, { type: 'viewer-joined', id: ws.id });
        } else {
          ws.close(); // desde la red solo se puede ser emisor
        }
        return;
      }

      // Solo se reenvían los mensajes que cada papel necesita.
      if (ws.role === 'phone') {
        if (msg.type === 'state') {
          phoneState = { ...msg, connected: true };
          broadcastState();
        } else if ((msg.type === 'offer' || msg.type === 'candidate') && msg.to) {
          const { to, ...rest } = msg;
          send(viewers.get(String(to)), rest);
        }
      } else if (ws.role === 'viewer') {
        if (msg.type === 'answer' || msg.type === 'candidate') send(phone, { ...msg, from: ws.id });
      } else if (ws.role === 'control') {
        if (msg.type === 'control') send(phone, { type: 'control', set: msg.set });
      }
    });

    ws.on('close', () => {
      if (ws === phone) {
        phone = null;
        console.log('📱 iPhone desconectado');
        phoneState = { type: 'state', connected: false };
        broadcastState();
        for (const v of viewers.values()) send(v, { type: 'phone-left' });
      } else if (ws.role === 'control') {
        controls.delete(ws);
      } else if (ws.role === 'viewer') {
        viewers.delete(ws.id);
        console.log(`🖥️  Receptor #${ws.id} desconectado`);
        send(phone, { type: 'viewer-left', id: ws.id });
      }
    });
  };
}

// ---------- HTTP ----------
function serveFile(res, name) {
  fs.readFile(path.join(PUBLIC, name), (err, data) => {
    if (err) { res.writeHead(404, SECURITY_HEADERS); return res.end('No encontrado'); }
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
  });
}

function makeLocalHandler(getInfo) {
  return async (req, res) => {
    // Bloquea DNS rebinding: solo se aceptan peticiones dirigidas a localhost.
    if (!localHostOk(req)) { res.writeHead(403, SECURITY_HEADERS); return res.end('Prohibido'); }
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (p === '/info.json') {
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(getInfo()));
    }
    if (p === '/qr.svg') {
      const info = getInfo();
      const wanted = url.searchParams.get('t');
      // Solo se generan QR de las direcciones de CamLibre, no de cualquier texto.
      const text = info.phoneUrls.includes(wanted) ? wanted : info.phoneUrls[0] || '';
      const svg = await QRCode.toString(text, { type: 'svg', margin: 1, width: 260 });
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'image/svg+xml' });
      return res.end(svg);
    }
    if (p === '/api/nuevo-codigo') {
      if (req.method !== 'POST' || !localOriginOk(req) || !req.headers.origin) {
        res.writeHead(403, SECURITY_HEADERS); return res.end('Prohibido');
      }
      newToken();
      kickPhone('nuevo-codigo');
      console.log('🔑 Código de emparejamiento renovado: vuelve a escanear el QR en el iPhone.');
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
      return res.end('{"ok":true}');
    }
    const file = LOCAL_ROUTES[p];
    if (!file || req.method !== 'GET') { res.writeHead(404, SECURITY_HEADERS); return res.end('No encontrado'); }
    serveFile(res, file);
  };
}

function lanHandler(req, res) {
  const p = new URL(req.url, 'https://x').pathname;
  const file = LAN_ROUTES[p];
  if (!file || req.method !== 'GET') { res.writeHead(404, SECURITY_HEADERS); return res.end('No encontrado'); }
  serveFile(res, file);
}

(async () => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  loadToken();

  const startIps = lanAddresses().map((x) => x.address);
  const { key, cert } = await loadCert(startIps);
  const fingerprint = new crypto.X509Certificate(cert).fingerprint256;

  const getInfo = () => {
    const lans = lanAddresses();
    return {
      phoneUrls: lans.map((x) => `https://${x.address}:${HTTPS_PORT}/phone#k=${token}`),
      viewerUrl: `http://127.0.0.1:${HTTP_PORT}/viewer`,
      interfaces: lans.map((x) => ({ ...x, usb: x.address.startsWith('172.20.10.') })),
      fingerprint,
    };
  };

  const httpServer = http.createServer(makeLocalHandler(getInfo));
  const httpsServer = https.createServer({ key, cert }, lanHandler);

  const servers = [
    { srv: httpServer, isLocal: true, originOk: (req) => localHostOk(req) && localOriginOk(req) },
    { srv: httpsServer, isLocal: false, originOk: lanOriginOk },
  ];
  for (const { srv, isLocal, originOk } of servers) {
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
      verifyClient: ({ req }) => originOk(req),
    });
    wss.on('connection', makeOnConnection(isLocal));
    wss.on('error', () => {}); // el error del puerto ya se gestiona arriba
  }

  httpServer.listen(HTTP_PORT, '127.0.0.1');
  httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
    const info = getInfo();
    console.log('\n=== CamLibre en marcha ===\n');
    console.log(`Panel (con el QR para el iPhone): http://127.0.0.1:${HTTP_PORT}/`);
    console.log(`Receptor para OBS:                ${info.viewerUrl}`);
    console.log(`Huella del certificado: ${fingerprint}\n`);
  });
})();
