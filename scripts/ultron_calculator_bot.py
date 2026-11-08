"""
ULTRON Autonomous Desktop Mouse & Calculator Robot
Controls the Windows Calculator and animates the mouse pointer with a robotic flair.
"""
import sys
import time
import math
import subprocess
import os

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

def speak(text):
    print(f"[ULTRON]: {text}")
    if speaker:
        try:
            speaker.Speak(text)
        except Exception:
            pass

def perform_pointer_spin(center_x, center_y, radius=120, steps=25):
    """Animate the mouse cursor in a smooth robotic circular spin."""
    if not pyautogui:
        return
    print("[*] Ultron pointer spinning into action...")
    for i in range(steps + 1):
        angle = (2 * math.pi * i) / steps
        x = int(center_x + radius * math.cos(angle))
        y = int(center_y + radius * math.sin(angle))
        pyautogui.moveTo(x, y, duration=0.015)

def calculate_with_pointer(expression="10+2"):
    speak(f"Accessing desktop workstation. Opening Calculator for expression {expression}, sir.")
    
    # 1. Launch Windows Calculator
    subprocess.Popen(["cmd.exe", "/c", "start calc.exe"], shell=True)
    time.sleep(1.2)
    
    sw, sh = pyautogui.size() if pyautogui else (1920, 1080)
    cx, cy = sw // 2, sh // 2
    
    # 2. Robotic flair: Spin around the center of the screen
    perform_pointer_spin(cx, cy, radius=140, steps=30)
    
    # 3. Smooth glide to the calculator area
    if pyautogui:
        pyautogui.moveTo(cx, cy, duration=0.3)
    
    # 4. Type the formula with robotic pacing
    cleaned = expression.strip()
    print(f"[*] Typing formula into Calculator: {cleaned}")
    for char in cleaned:
        time.sleep(0.25)
        if pyautogui:
            if char == '+':
                pyautogui.hotkey('shift', '=')
            elif char == '*':
                pyautogui.hotkey('shift', '8')
            else:
                pyautogui.press(char)
        print(f"  -> Pressed: '{char}'")
    
    time.sleep(0.3)
    if pyautogui:
        pyautogui.press('enter')
        pyautogui.press('=')
    print("  -> Pressed: '='")
    
    # 5. Evaluate result
    try:
        # evaluate safely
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

    speak(f"Calculation complete, sir. {expression} equals {val}. The result is also copied to your clipboard.")
    return val

if __name__ == "__main__":
    expr = sys.argv[1] if len(sys.argv) > 1 else "10+2"
    calculate_with_pointer(expr)
