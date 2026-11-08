import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlanPanel } from './plan-panel.js';

describe('PlanPanel component (ADR-031)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders header, quick launch form, and empty state', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ plans: [] })
    } as Response);

    render(<PlanPanel apiBaseUrl="http://localhost:3000" apiToken="test-token" />);

    expect(await screen.findByText(/Autonomous Multi-Step Planning \(ADR-031\)/i)).toBeTruthy();
    expect(screen.getByPlaceholderText(/Analyze system metrics/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Launch Workflow/i })).toBeTruthy();
    expect(screen.getByText(/No multi-step workflows executed yet/i)).toBeTruthy();
  });

  it('renders plans list and steps timeline when plans exist', async () => {
    const mockPlan = {
      planId: 'plan-123',
      goal: 'Compute hash metrics',
      status: 'completed',
      startedAt: '2026-11-04T08:00:00Z',
      completedAt: '2026-11-04T08:00:02Z',
      currentStepIndex: 1,
      steps: [
        {
          id: 'step-1',
          index: 0,
          description: 'Evaluate system telemetry',
          toolName: 'system.dateTime',
          parameters: {},
          riskClass: 'GREEN',
          status: 'completed',
          result: { iso: '2026-11-04T08:00:00Z' }
        }
      ]
    };

    vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ plans: [mockPlan] })
    } as Response);

    render(<PlanPanel apiBaseUrl="http://localhost:3000" apiToken="test-token" />);

    expect(await screen.findByText('Compute hash metrics')).toBeTruthy();
    expect(screen.getByText(/COMPLETED/i)).toBeTruthy();
    expect(screen.getByText(/Evaluate system telemetry/i)).toBeTruthy();
  });
});
