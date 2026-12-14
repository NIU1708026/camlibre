// Prueba de la cámara virtual: envía una imagen animada a la cámara «CamLibre» durante N segundos.
// Uso: node native/test-pattern.js [segundos]
const { VirtualCamera } = require('./vcam');

const W = 1280, H = 720, FPS = 30;
const seconds = Number(process.argv[2] || 120);
const cam = new VirtualCamera(W, H, FPS);
const frame = Buffer.alloc(W * H * 4);
let t = 0;

console.log(`Enviando imagen de prueba a la cámara «CamLibre» durante ${seconds} s… (Ctrl+C para parar)`);
const timer = setInterval(() => {
  t++;
  // Degradado que se desplaza + una barra blanca que recorre la imagen
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      frame[i] = (x + t * 4) & 255;        // B
      frame[i + 1] = (y + t * 2) & 255;    // G
      frame[i + 2] = 160;                  // R
      frame[i + 3] = 255;
    }
  }
  const bx = (t * 12) % (W - 60);
  for (let y = H / 3; y < (2 * H) / 3; y++) frame.fill(255, (y * W + bx) * 4, (y * W + bx + 60) * 4);
  cam.send(frame);
  if (t % FPS === 0) process.stdout.write(`\r${t / FPS} s · ${cam.inUse ? 'una app está usando la cámara' : 'ninguna app la está usando'}   `);
  if (t >= seconds * FPS) { clearInterval(timer); cam.close(); console.log('\nFin.'); }
}, 1000 / FPS);
process.on('SIGINT', () => { cam.close(); process.exit(0); });
