import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database.js';
import {
  createToolSystem,
  CRM_LOOKUP_TOOL_ID,
  CRM_INTERACTION_LOG_TOOL_ID,
  CRM_GENERATE_REPORT_TOOL_ID,
  CRM_CLIENT_UPDATE_TOOL_ID,
  CRM_EXPORT_CONTACTS_TOOL_ID,
  CRM_MASS_OUTREACH_TOOL_ID
} from '../src/tools/index.js';
import type {
  ClientGenerateReportResult,
  ClientInteractionLogResult,
  ClientLookupResult,
  ClientUpdateResult,
  ToolInvocation
} from '@ultron/contracts';

describe('Phase 11: Client Workflows & CRM Engine (ADR-037)', () => {
  function makeInvocation(toolId: string, args: Record<string, unknown>): ToolInvocation {
    return {
      invocationId: `inv-${randomUUID()}`,
      toolId,
      arguments: args
    };
  }

  function setup() {
    const connection = openDatabase(':memory:');
    const toolSystem = createToolSystem(connection.db, process.cwd());
    return { connection, toolSystem };
  }

  function seedClient(
    connection: ReturnType<typeof setup>['connection'],
    client: {
      id: string;
      name: string;
      company: string;
      stage: string;
      primaryEmail: string;
      phone?: string;
      notes?: string;
      tags?: string[];
    }
  ) {
    const now = new Date().toISOString();
    connection.db
      .prepare(
        `
        INSERT INTO clients (id, name, company, stage, primary_email, phone, notes, tags_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
      )
      .run(
        client.id,
        client.name,
        client.company,
        client.stage,
        client.primaryEmail,
        client.phone || null,
        client.notes || null,
        JSON.stringify(client.tags || []),
        now,
        now
      );
  }

  it('classifies CRM tools under strict risk categories', () => {
    const { toolSystem } = setup();

    const lookupDef = toolSystem.registry.get(CRM_LOOKUP_TOOL_ID)!;
    const logDef = toolSystem.registry.get(CRM_INTERACTION_LOG_TOOL_ID)!;
    const reportDef = toolSystem.registry.get(CRM_GENERATE_REPORT_TOOL_ID)!;
    const updateDef = toolSystem.registry.get(CRM_CLIENT_UPDATE_TOOL_ID)!;
    const exportDef = toolSystem.registry.get(CRM_EXPORT_CONTACTS_TOOL_ID)!;
    const outreachDef = toolSystem.registry.get(CRM_MASS_OUTREACH_TOOL_ID)!;

    expect(toolSystem.policy.evaluate(lookupDef).decision).toBe('ALLOW');
    expect(toolSystem.policy.evaluate(logDef).decision).toBe('REQUIRE_APPROVAL');
    expect(toolSystem.policy.evaluate(reportDef).decision).toBe('ALLOW');
    expect(toolSystem.policy.evaluate(updateDef).decision).toBe('REQUIRE_APPROVAL');
    expect(toolSystem.policy.evaluate(exportDef).decision).toBe('BLOCK');
    expect(toolSystem.policy.evaluate(outreachDef).decision).toBe('BLOCK');
  });

  it('performs local CRM queries with crm.client_lookup (GREEN)', async () => {
    const { connection, toolSystem } = setup();

    seedClient(connection, {
      id: 'client-101',
      name: 'Alice Johnson',
      company: 'Acme Robotics',
      stage: 'active',
      primaryEmail: 'alice@acme.internal',
      tags: ['enterprise', 'hardware']
    });

    seedClient(connection, {
      id: 'client-102',
      name: 'Bob Smith',
      company: 'Cyberdyne Systems',
      stage: 'lead',
      primaryEmail: 'bob@cyberdyne.internal',
      tags: ['ai', 'security']
    });

    // 1. Search all
    const inv1 = makeInvocation(CRM_LOOKUP_TOOL_ID, {});
    const res1 = await toolSystem.runner.run(inv1);
    expect(res1.success).toBe(true);
    const data1 = res1.data as unknown as ClientLookupResult;
    expect(data1.totalCount).toBe(2);

    // 2. Search by stage
    const inv2 = makeInvocation(CRM_LOOKUP_TOOL_ID, { stage: 'active' });
    const res2 = await toolSystem.runner.run(inv2);
    expect(res2.success).toBe(true);
    const data2 = res2.data as unknown as ClientLookupResult;
    expect(data2.totalCount).toBe(1);
    expect(data2.clients[0]?.name).toBe('Alice Johnson');

    // 3. Search by query
    const inv3 = makeInvocation(CRM_LOOKUP_TOOL_ID, { query: 'Cyberdyne' });
    const res3 = await toolSystem.runner.run(inv3);
    expect(res3.success).toBe(true);
    const data3 = res3.data as unknown as ClientLookupResult;
    expect(data3.totalCount).toBe(1);
    expect(data3.clients[0]?.name).toBe('Bob Smith');
  });

  it('logs client interactions with crm.interaction_log (YELLOW)', async () => {
    const { connection, toolSystem } = setup();

    seedClient(connection, {
      id: 'client-101',
      name: 'Alice Johnson',
      company: 'Acme Robotics',
      stage: 'active',
      primaryEmail: 'alice@acme.internal'
    });

    const invocation = makeInvocation(CRM_INTERACTION_LOG_TOOL_ID, {
      clientId: 'client-101',
      type: 'call',
      summary: 'Quarterly review call: approved next architecture milestone.',
      followUpDate: '2026-11-15'
    });

    // Requires approval
    toolSystem.permissions.grant(invocation);

    const runResult = await toolSystem.runner.run(invocation);
    expect(runResult.success).toBe(true);

    const result = runResult.data as unknown as ClientInteractionLogResult;
    expect(result.interaction.clientId).toBe('client-101');
    expect(result.interaction.type).toBe('call');
    expect(result.interaction.summary).toContain('Quarterly review call');
    expect(result.interaction.followUpDate).toBe('2026-11-15');
    expect(result.client.id).toBe('client-101');
  });

  it('generates structured client project reports with crm.generate_report (GREEN)', async () => {
    const { connection, toolSystem } = setup();

    seedClient(connection, {
      id: 'client-101',
      name: 'Alice Johnson',
      company: 'Acme Robotics',
      stage: 'active',
      primaryEmail: 'alice@acme.internal',
      notes: 'Key strategic account in robotics automation.',
      tags: ['enterprise']
    });

    // Log an interaction first
    const logInv = makeInvocation(CRM_INTERACTION_LOG_TOOL_ID, {
      clientId: 'client-101',
      type: 'meeting',
      summary: 'Reviewed deployment roadmap and signed off deliverables.'
    });
    toolSystem.permissions.grant(logInv);
    await toolSystem.runner.run(logInv);

    // Generate report
    const reportInv = makeInvocation(CRM_GENERATE_REPORT_TOOL_ID, {
      clientId: 'client-101'
    });

    const runResult = await toolSystem.runner.run(reportInv);
    expect(runResult.success).toBe(true);

    const result = runResult.data as unknown as ClientGenerateReportResult;
    expect(result.report.clientId).toBe('client-101');
    expect(result.report.clientName).toBe('Alice Johnson');
    expect(result.report.company).toBe('Acme Robotics');
    expect(result.report.interactionCount).toBe(1);
    expect(result.report.summaryMarkdown).toContain('# Client Relationship & Status Report');
    expect(result.report.summaryMarkdown).toContain('Key strategic account');
    expect(result.report.summaryMarkdown).toContain('Reviewed deployment roadmap');
  });

  it('updates client profile with crm.client_update (RED)', async () => {
    const { connection, toolSystem } = setup();

    seedClient(connection, {
      id: 'client-101',
      name: 'Alice Johnson',
      company: 'Acme Robotics',
      stage: 'lead',
      primaryEmail: 'alice@acme.internal'
    });

    const updateInv = makeInvocation(CRM_CLIENT_UPDATE_TOOL_ID, {
      clientId: 'client-101',
      stage: 'active',
      notes: 'Contract executed successfully.'
    });

    // Attempting without approval throws policy error
    await expect(toolSystem.runner.run(updateInv)).rejects.toThrow();

    // Grant approval
    toolSystem.permissions.grant(updateInv);
    const runResult = await toolSystem.runner.run(updateInv);
    expect(runResult.success).toBe(true);

    const result = runResult.data as unknown as ClientUpdateResult;
    expect(result.client.stage).toBe('active');
    expect(result.previousStage).toBe('lead');
    expect(result.client.notes).toBe('Contract executed successfully.');
  });

  it('unconditionally blocks export and mass outreach tools', async () => {
    const { toolSystem } = setup();

    const exportInv = makeInvocation(CRM_EXPORT_CONTACTS_TOOL_ID, {});
    await expect(toolSystem.runner.run(exportInv)).rejects.toThrow();

    const outreachInv = makeInvocation(CRM_MASS_OUTREACH_TOOL_ID, { template: 'spam' });
    await expect(toolSystem.runner.run(outreachInv)).rejects.toThrow();
  });
});
