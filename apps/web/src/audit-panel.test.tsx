import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AuditVerificationReport,
  ToolAuditEvent,
  ApprovalAuditEvent
} from '@ultron/contracts';
import { AuditPanel } from './audit-panel.js';

describe('AuditPanel', () => {
  const mockReport: AuditVerificationReport = {
    events: {
      valid: true,
      brokenAtIndex: null,
      reason: null
    },
    approvalEvents: {
      valid: true,
      brokenAtIndex: null,
      reason: null
    }
  };

  const mockToolEvents: ToolAuditEvent[] = [
    {
      eventId: 'ev-tool-1',
      timestampUtc: '2026-11-04T10:01:00.000Z',
      invocationId: 'inv-1234-abcd',
      toolId: 'filesystem.read_file',
      riskClassification: 'GREEN',
      policyDecision: 'ALLOW',
      approvalState: 'not_required',
      executionState: 'succeeded',
      resultClassification: 'success',
      correlationId: 'corr-1',
      actor: 'tool_runner',
      target: 'workspace/README.md',
      policyVersion: '1.0.0',
      payloadVersion: 3,
      argumentsFingerprint: 'sha256-args-fingerprint',
      payloadHash: 'sha256-payload-hash-1',
      previousEventHash: '0000000000000000000000000000000000000000000000000000000000000000',
      eventHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
    }
  ];

  const mockApprovalEvents: ApprovalAuditEvent[] = [
    {
      eventId: 'ev-app-1',
      timestampUtc: '2026-11-04T10:00:30.000Z',
      invocationId: 'inv-1234-abcd',
      toolId: 'filesystem.write_file',
      actor: 'approval_service',
      target: 'filesystem.write_file',
      policyVersion: '1.0.0',
      payloadVersion: 3,
      decision: 'granted',
      argumentsFingerprint: 'sha256-args-fingerprint',
      payloadHash: 'sha256-payload-hash-2',
      previousEventHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
      eventHash: 'b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3'
    }
  ];

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url === '/api/v1/audit/verify') {
          return Promise.resolve({
            ok: true,
            json: async () => mockReport
          });
        }
        if (url === '/api/v1/audit/events') {
          return Promise.resolve({
            ok: true,
            json: async () => ({ events: mockToolEvents })
          });
        }
        if (url === '/api/v1/audit/approvals') {
          return Promise.resolve({
            ok: true,
            json: async () => ({ approvalEvents: mockApprovalEvents })
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({}) });
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders verified audit cryptographic badge and event list', async () => {
    render(<AuditPanel />);

    await waitFor(() => {
      expect(screen.getAllByText(/HMAC-SHA256 ANCHOR INTACT/).length).toBeGreaterThan(0);
      expect(screen.getByText('filesystem.read_file')).toBeTruthy();
      expect(screen.getByText('granted')).toBeTruthy();
    });
  });

  it('toggles live stream status button', async () => {
    render(<AuditPanel />);

    await waitFor(() => {
      expect(screen.getByText(/Live Stream/)).toBeTruthy();
    });

    const liveBtn = screen.getByText(/Live Stream/);
    fireEvent.click(liveBtn);
    expect(screen.getByText(/Polling Paused/)).toBeTruthy();

    fireEvent.click(screen.getByText(/Polling Paused/));
    expect(screen.getByText(/Live Stream/)).toBeTruthy();
  });

  it('filters by category chip', async () => {
    render(<AuditPanel />);

    await waitFor(() => {
      expect(screen.getByText('filesystem.read_file')).toBeTruthy();
    });

    const approvalsChip = screen.getByRole('button', { name: /Approval Decisions/ });
    fireEvent.click(approvalsChip);

    expect(screen.queryByText('filesystem.read_file')).toBeNull();
    expect(screen.getByText('granted')).toBeTruthy();
  });

  it('opens inspector drawer on event selection displaying cryptographic proof', async () => {
    render(<AuditPanel />);

    await waitFor(() => {
      expect(screen.getByText('filesystem.read_file')).toBeTruthy();
    });

    fireEvent.click(screen.getAllByText('Details →')[0]!);

    await waitFor(() => {
      expect(screen.getByText('HMAC-SHA256 Proof')).toBeTruthy();
      expect(screen.getByText('Current Node Hash:')).toBeTruthy();
      expect(screen.getByText('Previous Node Hash (Link):')).toBeTruthy();
      expect(
        screen.getByText('a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2')
      ).toBeTruthy();
    });
  });
});
