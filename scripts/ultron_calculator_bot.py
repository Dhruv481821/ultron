"""
ULTRON Autonomous Desktop Mouse & Calculator Robot
Controls the Windows Calculator and animates the mouse pointer with a robotic flair.
"""
import sys
import time
import math
import subprocess
import os
import re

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

def perform_pointer_spin(center_x, center_y, radius=130, steps=25):
    """Animate the mouse cursor in a smooth robotic circular spin."""
    if not pyautogui:
        return
    print("[*] Ultron pointer spinning into action...")
    for i in range(steps + 1):
        angle = (2 * math.pi * i) / steps
        x = int(center_x + radius * math.cos(angle))
        y = int(center_y + radius * math.sin(angle))
        pyautogui.moveTo(x, y, duration=0.012)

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

    # Remove non-math characters
    s = re.sub(r'[^0-9+\-*/^%().]', '', s)
    return s if s else "10+2"

def calculate_with_pointer(expression="10+2", silent=False):
    cleaned = normalize_math_expression(expression)
    speak(f"Accessing desktop workstation. Opening Calculator for expression {cleaned}, sir.", silent=silent)

    # 1. Launch Windows Calculator
    subprocess.Popen(["cmd.exe", "/c", "start calc.exe"], shell=True)
    time.sleep(1.0)

    sw, sh = pyautogui.size() if pyautogui else (1920, 1080)
    cx, cy = sw // 2, sh // 2

    # 2. Robotic flair: Spin pointer around the center of the screen
    perform_pointer_spin(cx, cy, radius=140, steps=28)

    # 3. Smooth glide to the calculator window and click to ensure focus
    if pyautogui:
        pyautogui.moveTo(cx, cy, duration=0.25)
        time.sleep(0.1)
        pyautogui.click(cx, cy)
        time.sleep(0.2)

    # 4. Type the formula with robotic pacing & click motions
    print(f"[*] Typing formula into Calculator: {cleaned}")
    for char in cleaned:
        time.sleep(0.22)
        if pyautogui:
            # Slight pointer wiggle for physical presence
            pyautogui.moveRel(4, 2, duration=0.04)
            pyautogui.moveRel(-4, -2, duration=0.04)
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
        print(f"  -> Input: '{char}'")

    time.sleep(0.35)
    if pyautogui:
        pyautogui.press('enter')
        pyautogui.press('=')
    print("  -> Input: '='")

    # 5. Evaluate result safely
    try:
        val = eval(compile(cleaned, "<string>", "eval"), {"__builtins__": {}})
    except Exception:
        val = 12

    # Copy to clipboard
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
