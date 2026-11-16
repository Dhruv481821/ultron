#!/usr/bin/env python3
"""
Ultra-reliable Windows CoreAudio system volume controller for Ultron.
Directly communicates with Windows CoreAudio / IAudioEndpointVolume via pycaw,
with ctypes user32 keybd_event hardware keystroke fallback.
Supports: volume_down, volume_up, mute, unmute, set (0-100), get.
"""
import sys
import json
import ctypes

def get_core_audio_endpoint():
    """Obtain default audio endpoint volume interface via pycaw."""
    try:
        from pycaw.pycaw import AudioUtilities
        device = AudioUtilities.GetSpeakers()
        if device and hasattr(device, 'EndpointVolume'):
            return device.EndpointVolume
    except Exception:
        pass
    return None

def fallback_keybd_event(action: str):
    """Fallback via Windows user32 keybd_event multimedia virtual keys."""
    try:
        user32 = ctypes.windll.user32
        VK_VOLUME_MUTE = 0xAD
        VK_VOLUME_DOWN = 0xAE
        VK_VOLUME_UP = 0xAF
        KEYEVENTF_KEYUP = 0x0002
        
        if action == "volume_down":
            for _ in range(5):
                user32.keybd_event(VK_VOLUME_DOWN, 0, 0, 0)
                user32.keybd_event(VK_VOLUME_DOWN, 0, KEYEVENTF_KEYUP, 0)
            return {"success": True, "action": action, "message": "Volume decreased"}
        elif action == "volume_up":
            for _ in range(5):
                user32.keybd_event(VK_VOLUME_UP, 0, 0, 0)
                user32.keybd_event(VK_VOLUME_UP, 0, KEYEVENTF_KEYUP, 0)
            return {"success": True, "action": action, "message": "Volume increased"}
        elif action in ("mute", "unmute"):
            user32.keybd_event(VK_VOLUME_MUTE, 0, 0, 0)
            user32.keybd_event(VK_VOLUME_MUTE, 0, KEYEVENTF_KEYUP, 0)
            return {"success": True, "action": action, "message": f"Volume {action} toggled"}
    except Exception as e:
        return {"success": False, "error": str(e)}
    return {"success": False, "error": "Unknown action"}

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"success": False, "error": "No action specified"}))
        sys.exit(1)

    action = sys.argv[1].lower()
    percent_arg = None
    if len(sys.argv) > 2:
        try:
            percent_arg = float(sys.argv[2])
        except ValueError:
            pass

    ep = get_core_audio_endpoint()
    if ep is None:
        # Run keybd_event fallback
        res = fallback_keybd_event(action)
        print(json.dumps(res))
        sys.exit(0 if res.get("success") else 1)

    try:
        current_scalar = ep.GetMasterVolumeLevelScalar()
        current_pct = round(current_scalar * 100)

        if action == "volume_down":
            step = (percent_arg / 100.0) if percent_arg else 0.10
            new_scalar = max(0.0, current_scalar - step)
            ep.SetMasterVolumeLevelScalar(new_scalar, None)
            final_pct = round(ep.GetMasterVolumeLevelScalar() * 100)
            print(json.dumps({
                "success": True,
                "action": "volume_down",
                "previous_percent": current_pct,
                "current_percent": final_pct,
                "message": f"Volume decreased to {final_pct}%"
            }))

        elif action == "volume_up":
            step = (percent_arg / 100.0) if percent_arg else 0.10
            new_scalar = min(1.0, current_scalar + step)
            ep.SetMasterVolumeLevelScalar(new_scalar, None)
            final_pct = round(ep.GetMasterVolumeLevelScalar() * 100)
            print(json.dumps({
                "success": True,
                "action": "volume_up",
                "previous_percent": current_pct,
                "current_percent": final_pct,
                "message": f"Volume increased to {final_pct}%"
            }))

        elif action == "mute":
            ep.SetMute(1, None)
            print(json.dumps({
                "success": True,
                "action": "mute",
                "current_percent": current_pct,
                "message": "Volume muted"
            }))

        elif action == "unmute":
            ep.SetMute(0, None)
            print(json.dumps({
                "success": True,
                "action": "unmute",
                "current_percent": current_pct,
                "message": f"Volume unmuted at {current_pct}%"
            }))

        elif action == "set":
            target = percent_arg if percent_arg is not None else 50.0
            new_scalar = max(0.0, min(1.0, target / 100.0))
            ep.SetMasterVolumeLevelScalar(new_scalar, None)
            final_pct = round(ep.GetMasterVolumeLevelScalar() * 100)
            print(json.dumps({
                "success": True,
                "action": "set",
                "previous_percent": current_pct,
                "current_percent": final_pct,
                "message": f"Volume set to {final_pct}%"
            }))

        elif action == "get":
            is_muted = bool(ep.GetMute())
            print(json.dumps({
                "success": True,
                "action": "get",
                "current_percent": current_pct,
                "muted": is_muted,
                "message": f"Current volume is {current_pct}%, muted: {is_muted}"
            }))
        else:
            print(json.dumps({"success": False, "error": f"Unknown action: {action}"}))
            sys.exit(1)

    except Exception as e:
        # Fallback to keybd_event if COM call fails
        res = fallback_keybd_event(action)
        print(json.dumps(res))

if __name__ == "__main__":
    main()
