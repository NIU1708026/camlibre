// Preload del receptor oculto: da a la página viewer.html acceso a la cámara virtual «CamLibre».
// La página está aislada (contextIsolation): solo ve estas cuatro funciones, nunca Node ni la DLL.

const path = require('path');
const { contextBridge } = require('electron');
const { VirtualCamera } = require(path.join(__dirname, '..', 'native', 'vcam.js'));

let cam = null;
const isDim = (n) => Number.isInteger(n) && n > 0 && n <= 7680 && n % 4 === 0;

contextBridge.exposeInMainWorld('camlibre', {
  start(width, height) {
    if (!isDim(width) || !isDim(height)) return false;
    if (cam && cam.width === width && cam.height === height) return true;
    if (cam) cam.close();
    try { cam = new VirtualCamera(width, height, 0); return true; }
    catch (e) { console.error('[CamLibre] Error de cámara: ' + e.message); cam = null; return false; }
  },
  send(bgra) {
    // Solo fotogramas completos del tamaño de la cámara (la DLL lee width*height*4 bytes).
    if (!cam || !(bgra instanceof Uint8Array) || bgra.byteLength < cam.width * cam.height * 4) return;
    cam.send(bgra, cam.width * 4);
  },
  inUse() { return !!cam && cam.inUse; },
  stop() { if (cam) { cam.close(); cam = null; } },
});

window.addEventListener('beforeunload', () => { if (cam) { cam.close(); cam = null; } });
