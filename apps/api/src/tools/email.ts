import type {
  EmailDraftCreateInput,
  EmailDraftCreateResult,
  EmailReadInput,
  EmailSearchInput,
  EmailSearchResult,
  ToolDefinition,
  UntrustedEmailContentV1
} from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

export const EMAIL_SEARCH_TOOL_ID = 'email.search';
export const EMAIL_READ_TOOL_ID = 'email.read';
export const EMAIL_DRAFT_CREATE_TOOL_ID = 'email.draft_create';
export const EMAIL_SEND_TOOL_ID = 'email.send';

export interface EmailProvider {
  search(input: EmailSearchInput): Promise<EmailSearchResult>;
  read(input: EmailReadInput): Promise<UntrustedEmailContentV1>;
  createDraft(input: EmailDraftCreateInput): Promise<EmailDraftCreateResult>;
}

/**
 * In-memory mock email provider for deterministic testing & isolated local execution.
 */
export class MockEmailProvider implements EmailProvider {
  private messages = new Map<string, UntrustedEmailContentV1>([
    [
      'msg-101',
      {
        untrusted: true,
        id: 'msg-101',
        threadId: 'th-101',
        from: 'security@example.com',
        to: ['owner@ultron.local'],
        subject: 'Q4 Architecture Review Schedule',
        date: '2026-11-04T08:00:00Z',
        textBody:
          'Hi Owner,\n\nThe Q4 Architecture Review is scheduled for tomorrow at 10:00 AM UTC.\nPlease confirm your attendance.\n\nBest,\nSecurity Team',
        snippet: 'The Q4 Architecture Review is scheduled for tomorrow at 10:00 AM UTC.'
      }
    ],
    [
      'msg-102',
      {
        untrusted: true,
        id: 'msg-102',
        threadId: 'th-102',
        from: 'alerts@monitoring.local',
        to: ['owner@ultron.local'],
        subject: 'Weekly Healthcheck Digest',
        date: '2026-11-03T23:00:00Z',
        textBody: 'All 8 core services operational. Memory utilization normal at 24%.',
        snippet: 'All 8 core services operational. Memory utilization normal.'
      }
    ]
  ]);

  private drafts = new Map<string, EmailDraftCreateInput>();
  private nextDraftIndex = 1;

  async search(input: EmailSearchInput): Promise<EmailSearchResult> {
    const qLower = input.q.toLowerCase();
    const hits = Array.from(this.messages.values())
      .filter(
        (m) =>
          m.subject.toLowerCase().includes(qLower) ||
          m.from.toLowerCase().includes(qLower) ||
          m.textBody.toLowerCase().includes(qLower)
      )
      .slice(0, input.maxResults ?? 10)
      .map((m) => ({
        id: m.id,
        threadId: m.threadId,
        date: m.date,
        from: m.from,
        subject: m.subject,
        snippet: m.snippet
      }));

    return {
      items: hits,
      totalEstimated: hits.length
    };
  }

  async read(input: EmailReadInput): Promise<UntrustedEmailContentV1> {
    const msg = this.messages.get(input.messageId);
    if (!msg) {
      throw new Error(`Email message with ID '${input.messageId}' not found.`);
    }
    return msg;
  }

  async createDraft(input: EmailDraftCreateInput): Promise<EmailDraftCreateResult> {
    const draftId = `draft-${this.nextDraftIndex++}`;
    this.drafts.set(draftId, input);

    return {
      draftId,
      messageId: `msg-draft-${draftId}`,
      webPreviewUrl: `https://mail.google.com/mail/u/0/#drafts?compose=${draftId}`
    };
  }
}

// -----------------------------------------------------------------------------
// Tool Definitions
// -----------------------------------------------------------------------------

export function createEmailSearchToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: EMAIL_SEARCH_TOOL_ID,
    name: 'Email Search',
    description: "Search messages in the owner's email account matching a query string.",
    riskClassification: 'YELLOW',
    inputSchema: {
      type: 'object',
      properties: {
        q: {
          type: 'string',
          description: 'Search query string (e.g., "from:security", "subject:review").'
        },
        maxResults: {
          type: 'number',
          description: 'Maximum number of items to return (1-25).'
        }
      },
      required: ['q']
    },
    outputDescription: 'List of matching email summaries with metadata.',
    timeoutMs: 5_000
  });
}

export function createEmailReadToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: EMAIL_READ_TOOL_ID,
    name: 'Email Read',
    description:
      'Read an email message by messageId, returning a sanitized untrusted content envelope.',
    riskClassification: 'YELLOW',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: {
          type: 'string',
          description: 'Unique message identifier to retrieve.'
        }
      },
      required: ['messageId']
    },
    outputDescription: 'Sanitized email message envelope tagged with untrusted: true.',
    timeoutMs: 5_000
  });
}

export function createEmailDraftCreateToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: EMAIL_DRAFT_CREATE_TOOL_ID,
    name: 'Email Draft Create',
    description:
      'Create an email draft in the mailbox. Completely reversible; does NOT transmit email.',
    riskClassification: 'YELLOW',
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of recipient email addresses.'
        },
        subject: {
          type: 'string',
          description: 'Email subject line.'
        },
        body: {
          type: 'string',
          description: 'Draft body content.'
        },
        cc: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of CC email addresses.'
        },
        threadId: {
          type: 'string',
          description: 'Optional threadId for replying to an existing conversation.'
        }
      },
      required: ['to', 'subject', 'body']
    },
    outputDescription: 'Draft creation confirmation with draftId and web preview URL.',
    timeoutMs: 5_000
  });
}

export function createEmailSendToolDefinition(): ToolDefinition {
  return Object.freeze({
    id: EMAIL_SEND_TOOL_ID,
    name: 'Email Send',
    description:
      'Direct email transmission. Strictly BLOCKED in Phase 6 to enforce human-in-the-loop sending.',
    riskClassification: 'BLOCKED',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'array', items: { type: 'string' } },
        subject: { type: 'string' },
        body: { type: 'string' }
      },
      required: ['to', 'subject', 'body']
    },
    outputDescription: 'Blocked by policy.',
    timeoutMs: 1_000
  });
}

// -----------------------------------------------------------------------------
// Tool Implementations
// -----------------------------------------------------------------------------

export function createEmailSearchImplementation(provider: EmailProvider): ToolImplementation {
  return async (args) => {
    const q = args['q'];
    if (typeof q !== 'string' || q.trim().length === 0) {
      throw new Error("email.search requires a non-empty 'q' string argument.");
    }
    const maxResults = typeof args['maxResults'] === 'number' ? args['maxResults'] : 10;
    return (await provider.search({ q, maxResults })) as unknown as Record<string, unknown>;
  };
}

export function createEmailReadImplementation(provider: EmailProvider): ToolImplementation {
  return async (args) => {
    const messageId = args['messageId'];
    if (typeof messageId !== 'string' || messageId.trim().length === 0) {
      throw new Error("email.read requires a non-empty 'messageId' string argument.");
    }
    return (await provider.read({ messageId })) as unknown as Record<string, unknown>;
  };
}

export function createEmailDraftCreateImplementation(provider: EmailProvider): ToolImplementation {
  return async (args) => {
    const to = args['to'];
    if (!Array.isArray(to) || to.length === 0 || !to.every((t) => typeof t === 'string')) {
      throw new Error("email.draft_create requires a non-empty array of 'to' string recipients.");
    }
    const subject = args['subject'];
    if (typeof subject !== 'string') {
      throw new Error("email.draft_create requires a 'subject' string.");
    }
    const body = args['body'];
    if (typeof body !== 'string') {
      throw new Error("email.draft_create requires a 'body' string.");
    }
    const cc = Array.isArray(args['cc']) ? (args['cc'] as string[]) : undefined;
    const threadId = typeof args['threadId'] === 'string' ? args['threadId'] : undefined;

    return (await provider.createDraft({ to, subject, body, cc, threadId })) as unknown as Record<
      string,
      unknown
    >;
  };
}

export const emailSendImplementation: ToolImplementation = async () => {
  throw new Error('email.send is strictly BLOCKED by Phase 6 security policy.');
};
