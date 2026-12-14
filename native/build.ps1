# Compila la cámara virtual de CamLibre (DirectShow, basada en softcam) para 64 y 32 bits.
# Resultado: native\bin\x64\camlibre-cam.dll y native\bin\Win32\camlibre-cam.dll
# Requiere Visual Studio 2022 con "Desarrollo para el escritorio con C++".

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$msbuild = & $vswhere -latest -requires Microsoft.Component.MSBuild -find 'MSBuild\**\Bin\MSBuild.exe' | Select-Object -First 1
if (-not $msbuild) { throw 'No encuentro MSBuild. Instala Visual Studio 2022 con C++.' }

foreach ($platform in 'x64', 'Win32') {
  & $msbuild "$root\softcam\src\softcam\softcam.vcxproj" /p:Configuration=Release /p:Platform=$platform /m /nologo /v:minimal
  if ($LASTEXITCODE -ne 0) { throw "Falló la compilación ($platform)" }
  $out = Join-Path $root "bin\$platform"
  New-Item -ItemType Directory -Force $out | Out-Null
  Copy-Item "$root\softcam\src\softcam\$platform\Release\softcam.dll" "$out\camlibre-cam.dll" -Force
}
Write-Host 'Listo: native\bin\x64\camlibre-cam.dll y native\bin\Win32\camlibre-cam.dll' -ForegroundColor Green
