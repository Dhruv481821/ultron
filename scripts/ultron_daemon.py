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
import time
import queue
import logging
import argparse
import threading
import winsound
import numpy as np

# Set project paths
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
DATA_DIR = os.path.join(PROJECT_ROOT, "data")
TOKEN_PATH = os.path.join(DATA_DIR, "api-token")
LOG_PATH = os.path.join(DATA_DIR, "ultron_daemon.log")
PID_PATH = os.path.join(DATA_DIR, "ultron_daemon.pid")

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


# Wake word regex matching variants (including common Whisper phonetic mishearings)
WAKE_REGEX = re.compile(
    r'\b('
    r'ultron|altron|alltron|eltron|ultra|oldtron|old\s*tron|'
    r'will\s*turn|i\s*will\s*turn|we\s*will\s*turn|you\s*turn|'
    r'all\s*turn|all\s*right\s*turn|are\s*you\s*drawn|are\s*you\s*down|'
    r'i\s*drown|i\s*will\s*draw|hold\s*on\s*turn|whole\s*turn|'
    r'hey\s*ultron|hi\s*ultron|ok\s*ultron|hello\s*ultron'
    r')\b',
    re.IGNORECASE
)

# Common direct assistant commands that can execute even if wake word was mumbled
DIRECT_COMMAND_REGEX = re.compile(
    r'\b('
    r'what\s+is\s+my\s+name|'
    r'what\s+time\s+is\s+it|'
    r'what\s+is\s+the\s+time|'
    r'battery\s+level|battery\s+percentage|what\s+is\s+my\s+battery|'
    r'open\s+chrome|'
    r'open\s+notepad|'
    r'open\s+vs\s*code|open\s+code|'
    r'open\s+calculator(\s+(and\s+)?(add|calculate|compute)\s+.+)?|'
    r'open\s+downloads|open\s+documents|'
    r'open\s+antigravity|'
    r'open\s+browser|'
    r'open\s+youtube|'
    r'close\s+chrome|close\s+notepad|close\s+calculator|'
    r'lock\s+(my\s+)?(laptop|screen|workstation)|'
    r'play\s+.+|'
    r'listen\s+to\s+.+|'
    r'add\s+[0-9]+|'
    r'calculate\s+.+|'
    r'[0-9]+(?:\.[0-9]+)?\s*[\+\-\*\/\^%]\s*[0-9]+|'
    r'(?:one|two|three|four|five|six|seven|eight|nine|ten|[0-9]+)\s+(?:plus|minus|times|multiplied\s+by|divided\s+by)\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|[0-9]+)'
    r')\b',
    re.IGNORECASE
)


class VoiceDaemon:
    def __init__(self, debug=False):
        self.debug = debug
        self.running = False
        self.is_speaking = False
        self.audio_queue = queue.Queue()
        self.whisper_model = None
        self.mic_index = None
        self.api_token = self._read_api_token()
        self.api_url = "http://127.0.0.1:3000/v1/orchestrate"
        self.sample_rate = 16000
        self.block_size = 1600  # 100ms per block at 16000Hz
        self.ambient_rms = 0.005
        self.conversation_id = "jarvis-daemon-session"

    def _read_api_token(self) -> str:
        if os.path.exists(TOKEN_PATH):
            try:
                with open(TOKEN_PATH, "r", encoding="utf-8") as f:
                    return f.read().strip()
            except Exception as e:
                logger.warning(f"Could not read API token from {TOKEN_PATH}: {e}")
        return ""

    def find_best_microphone(self) -> int:
        """Find the real laptop physical microphone, avoiding Stereo Mix."""
        devices = sd.query_devices()
        logger.info(f"Scanning {len(devices)} audio devices for microphone...")
        candidates = []
        for idx, d in enumerate(devices):
            if d['max_input_channels'] > 0:
                name = d['name'].lower()
                if "stereo mix" in name:
                    continue
                if "microphone" in name or "mic array" in name:
                    candidates.append((idx, d['name'], d['hostapi']))

        logger.info(f"Microphone candidates found: {candidates}")

        # Try opening each candidate to test compatibility
        for idx, name, hostapi in candidates:
            try:
                rec = sd.rec(int(self.sample_rate * 0.1), samplerate=self.sample_rate,
                             channels=1, dtype='float32', device=idx)
                sd.wait()
                logger.info(f"[OK] Selected active microphone: Device {idx} - '{name}' (HostAPI {hostapi})")
                return idx
            except Exception as e:
                logger.debug(f"Device {idx} failed test: {e}")

        # Fallback to system default input
        default_in = sd.default.device[0]
        logger.warning(f"No dedicated microphone passed; falling back to default device {default_in}")
        return default_in

    def clean_text_for_speech(self, text: str) -> str:
        """Strip markdown, links, and code blocks for smooth natural TTS."""
        if not text:
            return ""
        # Remove code blocks
        text = re.sub(r'```[\s\S]*?```', '', text)
        text = re.sub(r'`([^`]+)`', r'\1', text)
        # Remove markdown links [label](url) -> label
        text = re.sub(r'\[([^\]]+)\]\([^\)]+\)', r'\1', text)
        # Remove headers, bullets, bold, italic
        text = re.sub(r'[*_~#>]', '', text)
        text = re.sub(r'^\s*[-+]\s+', '', text, flags=re.MULTILINE)
        # Normalize whitespace
        text = re.sub(r'\s+', ' ', text).strip()
        return text

    def speak(self, text: str, acknowledge_first=False):
        """Speak text aloud using native Windows SAPI (Microsoft David)."""
        clean_text = self.clean_text_for_speech(text)
        if not clean_text:
            return

        logger.info(f"Ultron Speaking: {clean_text}")
        self.is_speaking = True
        try:
            pythoncom.CoInitialize()
            speaker = win32com.client.Dispatch("SAPI.SpVoice")
            # Select David voice if available
            voices = speaker.GetVoices()
            for i in range(voices.Count):
                v = voices.Item(i)
                if "david" in v.GetDescription().lower():
                    speaker.Voice = v
                    break
            speaker.Rate = 1  # Crisp, slightly energetic pace
            speaker.Volume = 100
            speaker.Speak(clean_text)
            pythoncom.CoUninitialize()
        except Exception as e:
            logger.error(f"SAPI Speak error: {e}")
        finally:
            # Short cooldown so microphone doesn't capture speaker echo
            time.sleep(0.35)
            # Clear any buffered audio captured during speech
            while not self.audio_queue.empty():
                try:
                    self.audio_queue.get_nowait()
                except queue.Empty:
                    break
            self.is_speaking = False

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
        """Load quantized tiny.en Whisper model onto CPU (safe, ultra-low latency)."""
        logger.info("Initializing offline Whisper engine (tiny.en, int8)...")
        # Python 3.14 on Windows lacks standalone cublas64_12.dll; CPU int8 executes in ~150ms with zero DLL dependencies.
        self.whisper_model = WhisperModel("tiny.en", device="cpu", compute_type="int8", cpu_threads=4)
        logger.info("[OK] Whisper engine initialized successfully on CPU (4 threads, int8).")

    def transcribe_audio(self, audio_data: np.ndarray) -> str:
        """Transcribe float32 16kHz audio array with peak normalization and phonetic priming."""
        if len(audio_data) < self.sample_rate * 0.3:
            return ""
        rms = float(np.sqrt(np.mean(audio_data**2)))
        peak = float(np.max(np.abs(audio_data)))
        # Guard against background hiss or digital noise hallucinations
        if rms < 0.00035 or peak < 0.003:
            return ""
        try:
            # Peak normalize to standard speech volume to boost low mic sensitivity
            peak = float(np.max(np.abs(audio_data)))
            if peak > 0.0001:
                norm_audio = (audio_data / peak) * 0.85
            else:
                norm_audio = audio_data

            segments, info = self.whisper_model.transcribe(
                norm_audio,
                beam_size=1,
                best_of=1,
                temperature=0.0,
                without_timestamps=True,
                language="en",
                condition_on_previous_text=False,
                initial_prompt="Ultron, hey Ultron, Ultron assistant, yes sir, open chrome, open notepad, open youtube, what time is it, what is my name, battery level, 10 plus 2, 25 times 4, 25 multiplied by 4, calculate, add, multiply, divide, 50 plus 50."
            )
            text = " ".join([s.text for s in segments]).strip()
            return text
        except Exception as e:
            logger.error(f"Transcription error: {e}")
            return ""

    def dispatch_to_orchestrator(self, prompt: str) -> str:
        """Send command to Ultron Fastify orchestrator and return paragraph reply."""
        logger.info(f"Dispatching prompt to orchestrator: '{prompt}'")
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
            with httpx.Client(timeout=30.0) as client:
                res = client.post(self.api_url, json=payload, headers=headers)
                if res.status_code == 200:
                    data = res.json()
                    reply = data.get("reply", "")
                    logger.info(f"Orchestrator reply: {reply}")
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

    def record_command_utterance(self, timeout_sec=6.5, silence_sec=0.45) -> str:
        """Listen actively for a voice command utterance after wake word."""
        self.play_listen_chime()
        logger.info(f"Listening for command (timeout={timeout_sec}s)...")

        # Drain old queue frames
        while not self.audio_queue.empty():
            try:
                self.audio_queue.get_nowait()
            except queue.Empty:
                break

        frames = []
        speech_started = False
        start_time = time.time()
        last_speech_time = time.time()
        silence_threshold = max(0.0006, self.ambient_rms * 1.6)

        while time.time() - start_time < timeout_sec:
            try:
                block = self.audio_queue.get(timeout=0.1)
            except queue.Empty:
                continue

            rms = float(np.sqrt(np.mean(block**2)))

            if rms > silence_threshold:
                speech_started = True
                last_speech_time = time.time()
                frames.append(block)
            elif speech_started:
                frames.append(block)
                # Check for end of speech
                if time.time() - last_speech_time > silence_sec:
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

    def audio_callback(self, indata, frames, time_info, status):
        """Sounddevice stream callback running in audio thread."""
        if status and self.debug:
            logger.debug(f"Audio stream status: {status}")
        if not self.is_speaking:
            self.audio_queue.put(indata.copy())

    def run(self):
        """Main listening loop."""
        self.running = True
        with open(PID_PATH, "w") as f:
            f.write(str(os.getpid()))

        logger.info("=" * 60)
        logger.info("ULTRON Autonomous Background Voice Daemon Starting...")
        logger.info(f"PID: {os.getpid()} | Python: {sys.version.split()[0]}")
        logger.info("=" * 60)

        # 1. Initialize Whisper
        self.init_whisper()

        # 2. Select Microphone
        self.mic_index = self.find_best_microphone()

        # 3. Startup Greeting via TTS
        self.speak("Ultron background systems online, sir. Standing by.")

        # 4. Open audio input stream
        ring_buffer = []  # Ring buffer to preserve pre-speech audio (~0.4s)
        max_ring = 4
        in_speech = False
        speech_frames = []
        silence_blocks = 0
        silence_limit = 4  # 400ms silence ends speech (sub-second fast response)

        stream = sd.InputStream(
            samplerate=self.sample_rate,
            channels=1,
            dtype='float32',
            device=self.mic_index,
            blocksize=self.block_size,
            callback=self.audio_callback
        )

        with stream:
            logger.info("[READY] Listening continuously for wake word 'Ultron'...")
            while self.running:
                try:
                    block = self.audio_queue.get(timeout=0.2)
                except queue.Empty:
                    continue

                if self.is_speaking:
                    ring_buffer.clear()
                    speech_frames.clear()
                    in_speech = False
                    continue

                rms = float(np.sqrt(np.mean(block**2)))

                # Update adaptive ambient noise floor during quiet periods
                if not in_speech:
                    self.ambient_rms = self.ambient_rms * 0.98 + rms * 0.02
                    wake_threshold = max(0.0006, self.ambient_rms * 1.8)
                else:
                    wake_threshold = max(0.0004, self.ambient_rms * 1.4)

                if rms > wake_threshold:
                    if not in_speech:
                        in_speech = True
                        speech_frames = list(ring_buffer)
                        speech_frames.append(block)
                        silence_blocks = 0
                    else:
                        speech_frames.append(block)
                        silence_blocks = 0
                else:
                    if in_speech:
                        speech_frames.append(block)
                        silence_blocks += 1

                        # Utterance complete
                        if silence_blocks >= silence_limit or len(speech_frames) >= 50: # ~5s max
                            in_speech = False
                            silence_blocks = 0
                            audio_data = np.concatenate(speech_frames, axis=0).flatten()
                            speech_frames = []

                            # Transcribe
                            transcribed = self.transcribe_audio(audio_data)
                            if transcribed:
                                logger.info(f"Heard: '{transcribed}' (RMS: {rms:.4f})")
                                wake_match, embedded_cmd = self.extract_command_after_wake(transcribed)

                                if wake_match:
                                    logger.info(f"[WAKE WORD DETECTED]: '{wake_match}'")
                                    self.play_wake_chime()

                                    # Case A: User said "Ultron <command>" all in one sentence
                                    words = embedded_cmd.strip().split()
                                    if len(words) >= 2:
                                        logger.info(f"Direct command detected: '{embedded_cmd}'")
                                        reply = self.dispatch_to_orchestrator(embedded_cmd)
                                        self.speak(reply)
                                    else:
                                        # Case B: User called "Ultron" to wake him up
                                        self.speak("Yes sir, how can I help you?")
                                        cmd = self.record_command_utterance(timeout_sec=7.5)
                                        if cmd:
                                            logger.info(f"Recorded command: '{cmd}'")
                                            reply = self.dispatch_to_orchestrator(cmd)
                                            self.speak(reply)
                                        else:
                                            self.speak("Standing by, sir.")
                                elif DIRECT_COMMAND_REGEX.search(transcribed):
                                    logger.info(f"[DIRECT QUERY DETECTED]: '{transcribed}'")
                                    self.play_wake_chime()
                                    reply = self.dispatch_to_orchestrator(transcribed)
                                    self.speak(reply)

                            # Reset ring buffer
                            ring_buffer.clear()
                    else:
                        # Keep rolling pre-speech buffer
                        ring_buffer.append(block)
                        if len(ring_buffer) > max_ring:
                            ring_buffer.pop(0)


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
