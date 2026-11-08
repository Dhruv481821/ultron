import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ClientGenerateReportInput,
  ClientGenerateReportResult,
  ClientInteractionLogInput,
  ClientInteractionLogResult,
  ClientInteractionType,
  ClientInteractionV1,
  ClientLifecycleStage,
  ClientLookupInput,
  ClientLookupResult,
  ClientProjectReportV1,
  ClientRecordV1,
  ClientUpdateInput,
  ClientUpdateResult,
  ToolDefinition
} from '@ultron/contracts';
import type { ToolImplementation } from './runner.js';

export const CRM_LOOKUP_TOOL_ID = 'crm.client_lookup';
export const CRM_INTERACTION_LOG_TOOL_ID = 'crm.interaction_log';
export const CRM_GENERATE_REPORT_TOOL_ID = 'crm.generate_report';
export const CRM_CLIENT_UPDATE_TOOL_ID = 'crm.client_update';
export const CRM_EXPORT_CONTACTS_TOOL_ID = 'crm.export_contacts';
export const CRM_MASS_OUTREACH_TOOL_ID = 'crm.mass_outreach';

interface ClientRow {
  id: string;
  name: string;
  company: string;
  stage: string;
  primary_email: string;
  phone: string | null;
  notes: string | null;
  tags_json: string;
  created_at: string;
  updated_at: string;
}

interface ClientInteractionRow {
  id: string;
  client_id: string;
  type: string;
  summary: string;
  follow_up_date: string | null;
  recorded_at: string;
}

function mapClientRow(row: ClientRow): ClientRecordV1 {
  let tags: string[] = [];
  try {
    tags = JSON.parse(row.tags_json) as string[];
  } catch {
    tags = [];
  }

  return {
    id: row.id,
    name: row.name,
    company: row.company,
    stage: row.stage as ClientLifecycleStage,
    primaryEmail: row.primary_email,
    phone: row.phone ?? undefined,
    notes: row.notes ?? undefined,
    tags,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapInteractionRow(row: ClientInteractionRow): ClientInteractionV1 {
  return {
    id: row.id,
    clientId: row.client_id,
    type: row.type as ClientInteractionType,
    summary: row.summary,
    followUpDate: row.follow_up_date ?? undefined,
    recordedAt: row.recorded_at
  };
}

// ---------------------------------------------------------------------------
// Tool Definitions
// ---------------------------------------------------------------------------

export function createCrmLookupToolDefinition(): ToolDefinition {
  return {
    id: CRM_LOOKUP_TOOL_ID,
    name: 'Lookup Client Records',
    description: 'Searches local CRM client records by query, lifecycle stage, or tag.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search term matching name, company, or notes' },
        stage: {
          type: 'string',
          enum: ['lead', 'active', 'on_hold', 'archived'],
          description: 'Client lifecycle stage filter'
        },
        tag: { type: 'string', description: 'Tag label to filter' },
        limit: { type: 'number', description: 'Max number of client records to return' }
      }
    },
    outputDescription: 'Returns a list of matching ClientRecordV1 records and total count.'
  };
}

export function createCrmInteractionLogToolDefinition(): ToolDefinition {
  return {
    id: CRM_INTERACTION_LOG_TOOL_ID,
    name: 'Log Client Interaction',
    description:
      'Appends a structured interaction note (meeting, call, email, or internal note) to a client history.',
    riskClassification: 'YELLOW',
    inputSchema: {
      type: 'object',
      properties: {
        clientId: { type: 'string', description: 'Target client ID' },
        type: {
          type: 'string',
          enum: ['call', 'meeting', 'email', 'note'],
          description: 'Nature of the client interaction'
        },
        summary: { type: 'string', description: 'Summary notes and deliverables' },
        followUpDate: { type: 'string', description: 'Optional ISO date or deadline for follow-up' }
      },
      required: ['clientId', 'type', 'summary']
    },
    outputDescription: 'Returns the recorded ClientInteractionV1 and the associated ClientRecordV1.'
  };
}

export function createCrmGenerateReportToolDefinition(): ToolDefinition {
  return {
    id: CRM_GENERATE_REPORT_TOOL_ID,
    name: 'Generate Client Project Report',
    description:
      'Compiles a structured markdown progress and relationship report from local CRM and interaction data.',
    riskClassification: 'GREEN',
    inputSchema: {
      type: 'object',
      properties: {
        clientId: { type: 'string', description: 'Target client ID' },
        includeInteractions: {
          type: 'boolean',
          description: 'Whether to include full interaction history timeline'
        }
      },
      required: ['clientId']
    },
    outputDescription: 'Returns the compiled ClientProjectReportV1 with markdown digest.'
  };
}

export function createCrmClientUpdateToolDefinition(): ToolDefinition {
  return {
    id: CRM_CLIENT_UPDATE_TOOL_ID,
    name: 'Update Client Profile',
    description:
      'Modifies client lifecycle stage, contact info, billing metadata, or notes. Strictly RED-gated.',
    riskClassification: 'RED',
    inputSchema: {
      type: 'object',
      properties: {
        clientId: { type: 'string', description: 'Client record ID to update' },
        name: { type: 'string', description: 'Updated client contact name' },
        company: { type: 'string', description: 'Updated company or account name' },
        stage: {
          type: 'string',
          enum: ['lead', 'active', 'on_hold', 'archived'],
          description: 'Updated lifecycle stage'
        },
        primaryEmail: { type: 'string', description: 'Updated primary email address' },
        phone: { type: 'string', description: 'Updated contact phone number' },
        notes: { type: 'string', description: 'Updated account notes' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Updated tag array'
        }
      },
      required: ['clientId']
    },
    outputDescription: 'Returns the updated ClientRecordV1.'
  };
}

export function createCrmExportContactsToolDefinition(): ToolDefinition {
  return {
    id: CRM_EXPORT_CONTACTS_TOOL_ID,
    name: 'Mass Export Contacts',
    description: 'Bulk extraction or harvesting of client contact details. Prohibited by policy.',
    riskClassification: 'BLOCKED',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', description: 'Export format' }
      }
    },
    outputDescription: 'Unconditionally blocked.'
  };
}

export function createCrmMassOutreachToolDefinition(): ToolDefinition {
  return {
    id: CRM_MASS_OUTREACH_TOOL_ID,
    name: 'Mass Automated Outreach',
    description: 'Unsolicited bulk email blasting or marketing automation. Prohibited by policy.',
    riskClassification: 'BLOCKED',
    inputSchema: {
      type: 'object',
      properties: {
        template: { type: 'string', description: 'Email template' }
      }
    },
    outputDescription: 'Unconditionally blocked.'
  };
}

// ---------------------------------------------------------------------------
// Tool Implementations
// ---------------------------------------------------------------------------

export function createCrmLookupToolImplementation(database: DatabaseSync): ToolImplementation {
  return async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const input = args as unknown as ClientLookupInput;
    let querySql = 'SELECT * FROM clients WHERE 1=1';
    const params: (string | number)[] = [];

    if (input.stage) {
      querySql += ' AND stage = ?';
      params.push(input.stage);
    }

    if (input.query && input.query.trim().length > 0) {
      querySql += ' AND (name LIKE ? OR company LIKE ? OR notes LIKE ?)';
      const wildcard = `%${input.query.trim()}%`;
      params.push(wildcard, wildcard, wildcard);
    }

    if (input.tag && input.tag.trim().length > 0) {
      querySql += ' AND tags_json LIKE ?';
      params.push(`%"${input.tag.trim()}"%`);
    }

    querySql += ' ORDER BY updated_at DESC';

    const limit = typeof input.limit === 'number' && input.limit > 0 ? input.limit : 50;
    querySql += ' LIMIT ?';
    params.push(limit);

    const rows = database.prepare(querySql).all(...params) as unknown as ClientRow[];
    const clients = rows.map(mapClientRow);

    const result: ClientLookupResult = {
      clients,
      totalCount: clients.length
    };
    return result as unknown as Record<string, unknown>;
  };
}

export function createCrmInteractionLogToolImplementation(
  database: DatabaseSync
): ToolImplementation {
  return async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const input = args as unknown as ClientInteractionLogInput;
    if (!input.clientId || !input.type || !input.summary) {
      throw new Error('clientId, type, and summary are required to log an interaction.');
    }

    const clientRow = database
      .prepare('SELECT * FROM clients WHERE id = ?')
      .get(input.clientId) as unknown as ClientRow | undefined;

    if (!clientRow) {
      throw new Error(`Client with ID "${input.clientId}" not found.`);
    }

    const id = `int-${randomUUID()}`;
    const now = new Date().toISOString();

    database
      .prepare(
        `
        INSERT INTO client_interactions (id, client_id, type, summary, follow_up_date, recorded_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `
      )
      .run(
        id,
        input.clientId,
        input.type,
        input.summary.trim(),
        input.followUpDate?.trim() || null,
        now
      );

    // Update client updated_at
    database.prepare('UPDATE clients SET updated_at = ? WHERE id = ?').run(now, input.clientId);

    const updatedClientRow = database
      .prepare('SELECT * FROM clients WHERE id = ?')
      .get(input.clientId) as unknown as ClientRow;

    const interaction: ClientInteractionV1 = {
      id,
      clientId: input.clientId,
      type: input.type,
      summary: input.summary.trim(),
      followUpDate: input.followUpDate?.trim() || undefined,
      recordedAt: now
    };

    const result: ClientInteractionLogResult = {
      interaction,
      client: mapClientRow(updatedClientRow)
    };
    return result as unknown as Record<string, unknown>;
  };
}

export function createCrmGenerateReportToolImplementation(
  database: DatabaseSync
): ToolImplementation {
  return async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const input = args as unknown as ClientGenerateReportInput;
    if (!input.clientId) {
      throw new Error('clientId is required to generate a report.');
    }

    const clientRow = database
      .prepare('SELECT * FROM clients WHERE id = ?')
      .get(input.clientId) as unknown as ClientRow | undefined;

    if (!clientRow) {
      throw new Error(`Client with ID "${input.clientId}" not found.`);
    }

    const client = mapClientRow(clientRow);

    const interactionRows = database
      .prepare('SELECT * FROM client_interactions WHERE client_id = ? ORDER BY recorded_at DESC')
      .all(input.clientId) as unknown as ClientInteractionRow[];

    const interactions = interactionRows.map(mapInteractionRow);
    const now = new Date().toISOString();

    let markdown = `# Client Relationship & Status Report\n\n`;
    markdown += `**Client:** ${client.name}\n`;
    markdown += `**Company:** ${client.company}\n`;
    markdown += `**Stage:** ${client.stage.toUpperCase()}\n`;
    markdown += `**Email:** ${client.primaryEmail}\n`;
    if (client.phone) markdown += `**Phone:** ${client.phone}\n`;
    if (client.tags.length > 0) markdown += `**Tags:** ${client.tags.join(', ')}\n`;
    markdown += `**Generated At:** ${now}\n\n`;

    markdown += `## Account Notes\n`;
    markdown += `${client.notes || 'No specific notes recorded for this client.'}\n\n`;

    markdown += `## Interaction History (${interactions.length} entries)\n`;
    if (interactions.length === 0) {
      markdown += `*No logged meetings, calls, or communications yet.*\n`;
    } else {
      for (const item of interactions) {
        markdown += `- **[${item.type.toUpperCase()}]** (${new Date(item.recordedAt).toLocaleDateString()}): ${item.summary}`;
        if (item.followUpDate) {
          markdown += ` *(Follow-up deadline: ${item.followUpDate})*`;
        }
        markdown += `\n`;
      }
    }

    const report: ClientProjectReportV1 = {
      clientId: client.id,
      clientName: client.name,
      company: client.company,
      stage: client.stage,
      generatedAt: now,
      summaryMarkdown: markdown,
      interactionCount: interactions.length,
      recentInteractions: interactions
    };

    const result: ClientGenerateReportResult = { report };
    return result as unknown as Record<string, unknown>;
  };
}

export function createCrmClientUpdateToolImplementation(
  database: DatabaseSync
): ToolImplementation {
  return async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const input = args as unknown as ClientUpdateInput;
    if (!input.clientId) {
      throw new Error('clientId is required to update a client.');
    }

    const existingRow = database
      .prepare('SELECT * FROM clients WHERE id = ?')
      .get(input.clientId) as unknown as ClientRow | undefined;

    if (!existingRow) {
      throw new Error(`Client with ID "${input.clientId}" not found.`);
    }

    const previousStage = existingRow.stage as ClientLifecycleStage;
    const now = new Date().toISOString();

    const name = input.name !== undefined ? input.name.trim() : existingRow.name;
    const company = input.company !== undefined ? input.company.trim() : existingRow.company;
    const stage = input.stage !== undefined ? input.stage : existingRow.stage;
    const primaryEmail =
      input.primaryEmail !== undefined ? input.primaryEmail.trim() : existingRow.primary_email;
    const phone =
      input.phone !== undefined ? (input.phone ? input.phone.trim() : null) : existingRow.phone;
    const notes =
      input.notes !== undefined ? (input.notes ? input.notes.trim() : null) : existingRow.notes;
    const tagsJson = input.tags !== undefined ? JSON.stringify(input.tags) : existingRow.tags_json;

    database
      .prepare(
        `
        UPDATE clients
        SET name = ?, company = ?, stage = ?, primary_email = ?, phone = ?, notes = ?, tags_json = ?, updated_at = ?
        WHERE id = ?
      `
      )
      .run(name, company, stage, primaryEmail, phone, notes, tagsJson, now, input.clientId);

    const updatedRow = database
      .prepare('SELECT * FROM clients WHERE id = ?')
      .get(input.clientId) as unknown as ClientRow;

    const result: ClientUpdateResult = {
      client: mapClientRow(updatedRow),
      previousStage
    };
    return result as unknown as Record<string, unknown>;
  };
}
