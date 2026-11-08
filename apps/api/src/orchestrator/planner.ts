import { randomUUID } from 'node:crypto';
import type {
  PlanExecutionReportV1,
  PlanExecutionStatus,
  PlanStepStatus,
  PlanStepV1,
  RiskClassification
} from '@ultron/contracts';
import type { ToolSystem } from '../tools/index.js';

export interface PlanGoalInput {
  goal: string;
  steps: Array<{
    id: string;
    description: string;
    toolName: string;
    parameters: Record<string, unknown>;
    dependsOnStepId?: string | undefined;
  }>;
  signal?: AbortSignal | undefined;
}

export const MAX_STEPS_PER_PLAN = 10;

/**
 * PlanExecutionEngine (ADR-031):
 * Executes multi-step plans with strict policy gating, dependency tracking,
 * emergency-stop enforcement, and cooperative cancellation.
 */
export class PlanExecutionEngine {
  private readonly plans = new Map<string, PlanExecutionReportV1>();

  constructor(private readonly toolSystem: ToolSystem) {}

  getPlan(planId: string): PlanExecutionReportV1 | undefined {
    return this.plans.get(planId);
  }

  listPlans(): PlanExecutionReportV1[] {
    return Array.from(this.plans.values()).sort(
      (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
    );
  }

  /**
   * Execute a new multi-step plan.
   */
  async executePlan(input: PlanGoalInput): Promise<PlanExecutionReportV1> {
    const planId = `plan-${Date.now().toString()}-${Math.random().toString(36).slice(2, 7)}`;
    const startedAt = new Date().toISOString();

    if (input.steps.length === 0) {
      throw new Error('A plan must contain at least one step.');
    }

    if (input.steps.length > MAX_STEPS_PER_PLAN) {
      throw new Error(
        `Plan exceeds maximum allowed steps (${MAX_STEPS_PER_PLAN.toString()}). Got ${input.steps.length.toString()}.`
      );
    }

    // Initialize plan steps with policy classifications
    const steps: PlanStepV1[] = input.steps.map((s, idx) => {
      const toolDef = this.toolSystem.registry.get(s.toolName);
      const riskClass: RiskClassification = toolDef ? toolDef.riskClassification : 'BLOCKED';

      return {
        id: s.id,
        index: idx,
        description: s.description,
        toolName: s.toolName,
        parameters: { ...s.parameters },
        riskClass,
        status: 'pending' as PlanStepStatus,
        dependsOnStepId: s.dependsOnStepId
      };
    });

    const report = await this.runExecutionLoop(
      planId,
      input.goal,
      steps,
      startedAt,
      0,
      input.signal
    );
    this.plans.set(planId, report);
    return report;
  }

  /**
   * Resume execution of a plan that was paused for owner approval.
   */
  async resumePlan(planId: string, signal?: AbortSignal): Promise<PlanExecutionReportV1> {
    const existing = this.plans.get(planId);
    if (!existing) {
      throw new Error(`Plan '${planId}' not found.`);
    }

    if (existing.status !== 'paused_for_approval') {
      throw new Error(`Plan '${planId}' is not paused for approval (status: ${existing.status}).`);
    }

    // The paused step was approved by the owner; mark it completed
    const pausedStep = existing.steps[existing.currentStepIndex];
    if (pausedStep && pausedStep.status === 'approval_required') {
      pausedStep.status = 'completed';
      pausedStep.result = { approved: true, resumedAt: new Date().toISOString() };
    }

    const nextIndex = existing.currentStepIndex + 1;
    const updated = await this.runExecutionLoop(
      existing.planId,
      existing.goal,
      existing.steps,
      existing.startedAt,
      nextIndex,
      signal
    );

    this.plans.set(planId, updated);
    return updated;
  }

  private async runExecutionLoop(
    planId: string,
    goal: string,
    steps: PlanStepV1[],
    startedAt: string,
    startIndex: number,
    signal?: AbortSignal | undefined
  ): Promise<PlanExecutionReportV1> {
    let currentStepIndex = startIndex;
    let planStatus: PlanExecutionStatus = 'running';
    let haltReason: string | undefined = undefined;

    const stepResults = new Map<string, unknown>();

    // Collect results of already-completed steps
    for (let i = 0; i < startIndex; i++) {
      const s = steps[i];
      if (s && s.status === 'completed' && s.result !== undefined) {
        stepResults.set(s.id, s.result);
      }
    }

    for (let i = startIndex; i < steps.length; i++) {
      currentStepIndex = i;
      const step = steps[i];
      if (!step) continue;

      // 1. Emergency stop check (ADR-024)
      if (this.toolSystem.emergencyStop.isStopped()) {
        planStatus = 'stopped';
        haltReason = 'Emergency stop active; halting plan execution.';
        step.status = 'skipped';
        this.skipRemaining(steps, i + 1);
        break;
      }

      // 2. Cancellation signal check
      if (signal?.aborted) {
        planStatus = 'stopped';
        haltReason = 'Execution cancelled by caller.';
        step.status = 'skipped';
        this.skipRemaining(steps, i + 1);
        break;
      }

      // 3. Dependency resolution
      if (step.dependsOnStepId) {
        const depStep = steps.find((s) => s.id === step.dependsOnStepId);
        if (!depStep || depStep.status !== 'completed') {
          step.status = 'failed';
          step.error = `Prerequisite step '${step.dependsOnStepId}' did not complete successfully.`;
          planStatus = 'failed';
          haltReason = step.error;
          this.skipRemaining(steps, i + 1);
          break;
        }
      }

      // 4. Policy Gateway Evaluation
      const toolDef = this.toolSystem.registry.get(step.toolName);
      if (!toolDef) {
        step.status = 'failed';
        step.error = `Tool '${step.toolName}' is not registered.`;
        planStatus = 'failed';
        haltReason = step.error;
        this.skipRemaining(steps, i + 1);
        break;
      }

      const policyOutcome = this.toolSystem.policy.evaluate(toolDef);

      if (policyOutcome.decision === 'BLOCK') {
        step.status = 'failed';
        step.error = `Tool '${step.toolName}' is strictly BLOCKED by policy.`;
        planStatus = 'failed';
        haltReason = step.error;
        this.skipRemaining(steps, i + 1);
        break;
      }

      // 5. RED operations require explicit just-in-time owner approval
      if (step.riskClass === 'RED' || policyOutcome.approvalRequired) {
        step.status = 'approval_required';
        planStatus = 'paused_for_approval';
        haltReason = `Step '${step.id}' (${step.toolName}) requires explicit owner approval.`;
        // Pauses execution loop; subsequent steps remain pending
        break;
      }

      // 6. Execute GREEN / pre-authorized step
      step.status = 'executing';
      try {
        const invocationId = randomUUID();
        const runOptions = signal ? { signal } : undefined;
        const executionResult = await this.toolSystem.runner.run(
          {
            invocationId,
            toolId: step.toolName,
            arguments: step.parameters
          },
          runOptions
        );

        if (executionResult.success) {
          step.status = 'completed';
          step.result = executionResult.data;
          stepResults.set(step.id, executionResult.data);
        } else {
          step.status = 'failed';
          step.error = executionResult.errorMessage ?? 'Execution failed.';
          planStatus = 'failed';
          haltReason = step.error;
          this.skipRemaining(steps, i + 1);
          break;
        }
      } catch (err) {
        step.status = 'failed';
        step.error = err instanceof Error ? err.message : String(err);
        planStatus = 'failed';
        haltReason = step.error;
        this.skipRemaining(steps, i + 1);
        break;
      }
    }

    // Determine final status
    if (planStatus === 'running') {
      const allDone = steps.every((s) => s.status === 'completed');
      if (allDone) {
        planStatus = 'completed';
      }
    }

    return {
      planId,
      goal,
      status: planStatus,
      steps,
      currentStepIndex,
      startedAt,
      completedAt:
        planStatus === 'completed' || planStatus === 'failed' || planStatus === 'stopped'
          ? new Date().toISOString()
          : undefined,
      haltReason
    };
  }

  private skipRemaining(steps: PlanStepV1[], startIndex: number): void {
    for (let i = startIndex; i < steps.length; i++) {
      const s = steps[i];
      if (s) {
        s.status = 'skipped';
      }
    }
  }
}
