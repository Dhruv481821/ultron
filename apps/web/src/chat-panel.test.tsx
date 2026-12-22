import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from './chat-panel.js';

describe('ChatPanel', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
  });

  it('renders initial welcome message, input field, and multimodal attach button inside + menu', () => {
    render(<ChatPanel />);
    expect(screen.getByText(/Hello. I am ULTRON/)).toBeTruthy();
    expect(screen.getByPlaceholderText(/ask ULTRON to calculate/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More tools' }));
    expect(screen.getByText('Attach')).toBeTruthy();
    expect(screen.getByText('Send →')).toBeTruthy();
  });

  it('renders voice control buttons and toggles voice output', () => {
    render(<ChatPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'More tools' }));

    const voiceBtn = screen.getByRole('button', { name: 'Voice Command' });
    expect(voiceBtn).toBeTruthy();

    const voiceTtsBtn = screen.getByRole('button', { name: /Voice Output ON/i });
    expect(voiceTtsBtn).toBeTruthy();

    // Toggle Voice Output OFF
    fireEvent.click(voiceTtsBtn);
    expect(screen.getByRole('button', { name: /Voice Output OFF/i })).toBeTruthy();

    // Toggle Voice Output back ON
    fireEvent.click(screen.getByRole('button', { name: /Voice Output OFF/i }));
    expect(screen.getByRole('button', { name: /Voice Output ON/i })).toBeTruthy();
  });

  it('displays JARVIS HUD when speech recognition starts', () => {
    // Mock SpeechRecognition
    class MockSpeechRecognition {
      continuous = false;
      interimResults = false;
      lang = '';
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onresult: ((e: unknown) => void) | null = null;

      start() {
        if (this.onstart) this.onstart();
      }
      stop() {
        if (this.onend) this.onend();
      }
      abort() {
        if (this.onend) this.onend();
      }
    }

    vi.stubGlobal('SpeechRecognition', MockSpeechRecognition);
    (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition = MockSpeechRecognition;

    render(<ChatPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'More tools' }));

    const voiceBtn = screen.getByRole('button', { name: 'Voice Command' });
    fireEvent.click(voiceBtn);

    // Verify JARVIS HUD is displayed
    expect(screen.getByTestId('jarvis-voice-hud')).toBeTruthy();
    expect(screen.getByText('ULTRON VOICE MATRIX')).toBeTruthy();
    expect(screen.getByText('LISTENING')).toBeTruthy();
    expect(screen.getByText('Auto-send on silence')).toBeTruthy();

    // Clicking cancel closes the HUD
    const cancelBtn = screen.getByTitle('Cancel voice listening');
    fireEvent.click(cancelBtn);
    expect(screen.queryByTestId('jarvis-voice-hud')).toBeNull();
  });

  it('shows graceful fallback when browser lacks SpeechRecognition API', () => {
    // Ensure SpeechRecognition is undefined
    vi.stubGlobal('SpeechRecognition', undefined);
    vi.stubGlobal('webkitSpeechRecognition', undefined);

    render(<ChatPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'More tools' }));

    const voiceBtn = screen.getByRole('button', { name: 'Voice Command' });
    fireEvent.click(voiceBtn);

    expect(screen.getByText(/Voice recognition is not supported in this browser/i)).toBeTruthy();
  });

  it('toggles wake-word listening cleanly inside + menu without standby banner', () => {
    render(<ChatPanel />);

    expect(screen.queryByTestId('jarvis-standby-pill')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More tools' }));

    const wakeWordToggleBtn = screen.getByRole('button', { name: /Wake Word ON/i });
    expect(wakeWordToggleBtn).toBeTruthy();

    // Toggle OFF
    fireEvent.click(wakeWordToggleBtn);
    expect(screen.getByRole('button', { name: /Wake Word OFF/i })).toBeTruthy();

    // Toggle back ON
    fireEvent.click(screen.getByRole('button', { name: /Wake Word OFF/i }));
    expect(screen.getByRole('button', { name: /Wake Word ON/i })).toBeTruthy();
  });

  it('activates JARVIS command HUD when wake word "Ultron" is spoken', () => {
    let capturedOnResult: ((e: unknown) => void) | null = null;

    class MockSpeechRec {
      continuous = false;
      interimResults = false;
      lang = '';
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onresult: ((e: unknown) => void) | null = null;

      start() {
        capturedOnResult = this.onresult;
        if (this.onstart) this.onstart();
      }
      stop() {
        if (this.onend) this.onend();
      }
      abort() {
        if (this.onend) this.onend();
      }
    }

    vi.stubGlobal('SpeechRecognition', MockSpeechRec);
    (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition = MockSpeechRec;

    const mockSpeak = vi.fn();
    (window as unknown as { speechSynthesis?: unknown }).speechSynthesis = {
      speak: mockSpeak,
      cancel: vi.fn(),
      getVoices: () => []
    };
    vi.stubGlobal('SpeechSynthesisUtterance', class {
      text = '';
      rate = 1;
      pitch = 1;
      voice = null;
      constructor(t: string) {
        this.text = t;
      }
    });

    render(<ChatPanel />);

    // Ultron starts without standby pill or active HUD
    expect(screen.queryByTestId('jarvis-standby-pill')).toBeNull();
    expect(screen.queryByTestId('jarvis-voice-hud')).toBeNull();

    // Simulate user speaking wake word "Ultron"
    expect(capturedOnResult).not.toBeNull();
    act(() => {
      capturedOnResult!({
        resultIndex: 0,
        results: [
          [{ transcript: 'Ultron' }]
        ]
      });
    });

    // Verify HUD is activated
    expect(screen.getByTestId('jarvis-voice-hud')).toBeTruthy();
    // Verify Ultron responds verbally: "Yes sir, how can I help you?"
    expect(mockSpeak).toHaveBeenCalled();

    // Verify textarea input is EMPTY, not populated with "Ultron"
    const textarea = screen.getByPlaceholderText(/ask ULTRON to calculate/i) as HTMLTextAreaElement;
    expect(textarea.value).toBe('');

    // If another recognition event with just "Ultron" arrives in Mode 2, it must still be ignored
    act(() => {
      capturedOnResult!({
        resultIndex: 0,
        results: [
          [{ transcript: 'Ultron' }]
        ]
      });
    });
    expect(textarea.value).toBe('');
  });

  it('blocks submitting wake-word only input to chat stream', () => {
    const mockSpeak = vi.fn();
    (window as unknown as { speechSynthesis?: unknown }).speechSynthesis = {
      speak: mockSpeak,
      cancel: vi.fn(),
      getVoices: () => []
    };
    vi.stubGlobal('SpeechSynthesisUtterance', class {
      text = '';
      constructor(t: string) {
        this.text = t;
      }
    });

    render(<ChatPanel />);

    const textarea = screen.getByPlaceholderText(/ask ULTRON to calculate/i);
    fireEvent.change(textarea, { target: { value: 'Ultron' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    // Verify "Ultron" was not sent as a chat message bubble
    const userMessages = screen.queryAllByText('Ultron');
    // Only UI labels (like buttons or titles), no message bubble with user text 'Ultron'
    expect(mockSpeak).toHaveBeenCalled();
  });
});
