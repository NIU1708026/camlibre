// Prepara OBS para CamLibre y lo arranca oculto en la bandeja con la cámara virtual activada.
// - (Re)crea en cada arranque la colección de escenas "CamLibre" y el perfil "CamLibre" (1080p60).
//   No toca tus otras escenas ni perfiles.
// - Micrófono del iPhone: OBS envía su sonido a un cable de audio virtual (VB-Cable o el de Steam)
//   y Discord/Teams lo ven como micrófono.
// Uso: node obs.js

const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

const NAME = 'CamLibre';
const W = 1920, H = 1080, FPS = 60;
// El receptor necesita la clave local de CamLibre (la misma que usa server.js en el modo OBS).
function localKey() {
  const crypto = require('crypto');
  const dir = path.join(__dirname, 'cert');
  const file = path.join(dir, 'local.txt');
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(file)) {
    const k = fs.readFileSync(file, 'utf8').trim();
    if (/^[A-Za-z0-9_-]{20,}$/.test(k)) return k;
  }
  const k = crypto.randomBytes(24).toString('base64url');
  fs.writeFileSync(file, k, { mode: 0o600 });
  return k;
}
const VIEWER_BASE = 'http://127.0.0.1:8080/viewer';

// Cables de audio virtuales conocidos: [nombre de la salida donde OBS escribe, micrófono que eligen las apps]
const AUDIO_CABLES = [
  { render: /^CABLE Input/i, desc: /VB-Audio/i, mic: 'CABLE Output (VB-Audio Virtual Cable)' },
  { render: /./, desc: /^Steam Streaming Microphone$/i, mic: 'Micrófono (Steam Streaming Microphone)' },
];

// Busca en el registro de Windows un cable de audio virtual activo.
function findAudioCable() {
  let out;
  try {
    out = execSync('reg query "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\Render" /s /v "{a45c254e-df1c-4efd-8020-67d146a850e0},2"',
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 24 });
  } catch { return null; }
  const devices = [];
  let cur = null;
  for (const line of out.split(/\r?\n/)) {
    const k = line.match(/Render\\(\{[0-9a-f-]+\})\\Properties$/i);
    if (k) { cur = { guid: k[1].toLowerCase() }; devices.push(cur); continue; }
    const v = line.match(/\{a45c254e-df1c-4efd-8020-67d146a850e0\},2\s+REG_SZ\s+(.*)$/i);
    if (v && cur) cur.name = v[1].trim();
  }
  // Estado real de cada salida de audio (el registro no distingue bien las desactivadas):
  // solo valen las que Windows marca como "OK".
  let okIds = new Set();
  try {
    const ps = execSync('powershell -NoProfile -Command "Get-PnpDevice -Class AudioEndpoint -Status OK | ForEach-Object InstanceId"',
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    okIds = new Set(ps.split(/\r?\n/).map((x) => x.trim().toUpperCase()).filter(Boolean));
  } catch {}
  for (const d of devices) {
    try {
      d.active = okIds.has(`SWD\\MMDEVAPI\\{0.0.0.00000000}.${d.guid}`.toUpperCase());
      const desc = execSync(`reg query "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\Render\\${d.guid}\\Properties" /v "{b3f8fa53-0004-438e-9003-51a46e139bfc},6"`,
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).match(/REG_SZ\s+(.*)/);
      d.desc = desc ? desc[1].trim() : '';
    } catch {}
  }
  for (const c of AUDIO_CABLES) {
    const d = devices.find((x) => x.active && c.render.test(x.name || '') && c.desc.test(x.desc || ''));
    if (d) return { id: `{0.0.0.00000000}.${d.guid}`, name: `${d.name} (${d.desc})`, mic: c.mic };
  }
  const off = devices.find((x) => !x.active && AUDIO_CABLES[0].render.test(x.name || '') && AUDIO_CABLES[0].desc.test(x.desc || ''));
  if (off) {
    console.log('Aviso: VB-Cable está instalado pero su salida "CABLE Input" está DESHABILITADA en Windows.');
    console.log('       Panel de sonido (mmsys.cpl) > Reproducción > clic derecho > "Mostrar dispositivos deshabilitados"');
    console.log('       > clic derecho en "CABLE Input" > Habilitar. Luego cierra OBS y vuelve a abrir CamLibre.');
  }
  return null;
}

function findObs() {
  const candidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'obs-studio', 'bin', '64bit', 'obs64.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'obs-studio', 'bin', '64bit', 'obs64.exe'),
    'C:\\Program Files (x86)\\Steam\\steamapps\\common\\OBS Studio\\bin\\64bit\\obs64.exe',
  ];
  try {
    const out = execSync('reg query "HKLM\\SOFTWARE\\OBS Studio" /ve', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const m = out.match(/REG_SZ\s+(.+)/);
    if (m) candidates.unshift(path.join(m[1].trim(), 'bin', '64bit', 'obs64.exe'));
  } catch {}
  return candidates.find((p) => fs.existsSync(p));
}

function obsRunning() {
  try {
    return execSync('tasklist /FI "IMAGENAME eq obs64.exe" /NH', { encoding: 'utf8' }).includes('obs64.exe');
  } catch { return false; }
}

function writeConfig(cable) {
  const base = path.join(process.env.APPDATA, 'obs-studio', 'basic');
  const scenesDir = path.join(base, 'scenes');
  const profileDir = path.join(base, 'profiles', NAME);
  fs.mkdirSync(scenesDir, { recursive: true });
  fs.mkdirSync(profileDir, { recursive: true });

  const sceneFile = path.join(scenesDir, NAME + '.json');
  {
    const half = H / 2; // OBS 31 guarda posiciones relativas en unidades de media altura
    const item = {
      name: 'iPhone', id: 1, visible: true, locked: true,
      align: 5, rot: 0,
      pos: { x: 0, y: 0 }, pos_rel: { x: -W / 2 / half, y: -1 },
      scale: { x: 1, y: 1 }, scale_rel: { x: 1, y: 1 }, scale_ref: { x: W, y: H },
      bounds_type: 2, bounds_align: 0, bounds: { x: W, y: H }, bounds_rel: { x: W / half, y: H / half },
      crop_left: 0, crop_top: 0, crop_right: 0, crop_bottom: 0,
    };
    const collection = {
      name: NAME,
      current_scene: NAME,
      current_program_scene: NAME,
      scene_order: [{ name: NAME }],
      sources: [
        {
          id: 'browser_source', versioned_id: 'browser_source', name: 'iPhone',
          settings: {
            url: (cable ? VIEWER_BASE + '?audio=1' : VIEWER_BASE) + '#s=' + localKey(), is_local_file: false,
            width: W, height: H, fps_custom: true, fps: FPS,
            shutdown: false, restart_when_active: false, reroute_audio: !!cable,
            css: 'body { background-color: rgba(0,0,0,0); margin: 0; overflow: hidden; }',
          },
          // 1 = "Solo monitor": el sonido va al cable virtual (dispositivo de monitorización), no a tus altavoces.
          monitoring_type: cable ? 1 : 0,
          muted: false,
          volume: 1.0,
        },
        {
          id: 'scene', versioned_id: 'scene', name: NAME,
          settings: { id_counter: 1, custom_size: false, items: [item] },
        },
      ],
      groups: [],
      transitions: [],
      current_transition: 'Fundido',
      transition_duration: 300,
      quick_transitions: [],
      modules: {},
    };
    fs.writeFileSync(sceneFile, JSON.stringify(collection, null, 2));
  }

  const ini = path.join(profileDir, 'basic.ini');
  fs.writeFileSync(ini, [
    '[General]', `Name=${NAME}`, '',
    '[Video]', `BaseCX=${W}`, `BaseCY=${H}`, `OutputCX=${W}`, `OutputCY=${H}`,
    'FPSType=0', `FPSCommon=${FPS}`, `FPSInt=${FPS}`, `FPSNum=${FPS}`, 'FPSDen=1', '',
    '[Audio]', 'SampleRate=48000', 'ChannelSetup=Mono',
    ...(cable ? [`MonitoringDeviceId=${cable.id}`, `MonitoringDeviceName=${cable.name}`] : []), '',
  ].join('\r\n'));
}

function checkCameraName() {
  try {
    const out = execSync('reg query "HKLM\\SOFTWARE\\Classes\\CLSID\\{860BB310-5D01-11d0-BD3B-00A0C911CE86}\\Instance\\{A3FCE0F5-3493-419F-958A-ABA1250EC20B}" /v FriendlyName',
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (/OBS Virtual Camera/.test(out)) {
      console.log('Aviso: la cámara se llama otra vez "OBS Virtual Camera" (¿se actualizó OBS?).');
      console.log('       Ejecuta "Renombrar camara.bat" para volver a llamarla "CamLibre".');
    }
  } catch {}
}

function main() {
  const exe = findObs();
  if (!exe) {
    console.log('No encuentro OBS Studio. Instálalo desde https://obsproject.com para tener la cámara virtual.');
    return;
  }
  if (obsRunning()) {
    console.log('OBS ya está abierto: elige la escena "CamLibre" y pulsa "Iniciar cámara virtual" si no lo está.');
    return;
  }
  const cable = findAudioCable();
  writeConfig(cable);
  if (cable) console.log(`Micrófono del iPhone: en Discord/Teams elige "${cable.mic}".`);
  else console.log('Micrófono del iPhone: no encuentro un cable de audio virtual. Instala VB-Cable (vb-audio.com/Cable) para usarlo.');
  const child = spawn(exe, [
    '--profile', NAME,
    '--collection', NAME,
    '--startvirtualcam',
    '--minimize-to-tray',
    '--disable-shutdown-check',
    '--disable-missing-files-check',
  ], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' });
  child.unref();
  console.log('OBS arrancado en la bandeja del sistema con la cámara virtual activada.');
}

main();
