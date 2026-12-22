# SPDX-License-Identifier: GPL-3.0-or-later
# Build launcher with csc.exe shipped in .NET Framework 4.x (no Visual Studio needed).
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw 'csc.exe of .NET Framework 4.x not found' }
$out = Join-Path $here 'bin'
New-Item -ItemType Directory -Force $out | Out-Null
& $csc /nologo /codepage:65001 /target:winexe /optimize+ /platform:anycpu "/out:$out\FlowerHoloAI.exe" "/win32icon:$here\assets\app.ico" "/win32manifest:$here\app.manifest" `
  /reference:System.Windows.Forms.dll /reference:System.Drawing.dll "$here\FlowerHoloAI.cs"
if ($LASTEXITCODE -ne 0) { throw "csc failed ($LASTEXITCODE)" }
Write-Host "OK: $out\FlowerHoloAI.exe"
