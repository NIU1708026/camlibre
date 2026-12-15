// Genera build/icon.png (256×256) con el mismo dibujo que el icono de la bandeja:
// una cámara blanca sobre un cuadrado verde redondeado. Sin dependencias.
// Uso: node build/make-icon.js

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 256;
const SS = 4; // supermuestreo para bordes suaves
const GREEN = [0x2b, 0xb6, 0x73];

// Devuelve el color [r,g,b,a] en la coordenada (u,v) del lienzo de 16×16 unidades.
function shade(u, v) {
  const dx = Math.max(0, Math.abs(u - 8) - 6), dy = Math.max(0, Math.abs(v - 8) - 6);
  if (dx * dx + dy * dy > 4) return [0, 0, 0, 0];
  if ((u - 6.75) ** 2 + (v - 8) ** 2 <= 2.2) return [...GREEN, 255]; // objetivo
  if (u >= 3 && u <= 10.5 && v >= 5 && v <= 11) return [255, 255, 255, 255]; // cuerpo
  if (u > 10.5 && u <= 13.5 && Math.abs(v - 8) <= (u - 10.5) * 0.9 + 0.6) return [255, 255, 255, 255]; // visor
  return [...GREEN, 255];
}

const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0; // filtro PNG: ninguno
  for (let x = 0; x < SIZE; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const u = ((x + (sx + 0.5) / SS) / SIZE) * 16, v = ((y + (sy + 0.5) / SS) / SIZE) * 16;
        const c = shade(u, v);
        r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
      }
    }
    const o = y * (SIZE * 4 + 1) + 1 + x * 4;
    raw[o] = a ? Math.round(r / a) : 0;
    raw[o + 1] = a ? Math.round(g / a) : 0;
    raw[o + 2] = a ? Math.round(b / a) : 0;
    raw[o + 3] = Math.round(a / (SS * SS));
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => { let c = 0xffffffff; for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0); ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8 bits, RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
const out = path.join(__dirname, 'icon.png');
fs.writeFileSync(out, png);
console.log('Icono creado:', out);
