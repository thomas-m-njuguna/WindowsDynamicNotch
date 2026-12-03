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

function Invoke-MediaAction([string]$cmd) {
  try {
    $manager = Get-Manager
    $session = $manager.GetCurrentSession()
    if ($null -eq $session) { return '{"playing":false}' }

    if ($cmd -ne 'get') {
      try {
        switch ($cmd) {
          'toggle' { $null = $session.TryTogglePlayPauseAsync() }
          'next'   { $null = $session.TrySkipNextAsync() }
          'prev'   { $null = $session.TrySkipPreviousAsync() }
        }
      } catch { }
    }

    $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    $info = $session.GetPlaybackInfo()
    $timeline = $session.GetTimelineProperties()

    return (@{
      playing  = $true
      app      = $session.SourceAppUserModelId
      title    = $props.Title
      artist   = $props.Artist
      album    = $props.AlbumTitle
      status   = [string]$info.PlaybackStatus
      position = [math]::Round($timeline.Position.TotalSeconds, 1)
      duration = [math]::Round($timeline.EndTime.TotalSeconds, 1)
    } | ConvertTo-Json -Compress)
  } catch {
    $script:manager = $null
    return '{"playing":false}'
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
