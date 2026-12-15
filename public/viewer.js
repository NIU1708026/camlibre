// Lógica de viewer.html (separada del HTML para poder usar una CSP sin scripts en línea).
// Parámetros de URL: ?fit=cover  ?mirror=1  ?stats=1  ?audio=1 (reproduce el micrófono del iPhone; lo usa OBS)   (tecla S = estadísticas, M = espejo)
const q = new URLSearchParams(location.search);
if (q.get('fit') === 'cover') document.body.classList.add('cover');
if (q.get('mirror') === '1') document.body.classList.add('mirror');
if (q.get('stats') === '1') document.body.classList.add('stats');
addEventListener('keydown', (e) => {
  if (e.key === 's' || e.key === 'S') document.body.classList.toggle('stats');
  if (e.key === 'm' || e.key === 'M') document.body.classList.toggle('mirror');
});

const v = document.getElementById('v');
const a = document.getElementById('a');
const PLAY_AUDIO = q.get('audio') === '1';
// Clave local (parte # de la dirección): sin ella el servidor no deja recibir el vídeo.
const LOCAL_KEY = new URLSearchParams(location.hash.slice(1)).get('s') || '';
// Dentro de la app de escritorio (app/main.js) el preload define window.camlibre.
const APP = q.get('app') === '1' && !!window.camlibre;
const msgEl = document.getElementById('msg');
let ws, pc = null;

function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }
function setMsg(t) { msgEl.textContent = t; }

function resetPc() {
  if (pc) pc.close();
  pc = null;
  v.srcObject = null;
  a.srcObject = null;
  document.body.classList.remove('live');
}

function unsyncAudio(sdp) {
  return sdp.split(/(?=^m=)/m).map((sec) => !sec.startsWith('m=audio') ? sec : sec
    .replace(/^a=msid:(\S+)/gm, 'a=msid:$1-audio')
    .replace(/^(a=ssrc:\d+ msid:)(\S+)/gm, '$1$2-audio')).join('');
}

// Pide al iPhone Opus a calidad completa: sin esto WebRTC codifica a ~32 kbps y recorta la voz
// a 8 kHz (sonido de llamada). Los parámetros de la respuesta mandan sobre lo que envía el iPhone.
function opusHiFi(sdp) {
  const pt = (/^a=rtpmap:(\d+) opus\/48000/im.exec(sdp) || [])[1];
  if (!pt) return sdp;
  const extra = 'maxplaybackrate=48000;sprop-maxcapturerate=48000;maxaveragebitrate=128000;usedtx=0';
  return sdp.replace(new RegExp('^a=fmtp:' + pt + ' (.*)$', 'm'), (_l, params) => {
    const kept = params.split(';').filter((x) => !/^(maxplaybackrate|sprop-maxcapturerate|maxaveragebitrate|usedtx)=/.test(x.trim()));
    return 'a=fmtp:' + pt + ' ' + kept.concat(extra).join(';');
  });
}

async function onOffer(sdp) {
  resetPc();
  pc = new RTCPeerConnection({ iceServers: [] });
  pc.ontrack = (e) => {
    const s = e.streams[0] || new MediaStream([e.track]);
    if (v.srcObject !== s) { v.srcObject = s; v.play().catch(() => {}); }
    if (PLAY_AUDIO && e.track.kind === 'audio') { a.srcObject = s; a.play().catch(() => {}); }
    if (APP && e.track.kind === 'audio') routeAudioToCable(s);
    if (APP && e.track.kind === 'video' && window.camlibrePump) window.camlibrePump(e.track);
    // Mínimo retardo: no acumular búfer de reproducción.
    try { e.receiver.playoutDelayHint = 0; } catch {}
    try { e.receiver.jitterBufferTarget = 0; } catch {}
  };
  pc.onicecandidate = (e) => send({ type: 'candidate', candidate: e.candidate });
  pc.onconnectionstatechange = () => {
    const st = pc && pc.connectionState;
    if (st === 'connected') document.body.classList.add('live');
    if (st === 'failed' || st === 'disconnected') { document.body.classList.remove('live'); setMsg('Conexión perdida, reintentando…'); }
  };
  // En la app, audio y vídeo van por caminos distintos (cámara y VB-Cable): se quita la
  // sincronización labial para que el vídeo no se retrase esperando al audio.
  if (APP) sdp = unsyncAudio(sdp);
  await pc.setRemoteDescription({ type: 'offer', sdp });
  const answer = await pc.createAnswer();
  answer.sdp = opusHiFi(answer.sdp);
  await pc.setLocalDescription(answer);
  send({ type: 'answer', sdp: pc.localDescription.sdp });
}

function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  ws.onopen = () => { send({ type: 'hello', role: 'viewer', local: LOCAL_KEY }); sentDemand = null; reportDemand(); };
  ws.onclose = () => {
    resetPc();
    setMsg(LOCAL_KEY ? 'Servidor CamLibre apagado, reintentando…' : 'Falta la clave: copia la dirección completa del receptor desde el panel de CamLibre');
    setTimeout(connect, LOCAL_KEY ? 1500 : 10000);
  };
  ws.onmessage = async (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'welcome') setMsg(m.phone ? 'Activa la cámara en el iPhone…' : 'Esperando al iPhone…');
    else if (m.type === 'phone-joined') setMsg('Activa la cámara en el iPhone…');
    else if (m.type === 'phone-left') { resetPc(); setMsg('El iPhone se ha desconectado'); }
    else if (m.type === 'offer') await onOffer(m.sdp);
    else if (m.type === 'mic-mode') setMicMode(m.mode);
    else if (m.type === 'candidate' && pc && m.candidate) { try { await pc.addIceCandidate(m.candidate); } catch {} }
  };
}
// En la app, el iPhone solo necesita la cámara encendida si algún programa usa «CamLibre»
// (Discord, OBS, el panel...). Otros receptores (fuente de navegador de OBS) la quieren siempre.
let sentDemand = null;
function reportDemand() {
  if (!APP || !window.camlibre) return;
  const want = !!window.camlibre.inUse();
  if (want === sentDemand) return;
  sentDemand = want;
  send({ type: 'demand', want });
}
setInterval(reportDemand, 1000);

connect();

// ---------- Modo app: alimenta la cámara virtual «CamLibre» y el micrófono (VB-Cable) ----------
let audioStatus = 'micrófono: apagado';
let audioCtx = null, audioSrc = null, audioChain = null, micMode = 'voice';
// «Natural» llega del iPhone sin control automático de ganancia (unos 25-30 dB más bajo que «Voz»):
// se sube aquí, con un limitador para que los golpes fuertes no saturen.
const MODE_GAIN_DB = { voice: 0, raw: 24 };
function setMicMode(mode) {
  micMode = mode in MODE_GAIN_DB ? mode : micMode;
  if (audioChain) audioChain.gain.gain.setTargetAtTime(Math.pow(10, MODE_GAIN_DB[micMode] / 20), audioCtx.currentTime, 0.05);
}
function buildAudioChain(ctx) {
  const hp = ctx.createBiquadFilter(); // quita retumbe y golpes graves (< 80 Hz)
  hp.type = 'highpass'; hp.frequency.value = 80; hp.Q.value = 0.7;
  const gain = ctx.createGain();
  const lim = ctx.createDynamicsCompressor(); // limitador: casi transparente salvo en picos
  lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.1;
  hp.connect(gain); gain.connect(lim); lim.connect(ctx.destination);
  return { input: hp, gain };
}
async function routeAudioToCable(s) {
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    // El dispositivo real, no los alias «Default»/«Communications» de Windows.
    const cable = devs.find((d) => d.kind === 'audiooutput' && /CABLE Input/i.test(d.label) &&
      d.deviceId !== 'default' && d.deviceId !== 'communications');
    if (!cable) { audioStatus = 'micrófono: falta VB-Cable'; return; }
    // Chromium solo "consume" el audio WebRTC remoto si está enganchado a un elemento multimedia:
    // lo enganchamos silenciado y lo reproducimos de verdad con Web Audio hacia VB-Cable.
    a.srcObject = s; a.muted = true; a.play().catch(() => {});
    if (!audioCtx) {
      audioCtx = new AudioContext({ sinkId: cable.deviceId, latencyHint: 'interactive', sampleRate: 48000 });
    } else if (audioCtx.sinkId !== cable.deviceId) {
      await audioCtx.setSinkId(cable.deviceId);
    }
    await audioCtx.resume();
    if (audioSrc) audioSrc.disconnect();
    if (!audioChain) { audioChain = buildAudioChain(audioCtx); setMicMode(micMode); }
    audioSrc = audioCtx.createMediaStreamSource(s);
    audioSrc.connect(audioChain.input);
    audioStatus = 'micrófono → CABLE Output';
    console.log('[CamLibre-debug] Web Audio en ' + cable.label + ' estado=' + audioCtx.state + ' pistas=' + s.getAudioTracks().map((t) => t.readyState + '/' + (t.muted ? 'mute' : 'ok')).join(','));
  } catch (e) { audioStatus = 'micrófono: ' + e.message; console.log('[CamLibre-debug] error audio: ' + e.message); }
}

if (APP) {
  const OUT_W = 1920, OUT_H = 1080; // la cámara virtual siempre es 1080p; el vídeo se adapta sin deformarse
  const canvas = new OffscreenCanvas(OUT_W, OUT_H);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  let direct = true; // copiar el fotograma decodificado sin pasar por el lienzo cuando ya es 1080p
  let path = '';
  const buf = new Uint8Array(OUT_W * OUT_H * 4);
  let mode = 'copyTo'; // 'copyTo' (rápido) o 'imageData' (alternativa)
  let busy = false, sent = 0, lastLog = performance.now(), msRead = 0, msTotal = 0;
  let src = null;        // fotograma de vídeo actual (VideoFrame) o null
  let srcRot = 0;
  let srcW = 0, srcH = 0, pumping = 0, lastFrameAt = 0;
  window.camlibre.start(OUT_W, OUT_H);

  const isLive = () => pumping > 0 && performance.now() - lastFrameAt < 2000;

  function draw(frame) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, OUT_W, OUT_H);
    if (frame) {
      const vw = frame.displayWidth || frame.videoWidth, vh = frame.displayHeight || frame.videoHeight;
      const k = q.get('fit') === 'cover' ? Math.max(OUT_W / vw, OUT_H / vh) : Math.min(OUT_W / vw, OUT_H / vh);
      const w = vw * k, h = vh * k;
      ctx.drawImage(frame, (OUT_W - w) / 2, (OUT_H - h) / 2, w, h);
    } else {
      ctx.fillStyle = '#2bb673';
      ctx.font = 'bold 96px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('CamLibre', OUT_W / 2, OUT_H / 2 - 20);
      ctx.fillStyle = '#aaa';
      ctx.font = '48px Segoe UI, sans-serif';
      ctx.fillText('Esperando al iPhone…', OUT_W / 2, OUT_H / 2 + 70);
    }
  }

  async function readPixels() {
    if (mode === 'copyTo') {
      try {
        const f = new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) });
        try { await f.copyTo(buf, { format: 'BGRX', layout: [{ offset: 0, stride: OUT_W * 4 }] }); }
        finally { f.close(); }
        return;
      } catch (e) {
        mode = 'imageData';
        console.log('[CamLibre] (lectura alternativa de fotogramas: ' + e.message + ')');
      }
    }
    const d = ctx.getImageData(0, 0, OUT_W, OUT_H).data; // RGBA -> BGRA
    for (let i = 0; i < d.length; i += 4) { buf[i] = d[i + 2]; buf[i + 1] = d[i + 1]; buf[i + 2] = d[i]; buf[i + 3] = 255; }
  }

  async function copyDirect(frame) {
    // Camino rápido: el iPhone ya envía 1920×1080 → convertir a BGRX en una sola copia.
    // Solo sin rotación: copyTo copia los píxeles tal cual, sin aplicar la orientación del iPhone.
    if (!direct || !frame || (frame.rotation || 0) !== 0 || frame.flip || frame.displayWidth !== OUT_W || frame.displayHeight !== OUT_H ||
        frame.codedWidth < OUT_W || frame.codedHeight < OUT_H) return false;
    try {
      await frame.copyTo(buf, { format: 'BGRX', rect: { x: 0, y: 0, width: OUT_W, height: OUT_H }, layout: [{ offset: 0, stride: OUT_W * 4 }] });
      return true;
    } catch (e) {
      direct = false;
      console.log('[CamLibre] (copia directa no disponible: ' + e.message + ')');
      return false;
    }
  }

  async function pushFrame(frame) {
    if (busy) return false;
    busy = true;
    const t0 = performance.now();
    try {
      const t1 = performance.now();
      if (await copyDirect(frame)) path = 'directo';
      else { draw(frame); await readPixels(); path = 'lienzo'; }
      msRead += performance.now() - t1;
      window.camlibre.send(buf);
      sent++;
      msTotal += performance.now() - t0;
      return true;
    } catch (e) {
      console.log('[CamLibre] Error enviando fotograma: ' + e.message);
      return false;
    } finally { busy = false; }
  }

  // Lee los fotogramas DIRECTAMENTE de la pista de vídeo (no depende de que la ventana se pinte).
  window.camlibrePump = async (track) => {
    if (typeof MediaStreamTrackProcessor === 'undefined') { console.log('[CamLibre] Sin MediaStreamTrackProcessor'); return; }
    const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
    pumping++;
    try {
      for (;;) {
        const { value: frame, done } = await reader.read();
        if (done) break;
        lastFrameAt = performance.now();
        srcW = frame.displayWidth; srcH = frame.displayHeight; srcRot = (frame.rotation || 0) + (frame.flip ? ' espejo' : '');
        if (!busy) await pushFrame(frame); // si vamos atrasados, se descarta (menos latencia)
        frame.close();
      }
    } catch (e) {
      console.log('[CamLibre] Pista de vídeo terminada: ' + e.message);
    } finally { pumping--; }
  };

  // Imagen de espera mientras no hay iPhone (para que las apps no se queden congeladas).
  setInterval(() => { if (!isLive()) pushFrame(null); }, 250);

  // Lo que entrega WebRTC (red + iPhone), para distinguirlo del procesado de este receptor.
  let netInfo = '';
  setInterval(async () => {
    if (!pc) { netInfo = ''; return; }
    try {
      const r = await pc.getStats();
      r.forEach((x) => {
        if (x.type === 'inbound-rtp' && x.kind === 'video') {
          netInfo = `red: ${Math.round(x.framesPerSecond || 0)} fps recibidos, ` +
            `${Math.round((x.jitterBufferDelay / Math.max(1, x.jitterBufferEmittedCount)) * 1000)} ms de búfer, ` +
            `${x.packetsLost || 0} paquetes perdidos, ${x.framesDropped || 0} fotogramas descartados`;
        }
      });
    } catch {}
  }, 2000);

  // Estado para el icono de la bandeja
  setInterval(() => {
    const now = performance.now();
    const secs = (now - lastLog) / 1000;
    const fps = Math.round(sent / secs);
    const avgRead = sent ? (msRead / sent).toFixed(1) : '-';
    const avgTotal = sent ? (msTotal / sent).toFixed(1) : '-';
    sent = 0; msRead = 0; msTotal = 0; lastLog = now;
    const used = window.camlibre.inUse() ? ' · en uso' : '';
    console.log('[CamLibre] ' + (isLive()
      ? `En directo ${srcW}×${srcH}${srcRot && srcRot !== 0 ? ' (girado ' + srcRot + '°)' : ''} → 1080p, ${fps} fps (${avgTotal} ms/fotograma, lectura ${avgRead} ms, ${path === 'directo' ? 'copia directa' : 'lienzo/' + mode})${used} · ${audioStatus}`
      : `Esperando al iPhone${used}`) + (isLive() && netInfo ? ` · ${netInfo}` : ''));
  }, 2000);
}

// Estadísticas (tecla S)
let last = null;
setInterval(async () => {
  if (!pc || !document.body.classList.contains('stats')) return;
  const r = await pc.getStats();
  let inb, codec, aud;
  r.forEach((s) => {
    if (s.type === 'inbound-rtp' && s.kind === 'video') inb = s;
    if (s.type === 'inbound-rtp' && s.kind === 'audio') aud = s;
  });
  if (!inb) return;
  if (inb.codecId) codec = r.get(inb.codecId);
  let kbps = 0;
  if (last) kbps = ((inb.bytesReceived - last.bytes) * 8) / (inb.timestamp - last.t);
  last = { bytes: inb.bytesReceived, t: inb.timestamp };
  document.getElementById('stats').textContent =
    `${inb.frameWidth || '?'}×${inb.frameHeight || '?'}  ${Math.round(inb.framesPerSecond || 0)} fps\n` +
    `${(kbps / 1000).toFixed(1)} Mbps  ${codec ? codec.mimeType.replace('video/', '') : ''}\n` +
    `perdidos: ${inb.packetsLost || 0}  descartados: ${inb.framesDropped || 0}\n` +
    `micrófono: ${aud && aud.audioLevel !== undefined && aud.bytesReceived > 0 ? 'sí, nivel ' + Math.round(Math.sqrt(aud.audioLevel) * 100) + '%' : 'apagado'}` +
    (PLAY_AUDIO ? ' (reproduciendo)' : '');
}, 1000);
