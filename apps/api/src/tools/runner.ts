import { randomUUID } from 'node:crypto';

import type { ToolDefinition, ToolInvocation, ToolResult } from '@ultron/contracts';

import type { PermissionGateway } from './approval.js';
import type { AuditService } from './audit.js';
import type { CapabilityService } from './capability-token.js';
import type { PolicyGateway } from './policy.js';
import type { ToolRegistry } from './registry.js';

export type ToolImplementation = (
  argumentsValue: Record<string, unknown>
) => Promise<Record<string, unknown>>;

export type ToolRunnerErrorCode =
  | 'tool_not_found'
  | 'invalid_arguments'
  | 'policy_blocked'
  | 'approval_required'
  | 'execution_failed'
  | 'capability_required'
  | 'capability_invalid'
  | 'capability_expired'
  | 'capability_revoked'
  | 'capability_consumed'
  | 'capability_scope_mismatch';

export class ToolRunnerError extends Error {
  public readonly code: ToolRunnerErrorCode;

  public constructor(code: ToolRunnerErrorCode, message: string) {
    super(message);
    this.name = 'ToolRunnerError';
    this.code = code;
  }
}

function hasRequiredFields(
  definition: ToolDefinition,
  argumentsValue: Record<string, unknown>
): boolean {
  const requiredFields = Array.isArray(definition.inputSchema.required)
    ? definition.inputSchema.required.filter(
        (field: unknown): field is string => typeof field === 'string'
      )
    : [];

  return requiredFields.every((field: string) =>
    Object.prototype.hasOwnProperty.call(argumentsValue, field)
  );
}

function validateArguments(
  definition: ToolDefinition,
  argumentsValue: Record<string, unknown>
): boolean {
  /*
   * The runner only enforces required fields here.
   *
   * Additional argument fields are treated as data. They cannot:
   * - change the trusted tool identity
   * - change the trusted risk classification
   * - grant permissions
   * - provide executable implementations
   *
   * Those security properties are enforced by the application-owned
   * registry, policy gateway, permission service, and implementation map.
   */
  return hasRequiredFields(definition, argumentsValue);
}

export interface ToolRunnerDependencies {
  registry: ToolRegistry;
  policy: PolicyGateway;
  permissions: PermissionGateway;
  capabilityTokens: CapabilityService;
  audit: AuditService;
}

export class ToolRunner {
  private readonly implementations = new Map<string, ToolImplementation>();

  private readonly registry: ToolRegistry;
  private readonly policy: PolicyGateway;
  private readonly permissions: PermissionGateway;
  private readonly capabilityTokens: CapabilityService;
  private readonly audit: AuditService;

  public constructor(dependencies: ToolRunnerDependencies) {
    this.registry = dependencies.registry;
    this.policy = dependencies.policy;
    this.permissions = dependencies.permissions;
    this.capabilityTokens = dependencies.capabilityTokens;
    this.audit = dependencies.audit;
  }

  public registerImplementation(toolId: string, implementation: ToolImplementation): void {
    if (!this.registry.get(toolId)) {
      throw new ToolRunnerError('tool_not_found', 'The requested tool does not exist.');
    }

    this.implementations.set(toolId, implementation);
  }

  public async run(invocation: ToolInvocation): Promise<ToolResult> {
    const correlationId = randomUUID();
    const definition = this.registry.get(invocation.toolId);

    if (!definition) {
      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: invocation.toolId,
        riskClassification: 'BLOCKED',
        policyDecision: 'BLOCK',
        approvalState: 'not_required',
        executionState: 'blocked',
        resultClassification: 'blocked',
        correlationId
      });

      throw new ToolRunnerError('tool_not_found', 'The requested tool does not exist.');
    }

    if (!validateArguments(definition, invocation.arguments)) {
      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: 'BLOCK',
        approvalState: 'not_required',
        executionState: 'blocked',
        resultClassification: 'failure',
        correlationId
      });

      throw new ToolRunnerError('invalid_arguments', 'The tool arguments are invalid.');
    }

    const policyOutcome = this.policy.evaluate(definition);

    if (policyOutcome.decision === 'BLOCK') {
      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: 'BLOCK',
        approvalState: 'not_required',
        executionState: 'blocked',
        resultClassification: 'blocked',
        correlationId
      });

      throw new ToolRunnerError('policy_blocked', 'The tool execution was blocked by policy.');
    }

    if (policyOutcome.approvalRequired) {
      if (!this.permissions.isApproved(invocation)) {
        this.audit.record({
          invocationId: invocation.invocationId,
          toolId: definition.id,
          riskClassification: definition.riskClassification,
          policyDecision: 'REQUIRE_APPROVAL',
          approvalState: 'pending',
          executionState: 'not_executed',
          resultClassification: 'pending_approval',
          correlationId
        });

        throw new ToolRunnerError(
          'approval_required',
          'Explicit approval is required for this tool.'
        );
      }

      this.permissions.consume(invocation);
    }

    /*
     * Capability authorization (ADR-013) - applies to every invocation that
     * has passed policy (and approval, if required), not only RED/YELLOW
     * tools. This is a distinct, narrower question than approval: "did the
     * owner authorize this invocation" vs "is this specific execution
     * attempt, right now, authorized to actually call the implementation".
     *
     * Mint and consume happen back-to-back in this same synchronous span -
     * see capability-token.ts for why that is what makes single-use
     * enforcement atomic. The token never leaves this function.
     */
    const capabilityToken = this.capabilityTokens.mint(invocation);
    const capabilityResult = this.capabilityTokens.consume(capabilityToken, invocation);

    if (!capabilityResult.ok) {
      const reason = capabilityResult.reason ?? 'capability_invalid';

      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: policyOutcome.decision,
        approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
        executionState: 'blocked',
        resultClassification: 'blocked',
        correlationId
      });

      throw new ToolRunnerError(reason, 'Capability authorization failed.');
    }

    const implementation = this.implementations.get(definition.id);

    if (!implementation) {
      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: policyOutcome.decision,
        approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
        executionState: 'blocked',
        resultClassification: 'failure',
        correlationId
      });

      throw new ToolRunnerError('tool_not_found', 'The requested tool does not exist.');
    }

    try {
      const data = await implementation(invocation.arguments);

      const result: ToolResult = {
        invocationId: invocation.invocationId,
        success: true,
        data
      };

      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: policyOutcome.decision,
        approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
        executionState: 'succeeded',
        resultClassification: 'success',
        correlationId
      });

      return result;
    } catch {
      const result: ToolResult = {
        invocationId: invocation.invocationId,
        success: false,
        errorCode: 'execution_failed',
        errorMessage: 'The tool execution failed.'
      };

      this.audit.record({
        invocationId: invocation.invocationId,
        toolId: definition.id,
        riskClassification: definition.riskClassification,
        policyDecision: policyOutcome.decision,
        approvalState: policyOutcome.approvalRequired ? 'approved' : 'not_required',
        executionState: 'failed',
        resultClassification: 'failure',
        correlationId
      });

      return result;
    }
  }
}

export function createToolRunner(
  registry: ToolRegistry,
  policy: PolicyGateway,
  permissions: PermissionGateway,
  capabilityTokens: CapabilityService,
  audit: AuditService
): ToolRunner {
  return new ToolRunner({
    registry,
    policy,
    permissions,
    capabilityTokens,
    audit
  });
}
