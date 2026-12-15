// CamLibre (app de escritorio): servidor + receptor oculto que alimenta la cámara virtual «CamLibre»
// y el micrófono (VB-Cable), con icono en la bandeja del sistema. Sustituye a OBS.

const { app, BrowserWindow, Tray, Menu, nativeImage, session, shell, dialog } = require('electron');
const path = require('path');
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');

// Registro en archivo (%APPDATA%\\CamLibre\\camlibre.log) para poder diagnosticar la app instalada.
let logFile = null;
function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  try {
    if (!logFile) {
      logFile = path.join(app.getPath('userData'), 'camlibre.log');
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
    }
    fs.appendFileSync(logFile, line + '\n');
  } catch {}
}
process.on('uncaughtException', (e) => log('Error: ' + (e && e.stack || e)));

const PORT = Number(process.env.HTTP_PORT || 8080);
const ORIGIN = `http://127.0.0.1:${PORT}`;
// Secreto local nuevo en cada arranque: solo lo conocen las ventanas de CamLibre.
const LOCAL_KEY = crypto.randomBytes(24).toString('base64url');
const isOurs = (url) => { try { return new URL(url).origin === ORIGIN; } catch { return false; } };

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let tray = null;
let panel = null;
let receiver = null;
let quitting = false;
let status = 'Arrancando…';
let lastStatusLog = 0;

// ---------- Icono (dibujado en código: una cámara blanca sobre verde) ----------
function makeIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const s = size / 16;
  const set = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = a;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / s, v = y / s;
      // fondo redondeado verde
      const dx = Math.max(0, Math.abs(u - 8) - 6), dy = Math.max(0, Math.abs(v - 8) - 6);
      if (dx * dx + dy * dy > 4) continue;
      set(x, y, 0x2b, 0xb6, 0x73);
      // cuerpo de la cámara
      if (u >= 3 && u <= 10.5 && v >= 5 && v <= 11) set(x, y, 255, 255, 255);
      // visor (triángulo)
      if (u > 10.5 && u <= 13.5 && Math.abs(v - 8) <= (u - 10.5) * 0.9 + 0.6) set(x, y, 255, 255, 255);
      // objetivo
      if ((u - 6.75) ** 2 + (v - 8) ** 2 <= 2.2) set(x, y, 0x2b, 0xb6, 0x73);
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size, scaleFactor: size / 16 });
}

// ---------- Servidor ----------
function startServer() {
  process.env.CAMLIBRE_APP = '1';
  process.env.CAMLIBRE_LOCAL_KEY = LOCAL_KEY;
  if (app.isPackaged) process.env.CAMLIBRE_DATA = path.join(app.getPath('userData'), 'datos');
  require(path.join(__dirname, '..', 'server.js'));
}

function waitForServer(timeoutMs = 15000) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const req = http.get(`${ORIGIN}/`, (res) => { res.resume(); resolve(); });
      req.on('error', () => {
        if (Date.now() - t0 > timeoutMs) reject(new Error('El servidor de CamLibre no arrancó'));
        else setTimeout(tryOnce, 300);
      });
    };
    tryOnce();
  });
}

// ---------- Ventanas ----------
function lockDown(win) {
  // Solo se puede navegar dentro de CamLibre; los enlaces externos se abren en el navegador.
  // Los enlaces externos se abren en el navegador, y solo si son https (nunca file:, ms-*, search-ms:…).
  const openOutside = (url) => { try { if (new URL(url).protocol === 'https:') shell.openExternal(url); } catch {} };
  win.webContents.on('will-navigate', (e, url) => { if (!isOurs(url)) { e.preventDefault(); openOutside(url); } });
  win.webContents.on('will-redirect', (e, url) => { if (!isOurs(url)) e.preventDefault(); });
  win.webContents.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
}

function showPanel() {
  if (panel && !panel.isDestroyed()) { panel.show(); panel.focus(); return; }
  panel = new BrowserWindow({
    width: 1200, height: 900, title: 'CamLibre', icon: makeIcon(32), autoHideMenuBar: true,
    backgroundColor: '#141414',
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  lockDown(panel);
  panel.loadURL(`${ORIGIN}/?app=1#s=${LOCAL_KEY}`);
  panel.on('close', (e) => { if (!quitting) { e.preventDefault(); panel.hide(); } });
}

function startReceiver() {
  // Ventana oculta: los fotogramas se leen de la pista de vídeo (MediaStreamTrackProcessor),
  // que no depende de que la ventana se pinte.
  receiver = new BrowserWindow({
    show: false, width: 640, height: 360,
    webPreferences: {
      preload: path.join(__dirname, 'receiver-preload.js'),
      contextIsolation: true, // la página solo ve window.camlibre (contextBridge), nunca Node
      nodeIntegration: false,
      sandbox: false, // el preload necesita cargar la cámara nativa (koffi)
      backgroundThrottling: false, // seguir a pleno ritmo aunque la ventana esté oculta
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  lockDown(receiver);
  receiver.loadURL(`${ORIGIN}/viewer?app=1#s=${LOCAL_KEY}`);
  receiver.webContents.on('render-process-gone', () => { if (!quitting) setTimeout(startReceiver, 1000); });
  receiver.webContents.on('preload-error', (_e, _p, err) => log('Error en el preload: ' + (err && err.stack || err)));
  receiver.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') log('[receptor] ' + e.message);
    if (String(e.message || '').startsWith('[CamLibre-debug]')) console.log(e.message);
    const m = /^\[CamLibre\] (.*)$/.exec(String(e.message || ''));
    if (m && m[1] !== status) {
      // Al registro van los cambios de situación y, en directo, una muestra cada minuto
      // (la primera tras conectar se toma con la ventana de medida a medias y no es representativa).
      const now = Date.now();
      if (m[1].split(' ')[0] !== status.split(' ')[0]) { log('[estado] ' + m[1]); lastStatusLog = now; }
      else if (m[1].startsWith('En directo') && now - lastStatusLog > 60000) { log('[estado] ' + m[1]); lastStatusLog = now; }
      status = m[1]; updateTray();
    }
  });
}

// ---------- Bandeja ----------
function updateTray() {
  if (!tray) return;
  const shown = status.split(' · red:')[0]; // los datos de red solo van al registro
  tray.setToolTip(`CamLibre — ${shown}`.slice(0, 127));
  const login = app.getLoginItemSettings().openAtLogin;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `CamLibre — ${shown}`, enabled: false },
    { type: 'separator' },
    { label: 'Abrir panel', click: showPanel },
    { label: 'Iniciar con Windows', type: 'checkbox', checked: login,
      click: (item) => { app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--oculto'] }); updateTray(); } },
    { type: 'separator' },
    { label: 'Salir', click: () => { quitting = true; app.quit(); } },
  ]));
}

app.whenReady().then(async () => {
  // Permisos: solo nuestras páginas, y solo cámara/micrófono/altavoces.
  const ALLOWED = ['media', 'speaker-selection'];
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(isOurs(wc.getURL()) && ALLOWED.includes(perm)));
  session.defaultSession.setPermissionCheckHandler((wc, perm, origin) => isOurs(origin) && ALLOWED.includes(perm));

  tray = new Tray(makeIcon(16));
  tray.on('click', showPanel);
  updateTray();

  try {
    startServer();
    await waitForServer();
  } catch (e) {
    dialog.showErrorBox('CamLibre', `${e.message}\n\n¿Hay otro CamLibre abierto? Ciérralo y vuelve a intentarlo.`);
    quitting = true; app.quit(); return;
  }
  startReceiver();
  if (!process.argv.includes('--oculto')) showPanel();
});

app.on('second-instance', showPanel);
app.on('window-all-closed', () => { /* seguir en la bandeja */ });
app.on('before-quit', () => { quitting = true; });
