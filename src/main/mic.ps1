param([ValidateSet('get','toggle','mute','unmute')][string]$Action = 'get')

$ErrorActionPreference = 'Stop'

if (-not ('NotchAudio.Mic' -as [type])) {
Add-Type -Language CSharp -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

namespace NotchAudio {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  public class MMDeviceEnumeratorComObject { }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDeviceEnumerator {
    int NotImpl_EnumAudioEndpoints();
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDevice {
    int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
  }

  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr notify);
    int UnregisterControlChangeNotify(IntPtr notify);
    int GetChannelCount(out int count);
    int SetMasterVolumeLevel(float level, Guid ctx);
    int SetMasterVolumeLevelScalar(float level, Guid ctx);
    int GetMasterVolumeLevel(out float level);
    int GetMasterVolumeLevelScalar(out float level);
    int SetChannelVolumeLevel(uint channel, float level, Guid ctx);
    int SetChannelVolumeLevelScalar(uint channel, float level, Guid ctx);
    int GetChannelVolumeLevel(uint channel, out float level);
    int GetChannelVolumeLevelScalar(uint channel, out float level);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid ctx);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }

  public static class Mic {
    private static IAudioEndpointVolume Endpoint() {
      var enumerator = (IMMDeviceEnumerator)(object)new MMDeviceEnumeratorComObject();
      IMMDevice device;
      enumerator.GetDefaultAudioEndpoint(1, 0, out device);
      Guid iid = typeof(IAudioEndpointVolume).GUID;
      object iface;
      device.Activate(ref iid, 23, IntPtr.Zero, out iface);
      return (IAudioEndpointVolume)iface;
    }

    public static bool GetMute() {
      bool muted;
      Endpoint().GetMute(out muted);
      return muted;
    }

    public static bool SetMuted(bool mute) {
      Endpoint().SetMute(mute, Guid.Empty);
      return mute;
    }

    public static bool Toggle() {
      var endpoint = Endpoint();
      bool muted;
      endpoint.GetMute(out muted);
      endpoint.SetMute(!muted, Guid.Empty);
      return !muted;
    }
  }
}
"@
}

try {
  $muted = switch ($Action) {
    'mute'   { [NotchAudio.Mic]::SetMuted($true) }
    'unmute' { [NotchAudio.Mic]::SetMuted($false) }
    'toggle' { [NotchAudio.Mic]::Toggle() }
    default  { [NotchAudio.Mic]::GetMute() }
  }
  @{ muted = [bool]$muted } | ConvertTo-Json -Compress
} catch {
  @{ muted = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
  exit 1
}
