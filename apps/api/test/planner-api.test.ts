import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createEphemeralAuditKey } from '../src/security/audit-key.js';

describe('Plan Execution HTTP Endpoints (ADR-031)', () => {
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

  it('creates and executes a multi-step plan via POST /v1/plans', async () => {
    const ultron = getTestApp();

    const res = await ultron.app.inject({
      method: 'POST',
      url: '/v1/plans',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {
        goal: 'Calculate 5 + 5 and check datetime',
        steps: [
          {
            id: 'step-1',
            description: 'Compute sum',
            toolName: 'math.calculate',
            parameters: { expression: '5 + 5' }
          },
          {
            id: 'step-2',
            description: 'Get current time',
            toolName: 'system.dateTime',
            parameters: {},
            dependsOnStepId: 'step-1'
          }
        ]
      }
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.status).toBe('completed');
    expect(body.steps).toHaveLength(2);
    expect(body.steps[0].status).toBe('completed');
    expect(body.steps[0].result).toEqual({ result: 10 });
    expect(body.steps[1].status).toBe('completed');

    // Verify GET /v1/plans returns the plan
    const listRes = await ultron.app.inject({
      method: 'GET',
      url: '/v1/plans',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().plans).toHaveLength(1);

    // Verify GET /v1/plans/:id returns specific plan
    const getRes = await ultron.app.inject({
      method: 'GET',
      url: `/v1/plans/${body.planId}`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().planId).toBe(body.planId);

    await ultron.close();
  });

  it('rejects invalid plan creation requests', async () => {
    const ultron = getTestApp();

    const res = await ultron.app.inject({
      method: 'POST',
      url: '/v1/plans',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {
        goal: '',
        steps: []
      }
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_failed');

    await ultron.close();
  });
});
