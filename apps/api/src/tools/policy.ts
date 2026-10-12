import type { PolicyOutcome, RiskClassification, ToolDefinition } from '@ultron/contracts';

/**
 * The policy gateway evaluates whether a tool invocation may proceed.
 *
 * SECURITY BOUNDARY: Policy decisions are deterministic and based solely on
 * the trusted risk classification stored in the ToolDefinition. LLM-generated
 * claims, user-supplied strings, or any runtime argument must never influence
 * the policy decision. An unknown or absent risk classification fails closed
 * (BLOCK).
 */
export interface PolicyGateway {
  /**
   * Version of the trusted policy rules (POLICY_VERSION). Recorded in audit
   * events so an event can be tied to the rules that produced its decision.
   */
  readonly version: string;

  /**
   * Evaluate the policy for the given tool definition.
   *
   * Returns a PolicyOutcome with a deterministic decision:
   *   GREEN   → ALLOW        (no explicit approval required)
   *   YELLOW  → REQUIRE_APPROVAL (preconfigured scope + enhanced logging)
   *   RED     → REQUIRE_APPROVAL (explicit just-in-time owner approval)
   *   BLOCKED → BLOCK        (must never execute; no approval overrides this)
   *   unknown → BLOCK        (fail closed)
   */
  evaluate(tool: ToolDefinition): PolicyOutcome;
}

/**
 * Version of the policy rules below. Application-owned: it must be changed
 * whenever the mapping from risk classification to decision changes, and it
 * is never read from configuration, model output or a request.
 */
export const POLICY_VERSION = 'policy-1';

/**
 * Create the deterministic policy gateway.
 *
 * Policy logic is a pure function of the tool's registered risk classification.
 * It has no dependencies on external state, network resources, or LLM output.
 */
export function createPolicyGateway(): PolicyGateway {
  return {
    version: POLICY_VERSION,

    evaluate(tool: ToolDefinition): PolicyOutcome {
      const risk: RiskClassification = tool.riskClassification;

      switch (risk) {
        case 'GREEN':
          return {
            decision: 'ALLOW',
            reason: `Tool '${tool.id}' has GREEN risk classification and may proceed automatically.`,
            approvalRequired: false
          };

        case 'YELLOW':
          return {
            decision: 'REQUIRE_APPROVAL',
            reason: `Tool '${tool.id}' has YELLOW risk classification and requires a preconfigured scope and enhanced logging before execution.`,
            approvalRequired: true
          };

        case 'RED':
          return {
            decision: 'REQUIRE_APPROVAL',
            reason: `Tool '${tool.id}' has RED risk classification and requires explicit just-in-time owner approval before execution.`,
            approvalRequired: true
          };

        case 'BLOCKED':
          return {
            decision: 'BLOCK',
            reason: `Tool '${tool.id}' has BLOCKED risk classification and must never execute autonomously. No approval can override this.`,
            approvalRequired: false
          };

        default: {
          // Exhaustiveness guard — fail closed on any unrecognised classification.
          const _exhaustive: never = risk;
          return {
            decision: 'BLOCK',
            reason: `Tool '${tool.id}' has an unrecognised risk classification '${String(_exhaustive)}'. Failing closed.`,
            approvalRequired: false
          };
        }
      }
    }
  };
}
