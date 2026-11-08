import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from './chat-panel.js';

describe('ChatPanel', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('renders initial welcome message, input field, and multimodal attach button', () => {
    render(<ChatPanel />);
    expect(screen.getByText(/Hello. I am ULTRON/)).toBeTruthy();
    expect(screen.getByPlaceholderText(/ask ULTRON to calculate/i)).toBeTruthy();
    expect(screen.getByText('Attach')).toBeTruthy();
    expect(screen.getByText('Send →')).toBeTruthy();
  });
});
