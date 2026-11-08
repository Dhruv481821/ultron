import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../src/database.js';
import {
  auditOriginFor,
  createAuditService,
  isValidAuditOrigin,
  verifyToolAuditChain,
  withTrustedMetadata
} from '../src/tools/audit.js';
import { createSqliteAuditService } from '../src/tools/audit-sqlite.js';

describe('Phase 5a M3: Audit v4 Safe Origin & Browser Supervisor (ADR-029 D11, OP-11, OP-12)', () => {
  describe('Origin Grammar & Validation (isValidAuditOrigin)', () => {
    it('accepts canonical scheme and port pairings', () => {
      expect(isValidAuditOrigin('https://example.com:443')).toBe(true);
      expect(isValidAuditOrigin('http://example.com:80')).toBe(true);
      expect(isValidAuditOrigin('https://sub.domain.org:443')).toBe(true);
      expect(isValidAuditOrigin('https://xn--e1afmkfd.xn--p1ai:443')).toBe(true);
      expect(isValidAuditOrigin('https://198.51.100.1:443')).toBe(true);
    });

    it('rejects mismatched scheme and port pairings (D6)', () => {
      expect(isValidAuditOrigin('http://example.com:443')).toBe(false);
      expect(isValidAuditOrigin('https://example.com:80')).toBe(false);
      expect(isValidAuditOrigin('https://example.com:8080')).toBe(false);
      expect(isValidAuditOrigin('http://example.com:3000')).toBe(false);
    });

    it('rejects URLs missing port or containing path, query, fragment, or userinfo', () => {
      expect(isValidAuditOrigin('https://example.com')).toBe(false);
      expect(isValidAuditOrigin('https://example.com:443/')).toBe(false);
      expect(isValidAuditOrigin('https://example.com:443/path')).toBe(false);
      expect(isValidAuditOrigin('https://example.com:443?query=1')).toBe(false);
      expect(isValidAuditOrigin('https://example.com:443#frag')).toBe(false);
      expect(isValidAuditOrigin('https://user:pass@example.com:443')).toBe(false);
    });

    it('rejects uppercase, whitespace, or invalid host labels', () => {
      expect(isValidAuditOrigin('https://EXAMPLE.COM:443')).toBe(false);
      expect(isValidAuditOrigin('https://example .com:443')).toBe(false);
      expect(isValidAuditOrigin('https://.example.com:443')).toBe(false);
      expect(isValidAuditOrigin('https://example..com:443')).toBe(false);
      expect(isValidAuditOrigin('https://-example.com:443')).toBe(false);
      expect(isValidAuditOrigin('https://example-.com:443')).toBe(false);
    });
  });

  describe('Origin Extraction & Withholding Heuristic (auditOriginFor)', () => {
    it('extracts port-explicit origin for standard public hosts', () => {
      const res = auditOriginFor('https://developer.mozilla.org/en-US/docs');
      expect(res).toEqual({
        origin: 'https://developer.mozilla.org:443',
        originWithheld: 0
      });

      const resHttp = auditOriginFor('http://example.com');
      expect(resHttp).toEqual({
        origin: 'http://example.com:80',
        originWithheld: 0
      });
    });

    it('withholds origin when host matches opacity heuristic OP-12', () => {
      // 24+ characters with 12+ distinct alphanumerics, 1+ letter, 1+ digit
      const opaqueHost = 'abc123def456ghi789jkl012.example.com';
      const res = auditOriginFor(`https://${opaqueHost}/page`);
      expect(res).toEqual({
        origin: null,
        originWithheld: 1
      });
    });
  });

  describe('Audit v4 Event Recording & Hash Verification', () => {
    it('records v4 events with origin, originWithheld, and detailCode and verifies chain', () => {
      const audit = createAuditService();
      const wrapped = withTrustedMetadata(audit, {
        actor: 'tool_runner',
        policyVersion: '1.0.0'
      });

      const event = wrapped.record({
        invocationId: 'inv-v4-01',
        toolId: 'browser.open',
        riskClassification: 'RED',
        policyDecision: 'ALLOW',
        approvalState: 'approved',
        executionState: 'succeeded',
        resultClassification: 'success',
        correlationId: 'corr-01',
        argumentsFingerprint: 'a'.repeat(64),
        origin: 'https://example.com:443',
        originWithheld: 0,
        detailCode: 'success'
      });

      expect(event.payloadVersion).toBe(4);
      expect(event.origin).toBe('https://example.com:443');
      expect(event.originWithheld).toBe(0);
      expect(event.detailCode).toBe('success');

      const verification = audit.verifyEvents();
      expect(verification.valid).toBe(true);
      expect(verification.brokenAtIndex).toBeNull();
    });

    it('detects tampering with origin or detailCode in v4 events', () => {
      const audit = createAuditService();
      const wrapped = withTrustedMetadata(audit, {
        actor: 'tool_runner',
        policyVersion: '1.0.0'
      });

      wrapped.record({
        invocationId: 'inv-v4-02',
        toolId: 'browser.open',
        riskClassification: 'RED',
        policyDecision: 'ALLOW',
        approvalState: 'approved',
        executionState: 'succeeded',
        resultClassification: 'success',
        correlationId: 'corr-02',
        argumentsFingerprint: 'b'.repeat(64),
        origin: 'https://example.com:443',
        originWithheld: 0,
        detailCode: 'success'
      });

      const events = [...audit.events()];
      // Tamper with origin
      const tampered = { ...events[0], origin: 'https://evil.com:443' } as any;

      const result = verifyToolAuditChain([tampered]);
      expect(result.valid).toBe(false);
      expect(result.brokenAtIndex).toBe(0);
    });

    it('verifies mixed chains of v1, v2, v3, and v4 events', () => {
      const audit = createAuditService();

      // v1 event (no metadata, no fingerprint)
      audit.record({
        invocationId: 'inv-v1',
        toolId: 'system.echo',
        riskClassification: 'GREEN',
        policyDecision: 'ALLOW',
        approvalState: 'not_required',
        executionState: 'succeeded',
        resultClassification: 'success',
        correlationId: 'c1'
      });

      // v2 event (fingerprint only)
      audit.record({
        invocationId: 'inv-v2',
        toolId: 'system.echo',
        riskClassification: 'GREEN',
        policyDecision: 'ALLOW',
        approvalState: 'not_required',
        executionState: 'succeeded',
        resultClassification: 'success',
        correlationId: 'c2',
        argumentsFingerprint: '2'.repeat(64)
      });

      // v3 event (trusted metadata)
      const v3Service = withTrustedMetadata(audit, {
        actor: 'tool_runner',
        policyVersion: '1.0.0'
      });
      v3Service.record({
        invocationId: 'inv-v3',
        toolId: 'system.echo',
        riskClassification: 'GREEN',
        policyDecision: 'ALLOW',
        approvalState: 'not_required',
        executionState: 'succeeded',
        resultClassification: 'success',
        correlationId: 'c3',
        argumentsFingerprint: '3'.repeat(64)
      });

      // v4 event (browser supervisor with origin withheld)
      const v4Service = withTrustedMetadata(audit, {
        actor: 'browser_supervisor',
        policyVersion: '1.0.0'
      });
      v4Service.record({
        invocationId: 'inv-v4',
        toolId: 'browser.open',
        riskClassification: 'RED',
        policyDecision: 'ALLOW',
        approvalState: 'approved',
        executionState: 'blocked',
        resultClassification: 'blocked',
        correlationId: 'c4',
        argumentsFingerprint: '4'.repeat(64),
        origin: null,
        originWithheld: 1,
        detailCode: 'sandbox_stopped'
      });

      const verification = audit.verifyEvents();
      expect(verification.valid).toBe(true);
      expect(verification.brokenAtIndex).toBeNull();
      expect(audit.events().map((e) => e.payloadVersion ?? 1)).toEqual([1, 2, 3, 4]);
    });
  });

  describe('SQLite Persistence with Migration 009-audit-v4', () => {
    it('persists and verifies v4 records in SQLite including browser_supervisor actor', () => {
      const db = new DatabaseSync(':memory:');
      applyMigrations(db, ':memory:');

      const sqliteAudit = createSqliteAuditService(db);
      const wrapped = withTrustedMetadata(sqliteAudit, {
        actor: 'browser_supervisor',
        policyVersion: '1.0.0'
      });

      wrapped.record({
        invocationId: 'inv-sqlite-v4',
        toolId: 'browser.open',
        riskClassification: 'RED',
        policyDecision: 'ALLOW',
        approvalState: 'approved',
        executionState: 'succeeded',
        resultClassification: 'success',
        correlationId: 'corr-sql',
        argumentsFingerprint: 'e'.repeat(64),
        origin: 'https://docs.github.com:443',
        originWithheld: 0,
        detailCode: 'sandbox_started'
      });

      const events = sqliteAudit.events();
      expect(events).toHaveLength(1);
      expect(events[0]?.payloadVersion).toBe(4);
      expect(events[0]?.actor).toBe('browser_supervisor');
      expect(events[0]?.origin).toBe('https://docs.github.com:443');
      expect(events[0]?.originWithheld).toBe(0);
      expect(events[0]?.detailCode).toBe('sandbox_started');

      const verification = sqliteAudit.verifyEvents();
      expect(verification.valid).toBe(true);
    });
  });
});
