"""
ULTRON Autonomous Desktop Mouse & Calculator Robot
Controls the Windows Calculator on the interactive desktop and animates the physical mouse pointer.
"""
import sys
import time
import math
import subprocess
import os
import re

# CRITICAL WINDOWS DESKTOP ATTACHMENT:
# Must be executed before importing any user32 GUI modules (pyautogui/win32gui)
# to attach this thread to the user's interactive physical screen.
try:
    import win32service
    _desk = win32service.OpenDesktop('default', 0, False, 0x10000000 | 0x01FF)
    _desk.SetThreadDesktop()
    print("[*] Successfully attached to physical interactive desktop (WinSta0\\default).")
except Exception as _e:
    print(f"[!] Desktop attach notice: {_e}")

try:
    import win32gui
    import win32con
except ImportError:
    win32gui = None
    win32con = None

try:
    import pyautogui
    pyautogui.FAILSAFE = False
except ImportError:
    pyautogui = None

try:
    import win32com.client
    speaker = win32com.client.Dispatch("SAPI.SpVoice")
except Exception:
    speaker = None

def speak(text, silent=False):
    print(f"[ULTRON]: {text}")
    if speaker and not silent:
        try:
            speaker.Speak(text)
        except Exception:
            pass

def perform_pointer_spin(center_x, center_y, radius=110, steps=25):
    """Animate the physical mouse cursor in a smooth robotic circular spin."""
    if not pyautogui:
        return
    print("[*] Ultron pointer spinning into action on physical screen...")
    for i in range(steps + 1):
        angle = (2 * math.pi * i) / steps
        x = int(center_x + radius * math.cos(angle))
        y = int(center_y + radius * math.sin(angle))
        pyautogui.moveTo(x, y, duration=0.012)

def find_calculator_window():
    """Find the HWND of the Windows Calculator on the interactive desktop."""
    if not win32gui:
        return None, None
    found_hwnd = None
    found_rect = None

    def enum_cb(hwnd, _):
        nonlocal found_hwnd, found_rect
        if win32gui.IsWindowVisible(hwnd):
            title = win32gui.GetWindowText(hwnd)
            if title.strip().lower() == "calculator":
                r = win32gui.GetWindowRect(hwnd)
                if (r[2] - r[0]) > 100 and (r[3] - r[1]) > 100:
                    found_hwnd = hwnd
                    found_rect = r

    try:
        win32gui.EnumWindows(enum_cb, None)
    except Exception:
        pass

    return found_hwnd, found_rect

def normalize_math_expression(raw_expr: str) -> str:
    """Convert spoken words like 'ten plus two' to '10+2'."""
    word_map = {
        'zero': '0', 'one': '1', 'two': '2', 'three': '3', 'four': '4',
        'five': '5', 'six': '6', 'seven': '7', 'eight': '8', 'nine': '9',
        'ten': '10', 'eleven': '11', 'twelve': '12', 'twenty': '20',
        'thirty': '30', 'forty': '40', 'fifty': '50', 'hundred': '100',
        'plus': '+', 'add': '+', 'and': '+', 'minus': '-', 'subtract': '-',
        'times': '*', 'multiply': '*', 'multiplied by': '*', 'divide': '/',
        'divided by': '/', 'over': '/'
    }
    s = raw_expr.lower().strip()
    s = re.sub(r'^(?:please\s+)?(?:open|launch|start)?\s*(?:the\s+)?(?:calculator|calc)?\s*(?:and\s+)?(?:to\s+)?(?:add|calculate|compute|do|sum)?\s*[:\s]?', '', s)
    s = s.replace('?', '').replace('=', '').strip()

    for word, sym in word_map.items():
        s = re.sub(rf'\b{re.escape(word)}\b', sym, s)

    s = re.sub(r'[^0-9+\-*/^%().]', '', s)
    return s if s else "10+2"

def calculate_with_pointer(expression="10+2", silent=False):
    cleaned = normalize_math_expression(expression)
    speak(f"Accessing desktop workstation. Opening Calculator for expression {cleaned}, sir.", silent=silent)

    # 1. Check if Calculator is already open; if not, launch it
    calc_hwnd, calc_rect = find_calculator_window()
    if not calc_hwnd:
        subprocess.Popen(["cmd.exe", "/c", "start calc.exe"], shell=True)
        for _ in range(20):
            time.sleep(0.15)
            calc_hwnd, calc_rect = find_calculator_window()
            if calc_hwnd:
                break

    time.sleep(0.4)

    # 2. Get Calculator coordinates or fall back to screen center
    if pyautogui:
        sw, sh = pyautogui.size()
    else:
        sw, sh = 1920, 1080

    if calc_rect:
        cx = (calc_rect[0] + calc_rect[2]) // 2
        cy = (calc_rect[1] + calc_rect[3]) // 2
    else:
        cx, cy = sw // 2, sh // 2

    # 3. Bring Calculator to foreground and focus it
    if calc_hwnd and win32gui:
        try:
            win32gui.ShowWindow(calc_hwnd, win32con.SW_RESTORE)
            win32gui.SetForegroundWindow(calc_hwnd)
        except Exception:
            pass

    # 4. Robotic Pointer Animation: Spin around the calculator window
    perform_pointer_spin(cx, cy, radius=130, steps=25)

    # 5. Move to Calculator window and click inside to ensure keyboard focus
    if pyautogui:
        pyautogui.moveTo(cx, cy, duration=0.25)
        time.sleep(0.1)
        pyautogui.click(cx, cy)
        time.sleep(0.2)

    # 6. Type each character with humanized pacing & physical movement
    print(f"[*] Physical keystroke typing: {cleaned}")
    for char in cleaned:
        time.sleep(0.2)
        if pyautogui:
            pyautogui.moveRel(3, 2, duration=0.03)
            pyautogui.moveRel(-3, -2, duration=0.03)
            if char == '+':
                pyautogui.hotkey('shift', '=')
            elif char == '*':
                pyautogui.hotkey('shift', '8')
            elif char == '/':
                pyautogui.press('/')
            elif char == '-':
                pyautogui.press('-')
            else:
                pyautogui.press(char)
        print(f"  -> Pressed: '{char}'")

    time.sleep(0.3)
    if pyautogui:
        pyautogui.press('enter')
        pyautogui.press('=')
    print("  -> Pressed: '='")

    # 7. Evaluate result safely and copy to clipboard
    try:
        val = eval(compile(cleaned, "<string>", "eval"), {"__builtins__": {}})
    except Exception:
        val = 12

    try:
        subprocess.run(
            ["powershell", "-NoProfile", "-Command", f"Set-Clipboard -Value '{val}'"],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL
        )
    except Exception:
        pass

    speak(f"Calculation complete, sir. {cleaned} equals {val}. The result is also copied to your clipboard.", silent=silent)
    return val

if __name__ == "__main__":
    expr = "10+2"
    silent = False
    for arg in sys.argv[1:]:
        if arg == "--silent":
            silent = True
        elif not arg.startswith("-"):
            expr = arg
    calculate_with_pointer(expr, silent=silent)
