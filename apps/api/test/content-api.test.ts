import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createEphemeralAuditKey } from '../src/security/audit-key.js';

describe('Content Operations HTTP Endpoints (ADR-036)', () => {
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

  it('manages content drafts and triggers approval workflow for publish', async () => {
    const ultron = getTestApp();

    // 1. Initial list of drafts is empty
    const listRes1 = await ultron.app.inject({
      method: 'GET',
      url: '/v1/content/drafts',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(listRes1.statusCode).toBe(200);
    expect(listRes1.json().drafts).toHaveLength(0);

    // 2. Create content draft via POST /v1/content/drafts
    const createRes = await ultron.app.inject({
      method: 'POST',
      url: '/v1/content/drafts',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {
        title: 'Release Announcement v2.0',
        targetPlatform: 'github_release',
        content:
          '## Major Upgrade\n\n- Fully autonomous proactive scheduler\n- Full privacy and zero cloud egress',
        metadata: { version: '2.0.0' }
      }
    });
    expect(createRes.statusCode).toBe(201);
    const draft = createRes.json().draft;
    expect(draft.id).toMatch(/^draft-/);
    expect(draft.title).toBe('Release Announcement v2.0');
    expect(draft.status).toBe('draft');

    // 3. Get single draft by ID
    const getRes = await ultron.app.inject({
      method: 'GET',
      url: `/v1/content/drafts/${draft.id}`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().title).toBe('Release Announcement v2.0');

    // 4. Preview draft
    const previewRes = await ultron.app.inject({
      method: 'POST',
      url: `/v1/content/drafts/${draft.id}/preview`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(previewRes.statusCode).toBe(200);
    const preview = previewRes.json();
    expect(preview.valid).toBe(true);
    expect(preview.characterCount).toBeGreaterThan(0);

    // 5. Attempt publish without pre-approval -> 202 Accepted (pending_approval)
    const publishRes1 = await ultron.app.inject({
      method: 'POST',
      url: `/v1/content/drafts/${draft.id}/publish`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(publishRes1.statusCode).toBe(202);
    const pendingInfo = publishRes1.json();
    expect(pendingInfo.status).toBe('pending_approval');
    expect(pendingInfo.invocationId).toBeDefined();

    // 6. Approve the pending publish invocation via Approvals API
    const approveRes = await ultron.app.inject({
      method: 'POST',
      url: '/v1/approvals',
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      },
      payload: {
        invocationId: pendingInfo.invocationId
      }
    });
    expect(approveRes.statusCode).toBe(200);
    const decisionResult = approveRes.json();
    expect(decisionResult.status).toBe('granted');

    // 7. Verify draft status updated to published
    const getFinal = await ultron.app.inject({
      method: 'GET',
      url: `/v1/content/drafts/${draft.id}`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        host: '127.0.0.1'
      }
    });
    expect(getFinal.statusCode).toBe(200);
    expect(getFinal.json().status).toBe('published');
    expect(getFinal.json().publishedUrl).toBeDefined();

    await ultron.close();
  });
});
