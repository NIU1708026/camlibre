# CamLibre: pendientes

## Para publicar
- [ ] **Publicar la 1.0.2 en GitHub.** Ya está compilada e instalada en local, en la rama `fix/medir-fps`: calidad Opus completa, +24 dB en modo Natural, filtro de graves y registro de fps y red. Falta unirla a `main` y crear el release.

## Audio
- [ ] **Procesado de voz dentro de CamLibre (1.0.3).** Compresor, ganancia y reducción de ruido suave antes de enviar el sonido a CABLE Output, para que la voz suene igual de bien en Discord, Zoom, OBS, etc. sin configurar nada en cada programa. Referencia: los filtros que ya funcionan en OBS (RNNoise, +14 dB, compresor 3:1 a −18 dB, limitador a −1,5 dB).
- [ ] **«Natural» como modo por defecto**, y explicar en la interfaz que «Voz» (el procesado de iOS) corta por encima de 8 kHz y puede sonar metálico.
- [ ] **Asistente de VB-Cable:** comprobar si está instalado, ayudar a instalarlo y activar los dispositivos virtuales si Windows los deja desactivados.

## Facilidad de uso para otras personas
- [ ] **Ayuda del certificado en el iPhone:** explicar el aviso «Esta conexión no es privada» y comprobar la huella.
- [ ] **Comprobar la red:** mismo Wi‑Fi y red de Windows marcada como «Privada»; avisar si es «Pública».
- [ ] **Firmar el instalador** con un certificado de firma de código, para evitar el aviso de SmartScreen (tiene coste).
- [ ] **Interfaz en inglés**, además de en español.

## Cámara
- [ ] **Cámara Media Foundation** (`MFCreateVirtualCamera`), para que CamLibre aparezca en Configuración → Cámaras y en las apps que solo usan ese tipo de cámara. Empezar con un prototipo.
- [ ] **Formato RGB32/XRGB en el filtro DirectShow**, para que OBS conecte a la primera sin el aviso `ConnectPins 0x80040207`. Ya se probó y funcionaba, pero se deshizo porque no era necesario.

## Conexión por cable USB
- [ ] **Usar el iPhone por cable, sin depender del Wi‑Fi:** menos retraso, sin cortes y el iPhone cargándose a la vez. Hay dos caminos:
  - **Compartir Internet por USB** (punto de acceso personal por cable): Windows ve el iPhone como una red, y la app web actual funcionaría casi sin cambios. Necesita los drivers de Apple (app «Dispositivos Apple» o iTunes) y que la tarifa móvil permita compartir datos. Hay que evitar que el PC use los datos móviles para Internet: dar a esa conexión una métrica de red alta o no ponerle puerta de enlace.
  - **App nativa para iOS por USB** (usbmuxd, como hace Camo): la mejor experiencia, pero requiere una app en el iPhone y una cuenta de desarrollador de Apple.
