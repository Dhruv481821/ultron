import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database.js';
import { createToolSystem } from '../src/tools/index.js';
import { PlanExecutionEngine } from '../src/orchestrator/planner.js';
import { EMAIL_SEND_TOOL_ID, MockEmailProvider } from '../src/tools/email.js';

describe('Phase 6: Multi-Step Goal Planning Engine (ADR-031)', () => {
  function setupEngine() {
    const connection = openDatabase(':memory:');
    const toolSystem = createToolSystem(connection.db, process.cwd(), {
      emailProvider: new MockEmailProvider()
    });
    const engine = new PlanExecutionEngine(toolSystem);
    return { engine, toolSystem, connection };
  }

  it('successfully executes a multi-step plan of GREEN tools', async () => {
    const { engine } = setupEngine();

    const plan = await engine.executePlan({
      goal: 'Perform arithmetic and check system time',
      steps: [
        {
          id: 'step-1',
          description: 'Calculate 10 + 25',
          toolName: 'math.calculate',
          parameters: { expression: '10 + 25' }
        },
        {
          id: 'step-2',
          description: 'Calculate 5 * 6',
          toolName: 'math.calculate',
          parameters: { expression: '5 * 6' },
          dependsOnStepId: 'step-1'
        }
      ]
    });

    expect(plan.status).toBe('completed');
    expect(plan.steps[0]?.status).toBe('completed');
    expect(plan.steps[0]?.result).toEqual({ result: 35 });
    expect(plan.steps[1]?.status).toBe('completed');
    expect(plan.steps[1]?.result).toEqual({ result: 30 });
    expect(plan.completedAt).toBeDefined();
  });

  it('pauses plan when a RED / approval-required tool is encountered', async () => {
    const { engine } = setupEngine();

    const plan = await engine.executePlan({
      goal: 'Calculate data and request email search (YELLOW/approval)',
      steps: [
        {
          id: 'step-1',
          description: 'Calculate index',
          toolName: 'math.calculate',
          parameters: { expression: '1 + 1' }
        },
        {
          id: 'step-2',
          description: 'Search emails for quarterly review',
          toolName: 'email.search',
          parameters: { q: 'Quarterly' }
        },
        {
          id: 'step-3',
          description: 'Calculate final check',
          toolName: 'math.calculate',
          parameters: { expression: '2 + 2' }
        }
      ]
    });

    expect(plan.status).toBe('paused_for_approval');
    expect(plan.steps[0]?.status).toBe('completed');
    expect(plan.steps[1]?.status).toBe('approval_required');
    expect(plan.steps[2]?.status).toBe('pending');
    expect(plan.haltReason).toContain('requires explicit owner approval');
  });

  it('fails plan immediately when a BLOCKED tool is encountered', async () => {
    const { engine } = setupEngine();

    const plan = await engine.executePlan({
      goal: 'Attempt unauthorized email sending',
      steps: [
        {
          id: 'step-1',
          description: 'Calculate safe math',
          toolName: 'math.calculate',
          parameters: { expression: '100 / 2' }
        },
        {
          id: 'step-2',
          description: 'Autonomous email send (BLOCKED)',
          toolName: EMAIL_SEND_TOOL_ID,
          parameters: { to: ['target@example.com'], subject: 'Test', body: 'Blocked' }
        },
        {
          id: 'step-3',
          description: 'Next step',
          toolName: 'math.calculate',
          parameters: { expression: '1 + 1' }
        }
      ]
    });

    expect(plan.status).toBe('failed');
    expect(plan.steps[0]?.status).toBe('completed');
    expect(plan.steps[1]?.status).toBe('failed');
    expect(plan.steps[1]?.error).toContain('strictly BLOCKED');
    expect(plan.steps[2]?.status).toBe('skipped');
  });

  it('fails plan if a prerequisite dependency step fails', async () => {
    const { engine } = setupEngine();

    const plan = await engine.executePlan({
      goal: 'Test dependency failure cascade',
      steps: [
        {
          id: 'step-1',
          description: 'Invalid math expression',
          toolName: 'math.calculate',
          parameters: { expression: 'invalid + expression' }
        },
        {
          id: 'step-2',
          description: 'Dependent calculation',
          toolName: 'math.calculate',
          parameters: { expression: '1 + 1' },
          dependsOnStepId: 'step-1'
        }
      ]
    });

    expect(plan.status).toBe('failed');
    expect(plan.steps[0]?.status).toBe('failed');
    expect(plan.steps[1]?.status).toBe('skipped');
  });

  it('halts immediately when emergency stop is triggered (ADR-024)', async () => {
    const { engine, toolSystem } = setupEngine();

    // Trigger emergency stop
    toolSystem.emergencyStop.stop('Manual operator emergency stop');

    const plan = await engine.executePlan({
      goal: 'Attempt plan during emergency stop',
      steps: [
        {
          id: 'step-1',
          description: 'Calculate 1 + 1',
          toolName: 'math.calculate',
          parameters: { expression: '1 + 1' }
        }
      ]
    });

    expect(plan.status).toBe('stopped');
    expect(plan.steps[0]?.status).toBe('skipped');
    expect(plan.haltReason).toContain('Emergency stop active');
  });

  it('honors cooperative cancellation via AbortSignal', async () => {
    const { engine } = setupEngine();
    const controller = new AbortController();
    controller.abort();

    const plan = await engine.executePlan({
      goal: 'Pre-aborted plan',
      steps: [
        {
          id: 'step-1',
          description: 'Calculate 1 + 1',
          toolName: 'math.calculate',
          parameters: { expression: '1 + 1' }
        }
      ],
      signal: controller.signal
    });

    expect(plan.status).toBe('stopped');
    expect(plan.steps[0]?.status).toBe('skipped');
    expect(plan.haltReason).toContain('Execution cancelled by caller');
  });

  it('enforces maximum step boundary (max 10 steps)', async () => {
    const { engine } = setupEngine();
    const elevenSteps = Array.from({ length: 11 }, (_, i) => ({
      id: `step-${i}`,
      description: `Step ${i}`,
      toolName: 'math.calculate',
      parameters: { expression: '1 + 1' }
    }));

    await expect(
      engine.executePlan({
        goal: 'Over-budget plan',
        steps: elevenSteps
      })
    ).rejects.toThrow(/Plan exceeds maximum allowed steps \(10\)/);
  });
});
