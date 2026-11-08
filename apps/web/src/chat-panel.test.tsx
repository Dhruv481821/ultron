import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

  it('renders initial welcome message, input field, and multimodal attach button', () => {
    render(<ChatPanel />);
    expect(screen.getByText(/Hello. I am ULTRON/)).toBeTruthy();
    expect(screen.getByPlaceholderText(/ask ULTRON to calculate/i)).toBeTruthy();
    expect(screen.getByText('Attach')).toBeTruthy();
    expect(screen.getByText('Send →')).toBeTruthy();
  });

  it('renders voice control buttons and toggles voice output', () => {
    render(<ChatPanel />);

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

    const voiceBtn = screen.getByRole('button', { name: 'Voice Command' });
    fireEvent.click(voiceBtn);

    expect(screen.getByText(/Voice recognition is not supported in this browser/i)).toBeTruthy();
  });
});
