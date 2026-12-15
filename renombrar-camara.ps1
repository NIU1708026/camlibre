# Cambia el nombre con el que aparece la cámara virtual de OBS en Discord, Teams, Zoom...
#   powershell -ExecutionPolicy Bypass -File .\renombrar-camara.ps1            -> "CamLibre"
#   powershell -ExecutionPolicy Bypass -File .\renombrar-camara.ps1 -Deshacer  -> "OBS Virtual Camera"
# Necesita permisos de administrador (pide confirmación de Windows).
# Una actualización o reinstalación de OBS vuelve a poner el nombre original: basta con ejecutarlo otra vez.

param(
  [switch]$Deshacer,
  [string]$Nombre = 'CamLibre'
)

function Format-Win32Arg([string]$Value) {
  if ([string]::IsNullOrEmpty($Value)) { return '""' }
  $escaped = [regex]::Replace($Value, '(\\*)"', '$1$1\"')
  $escaped = [regex]::Replace($escaped, '(\\+)$', '$1$1')
  return '"' + $escaped + '"'
}

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $argList = @(
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-File', (Format-Win32Arg $PSCommandPath),
    '-Nombre', (Format-Win32Arg $Nombre)
  )
  if ($Deshacer) { $argList += '-Deshacer' }
  Start-Process -FilePath "$PSHome\powershell.exe" -Verb RunAs -ArgumentList ($argList -join ' ')
  exit
}

if ($Deshacer) { $Nombre = 'OBS Virtual Camera' }

$cam = '{A3FCE0F5-3493-419F-958A-ABA1250EC20B}'
$cat = '{860BB310-5D01-11d0-BD3B-00A0C911CE86}' # categoría "Video Capture Sources" de DirectShow
$keys = @(
  @{ Path = "HKLM:\SOFTWARE\Classes\CLSID\$cam";                          Value = '(default)' },
  @{ Path = "HKLM:\SOFTWARE\WOW6432Node\Classes\CLSID\$cam";              Value = '(default)' },
  @{ Path = "HKLM:\SOFTWARE\Classes\CLSID\$cat\Instance\$cam";             Value = 'FriendlyName' },
  @{ Path = "HKLM:\SOFTWARE\WOW6432Node\Classes\CLSID\$cat\Instance\$cam"; Value = 'FriendlyName' }
)

$ok = 0
foreach ($k in $keys) {
  if (Test-Path -LiteralPath $k.Path) {
    Set-ItemProperty -LiteralPath $k.Path -Name $k.Value -Value $Nombre
    $ok++
  }
}

if ($ok -eq 0) {
  Write-Host 'No encuentro la cámara virtual de OBS. Abre OBS una vez y pulsa "Iniciar cámara virtual", luego repite.' -ForegroundColor Yellow
} else {
  Write-Host "Listo: la cámara ahora se llama `"$Nombre`" ($ok entradas actualizadas)." -ForegroundColor Green
  Write-Host 'Cierra y vuelve a abrir Discord / Teams / Zoom para que vean el nuevo nombre.'
}
Read-Host 'Pulsa Enter para cerrar'
