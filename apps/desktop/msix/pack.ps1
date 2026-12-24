<#
  Lays the built desktop app out as an MSIX package for the Microsoft Store
  (ADR-0030). Runs on a GitHub Windows machine after `tauri build`, from
  .github/workflows/desktop.yml; the Windows SDK there has makeappx.

  The package is not signed: the Store signs what it publishes. Windows will
  not install it as it is, so it is tried through the Store, with a private
  audience, not by double-clicking it.
#>
param(
  # Four parts, the first not 0 and the last 0: the Store keeps the last for
  # itself, and each submission must be higher than the one before.
  [Parameter(Mandatory)] [string] $Version
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ($Version -notmatch '^[1-9]\d{0,4}\.\d{1,5}\.\d{1,5}\.0$') {
  throw "The Store takes a version like 1.0.12.0 (first part not 0, last part 0), not '$Version'"
}

$tauri = (Resolve-Path (Join-Path $PSScriptRoot '..\src-tauri')).Path
$release = Join-Path $tauri 'target\release'
$out = Join-Path $release 'bundle\msix'
$layout = Join-Path $out 'layout'

$exe = @('Mapora.exe', 'mapora-desktop.exe') |
  ForEach-Object { Join-Path $release $_ } |
  Where-Object { Test-Path $_ } |
  Select-Object -First 1
if (-not $exe) { throw "No built app in $release - run tauri build first" }

# The package holds the app and nothing else, so the app must not need the
# Visual C++ runtime installed beside it. Tauri links it in; this checks.
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$dumpbin = & $vswhere -latest -products * -find 'VC\Tools\MSVC\**\bin\Hostx64\x64\dumpbin.exe' |
  Select-Object -First 1
if (-not $dumpbin) { throw 'dumpbin not found: Visual Studio is missing its C++ tools' }
$needs = & $dumpbin /nologo /dependents $exe
if ($LASTEXITCODE -ne 0) { throw "dumpbin could not read $exe" }
$needs | Write-Host
if ($needs -match '^\s*(vcruntime|msvcp)\d+') {
  throw 'The app needs the Visual C++ runtime, which the package does not carry'
}

if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Force (Join-Path $layout 'Assets') | Out-Null
Copy-Item $exe (Join-Path $layout 'Mapora.exe')
foreach ($logo in 'StoreLogo', 'Square44x44Logo', 'Square71x71Logo', 'Square150x150Logo') {
  Copy-Item (Join-Path $tauri "icons\$logo.png") (Join-Path $layout 'Assets')
}
$manifest = (Get-Content -Raw -Encoding utf8 (Join-Path $PSScriptRoot 'AppxManifest.xml')).Replace('{version}', $Version)
[IO.File]::WriteAllText((Join-Path $layout 'AppxManifest.xml'), $manifest, [Text.UTF8Encoding]::new($false))

$makeappx = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*\x64\makeappx.exe" |
  Sort-Object { [version]$_.Directory.Parent.Name } -Descending |
  Select-Object -First 1
if (-not $makeappx) { throw 'makeappx not found: the Windows SDK is missing' }

$msix = Join-Path $out "Mapora_${Version}_x64.msix"
& $makeappx.FullName pack /d $layout /p $msix /o
if ($LASTEXITCODE -ne 0) { throw 'makeappx refused the package' }

Write-Host ("Made {0} ({1:N1} MiB)" -f $msix, ((Get-Item $msix).Length / 1MB))
if ($manifest -match 'Unreserved') {
  Write-Host '::warning::The package identity is still the placeholder. Paste the values from Partner Center into apps/desktop/msix/AppxManifest.xml before submitting.'
}
