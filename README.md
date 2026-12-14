# CamLibre — usa tu iPhone como webcam en Windows, sin límites

CamLibre convierte la cámara (y el micrófono) de tu iPhone en una webcam para Discord, Teams, Zoom, Meet, OBS…
**Hasta 4K y 60 fps, sin marcas de agua, sin suscripciones y sin instalar ninguna app en el iPhone**: funciona
desde Safari.

```
iPhone (Safari) ──red local, WebRTC H.264 + Opus──▶ CamLibre ──▶ OBS (oculto) ──▶ cámara «CamLibre»
                                                                        └────────▶ micrófono «CABLE Output»
```

El vídeo va **directo del iPhone a tu PC por tu red local**: no pasa por internet ni por ningún servidor externo.

## Funciones
- Todas las lentes del iPhone: principal, gran angular 0,5x, teleobjetivo y frontal. Zoom y linterna.
- 720p, 1080p, 1440p o 4K · 24, 30 o 60 fps · bitrate de 4 a 40 Mbps · horizontal o vertical.
- Baja latencia (WebRTC sobre UDP, codificación H.264 por hardware del iPhone).
- Micrófono del iPhone como micrófono del PC (modo *Voz* con reducción de ruido o *Natural*).
- **Control remoto desde el PC**: el panel web permite cambiar todo lo anterior sin tocar el móvil.
- OBS se configura y se arranca solo, oculto en la bandeja, con la cámara virtual encendida.
- Emparejamiento seguro con código secreto (ver [Seguridad](#seguridad)).

## Requisitos
- **Windows 10/11.**
- **[Node.js](https://nodejs.org) 18 o superior.**
- **[OBS Studio](https://obsproject.com) 30 o superior** (aporta la cámara virtual).
- **[VB-Cable](https://vb-audio.com/Cable/)** (gratis), solo si quieres usar el micrófono del iPhone.
- iPhone con iOS 16 o superior (Safari), en la **misma red** que el PC.

## Instalación
1. Descarga este repositorio (*Code → Download ZIP*) y descomprímelo, o `git clone`.
2. Doble clic en **`Iniciar CamLibre.bat`**. La primera vez instala las dependencias (`npm install`).
   - Windows preguntará por el Firewall: permite **Redes privadas** (el iPhone necesita llegar al PC).
3. *(Opcional)* Doble clic en **`Renombrar camara.bat`** para que la cámara aparezca como «CamLibre»
   en lugar de «OBS Virtual Camera» (pide permisos de administrador).

## Uso
1. Abre **`Iniciar CamLibre.bat`**. Se abre el panel `http://127.0.0.1:8080/` con un código QR,
   y OBS arranca oculto en la bandeja del sistema.
2. Escanea el QR con la cámara del iPhone. Se abre Safari.
   - Aviso de «conexión no privada»: el certificado lo genera tu PC. Pulsa *Mostrar detalles → Ver certificado*,
     comprueba que la huella SHA-256 coincide con la del panel y pulsa *visitar este sitio web*. Solo la primera vez.
3. Pulsa **Activar cámara** en el iPhone (Safari exige este toque).
4. En Discord / Teams / Zoom elige la cámara **CamLibre** (o «OBS Virtual Camera» si no la renombraste).

El resto lo puedes ajustar desde el iPhone **o desde el panel del PC** (sección *Cámara del iPhone*):
cámara, resolución, orientación, FPS, bitrate, zoom, micrófono, linterna y apagar la pantalla del iPhone.

Para apagarlo todo: cierra la ventana de CamLibre y sal de OBS desde el icono de la bandeja.

### Micrófono del iPhone
Windows necesita un *cable de audio virtual* para que el sonido aparezca como micrófono.

1. Instala **VB-Cable**: descomprime el ZIP, clic derecho en `VBCABLE_Setup_x64.exe` →
   *Ejecutar como administrador* → *Install Driver*, y reinicia.
2. Comprueba en *Configuración → Sistema → Sonido* que tu salida sigue siendo tus altavoces/auriculares.
3. Abre CamLibre (con OBS cerrado antes). Dirá: *en Discord/Teams elige "CABLE Output"*.
4. En el iPhone o en el panel elige **Micrófono: Voz** (llamadas) o **Natural** (música, sin filtros).
5. En Discord / Teams / Zoom elige el micrófono **CABLE Output (VB-Audio Virtual Cable)**.

Usa auriculares en las llamadas: si el PC suena por altavoces, el iPhone puede captar a los demás y oirán eco.

### Opciones del receptor de OBS
URL `http://127.0.0.1:8080/viewer` con `?mirror=1` (espejo), `?fit=cover` (rellenar sin barras),
`?stats=1` (resolución, fps, bitrate y códec). Teclas **S** y **M** en la vista previa del panel.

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
  vez. El certificado y su clave privada se guardan en `cert/` y **nunca deben compartirse ni subirse a git**
  (ya están en `.gitignore`).
- Úsalo preferiblemente en redes de confianza (casa, oficina). En redes públicas el emparejamiento protege tu
  cámara, pero la red puede ver que hay tráfico entre tus dispositivos.

### Qué cambia en tu PC
- **OBS**: se crean un perfil y una colección de escenas llamados «CamLibre» (se regeneran en cada arranque; no
  los edites). Tus escenas no se tocan. Si abres OBS a mano verás «CamLibre»: cambia a la tuya en el menú.
- **Registro de Windows** (solo con `Renombrar camara.bat`): cambia el nombre de la cámara virtual de OBS.
  `Renombrar camara.bat -Deshacer` lo deja como estaba. Las actualizaciones de OBS lo restauran.
- **Firewall**: regla para que el iPhone llegue al puerto 8443 en redes privadas.

## Solución de problemas
| Problema | Solución |
|---|---|
| El panel se queda en «Conectando…» | Hay una versión anterior abierta: cierra la ventana de CamLibre y vuelve a abrirla. |
| «Este iPhone no está emparejado» | Escanea de nuevo el QR del panel. |
| No se ve nada en Discord/Teams | Comprueba que OBS está en la bandeja y elige la cámara «CamLibre»/«OBS Virtual Camera». Reinicia la app de videollamada. |
| No se oye el micrófono | Abre `mmsys.cpl` → *Reproducción* → *Mostrar dispositivos deshabilitados* → habilita **CABLE Input**. Cierra OBS y vuelve a abrir CamLibre. |
| Va a tirones | Baja el bitrate o pasa a 30 fps; acerca el iPhone al router o usa cable. |
| La cámara se corta | Safari debe quedar en primer plano; activa *No molestar* para que una llamada no la interrumpa. |

## Cómo funciona
- `server.js`: servidor local (Node.js). Sirve las páginas, genera el certificado y el código de emparejamiento,
  y hace de señalización WebRTC entre el iPhone y el PC.
- `public/phone.html`: página del iPhone (captura cámara y micrófono y los envía por WebRTC).
- `public/viewer.html`: receptor que OBS carga como fuente *Navegador*.
- `public/index.html`: panel con el QR, la vista previa y el control remoto.
- `obs.js`: crea el perfil/escena de OBS, detecta VB-Cable y arranca OBS con la cámara virtual.
- `renombrar-camara.ps1`: cambia el nombre de la cámara virtual en el registro.

CamLibre es un proyecto independiente; no está afiliado a Apple, OBS Project, VB-Audio ni a ninguna otra app de webcam.

## Licencia
[MIT](LICENSE).
