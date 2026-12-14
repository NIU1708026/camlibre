// Preload del receptor oculto: da a la página viewer.html acceso a la cámara virtual «CamLibre».
// Se ejecuta en el mismo "mundo" que la página (contextIsolation: false), así los fotogramas
// pasan a la DLL sin copias intermedias.

const path = require('path');
const { VirtualCamera } = require(path.join(__dirname, '..', 'native', 'vcam.js'));

let cam = null;

window.camlibre = {
  start(width, height) {
    if (cam && cam.width === width && cam.height === height) return true;
    if (cam) cam.close();
    try { cam = new VirtualCamera(width, height, 0); return true; }
    catch (e) { console.error('[CamLibre] Error de cámara: ' + e.message); cam = null; return false; }
  },
  send(bgra, stride) { if (cam) cam.send(bgra, stride || 0); },
  inUse() { return !!cam && cam.inUse; },
  stop() { if (cam) { cam.close(); cam = null; } },
};

window.addEventListener('beforeunload', () => window.camlibre.stop());
