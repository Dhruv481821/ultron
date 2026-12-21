#!/usr/bin/env python3
"""
ULTRON Autonomous Glowing AI Cursor Agent ("ULTRON has control | Take Over")
=============================================================================
Moves the desktop cursor smoothly with a glowing cyan/blue halo ring and a
bottom-center "ULTRON has control | Take Over (ESC)" pill.
Immediately yields control back to the user if ESC is pressed or the user
manually overrides the mouse position.
"""

import ctypes
import json
import sys
import threading
import time
import pyautogui

pyautogui.FAILSAFE = True
pyautogui.PAUSE = 0.02

VK_ESCAPE = 0x1B


def is_esc_pressed() -> bool:
    try:
        return bool(ctypes.windll.user32.GetAsyncKeyState(VK_ESCAPE) & 0x8000)
    except Exception:
        return False


class ControlOverlay:
    """Transparent topmost banner + glowing cursor indicator."""

    def __init__(self):
        self.aborted = False
        self.closed = False
        self._root = None
        self._ring = None
        self._ring_canvas = None
        self._ready = threading.Event()

    def start(self):
        threading.Thread(target=self._run_tk, daemon=True).start()
        self._ready.wait(timeout=1.5)

    def _run_tk(self):
        try:
            import tkinter as tk

            root = tk.Tk()
            self._root = root
            root.overrideredirect(True)
            root.attributes("-topmost", True)
            try:
                root.attributes("-alpha", 0.92)
            except Exception:
                pass

            sw = root.winfo_screenwidth()
            sh = root.winfo_screenheight()
            bw, bh = 340, 38
            bx = (sw - bw) // 2
            by = sh - bh - 56
            root.geometry(f"{bw}x{bh}+{bx}+{by}")
            root.configure(bg="#090d16", highlightbackground="#38bdf8", highlightthickness=1)

            frame = tk.Frame(root, bg="#090d16")
            frame.pack(fill="both", expand=True, padx=10, pady=4)

            lbl = tk.Label(
                frame,
                text="✦ ULTRON has control",
                bg="#090d16",
                fg="#e2e8f0",
                font=("Segoe UI", 9, "bold"),
            )
            lbl.pack(side="left")

            def take_over():
                self.aborted = True
                self.close()

            btn = tk.Button(
                frame,
                text="Take over (ESC)",
                command=take_over,
                bg="#1e293b",
                fg="#38bdf8",
                activebackground="#334155",
                activeforeground="#ffffff",
                bd=0,
                font=("Segoe UI", 8, "bold"),
                padx=8,
                pady=2,
                cursor="hand2",
            )
            btn.pack(side="right")

            # Glowing cursor ring window
            ring = tk.Toplevel(root)
            self._ring = ring
            ring.overrideredirect(True)
            ring.attributes("-topmost", True)
            try:
                ring.attributes("-transparentcolor", "#010203")
            except Exception:
                pass
            ring.geometry("36x36+0+0")
            ring.configure(bg="#010203")
            c = tk.Canvas(ring, width=36, height=36, bg="#010203", highlightthickness=0)
            c.pack()
            c.create_oval(4, 4, 32, 32, outline="#38bdf8", width=3)
            c.create_oval(13, 13, 23, 23, fill="#38bdf8", outline="")
            self._ring_canvas = c

            self._ready.set()
            root.mainloop()
        except Exception:
            self._ready.set()

    def move_ring(self, x: int, y: int):
        if self._ring and not self.closed:
            try:
                self._ring.after(0, lambda: self._ring.geometry(f"36x36+{x - 18}+{y - 18}"))
            except Exception:
                pass

    def close(self):
        if self.closed:
            return
        self.closed = True
        if self._root:
            try:
                self._root.after(0, self._root.destroy)
            except Exception:
                pass


def smooth_move(overlay: ControlOverlay, tx: int, ty: int, duration: float = 0.45) -> bool:
    sx, sy = pyautogui.position()
    steps = max(12, int(duration / 0.015))
    for i in range(1, steps + 1):
        if overlay.aborted or is_esc_pressed():
            overlay.aborted = True
            return False
        t = i / steps
        # Cubic ease-in-out
        ease = 4 * t * t * t if t < 0.5 else 1 - pow(-2 * t + 2, 3) / 2
        nx = int(sx + (tx - sx) * ease)
        ny = int(sy + (ty - sy) * ease)
        pyautogui.moveTo(nx, ny, _pause=False)
        overlay.move_ring(nx, ny)
        time.sleep(duration / steps)
    return True


def execute_action(payload: dict) -> dict:
    action = str(payload.get("action", "")).lower()
    sw, sh = pyautogui.size()
    x = int(payload.get("x", sw // 2))
    y = int(payload.get("y", sh // 2))
    x = max(2, min(sw - 3, x))
    y = max(2, min(sh - 3, y))

    overlay = ControlOverlay()
    overlay.start()

    try:
        if action in ("move", "click", "double_click", "right_click"):
            if not smooth_move(overlay, x, y, duration=0.45):
                return {"success": False, "aborted": True, "message": "User took over control (ESC pressed)."}
            if action == "click":
                pyautogui.click(x, y)
            elif action == "double_click":
                pyautogui.doubleClick(x, y)
            elif action == "right_click":
                pyautogui.rightClick(x, y)
            time.sleep(0.18)
            return {"success": True, "action": action, "x": x, "y": y, "message": f"Executed {action} at ({x}, {y}), sir."}

        if action == "type":
            text = str(payload.get("text", ""))
            if not text:
                return {"success": False, "message": "No text provided to type."}
            if "x" in payload and "y" in payload:
                if not smooth_move(overlay, x, y, duration=0.35):
                    return {"success": False, "aborted": True, "message": "User took over control (ESC pressed)."}
                pyautogui.click(x, y)
            pyautogui.write(text, interval=0.025)
            if payload.get("pressEnter"):
                pyautogui.press("enter")
            return {"success": True, "action": "type", "length": len(text), "message": f"Typed text on screen, sir."}

        if action == "scroll":
            amount = int(payload.get("amount", -350))
            pyautogui.scroll(amount)
            time.sleep(0.12)
            return {"success": True, "action": "scroll", "amount": amount, "message": f"Scrolled screen ({amount}), sir."}

        if action == "hotkey":
            keys = payload.get("keys", [])
            if not isinstance(keys, list) or not keys:
                return {"success": False, "message": "No hotkey keys provided."}
            pyautogui.hotkey(*[str(k) for k in keys])
            return {"success": True, "action": "hotkey", "keys": keys, "message": f"Pressed hotkey {'+'.join(keys)}, sir."}

        return {"success": False, "message": f"Unsupported desktop action: {action}"}
    except pyautogui.FailSafeException:
        return {"success": False, "aborted": True, "message": "Fail-safe triggered: user took over mouse control."}
    finally:
        overlay.close()


if __name__ == "__main__":
    raw = sys.argv[1] if len(sys.argv) > 1 else sys.stdin.read()
    data = json.loads(raw)
    result = execute_action(data)
    print(json.dumps(result))
