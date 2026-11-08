import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IntegrationsPanel } from './integrations-panel.js';

describe('IntegrationsPanel Component (Target 3 & ADR-034)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const mockRoutines = [
    {
      id: 'routine-workspace-healthcheck',
      name: 'Workspace Integrity Check',
      description: 'Scans workspace directory, verifies system time, and computes memory metrics.',
      goalTemplate: 'Perform full integrity audit of workspace and system telemetry.',
      parameters: [],
      steps: [
        {
          id: 'step-1',
          description: 'Check current system clock',
          toolName: 'system.dateTime',
          parameters: {}
        }
      ],
      createdAt: '2026-11-04T08:00:00Z'
    }
  ];

  it('renders integration cards for Google, Local Model, Docker, and Routines', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/v1/auth/google/status')) {
        return {
          ok: true,
          json: async () => ({ connected: false })
        } as Response;
      }
      if (urlStr.includes('/v1/routines')) {
        return {
          ok: true,
          json: async () => ({ routines: mockRoutines })
        } as Response;
      }
      return { ok: false } as Response;
    });

    render(<IntegrationsPanel apiBaseUrl="http://localhost:3000" apiToken="test-token" />);

    expect(await screen.findByText('Integrations & Workflows Hub')).toBeTruthy();
    expect(screen.getByText('Google Workspace')).toBeTruthy();
    expect(screen.getByText('Local Inference Engine')).toBeTruthy();
    expect(screen.getByText('Docker Sandbox')).toBeTruthy();
    expect(screen.getByText('Personal Workflows & Routine Engine')).toBeTruthy();
    expect(screen.getAllByText('Workspace Integrity Check').length).toBeGreaterThanOrEqual(1);
  });

  it('displays authenticated user details when Google Workspace is connected', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/v1/auth/google/status')) {
        return {
          ok: true,
          json: async () => ({
            connected: true,
            email: 'user@ultron.internal',
            scopes: ['https://www.googleapis.com/auth/calendar.events.readonly'],
            expiresAt: '2026-11-04T18:00:00Z'
          })
        } as Response;
      }
      if (urlStr.includes('/v1/routines')) {
        return {
          ok: true,
          json: async () => ({ routines: [] })
        } as Response;
      }
      return { ok: false } as Response;
    });

    render(<IntegrationsPanel apiBaseUrl="http://localhost:3000" apiToken="test-token" />);

    expect(await screen.findByText('user@ultron.internal')).toBeTruthy();
    expect(screen.getByText('AES-256-GCM Encrypted')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Disconnect & Wipe Vault Tokens/i })).toBeTruthy();
  });

  it('triggers routine execution when Execute Routine button is clicked', async () => {
    const mockReport = {
      planId: 'plan-auto-456',
      goal: 'Perform full integrity audit of workspace',
      status: 'completed',
      steps: [
        {
          id: 'step-1',
          toolName: 'system.dateTime',
          status: 'completed'
        }
      ]
    };

    vi.spyOn(global, 'fetch').mockImplementation(async (url, _options) => {
      const urlStr = String(url);
      if (urlStr.includes('/v1/auth/google/status')) {
        return {
          ok: true,
          json: async () => ({ connected: false })
        } as Response;
      }
      if (urlStr.includes('/v1/routines/routine-workspace-healthcheck/run')) {
        return {
          ok: true,
          json: async () => mockReport
        } as Response;
      }
      if (urlStr.includes('/v1/routines')) {
        return {
          ok: true,
          json: async () => ({ routines: mockRoutines })
        } as Response;
      }
      return { ok: false } as Response;
    });

    const onOpenPlan = vi.fn();
    render(
      <IntegrationsPanel
        apiBaseUrl="http://localhost:3000"
        apiToken="test-token"
        onOpenPlan={onOpenPlan}
      />
    );

    const execBtn = await screen.findByRole('button', { name: /Execute Routine/i });
    fireEvent.click(execBtn);

    await waitFor(() => {
      expect(screen.getByText(/Latest Execution Report:/i)).toBeTruthy();
      expect(screen.getAllByText(/COMPLETED/i).length).toBeGreaterThanOrEqual(1);
      expect(onOpenPlan).toHaveBeenCalledWith('plan-auto-456');
    });
  });

  it('renders and manages scheduled automations (ADR-035)', async () => {
    const mockSchedule = {
      id: 'sched-101',
      routineId: 'routine-workspace-healthcheck',
      name: 'Hourly Integrity Daemon',
      scheduleCron: 'every 60m',
      parameters: {},
      enabled: true,
      lastRunAt: '2026-11-04T12:00:00Z',
      nextRunAt: '2026-11-04T13:00:00Z',
      lastRunStatus: 'completed',
      createdAt: '2026-11-04T11:00:00Z'
    };

    vi.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
      const urlStr = String(url);
      const method = options?.method || 'GET';

      if (urlStr.includes('/v1/auth/google/status')) {
        return { ok: true, json: async () => ({ connected: false }) } as Response;
      }
      if (urlStr.includes('/v1/routines')) {
        return { ok: true, json: async () => ({ routines: mockRoutines }) } as Response;
      }
      if (urlStr.includes('/v1/schedules/sched-101') && method === 'PATCH') {
        return {
          ok: true,
          json: async () => ({ ...mockSchedule, enabled: false })
        } as Response;
      }
      if (urlStr.includes('/v1/schedules/sched-101') && method === 'DELETE') {
        return { ok: true, json: async () => ({ deleted: true }) } as Response;
      }
      if (urlStr.includes('/v1/schedules')) {
        return { ok: true, json: async () => ({ schedules: [mockSchedule] }) } as Response;
      }
      return { ok: false } as Response;
    });

    render(<IntegrationsPanel apiBaseUrl="http://localhost:3000" apiToken="test-token" />);

    expect(await screen.findByText('Hourly Integrity Daemon')).toBeTruthy();
    expect(screen.getByText('every 60m')).toBeTruthy();
    expect(screen.getByText('ENABLED')).toBeTruthy();

    // Toggle Pause
    const pauseBtn = screen.getByRole('button', { name: /⏸ Pause/i });
    fireEvent.click(pauseBtn);

    await waitFor(() => {
      expect(screen.getByText('PAUSED')).toBeTruthy();
    });

    // Delete
    const deleteBtn = screen.getByRole('button', { name: /🗑️ Delete/i });
    fireEvent.click(deleteBtn);

    await waitFor(() => {
      expect(screen.queryByText('Hourly Integrity Daemon')).toBeNull();
    });
  });

  it('renders and manages content operations (ADR-036)', async () => {
    const mockDraft = {
      id: 'draft-201',
      title: 'v2.5 Release Notes',
      targetPlatform: 'github_release',
      contentMarkdown: '# ULTRON v2.5\n- Safe automation daemon initialized.',
      status: 'draft',
      createdAt: '2026-11-04T12:00:00Z',
      updatedAt: '2026-11-04T12:00:00Z'
    };

    const mockPreviewResult = {
      draftId: 'draft-201',
      targetPlatform: 'github_release',
      renderedMarkdown: '# ULTRON v2.5\n- Safe automation daemon initialized.',
      characterCount: 52,
      wordCount: 7,
      warnings: []
    };

    const createdDraft = {
      id: 'draft-202',
      title: 'Sprint 42 Announcement',
      targetPlatform: 'social_digest',
      contentMarkdown: 'Sprint completed.',
      status: 'draft',
      createdAt: '2026-11-04T13:00:00Z',
      updatedAt: '2026-11-04T13:00:00Z'
    };

    vi.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
      const urlStr = String(url);
      const method = options?.method || 'GET';

      if (urlStr.includes('/v1/auth/google/status')) {
        return { ok: true, json: async () => ({ connected: false }) } as Response;
      }
      if (urlStr.includes('/v1/routines')) {
        return { ok: true, json: async () => ({ routines: [] }) } as Response;
      }
      if (urlStr.includes('/v1/schedules')) {
        return { ok: true, json: async () => ({ schedules: [] }) } as Response;
      }
      if (urlStr.includes('/v1/content/drafts/draft-201/preview') && method === 'POST') {
        return { ok: true, json: async () => mockPreviewResult } as Response;
      }
      if (urlStr.includes('/v1/content/drafts/draft-201/publish') && method === 'POST') {
        return {
          status: 202,
          ok: true,
          json: async () => ({
            status: 'pending_approval',
            invocationId: 'inv-pub-999',
            message: 'Publishing requires explicit owner approval'
          })
        } as unknown as Response;
      }
      if (urlStr.includes('/v1/content/drafts') && method === 'POST') {
        return { ok: true, json: async () => ({ draft: createdDraft }) } as Response;
      }
      if (urlStr.includes('/v1/content/drafts')) {
        return { ok: true, json: async () => ({ drafts: [mockDraft] }) } as Response;
      }
      return { ok: false } as Response;
    });

    render(<IntegrationsPanel apiBaseUrl="http://localhost:3000" apiToken="test-token" />);

    expect(await screen.findByText('Social, Developer & Content Operations')).toBeTruthy();
    expect(screen.getByText('v2.5 Release Notes')).toBeTruthy();
    expect(screen.getByText('1 Drafts Stored')).toBeTruthy();

    // Preview
    const previewBtn = screen.getByRole('button', { name: /👁 Preview/i });
    fireEvent.click(previewBtn);

    await waitFor(() => {
      expect(screen.getByText(/Markdown Preview \(github_release\)/i)).toBeTruthy();
      expect(screen.getByText(/52 chars/i)).toBeTruthy();
      expect(screen.getByText(/7 words/i)).toBeTruthy();
    });

    // Attempt Publish (triggers RED approval notice)
    const publishBtn = screen.getByRole('button', { name: /🚀 Publish \(RED\)/i });
    fireEvent.click(publishBtn);

    await waitFor(() => {
      expect(
        screen.getByText(/Publication action requires owner authorization \(RED gate\)/i)
      ).toBeTruthy();
    });

    // Create a new draft
    fireEvent.change(screen.getByLabelText(/Draft Title/i), {
      target: { value: 'Sprint 42 Announcement' }
    });
    fireEvent.change(screen.getByLabelText(/Markdown Content/i), {
      target: { value: 'Sprint completed.' }
    });
    fireEvent.click(screen.getByRole('button', { name: /\+ Save Draft/i }));

    await waitFor(() => {
      expect(screen.getByText('Sprint 42 Announcement')).toBeTruthy();
    });
  });

  it('renders and manages client CRM operations (ADR-037)', async () => {
    const mockClient = {
      id: 'client-101',
      name: 'Dr. Miles Dyson',
      company: 'Cyberdyne Systems',
      stage: 'lead',
      primaryEmail: 'miles@cyberdyne.internal',
      tags: ['neural-net'],
      createdAt: '2026-11-04T10:00:00Z',
      updatedAt: '2026-11-04T10:00:00Z'
    };

    const mockReport = {
      clientId: 'client-101',
      clientName: 'Dr. Miles Dyson',
      company: 'Cyberdyne Systems',
      stage: 'lead',
      generatedAt: '2026-11-04T12:00:00Z',
      summaryMarkdown:
        '# Client Relationship & Status Report\nNeural net processor architecture review.',
      interactionCount: 2,
      recentInteractions: []
    };

    const createdClient = {
      id: 'client-102',
      name: 'John Connor',
      company: 'Tech Com',
      stage: 'active',
      primaryEmail: 'john@techcom.internal',
      tags: ['defense'],
      createdAt: '2026-11-04T12:30:00Z',
      updatedAt: '2026-11-04T12:30:00Z'
    };

    vi.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
      const urlStr = String(url);
      const method = options?.method || 'GET';

      if (urlStr.includes('/v1/auth/google/status')) {
        return { ok: true, json: async () => ({ connected: false }) } as Response;
      }
      if (urlStr.includes('/v1/routines')) {
        return { ok: true, json: async () => ({ routines: [] }) } as Response;
      }
      if (urlStr.includes('/v1/schedules')) {
        return { ok: true, json: async () => ({ schedules: [] }) } as Response;
      }
      if (urlStr.includes('/v1/content/drafts')) {
        return { ok: true, json: async () => ({ drafts: [] }) } as Response;
      }
      if (urlStr.includes('/v1/clients/client-101/report') && method === 'POST') {
        return { ok: true, json: async () => ({ report: mockReport }) } as Response;
      }
      if (urlStr.includes('/v1/clients/client-101/interactions') && method === 'POST') {
        return {
          status: 202,
          ok: true,
          json: async () => ({ status: 'pending_approval', invocationId: 'inv-crm-int-1' })
        } as unknown as Response;
      }
      if (urlStr.includes('/v1/clients/client-101') && method === 'PATCH') {
        return {
          status: 202,
          ok: true,
          json: async () => ({ status: 'pending_approval', invocationId: 'inv-crm-stage-1' })
        } as unknown as Response;
      }
      if (urlStr.includes('/v1/clients') && method === 'POST') {
        return { ok: true, json: async () => ({ client: createdClient }) } as Response;
      }
      if (urlStr.includes('/v1/clients')) {
        return { ok: true, json: async () => ({ clients: [mockClient] }) } as Response;
      }
      return { ok: false } as Response;
    });

    render(<IntegrationsPanel apiBaseUrl="http://localhost:3000" apiToken="test-token" />);

    expect(await screen.findByText('Client Workflows & CRM Engine')).toBeTruthy();
    expect(screen.getByText('Dr. Miles Dyson')).toBeTruthy();
    expect(screen.getByText('1 Clients Tracked')).toBeTruthy();

    // Generate Report
    const reportBtn = screen.getByRole('button', { name: /📊 Report/i });
    fireEvent.click(reportBtn);

    await waitFor(() => {
      expect(screen.getByText(/Neural net processor architecture review/i)).toBeTruthy();
      expect(screen.getByText(/2 interactions/i)).toBeTruthy();
    });

    // Log Note (triggers YELLOW approval notice)
    const logBtn = screen.getByRole('button', { name: /📝 Log Note \(YELLOW\)/i });
    fireEvent.click(logBtn);

    await waitFor(() => {
      expect(
        screen.getByText(/Interaction note logged and pending owner authorization \(YELLOW gate\)/i)
      ).toBeTruthy();
    });

    // Activate Client (triggers RED approval notice)
    const activateBtn = screen.getByRole('button', { name: /⭐ Activate \(RED\)/i });
    fireEvent.click(activateBtn);

    await waitFor(() => {
      expect(
        screen.getByText(/Client stage change requires owner authorization \(RED gate\)/i)
      ).toBeTruthy();
    });

    // Create New Client
    fireEvent.change(screen.getByLabelText(/Client Name/i), { target: { value: 'John Connor' } });
    fireEvent.change(screen.getByLabelText(/Company \/ Account/i), {
      target: { value: 'Tech Com' }
    });
    fireEvent.change(screen.getByLabelText(/Primary Email/i), {
      target: { value: 'john@techcom.internal' }
    });
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Client/i }));

    await waitFor(() => {
      expect(screen.getByText('John Connor')).toBeTruthy();
    });
  });

  it('connects to Sandbox Mock account when Connect Sandbox button is clicked', async () => {
    let sandboxConnected = false;
    vi.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
      const urlStr = String(url);
      const method = options?.method ?? 'GET';
      if (urlStr.includes('/v1/auth/google/sandbox') && method === 'POST') {
        sandboxConnected = true;
        return {
          ok: true,
          json: async () => ({ success: true, email: 'developer@sandbox.local' })
        } as Response;
      }
      if (urlStr.includes('/v1/auth/google/status')) {
        return {
          ok: true,
          json: async () =>
            sandboxConnected
              ? { connected: true, isMock: true, email: 'developer@sandbox.local' }
              : { connected: false, configured: false }
        } as Response;
      }
      if (
        urlStr.includes('/v1/routines') ||
        urlStr.includes('/v1/schedules') ||
        urlStr.includes('/v1/content/drafts') ||
        urlStr.includes('/v1/clients')
      ) {
        return {
          ok: true,
          json: async () => ({ routines: [], schedules: [], drafts: [], clients: [] })
        } as Response;
      }
      return { ok: false } as Response;
    });

    render(<IntegrationsPanel apiBaseUrl="http://localhost:3000" apiToken="test-token" />);

    const sandboxBtn = await screen.findByRole('button', { name: /Connect Sandbox/i });
    expect(sandboxBtn).toBeTruthy();

    fireEvent.click(sandboxBtn);

    await waitFor(() => {
      expect(screen.getByText(/● Sandbox Connected/i)).toBeTruthy();
      expect(screen.getByText(/developer@sandbox.local/i)).toBeTruthy();
    });
  });
});
