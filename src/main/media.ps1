param([string]$Action = 'get')

$ErrorActionPreference = 'Continue'

Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($op, $type) {
  $task = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $task.Wait(4000)) { throw 'timeout' }
  $task.Result
}

$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]

# A click on a player in the island should raise that player's own window.
# WinRT only gives us an AppUserModelId, so the window is found through the
# process that owns it and activated with the usual foreground fix-ups.
Add-Type -Namespace NotchPixel -Name Win32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
[DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
[DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
'@

$script:focusPids = @()

# Steam/Brave/Edge report a friendly AUMID, packaged apps report a package
# family name; both reduce to the process that owns the window.
function Get-PlayerProcessNames([string]$aumid) {
  $names = New-Object System.Collections.ArrayList
  $head = ($aumid -split '!')[0]
  $head = $head -replace '\.exe$', ''
  $head = ($head -split '_')[0]
  $last = ($head -split '\.')[-1]
  if ($last) { [void]$names.Add($last) }

  $alias = @{
    'zunemusic'          = @('Microsoft.Media.Player', 'Music.UI', 'wmplayer')
    'zunevideo'          = @('Video.UI', 'Microsoft.Media.Player')
    'windowsmediaplayer' = @('Microsoft.Media.Player', 'wmplayer')
    'msedge'             = @('msedge')
    'edge'               = @('msedge')
    'brave'              = @('brave')
    'chrome'             = @('chrome')
    'firefox'            = @('firefox')
    'spotify'            = @('Spotify')
    'vlc'                = @('vlc')
  }
  $key = ($last -replace '[^a-z0-9]', '').ToLower()
  if ($alias.ContainsKey($key)) { foreach ($n in $alias[$key]) { [void]$names.Add($n) } }

  return @($names | Where-Object { $_ } | Select-Object -Unique)
}

function Get-PlayerWindows {
  $found = New-Object System.Collections.ArrayList
  $callback = [NotchPixel.Win32+EnumProc]{
    param([IntPtr]$hWnd, [IntPtr]$lParam)
    try {
      if (-not [NotchPixel.Win32]::IsWindowVisible($hWnd)) { return $true }
      if ([NotchPixel.Win32]::GetWindowTextLength($hWnd) -le 0) { return $true }
      $procId = 0
      [void][NotchPixel.Win32]::GetWindowThreadProcessId($hWnd, [ref]$procId)
      if ($script:focusPids -contains [int]$procId) { [void]$found.Add($hWnd) }
    } catch { }
    return $true
  }
  [void][NotchPixel.Win32]::EnumWindows($callback, [IntPtr]::Zero)
  return @($found)
}

function Set-FrontWindow([IntPtr]$hWnd) {
  if ($hWnd -eq [IntPtr]::Zero) { return $false }
  $fg = [NotchPixel.Win32]::GetForegroundWindow()
  $fgPid = 0
  $fgThread = [NotchPixel.Win32]::GetWindowThreadProcessId($fg, [ref]$fgPid)
  $me = [NotchPixel.Win32]::GetCurrentThreadId()
  $attached = $false
  $ok = $false
  try {
    if ($fgThread -ne 0 -and $fgThread -ne $me) {
      $attached = [NotchPixel.Win32]::AttachThreadInput($me, $fgThread, $true)
    }
    [void][NotchPixel.Win32]::ShowWindow($hWnd, 9)
    $ok = [NotchPixel.Win32]::SetForegroundWindow($hWnd)
  } catch {
    $ok = $false
  } finally {
    if ($attached) { [void][NotchPixel.Win32]::AttachThreadInput($me, $fgThread, $false) }
  }
  return $ok
}

function Focus-Player([string]$aumid) {
  if (-not $aumid) { return $false }
  $procs = @()
  foreach ($name in (Get-PlayerProcessNames $aumid)) {
    $procs += @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like "*$name*" })
  }
  $procs = @($procs | Sort-Object Id -Unique)
  if (-not $procs.Count) { return $false }

  foreach ($p in $procs) {
    if ($p.MainWindowHandle -ne 0 -and (Set-FrontWindow $p.MainWindowHandle)) { return $true }
  }

  # packaged apps (Media Player, Groove) keep their window behind a CoreWindow
  $script:focusPids = @($procs | ForEach-Object { [int]$_.Id })
  foreach ($hWnd in (Get-PlayerWindows)) {
    if (Set-FrontWindow $hWnd) { return $true }
  }
  # last resort: WScript's AppActivate by process id
  try {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($p in $procs) { if ($shell.AppActivate($p.Id)) { return $true } }
  } catch { }
  return $false
}

$script:manager = $null

function Get-Manager {
  if ($null -eq $script:manager) {
    $script:manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  }
  return $script:manager
}

# Several players can be open at once (a video in a browser, a song in Spotify,
# a second browser tab). Windows exposes all of them as sessions, so return the
# whole list with an index, and send that index back when a button is pressed.
function Invoke-MediaAction([string]$raw) {
  $parts = $raw.Split(':', 3)
  $cmd = $parts[0].Trim().ToLower()
  $index = 0
  if ($parts.Length -gt 1) { [void][int]::TryParse($parts[1], [ref]$index) }
  $seekPosition = 0.0
  if ($cmd -eq 'seek' -and $parts.Length -gt 2) { [void][double]::TryParse($parts[2], [ref]$seekPosition) }

  try {
    $manager = Get-Manager
    # GetSessions() is a WinRT COM object with no .Count of its own, so PowerShell
    # member-enumerates it and hands back one count per element ("1 1" with two
    # players). [math]::Min() then throws and the whole listing came back empty.
    $sessionList = @($manager.GetSessions())
    if ($sessionList.Count -eq 0) { return '{"playing":false,"sessions":[]}' }
    if ($index -lt 0 -or $index -ge $sessionList.Count) { $index = 0 }

    if ($cmd -eq 'focus') {
      $aumid = [string]$sessionList[$index].SourceAppUserModelId
      $ok = Focus-Player $aumid
      return (@{ focus = $ok; app = $aumid } | ConvertTo-Json -Compress)
    }

    if ($cmd -ne 'get') {
      $target = $sessionList[$index]
      try {
        switch ($cmd) {
          'toggle' { $null = $target.TryTogglePlayPauseAsync() }
          'next'   { $null = $target.TrySkipNextAsync() }
          'prev'   { $null = $target.TrySkipPreviousAsync() }
          'seek'   { $null = $target.TryChangePlaybackPositionAsync([long]([math]::Max(0, $seekPosition) * 10000000)) }
        }
      } catch { }
    }

    $current = $manager.GetCurrentSession()
    $currentApp = ''
    if ($null -ne $current) { $currentApp = [string]$current.SourceAppUserModelId }

    $listed = @()
    $marked = $false
    $limit = [math]::Min($sessionList.Count, 8)
    for ($i = 0; $i -lt $limit; $i++) {
      $s = $sessionList[$i]
      # read the cheap, synchronous status first: a closed session must never be
      # awaited, or it stalls the whole poll and the island falls behind
      try {
        $info = $s.GetPlaybackInfo()
      } catch { continue }
      $status = [string]$info.PlaybackStatus
      # Windows keeps a session around after its player quits; a closed session
      # would otherwise stay pinned in the island as a player that never moves.
      if ($status -eq 'Closed') { continue }

      try {
        $props = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $timeline = $s.GetTimelineProperties()
      } catch { continue }

      $isCurrent = $false
      if (-not $marked -and [string]$s.SourceAppUserModelId -eq $currentApp) {
        $isCurrent = $true
        $marked = $true
      }
      $listed += @{
        i        = $i
        app      = [string]$s.SourceAppUserModelId
        title    = [string]$props.Title
        artist   = [string]$props.Artist
        album    = [string]$props.AlbumTitle
        status   = $status
        playing  = ($status -eq 'Playing')
        position = [math]::Round($timeline.Position.TotalSeconds, 1)
        duration = [math]::Round($timeline.EndTime.TotalSeconds, 1)
        current  = $isCurrent
      }
    }

    if ($listed.Count -eq 0) { return '{"playing":false,"sessions":[]}' }

    $pick = $listed | Where-Object { $_.i -eq $index } | Select-Object -First 1
    if ($null -eq $pick) { $pick = $listed[0] }

    return (@{
      playing  = $true
      app      = $pick.app
      title    = $pick.title
      artist   = $pick.artist
      album    = $pick.album
      status   = $pick.status
      position = $pick.position
      duration = $pick.duration
      sessions = @($listed)
    } | ConvertTo-Json -Compress -Depth 5)
  } catch {
    $script:manager = $null
    return '{"playing":false,"sessions":[]}'
  }
}

# worker mode: one command per line in, one JSON line out. Keeps WinRT warmed up
# so play/pause lands immediately instead of paying a process start each time.
if ($Action -eq 'serve') {
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $cmd = $line.Trim()
    if (-not $cmd) { continue }
    [Console]::Out.WriteLine((Invoke-MediaAction $cmd))
    [Console]::Out.Flush()
  }
  exit 0
}

[Console]::Out.WriteLine((Invoke-MediaAction $Action))
