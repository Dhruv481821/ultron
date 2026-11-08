import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from './chat-panel.js';

describe('ChatPanel', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('renders initial welcome message and input field', () => {
    render(<ChatPanel />);
    expect(screen.getByText(/Hello. I am ULTRON/)).toBeTruthy();
    expect(screen.getByPlaceholderText(/Ask ULTRON to calculate/)).toBeTruthy();
    expect(screen.getByText('Send →')).toBeTruthy();
  });
});
