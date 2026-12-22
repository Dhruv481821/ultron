#!/usr/bin/env python3
"""
ULTRON Floating JARVIS HUD Overlay & System Tray Controller.
Displays real-time state (STANDBY / LISTENING / THINKING / SPEAKING / MUTED)
and provides 1-click Mute, Stop, and Web Console access.
"""

import threading
import webbrowser
import logging

logger = logging.getLogger("UltronHUD")

STATE_STYLES = {
    "standby": ("#06b6d4", "STANDBY • Say 'Ultron'"),
    "listening": ("#38bdf8", "LISTENING..."),
    "thinking": ("#f59e0b", "THINKING..."),
    "speaking": ("#10b981", "SPEAKING"),
    "muted": ("#ef4444", "MIC MUTED"),
    "offline": ("#64748b", "OFFLINE"),
}


class UltronHUD:
    def __init__(self, on_toggle_mute=None, on_stop_speech=None, web_url="http://localhost:5173"):
        self.on_toggle_mute = on_toggle_mute
        self.on_stop_speech = on_stop_speech
        self.web_url = web_url
        self.state = "standby"
        self.detail = ""
        self.visible = True
        self._root = None
        self._dot = None
        self._canvas = None
        self._label = None
        self._sub_label = None
        self._mute_btn = None
        self._tray = None
        self._started = False

    def start(self):
        if self._started:
            return
        self._started = True
        # Only run the unobtrusive Windows System Tray icon (no floating window covering the screen)
        threading.Thread(target=self._run_tray, name="UltronHUD-Tray", daemon=True).start()

    def set_state(self, state: str, detail: str = ""):
        self.state = state if state in STATE_STYLES else "standby"
        self.detail = detail
        if self._root is not None:
            try:
                self._root.after(0, self._refresh_ui)
            except Exception:
                pass

    def _refresh_ui(self):
        if not self._root or not self._label:
            return
        color, default_text = STATE_STYLES.get(self.state, STATE_STYLES["standby"])
        text = self.detail if self.detail else default_text
        try:
            self._canvas.itemconfig(self._dot, fill=color, outline=color)
            self._label.config(text=f"ULTRON  {text[:28]}", fg="#e2e8f0")
            if self._mute_btn:
                self._mute_btn.config(
                    text="UNMUTE" if self.state == "muted" else "MUTE",
                    fg="#ef4444" if self.state == "muted" else "#94a3b8",
                )
        except Exception:
            pass

    def _toggle_visibility(self):
        if not self._root:
            return
        self.visible = not self.visible
        try:
            if self.visible:
                self._root.after(0, self._root.deiconify)
            else:
                self._root.after(0, self._root.withdraw)
        except Exception:
            pass

    def _run_tk(self):
        try:
            import tkinter as tk

            root = tk.Tk()
            self._root = root
            root.title("ULTRON HUD")
            root.overrideredirect(True)
            root.attributes("-topmost", True)
            try:
                root.attributes("-alpha", 0.90)
            except Exception:
                pass

            w, h = 276, 40
            sw = root.winfo_screenwidth()
            x = max(12, sw - w - 18)
            y = 14
            root.geometry(f"{w}x{h}+{x}+{y}")
            root.configure(bg="#090d16", highlightbackground="#1e293b", highlightthickness=1)

            # Draggable HUD
            drag = {"x": 0, "y": 0}

            def start_drag(event):
                drag["x"] = event.x
                drag["y"] = event.y

            def on_drag(event):
                nx = root.winfo_x() + (event.x - drag["x"])
                ny = root.winfo_y() + (event.y - drag["y"])
                root.geometry(f"+{nx}+{ny}")

            frame = tk.Frame(root, bg="#090d16")
            frame.pack(fill="both", expand=True, padx=8, pady=4)
            frame.bind("<Button-1>", start_drag)
            frame.bind("<B1-Motion>", on_drag)

            canvas = tk.Canvas(frame, width=14, height=14, bg="#090d16", highlightthickness=0)
            canvas.pack(side="left", padx=(2, 6))
            self._canvas = canvas
            self._dot = canvas.create_oval(2, 2, 12, 12, fill="#06b6d4", outline="#06b6d4")

            lbl = tk.Label(
                frame,
                text="ULTRON  STANDBY • Say 'Ultron'",
                bg="#090d16",
                fg="#e2e8f0",
                font=("Segoe UI", 9, "bold"),
                anchor="w",
            )
            lbl.pack(side="left", fill="x", expand=True)
            lbl.bind("<Button-1>", start_drag)
            lbl.bind("<B1-Motion>", on_drag)
            self._label = lbl

            def handle_mute():
                if self.on_toggle_mute:
                    self.on_toggle_mute()

            def handle_stop():
                if self.on_stop_speech:
                    self.on_stop_speech()

            stop_btn = tk.Button(
                frame,
                text="■",
                command=handle_stop,
                bg="#0f172a",
                fg="#f59e0b",
                activebackground="#1e293b",
                activeforeground="#fbbf24",
                bd=0,
                font=("Segoe UI", 8, "bold"),
                padx=5,
                cursor="hand2",
            )
            stop_btn.pack(side="right", padx=(2, 0))

            mute_btn = tk.Button(
                frame,
                text="MUTE",
                command=handle_mute,
                bg="#0f172a",
                fg="#94a3b8",
                activebackground="#1e293b",
                activeforeground="#ffffff",
                bd=0,
                font=("Segoe UI", 7, "bold"),
                padx=5,
                cursor="hand2",
            )
            mute_btn.pack(side="right", padx=(4, 2))
            self._mute_btn = mute_btn

            self._refresh_ui()
            root.mainloop()
        except Exception as e:
            logger.debug(f"HUD Tkinter disabled: {e}")

    def _run_tray(self):
        try:
            import pystray
            from PIL import Image, ImageDraw

            img = Image.new("RGBA", (64, 64), (9, 13, 22, 255))
            draw = ImageDraw.Draw(img)
            draw.ellipse((8, 8, 56, 56), outline=(6, 182, 212, 255), width=5)
            draw.ellipse((22, 22, 42, 42), fill=(6, 182, 212, 255))

            menu = pystray.Menu(
                pystray.MenuItem("Toggle Mic Mute", lambda: self.on_toggle_mute and self.on_toggle_mute()),
                pystray.MenuItem("Stop Speaking", lambda: self.on_stop_speech and self.on_stop_speech()),
                pystray.MenuItem("Show / Hide HUD", lambda: self._toggle_visibility()),
                pystray.MenuItem("Open Web Console", lambda: webbrowser.open(self.web_url)),
            )
            self._tray = pystray.Icon("ULTRON", img, "ULTRON AI Assistant", menu)
            self._tray.run()
        except Exception as e:
            logger.debug(f"System tray disabled: {e}")
