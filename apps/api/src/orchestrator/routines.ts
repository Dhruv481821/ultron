import type { PlanExecutionReportV1, WorkflowRoutineV1 } from '@ultron/contracts';
import type { PlanExecutionEngine } from './planner.js';

export class RoutineManager {
  private readonly routines = new Map<string, WorkflowRoutineV1>();

  constructor() {
    this.registerBuiltinRoutines();
  }

  private registerBuiltinRoutines(): void {
    // Builtin Routine 1: Workspace Healthcheck
    this.register({
      id: 'routine-workspace-healthcheck',
      name: 'Workspace Integrity Check',
      description: 'Scans workspace directory, verifies system time, and computes memory metrics.',
      goalTemplate: 'Perform full integrity audit of workspace and system telemetry.',
      parameters: [],
      steps: [
        {
          id: 'step-1',
          description: 'Check current system clock and epoch',
          toolName: 'system.dateTime',
          parameters: {}
        },
        {
          id: 'step-2',
          description: 'List files in workspace root',
          toolName: 'file.listDirectory',
          parameters: { path: '.' },
          dependsOnStepId: 'step-1'
        },
        {
          id: 'step-3',
          description: 'Calculate baseline operational index',
          toolName: 'math.calculate',
          parameters: { expression: '1024 * 8' },
          dependsOnStepId: 'step-2'
        }
      ],
      createdAt: '2026-11-04T08:00:00Z'
    });

    // Builtin Routine 2: Morning Briefing
    this.register({
      id: 'routine-morning-briefing',
      name: 'Daily Morning Briefing',
      description: 'Aggregates upcoming calendar events and searches high-priority unread emails.',
      goalTemplate: 'Compile morning schedule and email action items.',
      parameters: [
        {
          name: 'query',
          description: 'Search filter for priority emails',
          defaultValue: 'Security'
        }
      ],
      steps: [
        {
          id: 'step-1',
          description: 'List upcoming calendar events',
          toolName: 'calendar.list',
          parameters: { maxResults: 10 }
        },
        {
          id: 'step-2',
          description: 'Search priority email communications',
          toolName: 'email.search',
          parameters: { q: '{{query}}' },
          dependsOnStepId: 'step-1'
        }
      ],
      createdAt: '2026-11-04T08:00:00Z'
    });

    // Builtin Routine 3: Client Executive Briefing & Status Sync (ADR-037 + ADR-036)
    this.register({
      id: 'routine-client-executive-briefing',
      name: 'Client Executive Briefing & Operations Sync',
      description:
        'Queries active CRM client accounts, drafts an executive briefing digest, and previews markdown rendering.',
      goalTemplate: 'Reconcile active client accounts and publish executive summary draft.',
      parameters: [
        {
          name: 'stage',
          description: 'Client lifecycle stage filter',
          defaultValue: 'active'
        },
        {
          name: 'digestTitle',
          description: 'Executive briefing title',
          defaultValue: 'Weekly Client Operations Digest'
        }
      ],
      steps: [
        {
          id: 'step-1',
          description: 'Lookup active CRM client records',
          toolName: 'crm.client_lookup',
          parameters: { stage: '{{stage}}', limit: 10 }
        },
        {
          id: 'step-2',
          description: 'Draft structured briefing digest',
          toolName: 'content.draft',
          parameters: {
            title: '{{digestTitle}}',
            targetPlatform: 'social_digest',
            content: 'Weekly Client Operations Sync: Evaluated client records in stage {{stage}}.'
          },
          dependsOnStepId: 'step-1'
        },
        {
          id: 'step-3',
          description: 'Preview formatted briefing digest',
          toolName: 'content.preview',
          parameters: {
            title: '{{digestTitle}}',
            targetPlatform: 'social_digest',
            content: 'Weekly Client Operations Sync: Evaluated client records in stage {{stage}}.'
          },
          dependsOnStepId: 'step-2'
        }
      ],
      createdAt: '2026-11-08T08:00:00Z'
    });

    // Builtin Routine 4: Workspace Release & Integrity Pipeline (ADR-036 + ADR-033)
    this.register({
      id: 'routine-workspace-release-pipeline',
      name: 'Workspace Release & Integrity Pipeline',
      description:
        'Audits workspace filesystem directory, captures system timestamp, and compiles structured release announcement.',
      goalTemplate:
        'Perform release integrity verification and draft release notes for {{version}}.',
      parameters: [
        {
          name: 'version',
          description: 'Release version tag',
          defaultValue: 'v3.1.0'
        }
      ],
      steps: [
        {
          id: 'step-1',
          description: 'Capture system verification timestamp',
          toolName: 'system.dateTime',
          parameters: {}
        },
        {
          id: 'step-2',
          description: 'List workspace contents for release inventory',
          toolName: 'file.listDirectory',
          parameters: { path: '.' },
          dependsOnStepId: 'step-1'
        },
        {
          id: 'step-3',
          description: 'Draft release announcement changelog',
          toolName: 'content.draft',
          parameters: {
            title: 'Release {{version}} Highlights',
            targetPlatform: 'github_release',
            content:
              '# Release {{version}}\n\n- End-to-end multi-phase compound routines verified.\n- Fail-closed security boundaries active.'
          },
          dependsOnStepId: 'step-2'
        },
        {
          id: 'step-4',
          description: 'Validate and preview markdown release draft',
          toolName: 'content.preview',
          parameters: {
            title: 'Release {{version}} Highlights',
            targetPlatform: 'github_release',
            content:
              '# Release {{version}}\n\n- End-to-end multi-phase compound routines verified.\n- Fail-closed security boundaries active.'
          },
          dependsOnStepId: 'step-3'
        }
      ],
      createdAt: '2026-11-08T08:00:00Z'
    });

    // Builtin Routine 6: Daily Instagram Edit & Upload Prep
    this.register({
      id: 'routine-daily-instagram-edit',
      name: 'Daily Instagram Edit & Upload Prep',
      description:
        'Drafts a daily Instagram Reel/Post edit script with caption & hashtags, previews it, and opens your Instagram profile ready for upload.',
      goalTemplate:
        'Prepare daily Instagram edit draft for topic {{topic}} and open Instagram.',
      parameters: [
        {
          name: 'topic',
          description: 'Daily Instagram edit theme or topic',
          defaultValue: 'AI & Marketing Growth'
        }
      ],
      steps: [
        {
          id: 'step-1',
          description: 'Draft daily Instagram Reel/Post edit & caption',
          toolName: 'content.draft',
          parameters: {
            title: 'Daily Instagram Edit: {{topic}}',
            targetPlatform: 'instagram',
            content:
              '# Daily Instagram Edit: {{topic}}\n\n- **Hook (0-3s):** Bold visual + 1-line problem statement.\n- **Edit (3-15s):** Fast-cut B-roll + captions.\n- **CTA:** Save & share with your team.\n\n**Hashtags:** #AIMarketing #Growth #Ultron #Reels'
          }
        },
        {
          id: 'step-2',
          description: 'Preview Instagram edit draft',
          toolName: 'content.preview',
          parameters: {
            title: 'Daily Instagram Edit: {{topic}}',
            targetPlatform: 'instagram',
            content:
              '# Daily Instagram Edit: {{topic}}\n\n- **Hook (0-3s):** Bold visual + 1-line problem statement.\n- **Edit (3-15s):** Fast-cut B-roll + captions.\n- **CTA:** Save & share with your team.\n\n**Hashtags:** #AIMarketing #Growth #Ultron #Reels'
          },
          dependsOnStepId: 'step-1'
        },
        {
          id: 'step-3',
          description: 'Open Instagram handle for review and upload',
          toolName: 'handles.open',
          parameters: { platform: 'instagram' },
          dependsOnStepId: 'step-2'
        }
      ],
      createdAt: '2026-12-22T12:00:00Z'
    });

    // Builtin Routine 7: Daily Automated Marketing Digest
    this.register({
      id: 'routine-daily-marketing-digest',
      name: 'Daily Automated Marketing Digest',
      description:
        'Lists your enabled marketing handles/websites, drafts a daily executive marketing summary, and previews it.',
      goalTemplate: 'Compile daily marketing digest for {{focus}}.',
      parameters: [
        {
          name: 'focus',
          description: 'Marketing channel or campaign focus',
          defaultValue: 'Ads, SEO & Social Growth'
        }
      ],
      steps: [
        {
          id: 'step-1',
          description: 'Load enabled marketing handles & accounts',
          toolName: 'handles.list',
          parameters: {}
        },
        {
          id: 'step-2',
          description: 'Draft daily marketing executive brief',
          toolName: 'content.draft',
          parameters: {
            title: 'Daily Marketing Digest: {{focus}}',
            targetPlatform: 'marketing_digest',
            content:
              '# Daily Marketing Digest ({{focus}})\n\n- Checked configured marketing dashboards & social handles.\n- Ready for campaign review, UTM link tracking, and snapshot monitoring.'
          },
          dependsOnStepId: 'step-1'
        },
        {
          id: 'step-3',
          description: 'Preview marketing digest',
          toolName: 'content.preview',
          parameters: {
            title: 'Daily Marketing Digest: {{focus}}',
            targetPlatform: 'marketing_digest',
            content:
              '# Daily Marketing Digest ({{focus}})\n\n- Checked configured marketing dashboards & social handles.\n- Ready for campaign review, UTM link tracking, and snapshot monitoring.'
          },
          dependsOnStepId: 'step-2'
        }
      ],
      createdAt: '2026-12-22T12:30:00Z'
    });

    // Builtin Routine 5: Client Engagement & Stage Promotion Workflow (ADR-037 RED Gate)
    this.register({
      id: 'routine-client-engagement-upgrade',
      name: 'Client Engagement & Promotion Workflow',
      description:
        'Queries client directory, submits RED-gated proposal to activate client account, and drafts partnership welcome.',
      goalTemplate:
        'Promote client {{clientId}} to active status and prepare partnership announcement.',
      parameters: [
        {
          name: 'clientId',
          description: 'Target client record ID to activate',
          defaultValue: 'client-101'
        }
      ],
      steps: [
        {
          id: 'step-1',
          description: 'Lookup existing client directory',
          toolName: 'crm.client_lookup',
          parameters: { limit: 5 }
        },
        {
          id: 'step-2',
          description: 'Promote client lifecycle stage to active (RED gate)',
          toolName: 'crm.client_update',
          parameters: {
            clientId: '{{clientId}}',
            stage: 'active',
            notes: 'Promoted via autonomous engagement routine.'
          },
          dependsOnStepId: 'step-1'
        },
        {
          id: 'step-3',
          description: 'Draft welcome announcement upon approval',
          toolName: 'content.draft',
          parameters: {
            title: 'Partnership Activated: {{clientId}}',
            targetPlatform: 'social_digest',
            content: 'Client relationship {{clientId}} officially transitioned to active status.'
          },
          dependsOnStepId: 'step-2'
        }
      ],
      createdAt: '2026-11-08T08:00:00Z'
    });
  }

  register(routine: WorkflowRoutineV1): void {
    this.routines.set(routine.id, routine);
  }

  get(id: string): WorkflowRoutineV1 | undefined {
    return this.routines.get(id);
  }

  list(): WorkflowRoutineV1[] {
    return Array.from(this.routines.values());
  }

  /**
   * Compiles and executes a routine using the PlanExecutionEngine.
   */
  async executeRoutine(
    routineId: string,
    params: Record<string, string> = {},
    planEngine: PlanExecutionEngine,
    signal?: AbortSignal
  ): Promise<PlanExecutionReportV1> {
    const routine = this.routines.get(routineId);
    if (!routine) {
      throw new Error(`Routine '${routineId}' not found.`);
    }

    // Merge default parameters
    const mergedParams: Record<string, string> = {};
    for (const p of routine.parameters) {
      if (p.defaultValue) {
        mergedParams[p.name] = p.defaultValue;
      }
    }
    Object.assign(mergedParams, params);

    // Substitute parameters in goal and steps
    let compiledGoal = routine.goalTemplate;
    for (const [k, v] of Object.entries(mergedParams)) {
      compiledGoal = compiledGoal.replaceAll(`{{${k}}}`, v);
    }

    const compiledSteps = routine.steps.map((step) => {
      const substitutedParams: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(step.parameters)) {
        if (typeof val === 'string') {
          let s = val;
          for (const [k, v] of Object.entries(mergedParams)) {
            s = s.replaceAll(`{{${k}}}`, v);
          }
          substitutedParams[key] = s;
        } else {
          substitutedParams[key] = val;
        }
      }

      return {
        id: step.id,
        description: step.description,
        toolName: step.toolName,
        parameters: substitutedParams,
        dependsOnStepId: step.dependsOnStepId
      };
    });

    return await planEngine.executePlan({
      goal: compiledGoal,
      steps: compiledSteps,
      signal
    });
  }
}
