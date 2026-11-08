import { describe, expect, it } from 'vitest';
import {
  EMAIL_DRAFT_CREATE_TOOL_ID,
  EMAIL_READ_TOOL_ID,
  EMAIL_SEARCH_TOOL_ID,
  EMAIL_SEND_TOOL_ID,
  MockEmailProvider,
  createEmailDraftCreateImplementation,
  createEmailDraftCreateToolDefinition,
  createEmailReadImplementation,
  createEmailReadToolDefinition,
  createEmailSearchImplementation,
  createEmailSearchToolDefinition,
  createEmailSendToolDefinition,
  emailSendImplementation
} from '../src/tools/email.js';
import { createPolicyGateway } from '../src/tools/policy.js';

describe('Phase 6: Bounded Email Integration Tools (ADR-030)', () => {
  const policy = createPolicyGateway();
  const provider = new MockEmailProvider();

  describe('Policy Gateway Invariants (ADR-030 & ROADMAP Phase 6)', () => {
    it('evaluates email.search as YELLOW (requires approval/scope)', () => {
      const def = createEmailSearchToolDefinition();
      expect(def.id).toBe(EMAIL_SEARCH_TOOL_ID);
      expect(def.riskClassification).toBe('YELLOW');
      const outcome = policy.evaluate(def);
      expect(outcome.decision).toBe('REQUIRE_APPROVAL');
    });

    it('evaluates email.read as YELLOW (requires approval/scope)', () => {
      const def = createEmailReadToolDefinition();
      expect(def.id).toBe(EMAIL_READ_TOOL_ID);
      expect(def.riskClassification).toBe('YELLOW');
      const outcome = policy.evaluate(def);
      expect(outcome.decision).toBe('REQUIRE_APPROVAL');
    });

    it('evaluates email.draft_create as YELLOW (requires approval/scope)', () => {
      const def = createEmailDraftCreateToolDefinition();
      expect(def.id).toBe(EMAIL_DRAFT_CREATE_TOOL_ID);
      expect(def.riskClassification).toBe('YELLOW');
      const outcome = policy.evaluate(def);
      expect(outcome.decision).toBe('REQUIRE_APPROVAL');
    });

    it('strictly BLOCKS email.send by policy gateway', () => {
      const def = createEmailSendToolDefinition();
      expect(def.id).toBe(EMAIL_SEND_TOOL_ID);
      expect(def.riskClassification).toBe('BLOCKED');
      const outcome = policy.evaluate(def);
      expect(outcome.decision).toBe('BLOCK');
      expect(outcome.approvalRequired).toBe(false);
    });

    it('throws if emailSendImplementation is executed', async () => {
      await expect(emailSendImplementation({})).rejects.toThrow(
        /strictly BLOCKED by Phase 6 security policy/i
      );
    });
  });

  describe('email.search execution', () => {
    const searchImpl = createEmailSearchImplementation(provider);

    it('searches messages matching subject or sender', async () => {
      const res = (await searchImpl({ q: 'Security' })) as {
        items: unknown[];
        totalEstimated: number;
      };
      expect(res.totalEstimated).toBe(1);
      expect(res.items[0]).toMatchObject({
        id: 'msg-101',
        from: 'security@example.com',
        subject: 'Q4 Architecture Review Schedule'
      });
    });

    it('returns empty array if no match found', async () => {
      const res = (await searchImpl({ q: 'non-existent-topic' })) as {
        items: unknown[];
        totalEstimated: number;
      };
      expect(res.totalEstimated).toBe(0);
      expect(res.items).toHaveLength(0);
    });

    it('rejects invalid argument types', async () => {
      await expect(searchImpl({ q: 123 as unknown as string })).rejects.toThrow(
        /requires a non-empty 'q' string/i
      );
    });
  });

  describe('email.read execution & untrusted data envelope (ADR-030)', () => {
    const readImpl = createEmailReadImplementation(provider);

    it('reads message and returns envelope tagged with untrusted: true', async () => {
      const res = (await readImpl({ messageId: 'msg-101' })) as Record<string, unknown>;
      expect(res.untrusted).toBe(true);
      expect(res.id).toBe('msg-101');
      expect(res.subject).toBe('Q4 Architecture Review Schedule');
      expect(res.textBody).toContain('tomorrow at 10:00 AM UTC');
    });

    it('fails closed when message does not exist', async () => {
      await expect(readImpl({ messageId: 'msg-999' })).rejects.toThrow(/not found/i);
    });
  });

  describe('email.draft_create execution', () => {
    const draftImpl = createEmailDraftCreateImplementation(provider);

    it('creates a draft and returns webPreviewUrl for owner review', async () => {
      const res = (await draftImpl({
        to: ['reviewer@example.com'],
        subject: 'Re: Q4 Review RSVP',
        body: 'I will attend the review.'
      })) as { draftId: string; webPreviewUrl: string };

      expect(res.draftId).toBe('draft-1');
      expect(res.webPreviewUrl).toContain('mail.google.com');
      expect(res.webPreviewUrl).toContain('compose=draft-1');
    });

    it('validates required recipient arrays', async () => {
      await expect(
        draftImpl({
          to: 'invalid-string' as unknown as string[],
          subject: 'Test',
          body: 'Hello'
        })
      ).rejects.toThrow(/requires a non-empty array of 'to' string recipients/i);
    });
  });
});
