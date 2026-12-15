// Puente entre Node/Electron y la cámara virtual de CamLibre (native/bin/<arch>/camlibre-cam.dll).
// La DLL debe estar registrada en Windows (regsvr32) para que las apps vean la cámara «CamLibre»;
// este módulo solo la usa para ENVIAR fotogramas.

const path = require('path');
const fs = require('fs');
const koffi = require('koffi');

const ARCH = process.arch === 'ia32' ? 'Win32' : 'x64';

function dllPath() {
  const candidates = [
    process.env.CAMLIBRE_CAM_DLL,
    // Dentro de la app instalada (Electron empaquetado)
    process.resourcesPath && path.join(process.resourcesPath, 'native', ARCH, 'camlibre-cam.dll'),
    path.join(__dirname, 'bin', ARCH, 'camlibre-cam.dll'),
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error('No encuentro camlibre-cam.dll. Compílala con native\\build.ps1');
  return found;
}

let lib = null;
function load() {
  if (lib) return lib;
  const l = koffi.load(dllPath());
  lib = {
    create: l.func('void *scCreateCamera(int width, int height, float framerate)'),
    destroy: l.func('void scDeleteCamera(void *camera)'),
    sendBGRA: l.func('void scSendFrameBGRA(void *camera, const void *bgra, int width, int height, int stride)'),
    isConnected: l.func('bool scIsConnected(void *camera)'),
  };
  return lib;
}

class VirtualCamera {
  // framerate 0 = cada fotograma se entrega al instante (lo adecuado para vídeo en directo)
  constructor(width, height, framerate = 0) {
    if (!Number.isInteger(width) || !Number.isInteger(height) ||
        width < 4 || width > 16384 || height < 4 || height > 16384) {
      throw new RangeError('Dimensiones de cámara fuera de rango (4..16384)');
    }
    if (width % 4 || height % 4) throw new Error('El ancho y el alto deben ser múltiplos de 4');
    if (typeof framerate !== 'number' || !Number.isFinite(framerate) || framerate < 0) {
      throw new RangeError('La tasa de fotogramas debe ser un número finito >= 0');
    }
    this.width = width;
    this.height = height;
    this.handle = load().create(width, height, framerate);
    if (!this.handle) throw new Error('No se pudo crear la cámara (¿ya hay otro CamLibre enviando imagen?)');
  }
  // `bgra`: Buffer/Uint8Array con la imagen BGRA o BGRX de arriba abajo.
  send(bgra, stride = 0) {
    if (!this.handle) return;
    if (!bgra || !ArrayBuffer.isView(bgra) || Object.prototype.toString.call(bgra) === '[object DataView]') {
      throw new TypeError('El fotograma debe ser un Buffer o TypedArray válido');
    }
    if (stride === undefined || stride === null) stride = 0;
    if (!Number.isInteger(stride) || stride < 0) {
      throw new RangeError('El stride debe ser un entero >= 0');
    }
    const minStride = this.width * 4;
    const effectiveStride = stride === 0 ? minStride : stride;
    if (effectiveStride < minStride || effectiveStride > 16384 * 8) {
      throw new RangeError(`Stride inválido (${effectiveStride}) para un ancho de ${this.width} px`);
    }
    const requiredBytes = effectiveStride * this.height;
    if (bgra.byteLength < requiredBytes) {
      throw new RangeError(`Buffer demasiado pequeño (${bgra.byteLength} bytes < ${requiredBytes} requeridos)`);
    }
    load().sendBGRA(this.handle, bgra, this.width, this.height, effectiveStride);
  }
  get inUse() {
    return !!this.handle && load().isConnected(this.handle);
  }
  close() {
    if (this.handle) { load().destroy(this.handle); this.handle = null; }
  }
}

module.exports = { VirtualCamera, dllPath };
