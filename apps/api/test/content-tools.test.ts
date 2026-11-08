import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database.js';
import {
  createToolSystem,
  CONTENT_DRAFT_TOOL_ID,
  CONTENT_PREVIEW_TOOL_ID,
  CONTENT_PUBLISH_TOOL_ID,
  CONTENT_BULK_PUBLISH_TOOL_ID,
  CONTENT_AUTOPOST_TOOL_ID,
  MockContentPublishProvider
} from '../src/tools/index.js';
import type {
  DraftContentResult,
  PreviewContentResult,
  PublishContentResult,
  ToolInvocation
} from '@ultron/contracts';

describe('Phase 10: Social, Developer & Content Operations (ADR-036)', () => {
  function makeInvocation(toolId: string, args: Record<string, unknown>): ToolInvocation {
    return {
      invocationId: `inv-${randomUUID()}`,
      toolId,
      arguments: args
    };
  }

  function setup() {
    const connection = openDatabase(':memory:');
    const toolSystem = createToolSystem(connection.db, process.cwd(), {
      contentPublishProvider: new MockContentPublishProvider()
    });
    return { connection, toolSystem };
  }

  it('classifies content tools under strict risk categories', () => {
    const { toolSystem } = setup();

    const draftDef = toolSystem.registry.get(CONTENT_DRAFT_TOOL_ID)!;
    const previewDef = toolSystem.registry.get(CONTENT_PREVIEW_TOOL_ID)!;
    const publishDef = toolSystem.registry.get(CONTENT_PUBLISH_TOOL_ID)!;
    const bulkDef = toolSystem.registry.get(CONTENT_BULK_PUBLISH_TOOL_ID)!;
    const autopostDef = toolSystem.registry.get(CONTENT_AUTOPOST_TOOL_ID)!;

    expect(toolSystem.policy.evaluate(draftDef).decision).toBe('ALLOW');
    expect(toolSystem.policy.evaluate(previewDef).decision).toBe('ALLOW');
    expect(toolSystem.policy.evaluate(publishDef).decision).toBe('REQUIRE_APPROVAL');
    expect(toolSystem.policy.evaluate(bulkDef).decision).toBe('BLOCK');
    expect(toolSystem.policy.evaluate(autopostDef).decision).toBe('BLOCK');
  });

  it('creates structured content draft with content.draft', async () => {
    const { toolSystem } = setup();

    const invocation = makeInvocation(CONTENT_DRAFT_TOOL_ID, {
      title: 'Release v1.2.0 - Core Engine',
      targetPlatform: 'github_release',
      content: '## New Features\n\n- Proactive scheduler daemon\n- Multi-step routine engine',
      metadata: { tag: 'v1.2.0' }
    });

    const runResult = await toolSystem.runner.run(invocation);
    expect(runResult.success).toBe(true);

    const result = runResult.data as unknown as DraftContentResult;
    expect(result.draft.id).toMatch(/^draft-/);
    expect(result.draft.title).toBe('Release v1.2.0 - Core Engine');
    expect(result.draft.targetPlatform).toBe('github_release');
    expect(result.draft.status).toBe('draft');
  });

  it('validates formatting and bounds with content.preview', async () => {
    const { toolSystem } = setup();

    // 1. Valid preview
    const invocation = makeInvocation(CONTENT_PREVIEW_TOOL_ID, {
      title: 'Major Update',
      targetPlatform: 'github_release',
      content: '## Highlights\n\nAll security tests pass.'
    });

    const runResult = await toolSystem.runner.run(invocation);
    expect(runResult.success).toBe(true);
    const previewRes = runResult.data as unknown as PreviewContentResult;

    expect(previewRes.valid).toBe(true);
    expect(previewRes.characterCount).toBeGreaterThan(0);
    expect(previewRes.renderedMarkdown).toContain('# Major Update');

    // 2. Warning on social digest over 280 characters
    const longSocial = 'A'.repeat(300);
    const socialInv = makeInvocation(CONTENT_PREVIEW_TOOL_ID, {
      title: 'Tweet',
      targetPlatform: 'social_digest',
      content: longSocial
    });

    const socialRun = await toolSystem.runner.run(socialInv);
    expect(socialRun.success).toBe(true);
    const socialPreview = socialRun.data as unknown as PreviewContentResult;

    expect(socialPreview.valid).toBe(false);
    expect(socialPreview.warnings[0]).toMatch(/exceeds short-form limit/i);
  });

  it('requires explicit JIT approval to publish content (RED gate)', async () => {
    const { toolSystem } = setup();

    // Draft a release
    const draftInv = makeInvocation(CONTENT_DRAFT_TOOL_ID, {
      title: 'Patch Release v1.0.1',
      targetPlatform: 'github_release',
      content: '## Bug Fixes\n\nResolved path issue.'
    });

    const draftRun = await toolSystem.runner.run(draftInv);
    expect(draftRun.success).toBe(true);
    const draftRes = draftRun.data as unknown as DraftContentResult;

    // Direct invocation without approval must be blocked
    const publishInv = makeInvocation(CONTENT_PUBLISH_TOOL_ID, {
      draftId: draftRes.draft.id
    });

    await expect(toolSystem.runner.run(publishInv)).rejects.toMatchObject({
      code: 'approval_required'
    });

    // Grant JIT approval for this specific call
    toolSystem.permissions.grant(publishInv);

    const publishRun = await toolSystem.runner.run(publishInv);
    expect(publishRun.success).toBe(true);
    const publishRes = publishRun.data as unknown as PublishContentResult;

    expect(publishRes.draftId).toBe(draftRes.draft.id);
    expect(publishRes.targetPlatform).toBe('github_release');
    expect(publishRes.publishedUrl).toContain('patch-release-v1.0.1');
    expect(publishRes.contentPayloadHash).toHaveLength(64);
  });

  it('unconditionally blocks bulk publishing and autonomous autoposting', async () => {
    const { toolSystem } = setup();

    const bulkInv = makeInvocation(CONTENT_BULK_PUBLISH_TOOL_ID, {});
    await expect(toolSystem.runner.run(bulkInv)).rejects.toMatchObject({
      code: 'policy_blocked'
    });

    const autopostInv = makeInvocation(CONTENT_AUTOPOST_TOOL_ID, {});
    await expect(toolSystem.runner.run(autopostInv)).rejects.toMatchObject({
      code: 'policy_blocked'
    });
  });
});
