import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database.js';
import { createToolSystem } from '../src/tools/index.js';
import { PlanExecutionEngine } from '../src/orchestrator/planner.js';
import { RoutineManager } from '../src/orchestrator/routines.js';
import { MockEmailProvider } from '../src/tools/email.js';
import { MockCalendarProvider } from '../src/tools/calendar.js';
import { buildApp } from '../src/app.js';
import { createEphemeralAuditKey } from '../src/security/audit-key.js';

describe('Phase 9: Personal Workflows & Routine Engine (ADR-034)', () => {
  const auditKey = createEphemeralAuditKey();
  const apiToken = 'a'.repeat(43);

  function setup() {
    const connection = openDatabase(':memory:');
    const toolSystem = createToolSystem(connection.db, process.cwd(), {
      emailProvider: new MockEmailProvider(),
      calendarProvider: new MockCalendarProvider()
    });
    const planEngine = new PlanExecutionEngine(toolSystem);
    const routineManager = new RoutineManager();
    return { connection, toolSystem, routineManager, planEngine };
  }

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

  it('lists built-in routines with steps and parameters', () => {
    const { routineManager } = setup();
    const routines = routineManager.list();
    expect(routines.length).toBeGreaterThanOrEqual(2);

    const briefing = routineManager.get('routine-morning-briefing');
    expect(briefing).toBeDefined();
    expect(briefing?.steps).toHaveLength(2);
    expect(briefing?.parameters[0]?.name).toBe('query');
  });

  it('executes workspace healthcheck routine successfully', async () => {
    const { routineManager, planEngine } = setup();

    const plan = await routineManager.executeRoutine(
      'routine-workspace-healthcheck',
      {},
      planEngine
    );

    expect(plan.status).toBe('completed');
    expect(plan.steps).toHaveLength(3);
    expect(plan.steps[0]?.status).toBe('completed');
    expect(plan.steps[1]?.status).toBe('completed');
    expect(plan.steps[2]?.status).toBe('completed');
    expect(plan.steps[2]?.result).toEqual({ result: 8192 });
  });

  it('interpolates parameters into step inputs (e.g. email search filter)', async () => {
    const { routineManager, planEngine } = setup();

    const plan = await routineManager.executeRoutine(
      'routine-morning-briefing',
      { query: 'Architecture' },
      planEngine
    );

    // Step 1: calendar.list is YELLOW, so pauses for approval
    expect(plan.status).toBe('paused_for_approval');
    expect(plan.steps[1]?.parameters['q']).toBe('Architecture');
  });

  it('fails closed when an unknown routine id is requested', async () => {
    const { routineManager, planEngine } = setup();

    await expect(
      routineManager.executeRoutine('non-existent-routine', {}, planEngine)
    ).rejects.toThrow(/not found/);
  });

  it('executes compound client executive briefing routine (CRM + Content Operations)', async () => {
    const { connection, routineManager, planEngine } = setup();

    // Seed active client
    const now = new Date().toISOString();
    connection.db
      .prepare(
        `
        INSERT INTO clients (id, name, company, stage, primary_email, tags_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `
      )
      .run(
        'client-101',
        'Alice Johnson',
        'Acme Robotics',
        'active',
        'alice@acme.internal',
        '[]',
        now,
        now
      );

    const plan = await routineManager.executeRoutine(
      'routine-client-executive-briefing',
      { stage: 'active', digestTitle: 'Q4 Executive Summary' },
      planEngine
    );

    expect(plan.status).toBe('completed');
    expect(plan.steps).toHaveLength(3);
    expect(plan.steps[0]?.status).toBe('completed');
    expect(plan.steps[1]?.status).toBe('completed');
    expect(plan.steps[2]?.status).toBe('completed');
    expect(plan.steps[1]?.parameters['title']).toBe('Q4 Executive Summary');
  });

  it('executes compound workspace release pipeline routine (Sysinfo + Filesystem + Content)', async () => {
    const { routineManager, planEngine } = setup();

    const plan = await routineManager.executeRoutine(
      'routine-workspace-release-pipeline',
      { version: 'v3.2.0' },
      planEngine
    );

    expect(plan.status).toBe('completed');
    expect(plan.steps).toHaveLength(4);
    expect(plan.steps[0]?.status).toBe('completed');
    expect(plan.steps[1]?.status).toBe('completed');
    expect(plan.steps[2]?.status).toBe('completed');
    expect(plan.steps[3]?.status).toBe('completed');
    expect(plan.steps[2]?.parameters['title']).toBe('Release v3.2.0 Highlights');
  });

  it('pauses on RED-gated step in client engagement routine and resumes upon owner approval', async () => {
    const { connection, routineManager, planEngine } = setup();

    // Seed lead client
    const now = new Date().toISOString();
    connection.db
      .prepare(
        `
        INSERT INTO clients (id, name, company, stage, primary_email, tags_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `
      )
      .run(
        'client-101',
        'Bob Smith',
        'Cyberdyne Systems',
        'lead',
        'bob@cyberdyne.internal',
        '[]',
        now,
        now
      );

    const plan = await routineManager.executeRoutine(
      'routine-client-engagement-upgrade',
      { clientId: 'client-101' },
      planEngine
    );

    // Step 1: crm.client_lookup (GREEN) completes
    // Step 2: crm.client_update (RED) requires approval
    expect(plan.status).toBe('paused_for_approval');
    expect(plan.steps[0]?.status).toBe('completed');
    expect(plan.steps[1]?.status).toBe('approval_required');

    // Simulate owner approval and resume
    const resumed = await planEngine.resumePlan(plan.planId);
    expect(resumed.status).toBe('completed');
    expect(resumed.steps[1]?.status).toBe('completed');
    expect(resumed.steps[2]?.status).toBe('completed');
  });

  it('exposes HTTP endpoints for listing and running routines', async () => {
    const ultron = getTestApp();

    // GET /v1/routines
    const listRes = await ultron.app.inject({
      method: 'GET',
      url: '/v1/routines',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(listRes.statusCode).toBe(200);
    const body = listRes.json();
    expect(body.routines.length).toBeGreaterThanOrEqual(2);

    // GET /v1/routines/:id
    const singleRes = await ultron.app.inject({
      method: 'GET',
      url: '/v1/routines/routine-workspace-healthcheck',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(singleRes.statusCode).toBe(200);
    expect(singleRes.json().id).toBe('routine-workspace-healthcheck');

    // POST /v1/routines/:id/run
    const runRes = await ultron.app.inject({
      method: 'POST',
      url: '/v1/routines/routine-workspace-healthcheck/run',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {}
    });
    expect(runRes.statusCode).toBe(201);
    const runBody = runRes.json();
    expect(runBody.status).toBe('completed');
    expect(runBody.steps).toHaveLength(3);

    await ultron.close();
  });
});
