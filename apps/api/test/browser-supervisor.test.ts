import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../src/database.js';
import {
  decodeRequestFrame,
  decodeResponseFrame,
  encodeRequestFrame,
  encodeResponseFrame,
  IpcProtocolError,
  MAX_REQUEST_BODY_BYTES,
  MAX_RESPONSE_PAYLOAD_BYTES,
  type BrowserIpcRequest
} from '../src/browser/protocol.js';
import { FakeDockerExecutor } from '../src/browser/executor.js';
import {
  BrowserSupervisor,
  MAX_CONCURRENT_SESSIONS,
  MAX_INVOCATIONS_PER_HOUR
} from '../src/browser/supervisor.js';
import { createAuditService } from '../src/tools/audit.js';
import type { UntrustedWebContentV1 } from '@ultron/contracts';

describe('Phase 5b M6: Narrow IPC Framing & Browser Supervisor (ADR-029 D7, OP-2, OP-3, OP-5)', () => {
  describe('Narrow IPC Framing Protocol', () => {
    const validReq: BrowserIpcRequest = {
      protocolVersion: 1,
      canonicalUrl: 'https://example.com/page',
      mediaType: 'text/html',
      charset: 'utf-8',
      body: '<html><body>Hello World</body></html>'
    };

    it('encodes and decodes request frames with UBP1 magic', () => {
      const frame = encodeRequestFrame(validReq);
      expect(frame.subarray(0, 4).toString('ascii')).toBe('UBP1');

      const decoded = decodeRequestFrame(frame);
      expect(decoded.canonicalUrl).toBe(validReq.canonicalUrl);
      expect(decoded.mediaType).toBe('text/html');
      expect(decoded.body.toString('utf8')).toBe(validReq.body);
    });

    it('rejects oversized request bodies (> 2 MiB)', () => {
      const oversized = Buffer.alloc(MAX_REQUEST_BODY_BYTES + 10);
      expect(() =>
        encodeRequestFrame({
          ...validReq,
          body: oversized
        })
      ).toThrow(IpcProtocolError);
    });

    it('rejects invalid protocol magic or corrupted frames', () => {
      const corrupted = Buffer.from('XXXX00000000');
      expect(() => decodeRequestFrame(corrupted)).toThrow('Invalid protocol magic');
    });

    it('encodes and decodes response frames within 128 KiB limit', () => {
      const envelope: UntrustedWebContentV1 = {
        untrusted: true,
        requestedUrl: 'https://example.com/req',
        finalUrl: 'https://example.com/final',
        title: 'Title',
        text: 'Text content',
        links: [{ text: 'Home', url: 'https://example.com' }],
        linksOmitted: 0,
        truncation: { text: false, links: false }
      };

      const frame = encodeResponseFrame(envelope);
      const decoded = decodeResponseFrame(frame);
      expect(decoded.untrusted).toBe(true);
      expect(decoded.title).toBe('Title');
      expect(decoded.links).toHaveLength(1);
    });

    it('rejects response frames exceeding 128 KiB cap', () => {
      const bigText = 'A'.repeat(MAX_RESPONSE_PAYLOAD_BYTES + 100);
      const oversizedEnvelope: UntrustedWebContentV1 = {
        untrusted: true,
        requestedUrl: 'https://example.com',
        finalUrl: 'https://example.com',
        title: 'Title',
        text: bigText,
        links: [],
        linksOmitted: 0,
        truncation: { text: true, links: false }
      };

      expect(() => encodeResponseFrame(oversizedEnvelope)).toThrow(IpcProtocolError);
    });

    it('rejects response frames missing untrusted: true marker', () => {
      const payload = Buffer.from(JSON.stringify({ untrusted: false, title: 'Fake' }), 'utf8');
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeUInt32BE(payload.length, 0);
      const frame = Buffer.concat([lenBuf, payload]);

      expect(() => decodeResponseFrame(frame)).toThrow('missing untrusted: true');
    });
  });

  describe('Admission Control & Quotas (D7, OP-5)', () => {
    function setupSupervisor() {
      const db = new DatabaseSync(':memory:');
      applyMigrations(db, ':memory:');
      const docker = new FakeDockerExecutor();
      const audit = createAuditService();
      const supervisor = new BrowserSupervisor({ database: db, docker, audit });
      return { db, docker, audit, supervisor };
    }

    it('allows admissions up to concurrency slot limit (5 active)', async () => {
      const { supervisor } = setupSupervisor();

      const sessions: string[] = [];
      for (let i = 0; i < MAX_CONCURRENT_SESSIONS; i++) {
        const res = await supervisor.admit(`inv-${i}`);
        expect(res.admitted).toBe(true);
        if (res.admitted) sessions.push(res.sessionId);
      }

      // 6th concurrent session is refused with capacity
      const refused = await supervisor.admit('inv-overflow');
      expect(refused.admitted).toBe(false);
      if (!refused.admitted) {
        expect(refused.code).toBe('capacity');
      }

      // Releasing one slot allows next admission
      supervisor.releaseSlot(sessions[0]!);
      const admittedAgain = await supervisor.admit('inv-new');
      expect(admittedAgain.admitted).toBe(true);
    });

    it('enforces rolling 100 invocations per hour limit', async () => {
      const { supervisor } = setupSupervisor();

      const now = Date.now();
      for (let i = 0; i < MAX_INVOCATIONS_PER_HOUR; i++) {
        const res = await supervisor.admit(`inv-${i}`, now);
        expect(res.admitted).toBe(true);
        if (res.admitted) {
          supervisor.releaseSlot(res.sessionId); // release concurrency slot immediately
        }
      }

      // 101st invocation in the same hour is refused
      const rateLimited = await supervisor.admit('inv-rate-limited', now);
      expect(rateLimited.admitted).toBe(false);
      if (!rateLimited.admitted) {
        expect(rateLimited.code).toBe('rate_limited');
      }
    });

    it('fails closed on clock skew (clock moving backwards)', async () => {
      const { supervisor } = setupSupervisor();

      const now = Date.now();
      const first = await supervisor.admit('inv-1', now);
      expect(first.admitted).toBe(true);

      // System clock backwards by 5 minutes
      const backwards = await supervisor.admit('inv-2', now - 300_000);
      expect(backwards.admitted).toBe(false);
      if (!backwards.admitted) {
        expect(backwards.code).toBe('admission_unavailable');
      }
    });
  });

  describe('Supervisor States & POISONED Lifecycle (OP-3, Section 12)', () => {
    function setupSupervisor() {
      const db = new DatabaseSync(':memory:');
      applyMigrations(db, ':memory:');
      const docker = new FakeDockerExecutor();
      const audit = createAuditService();
      const supervisor = new BrowserSupervisor({ database: db, docker, audit });
      return { db, docker, audit, supervisor };
    }

    const dummyReq: BrowserIpcRequest = {
      protocolVersion: 1,
      canonicalUrl: 'https://example.com/test',
      mediaType: 'text/html',
      charset: 'utf-8',
      body: '<html><body>Content</body></html>'
    };

    it('refuses all admissions when POISONED', async () => {
      const { supervisor } = setupSupervisor();
      expect(supervisor.getState()).toBe('READY');

      supervisor.setPoisoned('Simulated security tripwire.');
      expect(supervisor.isPoisoned()).toBe(true);
      expect(supervisor.getState()).toBe('POISONED');

      const admission = await supervisor.admit('inv-blocked');
      expect(admission.admitted).toBe(false);
      if (!admission.admitted) {
        expect(admission.code).toBe('browser_poisoned');
      }
    });

    it('escalates to POISONED on container IPC framing error', async () => {
      const { supervisor, docker } = setupSupervisor();

      const admission = await supervisor.admit('inv-render');
      expect(admission.admitted).toBe(true);
      if (!admission.admitted) return;

      // Container emits corrupted stdout instead of valid frame
      docker.simulatedRunOutcome = async () => ({
        exitCode: 0,
        stdout: Buffer.from('NOT_A_VALID_FRAME'),
        stderr: '',
        timedOut: false,
        killed: false
      });

      const outcome = await supervisor.render(admission.sessionId, dummyReq);
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.code).toBe('ipc_failure');
      }

      // CRITICAL: IPC failure MUST escalate to POISONED
      expect(supervisor.isPoisoned()).toBe(true);
    });

    it('escalates to POISONED when container kill fails on timeout', async () => {
      const { supervisor, docker } = setupSupervisor();

      const admission = await supervisor.admit('inv-kill-fail');
      expect(admission.admitted).toBe(true);
      if (!admission.admitted) return;

      docker.killSuccess = false; // Kill command fails!
      docker.simulatedRunOutcome = async () => ({
        exitCode: null,
        stdout: Buffer.alloc(0),
        stderr: '',
        timedOut: true,
        killed: false
      });

      const outcome = await supervisor.render(admission.sessionId, dummyReq);
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.code).toBe('timed_out');
      }

      // Failed kill MUST escalate to POISONED
      expect(supervisor.isPoisoned()).toBe(true);
    });

    it('recovers from POISONED state only via trusted operator when containers are clean', async () => {
      const { supervisor, docker } = setupSupervisor();
      supervisor.setPoisoned('Test tripwire');

      // Operator cannot clear if containers are still running
      docker.runningContainers.add('ultron-browser-stuck');
      const failClear = await supervisor.clearPoison('Manual review completed');
      expect(failClear.success).toBe(false);
      expect(supervisor.isPoisoned()).toBe(true);

      // When clean, operator clears poison
      docker.runningContainers.clear();
      const successClear = await supervisor.clearPoison('Confirmed safe by operator');
      expect(successClear.success).toBe(true);
      expect(supervisor.isPoisoned()).toBe(false);
      expect(supervisor.getState()).toBe('READY');
    });

    it('detects orphan containers on startup, kills them, and marks supervisor POISONED', async () => {
      const { supervisor, docker } = setupSupervisor();
      docker.runningContainers.add('ultron-browser-orphan-1');

      const report = await supervisor.reconcileStartup();
      expect(report.orphansFound).toBe(1);
      expect(report.poisoned).toBe(true);
      expect(supervisor.isPoisoned()).toBe(true);
      expect(docker.runningContainers.size).toBe(0); // Confirmed killed
    });
  });
});
