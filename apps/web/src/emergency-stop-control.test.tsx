import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmergencyStopControl } from './emergency-stop-control.js';

describe('EmergencyStopControl', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('renders system running state when stop is inactive', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          state: 'running',
          stopped: false,
          generation: 0
        })
      })
    );

    render(<EmergencyStopControl />);
    expect(await screen.findByText('SYSTEM RUNNING')).toBeTruthy();
    expect(await screen.findByText('⚠️ TRIGGER EMERGENCY STOP')).toBeTruthy();
  });

  it('renders stopped state and allows clearing when stop is active', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          state: 'stopped',
          stopped: true,
          generation: 1
        })
      })
    );

    render(<EmergencyStopControl />);
    expect(await screen.findByText('EMERGENCY STOPPED')).toBeTruthy();
    expect(await screen.findByText('Clear Emergency Stop')).toBeTruthy();
  });
});
