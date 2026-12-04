$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path $PSScriptRoot).Path
$electronExe = Join-Path $repoRoot 'node_modules/electron/dist/electron.exe'
if (-not (Test-Path -LiteralPath $electronExe)) {
  throw "Electron is missing. Restore project dependencies in $repoRoot first."
}

$shell = New-Object -ComObject WScript.Shell
$links = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'NotchPixel.lnk'),
  (Join-Path $env:APPDATA 'Microsoft/Windows/Start Menu/Programs/NotchPixel.lnk')
)
foreach ($linkPath in $links) {
  New-Item -ItemType Directory -Path (Split-Path -Parent $linkPath) -Force | Out-Null
  $shortcut = $shell.CreateShortcut($linkPath)
  $shortcut.TargetPath = $electronExe
  $shortcut.Arguments = "`"$repoRoot`""
  $shortcut.WorkingDirectory = $repoRoot
  $shortcut.Description = 'Open NotchPixel'
  $shortcut.Save()
}

Write-Output 'Created NotchPixel shortcuts on the desktop and Start menu.'
