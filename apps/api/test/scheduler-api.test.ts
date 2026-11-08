import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createEphemeralAuditKey } from '../src/security/audit-key.js';

describe('Scheduled Routines HTTP Endpoints (ADR-035)', () => {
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

  it('manages scheduled routines lifecycle via REST API', async () => {
    const ultron = getTestApp();

    // 1. Initial list should be empty
    const listRes1 = await ultron.app.inject({
      method: 'GET',
      url: '/v1/schedules',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(listRes1.statusCode).toBe(200);
    expect(listRes1.json().schedules).toHaveLength(0);

    // 2. Create a schedule for routine-workspace-healthcheck
    const createRes = await ultron.app.inject({
      method: 'POST',
      url: '/v1/schedules',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {
        routineId: 'routine-workspace-healthcheck',
        name: 'Periodic Workspace Audit',
        scheduleCron: 'every 30m',
        parameters: {}
      }
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.id).toMatch(/^sched-/);
    expect(created.routineId).toBe('routine-workspace-healthcheck');
    expect(created.enabled).toBe(true);

    // 3. Get single schedule
    const getRes = await ultron.app.inject({
      method: 'GET',
      url: `/v1/schedules/${created.id}`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().id).toBe(created.id);

    // 4. Update schedule (disable it)
    const patchRes = await ultron.app.inject({
      method: 'PATCH',
      url: `/v1/schedules/${created.id}`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {
        enabled: false,
        scheduleCron: 'every 45m'
      }
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().enabled).toBe(false);
    expect(patchRes.json().scheduleCron).toBe('every 45m');

    // 5. Trigger manual run via API
    const runRes = await ultron.app.inject({
      method: 'POST',
      url: `/v1/schedules/${created.id}/run`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(runRes.statusCode).toBe(201);
    const report = runRes.json();
    expect(report.status).toBe('completed');
    expect(report.steps).toHaveLength(3);

    // 6. Delete schedule
    const delRes = await ultron.app.inject({
      method: 'DELETE',
      url: `/v1/schedules/${created.id}`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().deleted).toBe(true);

    // 7. Verify deletion
    const getDeleted = await ultron.app.inject({
      method: 'GET',
      url: `/v1/schedules/${created.id}`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(getDeleted.statusCode).toBe(404);

    // 8. Schedule and run compound routine (Phase 11 CRM + Phase 10 Content + Phase 12 Scheduler)
    const compoundSchedRes = await ultron.app.inject({
      method: 'POST',
      url: '/v1/schedules',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {
        routineId: 'routine-client-executive-briefing',
        name: 'Weekly Executive Briefing Daemon',
        scheduleCron: 'every 60m',
        parameters: { stage: 'active', digestTitle: 'Weekly Synchronized Digest' }
      }
    });
    expect(compoundSchedRes.statusCode).toBe(201);
    const compoundSched = compoundSchedRes.json();

    const triggerCompound = await ultron.app.inject({
      method: 'POST',
      url: `/v1/schedules/${compoundSched.id}/run`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(triggerCompound.statusCode).toBe(201);
    const compoundReport = triggerCompound.json();
    expect(compoundReport.status).toBe('completed');
    expect(compoundReport.steps).toHaveLength(3);

    await ultron.close();
  });
});
