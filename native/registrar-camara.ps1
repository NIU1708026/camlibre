# Registra (o quita) la cámara virtual «CamLibre» en Windows, para apps de 64 y 32 bits.
#   powershell -ExecutionPolicy Bypass -File native\registrar-camara.ps1          -> registrar
#   powershell -ExecutionPolicy Bypass -File native\registrar-camara.ps1 -Quitar  -> quitar
# Necesita permisos de administrador (lo pide Windows). El instalador de CamLibre hará esto solo.
# Mientras la cámara esté registrada, no muevas ni borres la carpeta native\bin.

param([switch]$Quitar, [string]$Carpeta = (Join-Path $PSScriptRoot 'bin'))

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
    '-Carpeta', (Format-Win32Arg $Carpeta)
  )
  if ($Quitar) { $argList += '-Quitar' }
  Start-Process -FilePath "$PSHome\powershell.exe" -Verb RunAs -ArgumentList ($argList -join ' ')
  exit
}

$targets = @(
  @{ Dll = Join-Path $Carpeta 'x64\camlibre-cam.dll';   Regsvr = "$env:SystemRoot\System32\regsvr32.exe" },
  @{ Dll = Join-Path $Carpeta 'Win32\camlibre-cam.dll'; Regsvr = "$env:SystemRoot\SysWOW64\regsvr32.exe" }
)
$log = Join-Path $env:TEMP 'camlibre-registro.log'
"$(Get-Date -Format s) Quitar=$Quitar Carpeta=$Carpeta" | Out-File $log -Encoding utf8
$ok = $true
foreach ($t in $targets) {
  if (-not (Test-Path -LiteralPath $t.Dll)) {
    Write-Host "Falta $($t.Dll) (compila con native\build.ps1)" -ForegroundColor Yellow
    "FALTA $($t.Dll)" | Out-File $log -Append -Encoding utf8
    $ok = $false; continue
  }
  $regArgs = @('/s')
  if ($Quitar) { $regArgs += '/u' }
  $regArgs += (Format-Win32Arg $t.Dll)
  $p = Start-Process -FilePath $t.Regsvr -ArgumentList ($regArgs -join ' ') -Wait -PassThru
  "$($t.Regsvr) $($regArgs -join ' ') -> $($p.ExitCode)" | Out-File $log -Append -Encoding utf8
  if ($p.ExitCode -ne 0) { Write-Host "regsvr32 falló ($($p.ExitCode)) con $($t.Dll)" -ForegroundColor Red; $ok = $false }
}
"OK=$ok" | Out-File $log -Append -Encoding utf8

if ($ok) {
  if ($Quitar) { Write-Host 'Cámara «CamLibre» quitada de Windows.' -ForegroundColor Green }
  else { Write-Host 'Cámara «CamLibre» registrada. Reinicia Discord / Teams / Zoom para que la vean.' -ForegroundColor Green }
}
Read-Host 'Pulsa Enter para cerrar'
