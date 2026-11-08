import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ContentDraftStatus,
  ContentDraftV1,
  ContentPlatform,
  DraftContentResult,
  PreviewContentResult,
  PublishContentResult,
  ToolDefinition
} from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

export const CONTENT_DRAFT_TOOL_ID = 'content.draft';
export const CONTENT_PREVIEW_TOOL_ID = 'content.preview';
export const CONTENT_PUBLISH_TOOL_ID = 'content.publish';
export const CONTENT_BULK_PUBLISH_TOOL_ID = 'content.bulk_publish';
export const CONTENT_AUTOPOST_TOOL_ID = 'content.autopost';

export interface ContentPublishProvider {
  publish(draft: ContentDraftV1, destinationUri?: string): Promise<{ publishedUrl: string }>;
}

export class MockContentPublishProvider implements ContentPublishProvider {
  public async publish(
    draft: ContentDraftV1,
    destinationUri?: string
  ): Promise<{ publishedUrl: string }> {
    if (destinationUri) {
      return { publishedUrl: destinationUri };
    }
    switch (draft.targetPlatform) {
      case 'github_release':
        return {
          publishedUrl: `https://github.com/ultron-project/ultron/releases/tag/${encodeURIComponent(draft.title.toLowerCase().replace(/\s+/g, '-'))}`
        };
      case 'github_issue':
        return {
          publishedUrl: `https://github.com/ultron-project/ultron/issues/${Math.floor(100 + Math.random() * 900)}`
        };
      case 'webhook':
        return {
          publishedUrl: 'https://webhook.local.internal/events/200'
        };
      case 'social_digest':
        return {
          publishedUrl: `https://social.internal/posts/${randomUUID().slice(0, 8)}`
        };
    }
  }
}

interface ContentDraftRow {
  id: string;
  title: string;
  target_platform: string;
  content: string;
  metadata_json: string;
  status: string;
  published_at: string | null;
  published_url: string | null;
  created_at: string;
  updated_at: string;
}

export function createContentDraftToolDefinition(): ToolDefinition {
  return {
    id: CONTENT_DRAFT_TOOL_ID,
    name: 'Draft Structured Content',
    description:
      'Creates a locally formatted content draft for release notes, changelogs, issues, or announcements.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title or subject of the content draft' },
        targetPlatform: {
          type: 'string',
          enum: ['github_release', 'github_issue', 'webhook', 'social_digest'],
          description: 'Intended platform destination'
        },
        content: { type: 'string', description: 'Markdown or textual content body' },
        metadata: { type: 'object', description: 'Optional platform tags or metadata' }
      },
      required: ['title', 'targetPlatform', 'content']
    },
    outputDescription: 'Returns the persisted ContentDraftV1 record.'
  };
}

export function createContentPreviewToolDefinition(): ToolDefinition {
  return {
    id: CONTENT_PREVIEW_TOOL_ID,
    name: 'Preview Content Draft',
    description:
      'Renders platform-specific content preview and validates character bounds and formatting.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: 'Existing draft ID to preview' },
        title: { type: 'string', description: 'Content title' },
        targetPlatform: {
          type: 'string',
          enum: ['github_release', 'github_issue', 'webhook', 'social_digest']
        },
        content: { type: 'string', description: 'Markdown content body to validate' }
      },
      required: ['targetPlatform', 'content']
    },
    outputDescription:
      'Returns preview metrics including rendered markdown, character counts, and validation warnings.'
  };
}

export function createContentPublishToolDefinition(): ToolDefinition {
  return {
    id: CONTENT_PUBLISH_TOOL_ID,
    name: 'Publish Content Draft',
    description:
      'Publishes an approved content draft to an external platform. Strictly requires just-in-time owner authorization.',
    riskClassification: 'RED',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: 'ID of the approved draft to publish' },
        destinationUri: { type: 'string', description: 'Optional target webhook or platform URI' }
      },
      required: ['draftId']
    },
    outputDescription:
      'Returns publication receipt including platform URL and content SHA-256 payload hash.'
  };
}

export function createContentBulkPublishToolDefinition(): ToolDefinition {
  return {
    id: CONTENT_BULK_PUBLISH_TOOL_ID,
    name: 'Bulk Content Publish',
    description: 'Bulk external posting without per-item review is prohibited.',
    riskClassification: 'BLOCKED',
    inputSchema: { type: 'object', properties: {} },
    outputDescription: 'Always blocked by security policy gateway.'
  };
}

export function createContentAutopostToolDefinition(): ToolDefinition {
  return {
    id: CONTENT_AUTOPOST_TOOL_ID,
    name: 'Autonomous Autopost',
    description: 'Autonomous posting without interactive owner authorization is prohibited.',
    riskClassification: 'BLOCKED',
    inputSchema: { type: 'object', properties: {} },
    outputDescription: 'Always blocked by security policy gateway.'
  };
}

export function createContentDraftImplementation(db: DatabaseSync): ToolImplementation {
  return async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const title = String(args['title'] || '').trim();
    const targetPlatform = String(args['targetPlatform'] || '') as ContentPlatform;
    const content = String(args['content'] || '');
    const metadata = (args['metadata'] as Record<string, unknown>) ?? {};

    if (!title) throw new Error("Argument 'title' is required.");
    if (!['github_release', 'github_issue', 'webhook', 'social_digest'].includes(targetPlatform)) {
      throw new Error(`Unsupported target platform '${targetPlatform}'.`);
    }
    if (!content) throw new Error("Argument 'content' is required.");

    const id = `draft-${randomUUID()}`;
    const now = new Date().toISOString();

    db.prepare(
      `
      INSERT INTO content_drafts (
        id, title, target_platform, content, metadata_json,
        status, published_at, published_url, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'draft', NULL, NULL, ?, ?)
    `
    ).run(id, title, targetPlatform, content, JSON.stringify(metadata), now, now);

    const result: DraftContentResult = {
      draft: {
        id,
        title,
        targetPlatform,
        content,
        metadata,
        status: 'draft',
        publishedAt: null,
        publishedUrl: null,
        createdAt: now,
        updatedAt: now
      }
    };
    return result as unknown as Record<string, unknown>;
  };
}

export function createContentPreviewImplementation(db: DatabaseSync): ToolImplementation {
  return async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    let targetPlatform = String(args['targetPlatform'] || '') as ContentPlatform;
    let content = String(args['content'] || '');
    let title = String(args['title'] || '');
    const draftId = args['draftId'] ? String(args['draftId']) : undefined;

    if (draftId) {
      const row = db
        .prepare('SELECT * FROM content_drafts WHERE id = ?')
        .get(draftId) as unknown as ContentDraftRow | undefined;
      if (row) {
        targetPlatform = row.target_platform as ContentPlatform;
        content = row.content;
        title = row.title;
        // Mark as previewed
        db.prepare(
          "UPDATE content_drafts SET status = 'previewed', updated_at = ? WHERE id = ?"
        ).run(new Date().toISOString(), draftId);
      }
    }

    if (!content) throw new Error('Content string is required for preview.');

    const charCount = content.length;
    const wordCount = content.split(/\s+/).filter(Boolean).length;
    const warnings: string[] = [];

    // Platform validation checks
    if (targetPlatform === 'social_digest' && charCount > 280) {
      warnings.push(
        `Social digest exceeds short-form limit of 280 characters (${charCount} chars).`
      );
    }
    if (targetPlatform === 'github_release' && !content.includes('#')) {
      warnings.push('GitHub release draft contains no markdown heading tags.');
    }

    const result: PreviewContentResult = {
      targetPlatform,
      renderedMarkdown: `# ${title || 'Draft'}\n\n${content}`,
      characterCount: charCount,
      wordCount,
      valid: warnings.length === 0,
      warnings
    };
    return result as unknown as Record<string, unknown>;
  };
}

export function createContentPublishImplementation(
  db: DatabaseSync,
  provider: ContentPublishProvider = new MockContentPublishProvider()
): ToolImplementation {
  return async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const draftId = String(args['draftId'] || '').trim();
    const destinationUri = args['destinationUri'] ? String(args['destinationUri']) : undefined;

    if (!draftId) throw new Error("Argument 'draftId' is required.");

    const row = db.prepare('SELECT * FROM content_drafts WHERE id = ?').get(draftId) as unknown as
      ContentDraftRow | undefined;
    if (!row) {
      throw new Error(`Content draft '${draftId}' not found.`);
    }

    const draft: ContentDraftV1 = {
      id: row.id,
      title: row.title,
      targetPlatform: row.target_platform as ContentPlatform,
      content: row.content,
      metadata: JSON.parse(row.metadata_json || '{}'),
      status: row.status as ContentDraftStatus,
      publishedAt: row.published_at,
      publishedUrl: row.published_url,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };

    const pubResult = await provider.publish(draft, destinationUri);
    const now = new Date().toISOString();
    const contentPayloadHash = createHash('sha256').update(draft.content).digest('hex');

    db.prepare(
      `
      UPDATE content_drafts
      SET status = 'published', published_at = ?, published_url = ?, updated_at = ?
      WHERE id = ?
    `
    ).run(now, pubResult.publishedUrl, now, draftId);

    const result: PublishContentResult = {
      draftId,
      targetPlatform: draft.targetPlatform,
      publishedUrl: pubResult.publishedUrl,
      publishedAt: now,
      contentPayloadHash
    };
    return result as unknown as Record<string, unknown>;
  };
}
