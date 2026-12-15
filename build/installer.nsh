; Pasos extra del instalador de CamLibre (electron-builder / NSIS).
; El instalador es un programa de 32 bits: para llegar al regsvr32 de 64 bits se usa "Sysnative".

!macro camlibreRegsvr64 ARGS
  ${If} ${FileExists} "$WINDIR\Sysnative\regsvr32.exe"
    ExecWait '"$WINDIR\Sysnative\regsvr32.exe" ${ARGS}'
  ${Else}
    ExecWait '"$WINDIR\System32\regsvr32.exe" ${ARGS}'
  ${EndIf}
!macroend

; Quita las reglas de CamLibre (también la de la 1.0.0 y las que crea el aviso de Windows).
!macro camlibreFirewallDelete
  nsExec::Exec 'netsh advfirewall firewall delete rule name="CamLibre"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall delete rule name="CamLibre - iPhone (TCP 8443)"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall delete rule name="CamLibre - video WebRTC (UDP)"'
  Pop $0
!macroend

!macro customInstall
  DetailPrint "Registrando la cámara virtual CamLibre…"
  !insertmacro camlibreRegsvr64 '/s "$INSTDIR\resources\native\x64\camlibre-cam.dll"'
  ${If} ${FileExists} "$WINDIR\SysWOW64\regsvr32.exe"
    ExecWait '"$WINDIR\SysWOW64\regsvr32.exe" /s "$INSTDIR\resources\native\Win32\camlibre-cam.dll"'
  ${EndIf}

  DetailPrint "Permitiendo que el iPhone se conecte (solo redes privadas)…"
  !insertmacro camlibreFirewallDelete
  ; Página del iPhone y señalización: solo TCP 8443.
  nsExec::Exec 'netsh advfirewall firewall add rule name="CamLibre - iPhone (TCP 8443)" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" protocol=TCP localport=8443 profile=private enable=yes'
  Pop $0
  ; Vídeo y audio WebRTC: UDP en puertos dinámicos, solo para CamLibre.
  nsExec::Exec 'netsh advfirewall firewall add rule name="CamLibre - video WebRTC (UDP)" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" protocol=UDP profile=private enable=yes'
  Pop $0
!macroend

!macro customUnInstall
  DetailPrint "Quitando la cámara virtual CamLibre…"
  !insertmacro camlibreRegsvr64 '/u /s "$INSTDIR\resources\native\x64\camlibre-cam.dll"'
  ${If} ${FileExists} "$WINDIR\SysWOW64\regsvr32.exe"
    ExecWait '"$WINDIR\SysWOW64\regsvr32.exe" /u /s "$INSTDIR\resources\native\Win32\camlibre-cam.dll"'
  ${EndIf}
  !insertmacro camlibreFirewallDelete
!macroend
