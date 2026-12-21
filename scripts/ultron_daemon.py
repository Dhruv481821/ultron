"""
ULTRON Autonomous Sovereign Background Voice Daemon (Iron Man / JARVIS Mode)
=============================================================================
Runs continuously in the Windows background (no browser or console required).
Listens to the physical microphone for the wake word "Ultron", speaks back via
native Windows SAPI TTS (Microsoft David), captures voice commands, executes
them via Ultron's Fastify orchestrator (tools, antigravity, system, memory),
and speaks the results aloud.

Usage:
  Background: pythonw.exe scripts/ultron_daemon.py
  Foreground/Debug: python.exe scripts/ultron_daemon.py --debug
  Test Mic: python.exe scripts/ultron_daemon.py --test-mic
  Test TTS: python.exe scripts/ultron_daemon.py --test-tts
"""

import sys
import os
import re
import json
import time
import queue
import hashlib
import asyncio
import ctypes
import difflib
import logging
import argparse
import threading
import winsound
import numpy as np

try:
    import edge_tts
except ImportError:
    edge_tts = None

try:
    from ultron_hud import UltronHUD
except ImportError:
    UltronHUD = None

# Set project paths
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
DATA_DIR = os.path.join(PROJECT_ROOT, "data")
TOKEN_PATH = os.path.join(DATA_DIR, "api-token")
LOG_PATH = os.path.join(DATA_DIR, "ultron_daemon.log")
PID_PATH = os.path.join(DATA_DIR, "ultron_daemon.pid")
HEARTBEAT_PATH = os.path.join(DATA_DIR, "daemon_heartbeat.json")

os.makedirs(DATA_DIR, exist_ok=True)

# Configure logging
handlers = [logging.FileHandler(LOG_PATH, encoding="utf-8")]
if sys.stdout and hasattr(sys.stdout, "write") and not sys.executable.lower().endswith("pythonw.exe"):
    try:
        handlers.append(logging.StreamHandler(sys.stdout))
    except Exception:
        pass

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=handlers
)
logger = logging.getLogger("UltronDaemon")

# Third-party imports
try:
    import sounddevice as sd
except ImportError:
    logger.error("sounddevice is not installed. Run: pip install sounddevice")
    sys.exit(1)

try:
    from faster_whisper import WhisperModel
except ImportError:
    logger.error("faster-whisper is not installed. Run: pip install faster-whisper")
    sys.exit(1)

try:
    import httpx
except ImportError:
    logger.error("httpx is not installed. Run: pip install httpx")
    sys.exit(1)

try:
    import pythoncom
    import win32com.client
except ImportError:
    logger.error("pywin32 is not installed. Run: pip install pywin32")
    sys.exit(1)


# Strict wake word regex: requires explicit "Ultron" or genuine phonetic variations with optional polite prefixes
WAKE_REGEX = re.compile(
    r'\b(?:(?:hey|hi|ok|hello|yo|suno|हे|सुनो)[,\s]+)?'
    r'(?:ultron|altron|alltron|eltron|oltron|oultron|अल्ट्रॉन|अल्टरान)\b',
    re.IGNORECASE
)

# Stop command vocabulary (English & Hindi)
STOP_COMMAND_TERMS = (
    r'stop|stop\s+it|stop\s+listening|stop\s+talking|shut\s*up|be\s*quiet|halt|never\s*mind|abort|pause|silence|enough|cancel|'
    r'don\'?t\s+do\s+anything|'
    r'ruko|ruk\s*jao|band\s*karo|chup\s*raho|chup|bas\s*karo|bas|'
    r'रुको|रुक\s*जाओ|बंद\s*करो|चुप\s*रहो|चुप|बस|बस\s*करो'
)

STOP_REGEX = re.compile(r'\b(?:' + STOP_COMMAND_TERMS + r')\b', re.IGNORECASE)

# Standalone stop commands: 1 to 3 words max (e.g. "stop", "stop it", "shut up", "ruko", "chup", "bas karo")
STANDALONE_STOP_REGEX = re.compile(
    r'^(?:(?:hey|hi|ok)\s+)?(?:ultron[,\s]*)?'
    r'(?:please\s+)?(?:' + STOP_COMMAND_TERMS + r')(?:[,\s]+please)?'
    r'[.!?]*$',
    re.IGNORECASE
)

# Standalone interruption / barge-in keywords (<= 3 words, e.g. "wait", "hold on", "listen", "suno")
STANDALONE_INTERRUPT_REGEX = re.compile(
    r'^(?:(?:hey|hi|ok)\s+)?(?:ultron[,\s]*)?'
    r'(?:please\s+)?(?:wait|hold\s*on|listen|pause|one\s*sec|one\s*second|suno|ek\s*second|रुको|सुनो|एक\s*सेकंड)'
    r'[.!?]*$',
    re.IGNORECASE
)


def is_valid_stop_command(text: str, is_speaking: bool = False) -> bool:
    """
    Check if text is an intentional stop command for Ultron.
    Valid in two scenarios:
    1. Explicitly addressed to Ultron: contains wake word AND a stop keyword (e.g. "Ultron stop", "Hey Ultron stop", "Ultron ruko").
    2. Directly commanded while Ultron is speaking, as a standalone imperative (<= 3 words, e.g. "Stop", "Stop it", "Shut up", "Ruko", "Chup", "Bas karo").
    
    Any conversational sentence where 'stop' or 'pause' or 'bas' is embedded inside longer speech
    (e.g., "Oh my god, stop laughing, and watch the guitar now", "I will stop at the market", "Don't stop believing")
    is strictly rejected.
    """
    if not text:
        return False
    clean = text.strip()
    words = clean.split()
    
    # Check 1: Explicitly addressed to Ultron with a stop keyword
    has_wake = bool(WAKE_REGEX.search(clean))
    has_stop = bool(STOP_REGEX.search(clean))
    if has_wake and has_stop:
        return True
        
    # Check 2: When Ultron is speaking, allow direct short stop command (<= 3 words)
    if is_speaking and len(words) <= 3 and bool(STANDALONE_STOP_REGEX.match(clean)):
        return True
        
    return False

# Conversational acknowledgments that should NOT be dispatched as LLM queries (English & Hindi)
ACKNOWLEDGMENT_REGEX = re.compile(
    r'^(?:(?:hey\s+)?ultron[,\s]*)?'
    r'(?:all\s+right|alright|okay|ok|got\s+it|fine|cool|understood|i\s+see|yeah|yes|sure|thank\s+you|thanks|'
    r'theek\s*hai|sahi\s*hai|achha|haan|dhanyavaad|shukriya|'
    r'ठीक\s*है|अच्छा|हाँ|धन्यवाद|शुक्रिया)[.!?]?$',
    re.IGNORECASE
)

# Question and action intent indicator keywords (English & Hindi)
INTENT_REGEX = re.compile(
    r'\b('
    r'what|why|how|who|when|where|which|tell|show|explain|search|find|calculate|open|'
    r'close|launch|remember|forget|note|info|about|instead|give|help|want|play|check|'
    r'create|generate|make|draw|paint|video|image|photo|picture|wallpaper|'
    r'kholo|chalao|banao|dikhao|batao|samjhao|kaun|kya|kahan|kaise|band|kitna|taareekh|samay|'
    r'खोलो|चलाओ|बनाओ|दिखाओ|बताओ|समझाओ|कौन|क्या|कहाँ|कैसे|बंद|कितना|तारीख|समय'
    r')\b',
    re.IGNORECASE
)

# Full-Duplex Interruption & Barge-in keywords (explicit conversational interruptions in English & Hindi)
INTERRUPT_REGEX = re.compile(
    r'\b('
    r'wait|hold\s*on|listen|pause|excuse\s*me|one\s*sec|one\s*second|one\s*moment|hang\s*on|'
    r'wrong|this\s+is\s+wrong|that\'?s\s+wrong|instead|not\s+that|'
    r'ek\s*second|suno|ruko|yeh\s+galat\s+hai|galat|'
    r'एक\s*सेकंड|सुनो|रुको|यह\s*गलत\s*है|गलत'
    r')\b',
    re.IGNORECASE
)

# Negation, denial, or protest phrasing (English & Hindi)
NEGATION_REGEX = re.compile(
    r'\b('
    r"don'?t|didn'?t|never|"
    r"why\s+(?:did\s+you|are\s+you)|"
    r"i\s+didn'?t\s+(?:ask|say|tell|give)|"
    r"i\s+don'?t\s+even\s+give\s+you|"
    r"no\s+command|"
    r"maine\s+nahi\s+kaha|nahi\s+bola|mat\s+karo|"
    r"मैंने\s+नहीं\s+कहा|नहीं\s+बोला|मत\s+करो"
    r')\b',
    re.IGNORECASE
)


def is_hallucinated_repetition(text: str) -> bool:
    """Detect Whisper looping hallucinations (e.g. repeated 3+ times phrases)."""
    if not text:
        return False
    words = text.lower().strip().split()
    if len(words) >= 6:
        for window in range(2, 7):
            for i in range(len(words) - window * 2 + 1):
                phrase = words[i:i + window]
                next_phrase = words[i + window:i + window * 2]
                if phrase == next_phrase:
                    if i + window * 3 <= len(words):
                        third_phrase = words[i + window * 2:i + window * 3]
                        if phrase == third_phrase:
                            return True
    return False


def is_self_speech_echo(transcribed: str, speech_ref: str) -> bool:
    """Return True if transcribed text is acoustic echo from laptop speakers."""
    if not speech_ref or not transcribed:
        return False

    clean_t = re.sub(r'[^a-zA-Z0-9\s]', '', transcribed.lower()).strip()
    clean_ref = re.sub(r'[^a-zA-Z0-9\s]', '', speech_ref.lower()).strip()

    if not clean_t or not clean_ref:
        return False

    STRONG_INTERRUPT_WORDS = {'wait', 'stop', 'hold', 'listen', 'wrong', 'cancel', 'pause', 'shut', 'instead'}
    t_words = clean_t.split()
    ref_words_list = clean_ref.split()
    ref_words_set = set(ref_words_list)

    def word_in_ref(w: str) -> bool:
        if w in ref_words_set:
            return True
        if len(w) >= 4:
            prefix = w[:4]
            if any(rw.startswith(prefix) for rw in ref_words_set if len(rw) >= 4):
                return True
        return False

    # Strong interruption keywords: if any of these are present and were NOT in the reference speech,
    # it is guaranteed to be a human user deliberately interrupting, NOT an echo!
    user_has_interrupt_keyword = any(w in STRONG_INTERRUPT_WORDS for w in t_words if not word_in_ref(w))
    if user_has_interrupt_keyword:
        return False

    # Exact substring match: e.g. "background systems online" inside "ultron background systems online sir standing by"
    if clean_t in clean_ref:
        return True

    # Trigram match: if 3 consecutive words appear in clean_ref
    for i in range(len(t_words) - 2):
        trigram = f"{t_words[i]} {t_words[i+1]} {t_words[i+2]}"
        if trigram in clean_ref:
            return True

    # Fuzzy sliding window match using SequenceMatcher
    len_t = len(t_words)
    if len_t > 0 and len(ref_words_list) >= len_t:
        for i in range(len(ref_words_list) - len_t + 1):
            window_text = " ".join(ref_words_list[i:i + len_t])
            if abs(len(window_text) - len(clean_t)) <= 6:
                ratio = difflib.SequenceMatcher(None, clean_t, window_text).ratio()
                if ratio >= 0.65:
                    return True
        if len(ref_words_list) >= len_t + 1:
            for i in range(len(ref_words_list) - len_t):
                window_text = " ".join(ref_words_list[i:i + len_t + 1])
                if abs(len(window_text) - len(clean_t)) <= 10:
                    ratio = difflib.SequenceMatcher(None, clean_t, window_text).ratio()
                    if ratio >= 0.65:
                        return True

    # Stem / prefix word overlap check
    matching_count = sum(1 for w in t_words if word_in_ref(w))
    overlap_ratio = matching_count / len(t_words) if t_words else 0.0

    # If 50% or more words match Ultron's reference speech and no novel command keywords:
    if overlap_ratio >= 0.5:
        novel_words = [w for w in t_words if not word_in_ref(w)]
        meaningful_novel = [
            w for w in novel_words
            if w not in {'the', 'a', 'an', 'and', 'or', 'is', 'it', 'to', 'in', 'of', 'for', 'you', 'i', 'my', 'your', 'me', 'sir', 'please', 'done', 'so', 'yeah', 'yes'}
        ]
        if len(meaningful_novel) == 0:
            return True

    return False


class SpeechWorker(threading.Thread):
    """Asynchronous neural TTS engine (Edge-TTS + Windows MCI, with SAPI fallback) supporting instant barge-in."""

    def __init__(self, on_state_change=None):
        super().__init__(name="SpeechWorker", daemon=True)
        self.speech_queue = queue.Queue()
        self.speaker = None
        self._is_speaking = False
        self.interrupted = threading.Event()
        self.stop_event = threading.Event()
        self.current_text = ""
        self.last_speech_text = ""
        self.last_speech_end_time = 0.0
        self.on_state_change = on_state_change
        self._winmm = ctypes.windll.winmm
        self._mci_alias = "ultron_neural_tts"
        self._tts_mp3_path = os.path.join(DATA_DIR, "ultron_tts_tmp.mp3")

    def _mci(self, cmd: str) -> str:
        buf = ctypes.create_unicode_buffer(256)
        self._winmm.mciSendStringW(cmd, buf, 255, 0)
        return buf.value.strip()

    def _stop_mci(self):
        try:
            self._mci(f"stop {self._mci_alias}")
            self._mci(f"close {self._mci_alias}")
        except Exception:
            pass

    @property
    def is_speaking(self) -> bool:
        if self._is_speaking:
            return True
        if self.speaker:
            try:
                return self.speaker.Status.RunningState != 1
            except Exception:
                pass
        return False

    def get_recent_speech(self) -> str:
        """Return the current or recently spoken text for acoustic echo verification."""
        if self.is_speaking:
            return self.current_text or self.last_speech_text
        if (time.time() - self.last_speech_end_time) < 2.5:
            return self.last_speech_text
        return ""

    def wait_until_done(self, timeout: float = 6.0):
        """Wait until current speech and queued items finish speaking."""
        start = time.time()
        time.sleep(0.05)
        while time.time() - start < timeout:
            if not self.speech_queue.empty() or self._is_speaking:
                time.sleep(0.05)
                continue
            if self.speaker and self.speaker.Status.RunningState != 1:
                time.sleep(0.05)
                continue
            break

    def _speak_neural(self, text: str) -> bool:
        """Synthesize natural Indian-English / Hindi speech via Edge-TTS (with local offline cache) and play via Windows MCI."""
        try:
            has_devanagari = any("\u0900" <= ch <= "\u097f" for ch in text)
            voice = "hi-IN-MadhurNeural" if has_devanagari else "en-IN-PrabhatNeural"
            cache_dir = os.path.join(DATA_DIR, "tts_cache")
            os.makedirs(cache_dir, exist_ok=True)
            key = hashlib.sha256(f"{voice}:{text}".encode("utf-8")).hexdigest()[:24]
            cached_mp3 = os.path.join(cache_dir, f"{key}.mp3")
            play_path = cached_mp3 if os.path.exists(cached_mp3) else self._tts_mp3_path

            if not os.path.exists(cached_mp3):
                if edge_tts is None:
                    return False

                async def _gen():
                    comm = edge_tts.Communicate(text, voice, rate="+12%")
                    await comm.save(self._tts_mp3_path)

                asyncio.run(_gen())
                # Cache common short phrases (< 120 chars) for instant 0ms offline replay
                if len(text) <= 120 and os.path.exists(self._tts_mp3_path):
                    try:
                        import shutil
                        shutil.copyfile(self._tts_mp3_path, cached_mp3)
                    except Exception:
                        pass
                play_path = self._tts_mp3_path

            if self.interrupted.is_set() or not os.path.exists(play_path):
                return True

            self._stop_mci()
            open_buf = ctypes.create_unicode_buffer(256)
            rc = self._winmm.mciSendStringW(
                f'open "{play_path}" type mpegvideo alias {self._mci_alias}',
                open_buf,
                255,
                0,
            )
            if rc != 0:
                return False

            self._mci(f"play {self._mci_alias}")
            while not self.stop_event.is_set():
                if self.interrupted.is_set():
                    self._stop_mci()
                    logger.info("[BARGE-IN]: Neural speech interrupted and purged.")
                    break
                mode = self._mci(f"status {self._mci_alias} mode")
                if mode.lower() in ("stopped", ""):
                    break
                time.sleep(0.03)
            self._stop_mci()
            return True
        except Exception as e:
            logger.debug(f"Edge-TTS fallback to SAPI: {e}")
            self._stop_mci()
            return False

    def run(self):
        pythoncom.CoInitialize()
        try:
            self.speaker = win32com.client.Dispatch("SAPI.SpVoice")
            voices = self.speaker.GetVoices()
            for i in range(voices.Count):
                v = voices.Item(i)
                if "david" in v.GetDescription().lower():
                    self.speaker.Voice = v
                    break
            self.speaker.Rate = 2
            self.speaker.Volume = 100

            while not self.stop_event.is_set():
                try:
                    text = self.speech_queue.get(timeout=0.1)
                except queue.Empty:
                    continue

                if not text:
                    continue

                self.current_text = text
                self.last_speech_text = text
                self.interrupted.clear()
                self._is_speaking = True
                if self.on_state_change:
                    self.on_state_change("speaking")
                logger.info(f"Ultron Speaking: {text}")

                used_neural = self._speak_neural(text)
                if not used_neural and not self.interrupted.is_set():
                    # SVSFlagsAsync = 1 (Async output so we can interrupt mid-sentence)
                    self.speaker.Speak(text, 1)

                    while not self.stop_event.is_set():
                        if self.interrupted.is_set():
                            # SVSFPurgeBeforeSpeak (2) | SVSFlagsAsync (1) = 3
                            self.speaker.Speak("", 3)
                            logger.info("[BARGE-IN]: Speech interrupted and purged.")
                            break
                        # RunningState == 1 means playback is complete
                        if self.speaker.Status.RunningState == 1:
                            break
                        time.sleep(0.03)

                self._is_speaking = False
                self.current_text = ""
                self.last_speech_end_time = time.time()
                if self.on_state_change:
                    self.on_state_change("standby")
                self.speech_queue.task_done()
        except Exception as e:
            logger.error(f"SpeechWorker error: {e}")
        finally:
            self._stop_mci()
            pythoncom.CoUninitialize()

    def speak(self, text: str):
        if text and text.strip():
            self.speech_queue.put(text.strip())

    def interrupt(self):
        self.interrupted.set()
        self._stop_mci()
        while not self.speech_queue.empty():
            try:
                self.speech_queue.get_nowait()
                self.speech_queue.task_done()
            except Exception:
                break
        if self.speaker:
            try:
                self.speaker.Speak("", 3)
            except Exception:
                pass
        self._is_speaking = False
        self.current_text = ""
        self.last_speech_end_time = time.time()
        if self.on_state_change:
            self.on_state_change("standby")


class TimerManager:
    """Manages background study/focus/Pomodoro timers and voice reminders."""

    def __init__(self, on_complete):
        self.on_complete = on_complete
        self._timers = []
        self._lock = threading.Lock()

    def start_timer(self, seconds: int, label: str = "Focus timer"):
        def _fire():
            try:
                winsound.Beep(1046, 180)
                winsound.Beep(1318, 220)
            except Exception:
                pass
            self.on_complete(f"Sir, your {label} is complete!")

        t = threading.Timer(seconds, _fire)
        t.daemon = True
        t.start()
        with self._lock:
            self._timers.append((t, label, time.time() + seconds))

    def cancel_all(self) -> int:
        with self._lock:
            count = 0
            for t, _, _ in self._timers:
                if t.is_alive():
                    t.cancel()
                    count += 1
            self._timers.clear()
            return count

    def active_summary(self) -> str:
        now = time.time()
        with self._lock:
            active = [(lbl, max(0, int(end - now))) for t, lbl, end in self._timers if t.is_alive() and end > now]
        if not active:
            return "No active timers right now, sir."
        parts = [f"{lbl} ({rem // 60}m {rem % 60}s left)" for lbl, rem in active]
        return "Active timers, sir: " + ", ".join(parts) + "."


class VoiceDaemon:
    def __init__(self, debug=False):
        self.debug = debug
        self.running = False
        self.mic_muted = False
        self.start_time = time.time()
        self.last_stt_ms = 0
        self.last_api_ms = 0
        self.command_count = 0
        self.hud = UltronHUD(
            on_toggle_mute=self.toggle_mute,
            on_stop_speech=self.stop_speaking,
        ) if UltronHUD else None
        self.speech_worker = SpeechWorker(on_state_change=self._on_speech_state)
        self.timer_manager = TimerManager(on_complete=self.speak)
        self.audio_queue = queue.Queue()
        self.whisper_model = None
        self.mic_index = None
        self.mic_name = ""
        self.api_token = self._read_api_token()
        self.api_url = "http://127.0.0.1:3000/v1/orchestrate"
        self.sample_rate = 16000
        self.block_size = 1600  # 100ms per block at 16000Hz
        self.ambient_rms = 0.00003  # Realistic room ambient noise baseline
        self.conversation_id = "jarvis-daemon-session"
        self.followup_until = 0.0  # Timestamp until which conversational follow-up is active
        self.http_client = httpx.Client(timeout=30.0)

    def _on_speech_state(self, state: str):
        if self.hud:
            if self.mic_muted and state == "standby":
                self.hud.set_state("muted")
            else:
                self.hud.set_state(state)

    def toggle_mute(self):
        self.mic_muted = not self.mic_muted
        if self.hud:
            self.hud.set_state("muted" if self.mic_muted else "standby")
        logger.info(f"[HUD]: Microphone {'MUTED' if self.mic_muted else 'UNMUTED'} by user.")

    def stop_speaking(self):
        self.speech_worker.interrupt()
        logger.info("[HUD]: Speech stopped by user.")

    @property
    def is_speaking(self) -> bool:
        return self.speech_worker.is_speaking

    def _read_api_token(self) -> str:
        if os.path.exists(TOKEN_PATH):
            try:
                with open(TOKEN_PATH, "r", encoding="utf-8") as f:
                    return f.read().strip()
            except Exception as e:
                logger.warning(f"Could not read API token from {TOKEN_PATH}: {e}")
        return ""

    @staticmethod
    def unmute_and_boost_recording_endpoints(silent: bool = False):
        """Ensure Windows CoreAudio capture endpoints are unmuted and set to full 100% gain."""
        try:
            from pycaw.pycaw import AudioUtilities
            for dev in AudioUtilities.GetAllDevices():
                name = getattr(dev, 'FriendlyName', '')
                state = getattr(dev, 'state', None)
                if state and state.value == 1:  # Active endpoint
                    if any(k in name.lower() for k in ['realtek', 'microphone array', 'array', 'headset', 'airbass', 'microphone']):
                        try:
                            vol = dev.EndpointVolume
                            if vol.GetMute():
                                vol.SetMute(False, None)
                                if not silent:
                                    logger.info(f"[AUDIO FIX]: Unmuted Windows recording endpoint '{name}'.")
                            cur_vol = vol.GetMasterVolumeLevelScalar()
                            if cur_vol < 0.90:
                                vol.SetMasterVolumeLevelScalar(1.0, None)
                                if not silent:
                                    logger.info(f"[AUDIO FIX]: Boosted Windows recording volume for '{name}' to 100% (was {cur_vol*100:.0f}%).")
                        except Exception as e_vol:
                            logger.debug(f"Volume adjustment failed on '{name}': {e_vol}")
        except Exception as e:
            logger.debug(f"pycaw endpoint scan error: {e}")

    def find_best_microphone(self, silent=False) -> int:
        """Find the optimal active microphone with A2DP Stereo music protection.
        
        Prioritizes the laptop's built-in Microphone Array and external USB mics over
        Bluetooth Hands-Free (HFP) endpoints. In Windows, opening a Bluetooth recording
        endpoint forces the earbuds into low-bitrate 16kHz mono telephone mode, destroying
        music playback quality. By capturing via the physical laptop mic array instead,
        Bluetooth earbuds remain in pristine 48kHz high-definition A2DP Stereo mode at all
        times, allowing music to sound rich and natural without any background distortion.
        """
        # 1. Proactively ensure Windows hasn't muted or attenuated recording endpoints
        self.unmute_and_boost_recording_endpoints(silent=silent)

        try:
            # Re-initialize PortAudio to cleanly discover newly plugged, unplugged, or changed audio endpoints
            sd._terminate()
            sd._initialize()
            devices = sd.query_devices()
        except Exception:
            try:
                devices = sd.query_devices()
            except Exception:
                return sd.default.device[0]

        if not silent:
            logger.info(f"Scanning {len(devices)} audio devices for optimal live microphone (A2DP protected)...")

        usb_candidates = []
        mic_array_candidates = []
        sound_mapper_candidates = []
        bluetooth_candidates = []
        other_candidates = []

        for idx, d in enumerate(devices):
            if d['max_input_channels'] > 0:
                name = d['name'].lower()
                # Skip loopback / speaker monitor / stereo mix
                if any(k in name for k in ['stereo mix', 'wave out', 'capture driver', 'speaker', 'pc speaker']):
                    continue

                is_bluetooth = any(k in name for k in ['bthhfenum', 'bluetooth', 'hands-free', 'airbass', 'earbud', 'buds', 'airpod', 'headset'])

                # Dedicated external USB microphones (high-fidelity external mics)
                if 'usb' in name and not is_bluetooth:
                    usb_candidates.append((idx, d['name'], d['hostapi']))
                # Built-in High-Definition Laptop Microphone Array (Realtek, etc.)
                # TOP PRIORITY: Preserves Bluetooth A2DP Stereo high-fidelity music!
                elif any(k in name for k in ['microphone array', 'mic array', 'realtek', 'internal mic']) and not is_bluetooth:
                    mic_array_candidates.append((idx, d['name'], d['hostapi']))
                # Windows Sound Mapper / Default aggregator (if non-bluetooth)
                elif ('mapper' in name or idx == 0) and not is_bluetooth:
                    sound_mapper_candidates.append((idx, d['name'], d['hostapi']))
                elif is_bluetooth:
                    bluetooth_candidates.append((idx, d['name'], d['hostapi']))
                else:
                    other_candidates.append((idx, d['name'], d['hostapi']))

        # Sort mic_array_candidates to prefer stable HostAPI 0 (MME) and HostAPI 1 (DirectSound)
        mic_array_candidates.sort(key=lambda x: (x[2] if x[2] in (0, 1) else 99))

        all_candidates = usb_candidates + mic_array_candidates + sound_mapper_candidates + other_candidates + bluetooth_candidates
        if not silent:
            logger.info(f"Prioritized microphone candidates (A2DP protected): {all_candidates[:6]}")

        # Test candidate devices for genuine acoustic signal
        for idx, name, hostapi in all_candidates:
            try:
                rec = sd.rec(int(self.sample_rate * 0.15), samplerate=self.sample_rate,
                             channels=1, dtype='float32', device=idx)
                sd.wait()

                if np.isnan(rec).any() or np.isinf(rec).any():
                    if not silent:
                        logger.debug(f"Device {idx} ('{name}') rejected: contains NaN/Inf values.")
                    continue

                rms = float(np.sqrt(np.mean(rec**2)))
                peak = float(np.max(np.abs(rec)))
                non_zero = int(np.count_nonzero(rec))

                # Real acoustic microphones in room ambient produce non-zero thermal/acoustic noise.
                # A dead or muted digital pipe outputs pure digital zeros or throws an exception.
                if np.isnan(rms) or np.isinf(rms) or rms <= 0.000005 or non_zero < 20:
                    if not silent:
                        logger.debug(f"Device {idx} ('{name}') rejected: dead/muted endpoint (RMS: {rms:.7f}, NonZero: {non_zero}).")
                    continue

                if not silent:
                    logger.info(f"[OK] Selected active microphone: Device {idx} - '{name}' (HostAPI {hostapi}, RMS: {rms:.6f})")
                self.mic_name = name
                return idx
            except Exception as e:
                if not silent:
                    logger.debug(f"Device {idx} ('{name}') failed test: {e}")

        # Fallback to system default input
        default_in = sd.default.device[0]
        if not silent:
            logger.warning(f"No candidate passed acoustic verification; falling back to default device {default_in}")
        return default_in

    def calibrate_ambient(self, duration_sec=0.3):
        """Measure real room ambient noise floor on active microphone to calibrate VAD."""
        if self.mic_index is None:
            return
        try:
            rec = sd.rec(int(self.sample_rate * duration_sec), samplerate=self.sample_rate,
                         channels=1, dtype='float32', device=self.mic_index)
            sd.wait()
            if not np.isnan(rec).any():
                measured = float(np.sqrt(np.mean(rec**2)))
                if measured > 0.000005:
                    self.ambient_rms = min(measured, 0.0020)
                    logger.info(f"Calibrated ambient noise floor: RMS={self.ambient_rms:.6f}")
        except Exception as e:
            logger.debug(f"Ambient calibration failed: {e}")

    def clean_text_for_speech(self, text: str) -> str:
        """Strip thinking blocks, raw JSON proposals, markdown, links, and code blocks for smooth natural TTS."""
        if not text:
            return ""
        # Remove thinking/reasoning blocks
        text = re.sub(r'<think>[\s\S]*?</think>', '', text, flags=re.IGNORECASE)
        text = re.sub(r'```(?:thought|thinking)[\s\S]*?```', '', text, flags=re.IGNORECASE)
        # Remove code blocks
        text = re.sub(r'```[\s\S]*?```', '', text)
        text = re.sub(r'`([^`]+)`', r'\1', text)
        # Remove raw JSON tool proposals or LLM structured payloads
        text = re.sub(r'\{[^{}]*"(?:proposalId|toolId|arguments|app|command)"[^{}]*\}', '', text)
        text = re.sub(r'\{[\s\S]*?\}', '', text)
        # Remove conversational role prefixes hallucinated by local models
        text = re.sub(r'\b(?:assistant|system|user):\s*', '', text, flags=re.IGNORECASE)
        # Remove CJK / Chinese hallucination tokens occasionally emitted by Qwen
        text = re.sub(r'[\u4e00-\u9fff]+', '', text)
        # Remove markdown links [label](url) -> label
        text = re.sub(r'\[([^\]]+)\]\([^\)]+\)', r'\1', text)
        # Remove headers, bullets, bold, italic
        text = re.sub(r'[*_~#>]', '', text)
        text = re.sub(r'^\s*[-+]\s+', '', text, flags=re.MULTILINE)
        # Normalize whitespace
        text = re.sub(r'\s+', ' ', text).strip()
        # If text became completely empty because it was only raw JSON / tokens
        if not text:
            return "Understood sir."
        return text

    def speak(self, text: str, acknowledge_first=False):
        """Speak text aloud via background SpeechWorker supporting instant barge-in."""
        clean_text = self.clean_text_for_speech(text)
        if not clean_text:
            return
        self.speech_worker.speak(clean_text)

    def play_wake_chime(self):
        """Play a subtle high-tech wake chime."""
        try:
            winsound.Beep(880, 120)  # A5 note
            winsound.Beep(1175, 100) # D6 note
        except Exception:
            pass

    def play_listen_chime(self):
        """Play a gentle listening chime."""
        try:
            winsound.Beep(988, 90)   # B5 note
        except Exception:
            pass

    def init_whisper(self):
        """Load quantized multilingual Whisper model onto CPU (supports ULTRON_WHISPER_MODEL=base|small)."""
        model_size = os.environ.get("ULTRON_WHISPER_MODEL", "base").strip() or "base"
        logger.info(f"Initializing offline multilingual Whisper engine ({model_size}, int8, 8 threads)...")
        self.whisper_model = WhisperModel(model_size, device="cpu", compute_type="int8", cpu_threads=8)
        logger.info(f"[OK] Multilingual Whisper engine ({model_size}) initialized successfully on CPU (8 threads, int8).")

    def transcribe_audio(self, audio_data: np.ndarray) -> str:
        """Transcribe float32 16kHz audio array with Silero VAD filtering and strict anti-hallucination gates."""
        if len(audio_data) < self.sample_rate * 0.25:
            return ""
        rms = float(np.sqrt(np.mean(audio_data**2)))
        peak = float(np.max(np.abs(audio_data)))
        # Strict acoustic energy gate: ignore quiet room hiss / keyboard taps / fan noise
        if rms < 0.0040 or peak < 0.0250:
            return ""
        try:
            # Dynamic software gain / peak normalization: boost clean speech up to 0.80 without amplifying noise
            if peak >= 0.0250 and rms >= 0.0040:
                scale = min(0.80 / peak, 8.0)
                norm_audio = audio_data * scale
            else:
                norm_audio = audio_data

            # High-performance single-pass transcription with Silero VAD filter
            vad_opts = dict(
                threshold=0.55,
                min_speech_duration_ms=250,
                min_silence_duration_ms=350,
                speech_pad_ms=200
            )

            t_stt0 = time.time()
            segments, info = self.whisper_model.transcribe(
                norm_audio,
                language=None,
                vad_filter=True,
                vad_parameters=vad_opts,
                beam_size=1,
                best_of=1,
                temperature=0.0,
                no_repeat_ngram_size=3,
                hotwords="Ultron Antigravity Chrome YouTube Notepad Calculator Briefing Clipboard Brightness Pomodoro",
                compression_ratio_threshold=2.4,
                no_speech_threshold=0.50,
                log_prob_threshold=-0.95,
                without_timestamps=True,
                condition_on_previous_text=False
            )

            # Lazy evaluation of segments generator
            seg_list = list(segments)
            if not seg_list:
                return ""

            # Reject low-confidence language guesses on ambient noise
            if getattr(info, "language_probability", 1.0) < 0.45:
                return ""

            # Guard against random foreign language hallucinations on quiet speech:
            # If detected language is not English, Hindi, or Urdu, fall back to English
            if info.language not in ('en', 'hi', 'ur'):
                segments_en, _ = self.whisper_model.transcribe(
                    norm_audio,
                    language='en',
                    vad_filter=True,
                    vad_parameters=vad_opts,
                    beam_size=1,
                    best_of=1,
                    temperature=0.0,
                    no_repeat_ngram_size=3,
                    log_prob_threshold=-0.95,
                    without_timestamps=True,
                    condition_on_previous_text=False
                )
                seg_list = list(segments_en)

            valid_segments = [
                s for s in seg_list
                if getattr(s, 'no_speech_prob', 0.0) < 0.45 and getattr(s, 'avg_logprob', 0.0) > -1.0
            ]
            text = " ".join([s.text for s in valid_segments]).strip()
            self.last_stt_ms = int((time.time() - t_stt0) * 1000)
            if is_hallucinated_repetition(text):
                logger.warning(f"Discarding Whisper repetition hallucination: '{text[:80]}...'")
                return ""
            return text
        except Exception as e:
            logger.error(f"Transcription error: {e}")
            return ""

    def handle_local_command(self, prompt: str):
        """Handle instant local daemon commands: timers, reminders, mic mute, and watchdog diagnostics."""
        lower = prompt.strip().lower().rstrip(".!?")

        # 1. Watchdog & Latency Diagnostics
        if re.search(r'\b(?:system\s+diagnostics|watchdog\s+status|daemon\s+status|latency\s+report|health\s+check)\b', lower):
            uptime_min = int((time.time() - self.start_time) // 60)
            return (
                f"All Ultron systems nominal, sir. Uptime {uptime_min} minutes, "
                f"microphone {self.mic_name or 'default'}, "
                f"last speech recognition {self.last_stt_ms} milliseconds, "
                f"last orchestrator response {self.last_api_ms} milliseconds, "
                f"{self.command_count} commands executed. {self.timer_manager.active_summary()}"
            )

        # 2. Active Timer Status / Cancel
        if re.search(r'\b(?:cancel|stop|clear)\s+(?:all\s+)?timers?\b|\btimer\s+(?:band|cancel)\s*karo\b', lower):
            n = self.timer_manager.cancel_all()
            return f"Cancelled {n} active timer(s), sir." if n else "There are no active timers to cancel, sir."

        if re.search(r'\b(?:timer\s+status|active\s+timers?|kitna\s+time\s+bacha)\b', lower):
            return self.timer_manager.active_summary()

        # 3. Focus / Pomodoro / Countdown Timer: "set a timer for 10 minutes", "25 minute ka pomodoro timer lagao", "remind me in 5 minutes to drink water"
        timer_match = re.search(
            r'(?:set\s+(?:a\s+)?)?(?:pomodoro\s+)?(?:timer|alarm|reminder)\s+(?:for\s+)?(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)(?:\s+(?:to|for)\s+(.+))?',
            lower,
        ) or re.search(
            r'(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|मिनट|सेकंड)\s+(?:ka\s+|ke\s+|ki\s+|के\s+|का\s+)?(?:pomodoro\s+)?(?:timer|alarm|reminder)\s*(?:lagao|set\s+karo|chalu\s+karo|लगाओ)?(?:\s+(.+))?',
            lower,
        ) or re.search(
            r'remind\s+me\s+in\s+(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\s+(?:to|about)\s+(.+)',
            lower,
        )
        if timer_match:
            val = int(timer_match.group(1))
            unit = timer_match.group(2).lower()
            note = (timer_match.group(3) or "").strip() if len(timer_match.groups()) >= 3 else ""
            if unit.startswith(("h",)):
                secs = val * 3600
                unit_label = f"{val} hour" + ("s" if val > 1 else "")
            elif unit.startswith(("m", "मि")):
                secs = val * 60
                unit_label = f"{val} minute" + ("s" if val > 1 else "")
            else:
                secs = val
                unit_label = f"{val} second" + ("s" if val > 1 else "")
            label = f"{note} ({unit_label})" if note else f"{unit_label} timer"
            self.timer_manager.start_timer(secs, label=label)
            return f"Understood sir, {label} started. I will notify you when time is up."

        # 4. Mute microphone via voice
        if re.match(r'^(?:mute\s+(?:your\s+)?mic(?:rophone)?|mic\s+mute\s+karo)$', lower):
            self.mic_muted = True
            if self.hud:
                self.hud.set_state("muted")
            return "Microphone muted, sir. Click Unmute on the HUD when you need me."

        return None

    def dispatch_to_orchestrator(self, prompt: str) -> str:
        """Send command to Ultron Fastify orchestrator and return paragraph reply."""
        self.command_count += 1
        local_reply = self.handle_local_command(prompt)
        if local_reply is not None:
            logger.info(f"[LOCAL COMMAND]: {local_reply}")
            return local_reply

        if self.hud:
            self.hud.set_state("thinking")
        logger.info(f"Dispatching prompt to orchestrator: '{prompt}'")
        t0 = time.time()
        # Refresh token in case it was updated
        self.api_token = self._read_api_token()
        headers = {
            "Authorization": f"Bearer {self.api_token}",
            "Content-Type": "application/json"
        }
        payload = {
            "input": prompt,
            "conversationId": self.conversation_id
        }
        try:
            res = self.http_client.post(self.api_url, json=payload, headers=headers)
            self.last_api_ms = int((time.time() - t0) * 1000)
            if res.status_code == 200:
                data = res.json()
                reply = data.get("reply", "")
                logger.info(f"Orchestrator reply ({self.last_api_ms}ms): {reply}")
                return reply
            else:
                logger.warning(f"Orchestrator returned status {res.status_code}: {res.text}")
                return f"Orchestrator returned status code {res.status_code}, sir."
        except httpx.ConnectError:
            logger.error("Could not connect to Ultron API at http://127.0.0.1:3000")
            return "My core orchestrator server is currently offline, sir. Please start the Ultron background service."
        except Exception as e:
            logger.error(f"Error querying orchestrator: {e}")
            return f"An error occurred while executing your command, sir: {str(e)}"
        finally:
            if self.hud and not self.is_speaking:
                self.hud.set_state("muted" if self.mic_muted else "standby")

    def record_command_utterance(self, timeout_sec=7.0, silence_sec=0.45) -> str:
        """Listen actively for a voice command utterance after wake word or follow-up prompt."""
        # Ensure any active TTS finishes speaking before recording user response
        self.speech_worker.wait_until_done(timeout=5.0)
        time.sleep(0.12)  # Acoustic cooldown for speaker reverberation to die out

        self.play_listen_chime()
        time.sleep(0.15)  # Let chime finish and acoustic echo die out completely

        # Drain audio queue so no chime or speech echo is buffered
        while not self.audio_queue.empty():
            try:
                self.audio_queue.get_nowait()
            except queue.Empty:
                break

        logger.info(f"Listening for command (timeout={timeout_sec}s)...")

        frames = []
        speech_started = False
        consecutive_speech_blocks = 0
        start_time = time.time()
        last_speech_time = time.time()
        speech_rms_thresh = max(0.0060, self.ambient_rms * 3.5)
        speech_peak_thresh = max(0.0300, self.ambient_rms * 8.0)

        while time.time() - start_time < timeout_sec:
            try:
                block = self.audio_queue.get(timeout=0.1)
            except queue.Empty:
                continue

            rms = float(np.sqrt(np.mean(block**2)))
            peak = float(np.max(np.abs(block)))

            if not speech_started:
                if rms > speech_rms_thresh and peak > speech_peak_thresh:
                    consecutive_speech_blocks += 1
                    frames.append(block)
                    if consecutive_speech_blocks >= 2:
                        speech_started = True
                        last_speech_time = time.time()
                else:
                    consecutive_speech_blocks = 0
                    frames.clear()
            else:
                frames.append(block)
                if (rms > speech_rms_thresh * 0.65) and (peak > speech_peak_thresh * 0.65):
                    last_speech_time = time.time()
                # Check for end of speech (allow at least 4 frames before silence cutoff)
                if len(frames) >= 4 and (time.time() - last_speech_time > silence_sec):
                    logger.info(f"Speech utterance ended ({len(frames)} blocks).")
                    break

        if not speech_started or len(frames) == 0:
            logger.info("No speech detected during command window.")
            return ""

        audio_data = np.concatenate(frames, axis=0).flatten()
        return self.transcribe_audio(audio_data)

    def extract_command_after_wake(self, text: str):
        """Check if wake word is in text, and extract any command following it."""
        match = WAKE_REGEX.search(text)
        if not match:
            return None, ""

        after_text = text[match.end():].strip().lstrip(',.:;?!- ')
        return match.group(0), after_text

    def process_utterance(self, audio_data: np.ndarray, rms: float):
        """Transcribe utterance, handle full-duplex interruption, enforce wake word, and execute."""
        transcribed = self.transcribe_audio(audio_data)
        if not transcribed:
            return

        recent_speech = self.speech_worker.get_recent_speech()
        is_active_speech = self.is_speaking

        # -------------------------------------------------------------------
        # 1. Acoustic Speaker Echo Suppression
        # -------------------------------------------------------------------
        if recent_speech and is_self_speech_echo(transcribed, recent_speech):
            if self.debug:
                logger.debug(f"[SPEAKER ECHO IGNORED]: '{transcribed}'")
            return

        # -------------------------------------------------------------------
        # 2. Universal Emergency Stop
        # Valid ONLY when:
        #   a) Directly addressed to Ultron: "Ultron stop", "Hey Ultron stop", "Ultron ruko"
        #   b) OR Ultron is speaking and user shouts a standalone stop: "Stop", "Shut up", "Ruko" (<= 3 words)
        # Casual room talk containing 'stop' inside longer sentences is strictly ignored.
        # -------------------------------------------------------------------
        if is_valid_stop_command(transcribed, is_speaking=is_active_speech):
            logger.info(f"[EMERGENCY STOP]: Intercepted stop command: '{transcribed}'")
            self.speech_worker.interrupt()
            time.sleep(0.08)
            while not self.audio_queue.empty():
                try:
                    self.audio_queue.get_nowait()
                except queue.Empty:
                    break
            self.speak("Understood sir, stopping.")
            return

        # -------------------------------------------------------------------
        # 3. Conversational Acknowledgment Handler (e.g. "All right", "Okay", "Got it")
        # -------------------------------------------------------------------
        if ACKNOWLEDGMENT_REGEX.search(transcribed):
            logger.info(f"[ACKNOWLEDGMENT]: Heard conversational acknowledgment: '{transcribed}'")
            if is_active_speech and bool(WAKE_REGEX.search(transcribed)):
                self.speech_worker.interrupt()
            return

        # -------------------------------------------------------------------
        # 4. Full-Duplex Barge-In / Interruption Handler (When Speaking)
        # -------------------------------------------------------------------
        if is_active_speech:
            wake_match, embedded_cmd = self.extract_command_after_wake(transcribed)
            is_wake = bool(wake_match)
            is_interrupt = bool(STANDALONE_INTERRUPT_REGEX.match(transcribed.strip())) if not is_wake else bool(INTERRUPT_REGEX.search(transcribed))

            # Strictly require explicit wake word or standalone interrupt keyword.
            # Any other transcription while Ultron is speaking is speaker bleed or ambient room chatter.
            if not (is_wake or is_interrupt):
                if self.debug:
                    logger.debug(f"[BARGE-IN IGNORED]: Bleed/noise during speech (no wake/interrupt): '{transcribed}'")
                return

            logger.info(f"[BARGE-IN]: Valid user interruption detected: '{transcribed}'")
            # Immediately cut off speech
            self.speech_worker.interrupt()
            time.sleep(0.08)

            # Clear echo frames from audio queue
            while not self.audio_queue.empty():
                try:
                    self.audio_queue.get_nowait()
                except queue.Empty:
                    break

            # Check if user gave an actionable redirected query / topic
            clean_cmd = embedded_cmd if is_wake else re.sub(
                r'^(?:(?:hey\s+)?ultron[,\s]*)?(?:wait|hold\s*on|listen|pause|suno|ek\s*second)[,\s]*(?:(?:this|that)\s+is\s+wrong[,\s]*)?(?:instead[,\s]*)?',
                '',
                transcribed,
                flags=re.IGNORECASE
            ).strip()

            has_intent = bool(INTENT_REGEX.search(clean_cmd))
            word_count = len(clean_cmd.split())

            if word_count >= 2 and (has_intent or is_wake):
                logger.info(f"[BARGE-IN REDIRECT]: Pivoting to command: '{clean_cmd}'")
                reply = self.dispatch_to_orchestrator(clean_cmd)
                self.speak(reply)
            else:
                self.speak("Yes sir, I am listening. Please go ahead.")
                cmd = self.record_command_utterance(timeout_sec=7.5)
                if cmd:
                    logger.info(f"Recorded follow-up command: '{cmd}'")
                    if is_valid_stop_command(cmd, is_speaking=False):
                        self.speak("Understood sir, stopping.")
                    elif NEGATION_REGEX.search(cmd):
                        self.speak("Understood sir, my apologies. Standing by.")
                    elif ACKNOWLEDGMENT_REGEX.search(cmd):
                        self.speak("Standing by, sir.")
                    else:
                        reply = self.dispatch_to_orchestrator(cmd)
                        self.speak(reply)
                else:
                    self.speak("Standing by, sir.")
            return

        # -------------------------------------------------------------------
        # 5. Normal Processing (When Not Speaking)
        # Ultron wakes up ONLY when the user says "Ultron", and works ONLY
        # when commanded. Ambient room chatter without wake word is strictly ignored.
        # -------------------------------------------------------------------
        wake_match, embedded_cmd = self.extract_command_after_wake(transcribed)

        if not wake_match:
            # Allow natural follow-up within 6 seconds after Ultron finishes replying,
            # ONLY for strong, genuine speech containing an actionable intent.
            if time.time() < self.followup_until and rms >= 0.0050 and INTENT_REGEX.search(transcribed):
                logger.info(f"[FOLLOW-UP COMMAND]: '{transcribed}' (RMS: {rms:.4f})")
                reply = self.dispatch_to_orchestrator(transcribed)
                self.speak(reply)
                self.speech_worker.wait_until_done(timeout=8.0)
                self.followup_until = time.time() + 6.0
                return
            # Wake word was not spoken. Strictly ambient room talk.
            logger.info(f"[AMBIENT / NO WAKE WORD]: '{transcribed}' (RMS: {rms:.4f})")
            return

        logger.info(f"Heard: '{transcribed}' (RMS: {rms:.4f})")
        logger.info(f"[WAKE WORD DETECTED]: '{wake_match}'")
        self.play_wake_chime()

        # 1. Stop guard: user said "Ultron stop"
        if is_valid_stop_command(transcribed, is_speaking=False):
            logger.info(f"Stop command intercepted: '{transcribed}'")
            self.speak("Understood sir, stopping.")
            return

        # 2. Negation / protest guard: user says e.g. "I didn't tell you to..."
        if NEGATION_REGEX.search(embedded_cmd):
            logger.info(f"Negation / complaint intercepted: '{embedded_cmd}'")
            self.speak("Understood sir, my apologies. Standing by.")
            return

        # 3. Conversational acknowledgment: user says "Ultron okay" / "Ultron thanks"
        if ACKNOWLEDGMENT_REGEX.search(transcribed):
            logger.info(f"[ACKNOWLEDGMENT]: Heard acknowledgment: '{transcribed}'")
            self.speak("Standing by, sir.")
            return

        # Case A: User said "Ultron <command>" all in one sentence
        words = embedded_cmd.strip().split()
        is_single_word_action = len(words) == 1 and any(k in embedded_cmd.lower() for k in ['mute', 'unmute', 'volume', 'status', 'battery', 'help', 'calc', 'time'])
        if len(words) >= 2 or is_single_word_action:
            logger.info(f"Direct command detected: '{embedded_cmd}'")
            reply = self.dispatch_to_orchestrator(embedded_cmd)
            self.speak(reply)
            self.speech_worker.wait_until_done(timeout=8.0)
            self.followup_until = time.time() + 6.0
        else:
            # Case B: User called "Ultron" to wake him up
            self.speak("Yes sir, how can I help you?")
            cmd = self.record_command_utterance(timeout_sec=7.5)
            if cmd:
                logger.info(f"Recorded command: '{cmd}'")
                if is_valid_stop_command(cmd, is_speaking=False):
                    self.speak("Understood sir, stopping.")
                elif NEGATION_REGEX.search(cmd):
                    self.speak("Understood sir, my apologies. Standing by.")
                elif ACKNOWLEDGMENT_REGEX.search(cmd):
                    self.speak("Standing by, sir.")
                else:
                    reply = self.dispatch_to_orchestrator(cmd)
                    self.speak(reply)
                    self.speech_worker.wait_until_done(timeout=8.0)
                    self.followup_until = time.time() + 6.0
            else:
                self.speak("Standing by, sir.")

    def audio_callback(self, indata, frames, time_info, status):
        """Sounddevice stream callback running in audio thread."""
        if status and self.debug:
            logger.debug(f"Audio stream status: {status}")
        if self.mic_muted:
            return
        self.audio_queue.put(indata.copy())

    def _heartbeat_loop(self):
        """Write periodic daemon telemetry to data/daemon_heartbeat.json."""
        while self.running:
            try:
                payload = {
                    "pid": os.getpid(),
                    "timestamp": time.time(),
                    "uptimeSec": int(time.time() - self.start_time),
                    "micName": self.mic_name,
                    "micMuted": self.mic_muted,
                    "speaking": self.is_speaking,
                    "lastSttMs": self.last_stt_ms,
                    "lastApiMs": self.last_api_ms,
                    "commandCount": self.command_count,
                }
                with open(HEARTBEAT_PATH, "w", encoding="utf-8") as hf:
                    json.dump(payload, hf)
            except Exception:
                pass
            time.sleep(10)

    def _proactive_monitor_loop(self):
        """Proactive background watchdog for low battery alerts using Win32 GetSystemPowerStatus."""
        class SYSTEM_POWER_STATUS(ctypes.Structure):
            _fields_ = [
                ("ACLineStatus", ctypes.c_byte),
                ("BatteryFlag", ctypes.c_byte),
                ("BatteryLifePercent", ctypes.c_byte),
                ("SystemStatusFlag", ctypes.c_byte),
                ("BatteryLifeTime", ctypes.c_ulong),
                ("BatteryFullLifeTime", ctypes.c_ulong),
            ]

        alerted_low = False
        while self.running:
            try:
                status = SYSTEM_POWER_STATUS()
                if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(status)):
                    pct = int(status.BatteryLifePercent)
                    ac_online = int(status.ACLineStatus) == 1
                    if not ac_online and 0 < pct <= 20 and not alerted_low:
                        alerted_low = True
                        logger.info(f"[PROACTIVE ALERT]: Low battery detected ({pct}%).")
                        self.speak(f"Sir, your laptop battery is down to {pct} percent. Please connect your charger.")
                    elif ac_online or pct > 25:
                        alerted_low = False
            except Exception:
                pass
            time.sleep(120)

    def run(self):
        """Main listening loop with full-duplex barge-in support."""
        self.running = True
        with open(PID_PATH, "w") as f:
            f.write(str(os.getpid()))

        threading.Thread(target=self._heartbeat_loop, name="DaemonHeartbeat", daemon=True).start()
        threading.Thread(target=self._proactive_monitor_loop, name="ProactiveMonitor", daemon=True).start()

        logger.info("=" * 60)
        logger.info("ULTRON Autonomous Background Voice Daemon Starting...")
        logger.info(f"PID: {os.getpid()} | Python: {sys.version.split()[0]}")
        logger.info("=" * 60)

        # 0. Start Floating JARVIS HUD & System Tray
        if self.hud:
            self.hud.start()

        # 1. Start Background Speech Worker
        self.speech_worker.start()

        # 2. Initialize Whisper
        self.init_whisper()

        # 3. Select Microphone
        self.mic_index = self.find_best_microphone()
        self.calibrate_ambient()

        # 4. Startup Greeting via TTS
        self.speak("Ultron background systems online, sir. Standing by.")
        self.speech_worker.wait_until_done(timeout=6.0)
        time.sleep(0.4)  # Let acoustic reverberation settle before opening listening stream

        # 5. Continuous audio listening loop with dynamic auto-reconnect for Bluetooth Buds/Headsets
        while self.running:
            self.mic_index = self.find_best_microphone()
            self.calibrate_ambient()
            ring_buffer = []  # Ring buffer to preserve pre-speech audio (~0.8s)
            max_ring = 8
            in_speech = False
            pending_speech_blocks = 0
            speech_frames = []
            silence_blocks = 0
            silence_limit = 4  # 400ms silence ends speech naturally without delay

            try:
                stream = sd.InputStream(
                    samplerate=self.sample_rate,
                    channels=1,
                    dtype='float32',
                    device=self.mic_index,
                    blocksize=self.block_size,
                    callback=self.audio_callback
                )

                with stream:
                    logger.info(f"[READY] Listening continuously via device {self.mic_index} ('{self.mic_name}', Barge-in enabled)...")
                    last_device_scan = time.time()
                    while self.running:
                        try:
                            block = self.audio_queue.get(timeout=0.2)
                        except queue.Empty:
                            # Periodic scan every 6 seconds to see if Bluetooth earbuds connected or disconnected
                            if time.time() - last_device_scan > 6.0:
                                last_device_scan = time.time()
                                best_now = self.find_best_microphone(silent=True)
                                if best_now != self.mic_index:
                                    logger.info(f"[DEVICE SWITCH]: Audio device change detected ({self.mic_index} -> {best_now}). Switching...")
                                    break
                            continue

                        rms = float(np.sqrt(np.mean(block**2)))
                        peak = float(np.max(np.abs(block)))

                        # Dynamic speech thresholds: elevated during speech to resist speaker bleed
                        if self.is_speaking:
                            speech_rms_start = max(0.0280, self.ambient_rms * 8.0)
                            speech_peak_start = max(0.0800, self.ambient_rms * 20.0)
                            speech_rms_cont = max(0.0150, self.ambient_rms * 4.0)
                            speech_peak_cont = max(0.0500, self.ambient_rms * 10.0)
                        else:
                            if not in_speech:
                                # Smoothly track ambient room noise floor without being skewed by speech
                                self.ambient_rms = min(self.ambient_rms * 0.95 + min(rms, 0.0030) * 0.05, 0.0050)
                            speech_rms_start = max(0.0070, self.ambient_rms * 3.5)
                            speech_peak_start = max(0.0350, self.ambient_rms * 8.0)
                            speech_rms_cont = max(0.0040, self.ambient_rms * 2.0)
                            speech_peak_cont = max(0.0200, self.ambient_rms * 5.0)

                        if not in_speech:
                            if rms > speech_rms_start and peak > speech_peak_start:
                                pending_speech_blocks += 1
                                ring_buffer.append(block)
                                if pending_speech_blocks >= 2:
                                    in_speech = True
                                    speech_frames = list(ring_buffer)
                                    silence_blocks = 0
                                    pending_speech_blocks = 0
                            else:
                                pending_speech_blocks = 0
                                ring_buffer.append(block)
                                if len(ring_buffer) > max_ring:
                                    ring_buffer.pop(0)
                        else:
                            speech_frames.append(block)
                            if rms > speech_rms_cont and peak > speech_peak_cont:
                                silence_blocks = 0
                            else:
                                silence_blocks += 1

                            # End of utterance detection: 400ms pause or 4.0s maximum cap
                            if silence_blocks >= silence_limit or len(speech_frames) >= 40:
                                in_speech = False
                                silence_blocks = 0
                                pending_speech_blocks = 0
                                if len(speech_frames) >= 4:  # At least 400ms (avoids clicks/pops)
                                    audio_data = np.concatenate(speech_frames, axis=0).flatten()
                                    utterance_rms = float(np.sqrt(np.mean(audio_data**2)))
                                    self.process_utterance(audio_data, utterance_rms)
                                speech_frames = []
                                ring_buffer.clear()
                                # Drain queue of any buffered audio during processing/TTS
                                while not self.audio_queue.empty():
                                    try:
                                        self.audio_queue.get_nowait()
                                    except queue.Empty:
                                        break

            except Exception as e:
                logger.warning(f"Audio stream on device {self.mic_index} encountered error: {e}. Re-detecting audio devices in 2s...")
                time.sleep(2.0)


def main():
    parser = argparse.ArgumentParser(description="Ultron Background Voice Daemon")
    parser.add_argument("--debug", action="store_true", help="Print debug logs to console")
    parser.add_argument("--test-mic", action="store_true", help="Test microphone and print RMS levels")
    parser.add_argument("--test-tts", action="store_true", help="Test Windows SAPI TTS voice")
    args = parser.parse_args()

    daemon = VoiceDaemon(debug=args.debug)

    if args.test_tts:
        print("[*] Testing Windows SAPI TTS...")
        daemon.speak("Ultron background voice module operational, sir. How may I assist you today?")
        print("[OK] TTS test complete.")
        return

    if args.test_mic:
        print("[*] Scanning audio devices...")
        mic_idx = daemon.find_best_microphone()
        print(f"[*] Testing microphone on device {mic_idx} for 3 seconds...")
        rec = sd.rec(int(16000 * 3), samplerate=16000, channels=1, dtype='float32', device=mic_idx)
        sd.wait()
        rms = float(np.sqrt(np.mean(rec**2)))
        print(f"[OK] Recording complete. RMS Energy: {rms:.6f}")
        return

    try:
        daemon.run()
    except KeyboardInterrupt:
        logger.info("Daemon stopped by user.")
    except BaseException as e:
        import traceback
        tb = traceback.format_exc()
        logger.critical(f"FATAL EXCEPTION: {e}\n{tb}")
        with open(os.path.join(DATA_DIR, "ultron_crash.log"), "w", encoding="utf-8") as f:
            f.write(f"Exception: {e}\n{tb}\n")
    finally:
        logger.info("Daemon process exiting.")
        if os.path.exists(PID_PATH):
            try:
                os.remove(PID_PATH)
            except Exception:
                pass


if __name__ == "__main__":
    main()
