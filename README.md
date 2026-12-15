# CamLibre — usa tu iPhone como webcam en Windows, sin límites

CamLibre convierte la cámara (y el micrófono) de tu iPhone en una webcam para Discord, Teams, Zoom, Meet, OBS…
**Hasta 4K y 60 fps, sin marcas de agua, sin suscripciones y sin instalar ninguna app en el iPhone**: funciona
desde Safari. **Un solo instalador**: no necesita Node.js ni OBS.

```
iPhone (Safari) ──red local, WebRTC H.264 + Opus──▶ app CamLibre (bandeja) ──▶ cámara virtual «CamLibre»
                                                                          └──▶ micrófono «CABLE Output» (VB-Cable)
```

El vídeo va **directo del iPhone a tu PC por tu red local**: no pasa por internet ni por ningún servidor externo.

## Funciones
- **Cámara virtual propia «CamLibre»**, visible en cualquier app de Windows (64 y 32 bits), sin OBS.
- Todas las lentes del iPhone: principal, gran angular 0,5x, teleobjetivo y frontal. Zoom y linterna.
- 720p, 1080p, 1440p o 4K · 24, 30 o 60 fps · bitrate de 4 a 40 Mbps · horizontal o vertical.
  La cámara virtual entrega siempre 1080p (el vídeo se adapta sin deformarse y respeta el giro del iPhone).
- Baja latencia (WebRTC sobre UDP, codificación H.264 por hardware del iPhone, sin búferes extra).
- Micrófono del iPhone como micrófono del PC (modo *Voz* con reducción de ruido o *Natural*).
- **Control remoto desde el PC**: el panel permite cambiar todo lo anterior sin tocar el móvil.
- App de bandeja con opción **Iniciar con Windows**.
- Emparejamiento seguro con código secreto (ver [Seguridad](#seguridad)).

## Requisitos
- **Windows 10/11** de 64 bits.
- iPhone con iOS 16 o superior (Safari), en la **misma red** que el PC.
- **[VB-Cable](https://vb-audio.com/Cable/)** (gratis), solo si quieres usar el micrófono del iPhone.

## Instalación
1. Descarga **`CamLibre-Setup-x.y.z.exe`** desde [Releases](../../releases) y ábrelo.
   - El instalador no está firmado: si Windows muestra «Windows protegió su PC», pulsa
     *Más información → Ejecutar de todas formas*.
   - Pide permisos de administrador para registrar la cámara virtual y abrir el firewall.
2. Al terminar se abre CamLibre (icono verde en la bandeja del sistema) con el panel y el código QR.

Para desinstalar: *Configuración → Aplicaciones → CamLibre → Desinstalar* (quita también la cámara y la regla
del firewall).

### Desde el código (desarrolladores)
Requiere [Node.js](https://nodejs.org) 18+ y Visual Studio 2022 con *Desarrollo para el escritorio con C++*.
```
npm install
npm run build:camara        # compila la cámara virtual (native/bin/…)
native\registrar-camara.ps1 # la registra en Windows (pide administrador)
npm start                   # abre la app (Electron)
npm run instalador          # genera dist/CamLibre-Setup-x.y.z.exe
```

## Uso
1. Abre **CamLibre** (menú Inicio o escritorio). Se abre el panel con un código QR.
2. Escanea el QR con la cámara del iPhone. Se abre Safari.
   - Aviso de «conexión no privada»: el certificado lo genera tu PC. Pulsa *Mostrar detalles → Ver certificado*,
     comprueba que la huella SHA-256 coincide con la del panel y pulsa *visitar este sitio web*. Solo la primera vez.
3. Pulsa **Activar cámara** en el iPhone (Safari exige este toque).
4. En Discord / Teams / Zoom elige la cámara **CamLibre**. Si la app ya estaba abierta, reiníciala para que
   vea la cámara nueva.

El resto lo puedes ajustar desde el iPhone **o desde el panel del PC** (sección *Cámara del iPhone*):
cámara, resolución, orientación, FPS, bitrate, zoom, micrófono, linterna y apagar la pantalla del iPhone.

Cerrar la ventana del panel deja CamLibre en la bandeja; para salir del todo: clic derecho en el icono → *Salir*.

### Micrófono del iPhone
Windows necesita un *cable de audio virtual* para que el sonido aparezca como micrófono.

1. Instala **VB-Cable**: descomprime el ZIP, clic derecho en `VBCABLE_Setup_x64.exe` →
   *Ejecutar como administrador* → *Install Driver*, y reinicia.
2. Comprueba en *Configuración → Sistema → Sonido* que tu salida sigue siendo tus altavoces/auriculares.
3. En el iPhone o en el panel elige **Micrófono: Voz** (llamadas) o **Natural** (música, sin filtros).
4. En Discord / Teams / Zoom elige el micrófono **CABLE Output (VB-Audio Virtual Cable)**.

Usa auriculares en las llamadas: si el PC suena por altavoces, el iPhone puede captar a los demás y oirán eco.

## Conexión por cable (menos latencia)
- **Adaptador Ethernet** (no necesita SIM): USB‑C a Ethernet (iPhone 15 o posterior), o en Lightning el
  *Adaptador de Lightning a USB 3 para cámaras* + adaptador USB a Ethernet. Conecta el cable al router.
- **USB + Compartir Internet** (iPhone con SIM): conecta el iPhone por USB, activa *Compartir Internet* y
  el panel mostrará la red «172.20.10.x (USB · cable)». Necesita los drivers de Apple (app *Dispositivos Apple* o iTunes).
- Sin cable: Wi‑Fi de 5 GHz con el iPhone cerca del router y el PC conectado por cable al router.

## Seguridad
- **Emparejamiento con código secreto.** El QR incluye un código aleatorio de 128 bits que se genera en tu PC.
  Sin él nadie de tu red puede emitir ni sustituir tu imagen. El código no se muestra en la barra de Safari y
  se guarda en el iPhone. **No compartas el QR.** Puedes invalidarlo con *Generar código nuevo* en el panel
  (o `node server.js --nuevo-codigo`).
- **Solo tu PC puede ver la cámara.** El panel, el receptor de OBS y el control remoto escuchan únicamente en
  `127.0.0.1`. Desde la red solo es accesible la página del iPhone.
- **Protección frente a webs maliciosas.** Se comprueban las cabeceras `Host` y `Origin`, así que una página web
  abierta en tu navegador no puede conectarse a CamLibre (ni mediante *DNS rebinding*).
- **Certificado autofirmado.** Safari no lo reconoce porque lo genera tu PC; compara la huella SHA-256 la primera
  vez. El certificado y su clave privada se guardan en `%APPDATA%\CamLibre\datos` (o en `cert/` si lo ejecutas desde el código) y **nunca deben compartirse ni subirse a git**
  (ya están en `.gitignore`).
- Úsalo preferiblemente en redes de confianza (casa, oficina). En redes públicas el emparejamiento protege tu
  cámara, pero la red puede ver que hay tráfico entre tus dispositivos.

### Qué cambia en tu PC
- **Cámara virtual**: el instalador registra `camlibre-cam.dll` (filtro DirectShow) en 64 y 32 bits.
- **Firewall**: regla «CamLibre» para que el iPhone llegue a la app en redes privadas. Si tu red está marcada
  como *Pública*, Windows te preguntará al abrir CamLibre; o márcala como *Privada* en *Configuración → Red e Internet*.
- **Datos**: certificado, código de emparejamiento y registro (`camlibre.log`) en `%APPDATA%\CamLibre`.

## Solución de problemas
| Problema | Solución |
|---|---|
| Discord/Teams no muestra la cámara «CamLibre» | Cierra la app de videollamada del todo (también desde la bandeja) y ábrela de nuevo. |
| La cámara se ve en negro o con «Esperando al iPhone…» | Abre el panel: el iPhone debe salir *en directo*. Si no, vuelve a escanear el QR. |
| El panel se queda en «Conectando…» | Hay otro CamLibre abierto (por ejemplo, la versión antigua con OBS): ciérralo y abre de nuevo. |
| «Este iPhone no está emparejado» | Escanea de nuevo el QR del panel. |
| No se oye el micrófono | Abre `mmsys.cpl` → *Reproducción* → *Mostrar dispositivos deshabilitados* → habilita **CABLE Input**, y reinicia CamLibre. |
| El iPhone no conecta | Comprueba que PC e iPhone están en la misma red y que el firewall permite CamLibre. |
| Va a tirones | Baja el bitrate o pasa a 30 fps; acerca el iPhone al router o usa cable. |
| La cámara se corta | Safari debe quedar en primer plano; activa *No molestar* para que una llamada no la interrumpa. |

Si algo falla, el registro `%APPDATA%\CamLibre\camlibre.log` indica qué ha pasado.

## Cómo funciona
- `app/main.js`: app Electron con icono en la bandeja. Arranca el servidor y un receptor oculto.
- `server.js`: servidor local. Sirve las páginas, genera el certificado y el código de emparejamiento,
  y hace de señalización WebRTC entre el iPhone y el PC.
- `public/phone.html`: página del iPhone (captura cámara y micrófono y los envía por WebRTC).
- `public/viewer.html`: receptor. En la app lee cada fotograma (`MediaStreamTrackProcessor`), lo pasa a la
  cámara virtual y envía el audio a VB-Cable.
- `public/index.html`: panel con el QR, la vista previa y el control remoto.
- `native/softcam/`: cámara virtual DirectShow, basada en [softcam](https://github.com/tshino/softcam) (MIT).
  `native/vcam.js` la usa desde JavaScript con [koffi](https://koffi.dev).
- `build/`: icono y pasos extra del instalador (registro de la cámara y firewall).

### Modo anterior con OBS
`Iniciar CamLibre.bat` (con `obs.js`) sigue disponible: usa OBS Studio como cámara virtual y necesita Node.js
y OBS instalados. No uses los dos modos a la vez.

CamLibre es un proyecto independiente; no está afiliado a Apple, OBS Project, VB-Audio ni a ninguna otra app de webcam.

## Licencia
[MIT](LICENSE). La cámara virtual incluye código de [softcam](https://github.com/tshino/softcam) (MIT, ver
`native/softcam/LICENSE`).
