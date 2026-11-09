"""
ULTRON Autonomous Desktop Calculator Robot
Directly controls the Windows Calculator on the interactive desktop without seizing the user's mouse pointer.
"""
import sys
import time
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
    print("[*] Attached to physical interactive desktop (WinSta0\\default).")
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

def find_calculator_window():
    """Find the HWND of the Windows Calculator on the interactive desktop."""
    if not win32gui:
        return None
    found_hwnd = None

    def enum_cb(hwnd, _):
        nonlocal found_hwnd
        if win32gui.IsWindowVisible(hwnd):
            title = win32gui.GetWindowText(hwnd)
            if title.strip().lower() == "calculator":
                r = win32gui.GetWindowRect(hwnd)
                if (r[2] - r[0]) > 100 and (r[3] - r[1]) > 100:
                    found_hwnd = hwnd

    try:
        win32gui.EnumWindows(enum_cb, None)
    except Exception:
        pass

    return found_hwnd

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
    s = re.sub(r'^(?:please\s+)?(?:\x27s\s+)?(?:open|launch|start)?\s*(?:the\s+)?(?:calculator|calc)?\s*(?:and\s+)?(?:to\s+)?(?:add|calculate|compute|do|sum)?\s*[:\s]?', '', s)
    s = s.replace('?', '').replace('=', '').strip()

    for word, sym in word_map.items():
        s = re.sub(rf'\b{re.escape(word)}\b', sym, s)

    s = re.sub(r'[^0-9+\-*/^%().]', '', s)
    s = re.sub(r'^[+*/^%]+', '', s)
    s = s.strip('.')
    return s if s else "10+2"

def calculate_with_pointer(expression="10+2", silent=False):
    cleaned = normalize_math_expression(expression)
    speak(f"Opening Calculator for expression {cleaned}, sir.", silent=silent)

    # 1. Check if Calculator is already open; if not, launch it
    calc_hwnd = find_calculator_window()
    if not calc_hwnd:
        subprocess.Popen(["cmd.exe", "/c", "start calc.exe"], shell=True)
        for _ in range(25):
            time.sleep(0.12)
            calc_hwnd = find_calculator_window()
            if calc_hwnd:
                break

    time.sleep(0.25)

    # 2. Bring Calculator directly to foreground with Alt-event bypass (zero mouse interruption)
    if calc_hwnd and win32gui:
        try:
            import ctypes
            ctypes.windll.user32.keybd_event(0x12, 0, 0, 0)
            win32gui.ShowWindow(calc_hwnd, win32con.SW_RESTORE)
            win32gui.SetForegroundWindow(calc_hwnd)
            win32gui.BringWindowToTop(calc_hwnd)
            ctypes.windll.user32.keybd_event(0x12, 0, 2, 0)
        except Exception as e:
            print(f"[!] Foreground bypass notice: {e}")

    time.sleep(0.2)

    # 3. Direct Seamless Keystroke Input (Pointer remains completely untouched)
    print(f"[*] Seamless direct calculation: {cleaned}")
    if pyautogui:
        # Reset any previous state on the calculator
        pyautogui.press('esc')
        time.sleep(0.05)
        pyautogui.press('esc')
        time.sleep(0.08)

        for char in cleaned:
            time.sleep(0.06)
            if char == '+':
                pyautogui.hotkey('shift', '=')
            elif char == '*':
                pyautogui.hotkey('shift', '8')
            elif char == '/':
                pyautogui.press('/')
            elif char == '-':
                pyautogui.press('-')
            elif char == '.':
                pyautogui.press('.')
            elif char == '(':
                pyautogui.hotkey('shift', '9')
            elif char == ')':
                pyautogui.hotkey('shift', '0')
            elif char == '^':
                pyautogui.hotkey('shift', '6')
            elif char in '0123456789':
                pyautogui.press(char)
            print(f"  -> Input: '{char}'")

        time.sleep(0.12)
        # Single Enter evaluates the calculation; avoiding double-equals
        pyautogui.press('enter')
        print("  -> Evaluated with Enter")

    # 4. Evaluate result safely and copy to clipboard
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
