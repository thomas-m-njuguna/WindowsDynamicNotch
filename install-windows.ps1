$ErrorActionPreference = 'Stop'

if (-not $IsWindows -and $env:OS -ne 'Windows_NT') {
  throw 'This installer script is for Windows.'
}

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this install script from an elevated PowerShell window (Run as administrator).'
}

$repoRoot = (Resolve-Path $PSScriptRoot).Path
$electronDist = (Resolve-Path (Join-Path $repoRoot 'node_modules/electron/dist')).Path
$installRoot = Join-Path $env:ProgramFiles 'NotchPixel'
$resources = Join-Path $installRoot 'resources'
$appRoot = Join-Path $resources 'app'
$appModules = Join-Path $appRoot 'node_modules'

if (Test-Path -LiteralPath $installRoot) {
  $expectedEntries = @(
    'locales', 'resources', 'NotchPixel.exe', 'electron.exe', 'electron_wer.dll', 'ffmpeg.dll',
    'chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll', 'debug.log',
    'dxcompiler.dll', 'icudtl.dat', 'LICENSE', 'LICENSES.chromium.html', 'resources.pak',
    'snapshot_blob.bin', 'v8_context_snapshot.bin', 'version', 'vk_swiftshader_icd.json',
    'vk_swiftshader.dll', 'vulkan-1.dll'
  )
  $existingEntries = @(Get-ChildItem -LiteralPath $installRoot -Force)
  $unexpected = @($existingEntries | Where-Object { $_.Name -notin $expectedEntries })
  if ($unexpected.Count) {
    throw "The install folder contains unexpected files; move them before reinstalling: $($unexpected.Name -join ', ')"
  }
  Remove-Item -LiteralPath $installRoot -Recurse -Force
}

New-Item -ItemType Directory -Path $installRoot -Force | Out-Null

# Reuse Electron's large binaries and locale files as NTFS hard links. The
# installer and runtime are on C:, so this avoids a second 350+ MB copy.
$sourceRoot = [IO.Path]::GetPathRoot($electronDist)
$targetRoot = [IO.Path]::GetPathRoot($installRoot)
if ($sourceRoot -ne $targetRoot) {
  throw 'The Electron runtime and install folder must be on the same drive to use space-saving hard links.'
}
foreach ($sourceFile in Get-ChildItem -LiteralPath $electronDist -File -Recurse) {
  $relative = $sourceFile.FullName.Substring($electronDist.Length).TrimStart('\')
  $destination = Join-Path $installRoot $relative
  New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
  New-Item -ItemType HardLink -Path $destination -Target $sourceFile.FullName | Out-Null
}

$electronExe = Join-Path $installRoot 'electron.exe'
$notchExe = Join-Path $installRoot 'NotchPixel.exe'
if (Test-Path -LiteralPath $electronExe) {
  Move-Item -LiteralPath $electronExe -Destination $notchExe -Force
}

New-Item -ItemType Directory -Path $appRoot -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $repoRoot 'src') -Destination $appRoot -Recurse -Force
Copy-Item -LiteralPath (Join-Path $repoRoot 'assets') -Destination $appRoot -Recurse -Force
Copy-Item -LiteralPath (Join-Path $repoRoot 'package.json') -Destination $appRoot -Force
New-Item -ItemType Directory -Path $appModules -Force | Out-Null

$modulePrefix = (Join-Path $repoRoot 'node_modules').TrimEnd('\') + '\'
$productionModules = & npm.cmd ls --omit=dev --all --parseable 2>$null
foreach ($source in $productionModules) {
  $source = [string]$source
  if (-not $source.StartsWith($modulePrefix, [StringComparison]::OrdinalIgnoreCase)) { continue }
  if (-not (Test-Path -LiteralPath $source)) { continue }
  $relative = $source.Substring($modulePrefix.Length)
  $destination = Join-Path $appModules $relative
  $parent = Split-Path -Parent $destination
  New-Item -ItemType Directory -Path $parent -Force | Out-Null
  Copy-Item -LiteralPath $source -Destination $destination -Recurse -Force
}

if (-not (Test-Path -LiteralPath $notchExe)) {
  throw "Electron executable was not found at $notchExe"
}

$shell = New-Object -ComObject WScript.Shell
$links = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'NotchPixel.lnk'),
  (Join-Path $env:APPDATA 'Microsoft/Windows/Start Menu/Programs/NotchPixel.lnk')
)
foreach ($linkPath in $links) {
  New-Item -ItemType Directory -Path (Split-Path -Parent $linkPath) -Force | Out-Null
  $shortcut = $shell.CreateShortcut($linkPath)
  $shortcut.TargetPath = $notchExe
  $shortcut.WorkingDirectory = $installRoot
  $shortcut.IconLocation = "$notchExe,0"
  $shortcut.Description = 'Open NotchPixel'
  $shortcut.Save()
}

Write-Output "Installed NotchPixel to $installRoot"
Write-Output 'Created desktop and Start menu shortcuts.'
