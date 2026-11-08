import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createEphemeralAuditKey } from '../src/security/audit-key.js';
import type { ClientRecordV1 } from '@ultron/contracts';

describe('Consented Client Workflows & CRM HTTP Endpoints (ADR-037)', () => {
  const auditKey = createEphemeralAuditKey();
  const apiToken = 'a'.repeat(43);

  function getTestApp() {
    return buildApp(
      {
        host: '127.0.0.1',
        port: 0,
        databasePath: ':memory:',
        workspaceDir: process.cwd(),
        apiTokenPath: ':memory:',
        allowedOrigins: ['http://localhost:5173'],
        allowedHosts: ['127.0.0.1', 'localhost'],
        llmProvider: 'mock',
        logLevel: 'silent',
        enableBrowser: false,
        browserReviewToken: '',
        approvalTtlMs: 30_000
      },
      {
        apiToken,
        auditKey
      }
    );
  }

  it('manages client records, interaction logging, report generation, and gated updates', async () => {
    const ultron = getTestApp();

    // 1. Initial list of clients is empty
    const listRes1 = await ultron.app.inject({
      method: 'GET',
      url: '/v1/clients',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(listRes1.statusCode).toBe(200);
    expect(listRes1.json().clients).toHaveLength(0);

    // 2. Create client via POST /v1/clients
    const createRes = await ultron.app.inject({
      method: 'POST',
      url: '/v1/clients',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {
        name: 'Sarah Connor',
        company: 'Resistance Tech',
        stage: 'lead',
        primaryEmail: 'sarah@resistance.internal',
        phone: '+1-555-0199',
        notes: 'Critical defense engineering partnership.',
        tags: ['defense', 'autonomous-systems']
      }
    });
    expect(createRes.statusCode).toBe(201);
    const client = createRes.json().client as ClientRecordV1;
    expect(client.id).toMatch(/^client-/);
    expect(client.name).toBe('Sarah Connor');
    expect(client.company).toBe('Resistance Tech');
    expect(client.stage).toBe('lead');
    expect(client.tags).toContain('defense');

    // 3. Get client by ID via GET /v1/clients/:id
    const getRes = await ultron.app.inject({
      method: 'GET',
      url: `/v1/clients/${client.id}`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().client.name).toBe('Sarah Connor');
    expect(getRes.json().interactions).toHaveLength(0);

    // 4. Log interaction (YELLOW risk) -> returns 202 pending approval
    const logRes = await ultron.app.inject({
      method: 'POST',
      url: `/v1/clients/${client.id}/interactions`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {
        type: 'meeting',
        summary: 'Introductory alignment call on autonomous guardrails and policy enforcement.',
        followUpDate: '2026-11-20'
      }
    });
    expect(logRes.statusCode).toBe(202);
    const pendingLog = logRes.json();
    expect(pendingLog.status).toBe('pending_approval');
    expect(pendingLog.invocationId).toBeDefined();

    // 5. Approve interaction logging via POST /v1/approvals
    const approveLogRes = await ultron.app.inject({
      method: 'POST',
      url: '/v1/approvals',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {
        invocationId: pendingLog.invocationId
      }
    });
    expect(approveLogRes.statusCode).toBe(200);
    expect(approveLogRes.json().status).toBe('granted');

    // 6. Verify interaction appears in GET /v1/clients/:id
    const getAfterLog = await ultron.app.inject({
      method: 'GET',
      url: `/v1/clients/${client.id}`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(getAfterLog.statusCode).toBe(200);
    expect(getAfterLog.json().interactions).toHaveLength(1);
    expect(getAfterLog.json().interactions[0].type).toBe('meeting');
    expect(getAfterLog.json().interactions[0].summary).toContain('Introductory alignment call');

    // 7. Generate status report via POST /v1/clients/:id/report (GREEN)
    const reportRes = await ultron.app.inject({
      method: 'POST',
      url: `/v1/clients/${client.id}/report`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {}
    });
    expect(reportRes.statusCode).toBe(200);
    const report = reportRes.json().report;
    expect(report.clientId).toBe(client.id);
    expect(report.clientName).toBe('Sarah Connor');
    expect(report.summaryMarkdown).toContain('# Client Relationship & Status Report');
    expect(report.summaryMarkdown).toContain('Resistance Tech');
    expect(report.interactionCount).toBe(1);

    // 8. Update client stage (RED risk) -> returns 202 pending approval
    const updateRes = await ultron.app.inject({
      method: 'PATCH',
      url: `/v1/clients/${client.id}`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {
        stage: 'active',
        notes: 'Security partnership agreement ratified and active.'
      }
    });
    expect(updateRes.statusCode).toBe(202);
    const pendingUpdate = updateRes.json();
    expect(pendingUpdate.status).toBe('pending_approval');

    // 9. Approve client update
    const approveUpdateRes = await ultron.app.inject({
      method: 'POST',
      url: '/v1/approvals',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {
        invocationId: pendingUpdate.invocationId
      }
    });
    expect(approveUpdateRes.statusCode).toBe(200);

    // 10. Verify client stage is now 'active'
    const finalGet = await ultron.app.inject({
      method: 'GET',
      url: `/v1/clients/${client.id}`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(finalGet.statusCode).toBe(200);
    expect(finalGet.json().client.stage).toBe('active');
    expect(finalGet.json().client.notes).toContain('partnership agreement ratified');
  });
});
