import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../src/database.js';
import { FakeDockerExecutor } from '../src/browser/executor.js';
import { BrowserSupervisor } from '../src/browser/supervisor.js';
import { runBrowserStartupSelfChecks } from '../src/browser/self-check.js';
import { AUTHORIZED_BROWSER_REVIEW_TOKEN, loadConfig } from '../src/config.js';
import { BROWSER_TOOL_ID } from '../src/tools/browser-tool.js';
import { buildAuthedApp } from './helpers/auth.js';
import type { UntrustedWebContentV1 } from '@ultron/contracts';
import { encodeResponseFrame } from '../src/browser/protocol.js';

describe('Phase 5c Milestone M10: Owner-Controlled Enablement Gate & Self-Checks (ADR-029 Section 13)', () => {
  describe('Dual-Key Gate Preconditions (OP-6, OD-9)', () => {
    it('is closed by default with no environment overrides', () => {
      const config = loadConfig({
        ULTRON_DATABASE_PATH: ':memory:',
        ULTRON_LOG_LEVEL: 'fatal'
      });

      expect(config.enableBrowser).toBe(false);
      expect(config.browserReviewToken).toBe('');
    });

    it('remains closed when only ULTRON_ENABLE_BROWSER=true is set (missing token)', async () => {
      const config = loadConfig({
        ULTRON_DATABASE_PATH: ':memory:',
        ULTRON_LOG_LEVEL: 'fatal',
        ULTRON_ENABLE_BROWSER: 'true'
      });

      expect(config.enableBrowser).toBe(true);
      expect(config.browserReviewToken).toBe('');

      const ultron = buildAuthedApp(config);
      await ultron.app.ready();

      try {
        const res = await ultron.app.inject({
          method: 'POST',
          url: '/v1/orchestrate',
          payload: { input: 'browse https://example.com' }
        });
        const body = JSON.parse(res.body);
        // Tool not registered -> proposal is rejected
        expect(body.outcome).not.toBe('approval_required');
      } finally {
        await ultron.close();
      }
    });

    it('remains closed when review token is present without ULTRON_ENABLE_BROWSER=true', async () => {
      const config = loadConfig({
        ULTRON_DATABASE_PATH: ':memory:',
        ULTRON_LOG_LEVEL: 'fatal',
        ULTRON_BROWSER_REVIEW_TOKEN: AUTHORIZED_BROWSER_REVIEW_TOKEN
      });

      expect(config.enableBrowser).toBe(false);

      const ultron = buildAuthedApp(config);
      await ultron.app.ready();

      try {
        const res = await ultron.app.inject({
          method: 'POST',
          url: '/v1/orchestrate',
          payload: { input: 'browse https://example.com' }
        });
        const body = JSON.parse(res.body);
        expect(body.outcome).not.toBe('approval_required');
      } finally {
        await ultron.close();
      }
    });
  });

  describe('Startup Self-Checks (Fail-Closed)', () => {
    it('fails self-check if Docker daemon is not available', async () => {
      const db = new DatabaseSync(':memory:');
      applyMigrations(db);

      const docker = new FakeDockerExecutor();
      docker.available = false; // Simulate Docker daemon offline

      const supervisor = new BrowserSupervisor({ database: db, docker });

      const check = await runBrowserStartupSelfChecks({ supervisor, docker });
      expect(check.ok).toBe(false);
      expect(check.code).toBe('docker_unavailable');
    });

    it('fails self-check if supervisor state is in POISONED state', async () => {
      const db = new DatabaseSync(':memory:');
      applyMigrations(db);

      const docker = new FakeDockerExecutor();
      const supervisor = new BrowserSupervisor({ database: db, docker });

      // Poison supervisor
      supervisor.setPoisoned(true, 'Test security compromise');

      const check = await runBrowserStartupSelfChecks({ supervisor, docker });
      expect(check.ok).toBe(false);
      expect(check.code).toBe('supervisor_poisoned');
    });

    it('fails self-check if orphaned browser containers are detected on startup', async () => {
      const db = new DatabaseSync(':memory:');
      applyMigrations(db);

      const docker = new FakeDockerExecutor();
      // Simulate leftover running container from previous crashed run
      docker.runningContainers.add('ultron-browser-orphan-999');

      const supervisor = new BrowserSupervisor({ database: db, docker });

      const check = await runBrowserStartupSelfChecks({ supervisor, docker });
      expect(check.ok).toBe(false);
      expect(check.code).toBe('orphaned_containers_detected');

      // Supervisor state is now poisoned
      expect(supervisor.isPoisoned()).toBe(true);
    });

    it('passes self-checks when Docker is available, DB clean, and zero orphans', async () => {
      const db = new DatabaseSync(':memory:');
      applyMigrations(db);

      const docker = new FakeDockerExecutor();
      const supervisor = new BrowserSupervisor({ database: db, docker });

      const check = await runBrowserStartupSelfChecks({ supervisor, docker });
      expect(check.ok).toBe(true);
    });
  });

  describe('End-to-End Enablement Lifecycle', () => {
    it('fails closed when self-check fails on startup even with dual keys present', async () => {
      const config = loadConfig({
        ULTRON_DATABASE_PATH: ':memory:',
        ULTRON_LOG_LEVEL: 'fatal',
        ULTRON_ENABLE_BROWSER: 'true',
        ULTRON_BROWSER_REVIEW_TOKEN: AUTHORIZED_BROWSER_REVIEW_TOKEN
      });

      const docker = new FakeDockerExecutor();
      docker.available = false; // Docker offline

      const ultron = buildAuthedApp(config, {
        docker,
        llmProvider: {
          generate: vi.fn().mockResolvedValue({
            text: JSON.stringify({
              proposalId: 'prop-1',
              toolId: BROWSER_TOOL_ID,
              arguments: { url: 'https://example.com' }
            }),
            model: 'test-llm'
          }),
          ping: vi.fn().mockResolvedValue({ ok: true, model: 'test-llm' })
        }
      });

      await ultron.app.ready();

      try {
        const res = await ultron.app.inject({
          method: 'POST',
          url: '/v1/orchestrate',
          payload: { input: 'browse https://example.com' }
        });
        const body = JSON.parse(res.body);
        // Self check failed -> tool was not registered -> proposal_invalid
        expect(body.outcome).toBe('proposal_invalid');
      } finally {
        await ultron.close();
      }
    });

    it('successfully registers browser.open when dual keys are present and self-checks pass', async () => {
      const config = loadConfig({
        ULTRON_DATABASE_PATH: ':memory:',
        ULTRON_LOG_LEVEL: 'fatal',
        ULTRON_ENABLE_BROWSER: 'true',
        ULTRON_BROWSER_REVIEW_TOKEN: AUTHORIZED_BROWSER_REVIEW_TOKEN
      });

      const docker = new FakeDockerExecutor();
      docker.available = true;

      const sampleEnvelope: UntrustedWebContentV1 = {
        untrusted: true,
        requestedUrl: 'https://example.com',
        finalUrl: 'https://example.com',
        title: 'Example Domain',
        text: 'This domain is for use in illustrative examples.',
        links: [],
        linksOmitted: 0,
        truncation: { text: false, links: false }
      };

      docker.simulatedRunOutcome = async () => ({
        exitCode: 0,
        stdout: encodeResponseFrame(sampleEnvelope),
        stderr: '',
        timedOut: false,
        killed: false
      });

      const ultron = buildAuthedApp(config, {
        docker,
        llmProvider: {
          generate: vi.fn().mockResolvedValue({
            text: JSON.stringify({
              proposalId: 'prop-enabled',
              toolId: BROWSER_TOOL_ID,
              arguments: { url: 'https://example.com' }
            }),
            model: 'test-llm'
          }),
          ping: vi.fn().mockResolvedValue({ ok: true, model: 'test-llm' })
        }
      });

      await ultron.app.ready();

      try {
        const res = await ultron.app.inject({
          method: 'POST',
          url: '/v1/orchestrate',
          payload: { input: 'browse https://example.com' }
        });
        const body = JSON.parse(res.body);
        // Tool registered successfully! Returns approval_required
        expect(body.outcome).toBe('approval_required');
        expect(body.toolInvocation.toolId).toBe(BROWSER_TOOL_ID);
        expect(body.toolInvocation.invocationId).toBeDefined();

        const invocationId = body.toolInvocation.invocationId;

        // Approve invocation with canonical URL
        const approveRes = await ultron.app.inject({
          method: 'POST',
          url: '/v1/approvals',
          payload: {
            invocationId,
            toolId: BROWSER_TOOL_ID,
            arguments: { url: 'https://example.com/' }
          }
        });

        expect(approveRes.statusCode).toBe(200);
        const approvalData = JSON.parse(approveRes.body);
        expect(approvalData.status).toBe('granted');
      } finally {
        await ultron.close();
      }
    });
  });
});
