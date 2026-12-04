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
      try {
        $props = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $info = $s.GetPlaybackInfo()
        $timeline = $s.GetTimelineProperties()
      } catch { continue }

      $isCurrent = $false
      if (-not $marked -and [string]$s.SourceAppUserModelId -eq $currentApp) {
        $isCurrent = $true
        $marked = $true
      }
      $status = [string]$info.PlaybackStatus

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
