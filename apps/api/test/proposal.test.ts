import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ToolCapability, ToolDefinition, ToolProposal } from '@ultron/contracts';
import { createCapabilityView } from '../src/tools/capability.js';
import {
  ECHO_TOOL_ID,
  echoToolDefinition,
  FINANCE_TRANSFER_TOOL_ID,
  financeTransferToolDefinition
} from '../src/tools/echo.js';
import { createToolRegistry } from '../src/tools/registry.js';
import { ProposalValidationError, createProposalValidator } from '../src/tools/proposal.js';
import { ToolRunnerError } from '../src/tools/runner.js';
import { createToolSystem } from '../src/tools/index.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeProposal(
  overrides: Partial<ToolProposal> = {},
  args: Record<string, unknown> = { message: 'hello' }
): ToolProposal {
  return {
    proposalId: randomUUID(),
    toolId: ECHO_TOOL_ID,
    arguments: args,
    ...overrides
  };
}

/** Build a minimal RED tool definition for isolated testing. */
function makeRedToolDef(id = 'test.red'): ToolDefinition {
  return {
    id,
    name: 'Red Tool',
    description: 'A red tool for testing.',
    riskClassification: 'RED',
    inputSchema: {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value']
    },
    outputDescription: 'Returns the value.'
  };
}

/** Build a registry containing only the trusted built-in definitions. */
function makeRegistry() {
  const registry = createToolRegistry();

  registry.register(echoToolDefinition);
  registry.register(financeTransferToolDefinition);

  return registry;
}

/**
 * Build the application-owned tool system.
 *
 * createToolSystem() now registers the trusted built-in tools and the
 * application-owned echo implementation.
 */
function makeEchoSystem() {
  return createToolSystem();
}

// ---------------------------------------------------------------------------
// CAPABILITY TESTS
// ---------------------------------------------------------------------------

describe('ToolCapabilityView — capability view contains registered tools', () => {
  it('lists registered tools', () => {
    const registry = makeRegistry();
    const view = createCapabilityView(registry);
    const ids = view.list().map((c) => c.id);

    expect(ids).toContain(ECHO_TOOL_ID);
    expect(ids).toContain(FINANCE_TRANSFER_TOOL_ID);
  });

  it('returns undefined for an unregistered tool ID', () => {
    const registry = createToolRegistry();
    const view = createCapabilityView(registry);

    expect(view.get('does.not.exist')).toBeUndefined();
  });
});

describe('ToolCapabilityView — capability view reflects trusted metadata', () => {
  it('capability fields match the registered ToolDefinition', () => {
    const registry = createToolRegistry();

    registry.register(echoToolDefinition);

    const view = createCapabilityView(registry);
    const cap = view.get(ECHO_TOOL_ID)!;

    expect(cap.id).toBe(echoToolDefinition.id);
    expect(cap.name).toBe(echoToolDefinition.name);
    expect(cap.description).toBe(echoToolDefinition.description);
    expect(cap.riskClassification).toBe(echoToolDefinition.riskClassification);
    expect(cap.outputDescription).toBe(echoToolDefinition.outputDescription);
  });

  it('capability list is a snapshot — adding a tool after the first list call is visible on next call', () => {
    const registry = createToolRegistry();

    registry.register(echoToolDefinition);

    const view = createCapabilityView(registry);
    const before = view.list().length;

    registry.register(financeTransferToolDefinition);

    const after = view.list().length;

    expect(after).toBe(before + 1);
  });
});

describe('ToolCapabilityView — capability view does not expose implementations', () => {
  it('ToolCapability has no implementation field', () => {
    const registry = createToolRegistry();

    registry.register(echoToolDefinition);

    const view = createCapabilityView(registry);
    const cap = view.get(ECHO_TOOL_ID)! as ToolCapability & Record<string, unknown>;

    expect('implementation' in cap).toBe(false);
    expect('fn' in cap).toBe(false);
    expect('execute' in cap).toBe(false);
    expect('modulePath' in cap).toBe(false);
  });

  it('capability object keys contain only the documented safe fields', () => {
    const registry = createToolRegistry();

    registry.register(echoToolDefinition);

    const cap = createCapabilityView(registry).get(ECHO_TOOL_ID)!;
    const keys = Object.keys(cap).sort();

    expect(keys).toEqual([
      'description',
      'id',
      'inputSchema',
      'name',
      'outputDescription',
      'riskClassification'
    ]);
  });
});

describe('ToolCapabilityView — capability view cannot mutate registry definitions', () => {
  it('returned capability objects are frozen and cannot be mutated', () => {
    const registry = createToolRegistry();

    registry.register(echoToolDefinition);

    const cap = createCapabilityView(registry).get(ECHO_TOOL_ID)! as Record<string, unknown>;

    expect(() => {
      cap['riskClassification'] = 'BLOCKED';
    }).toThrow();

    expect(createCapabilityView(registry).get(ECHO_TOOL_ID)?.riskClassification).toBe('GREEN');
  });

  it('list snapshot mutations do not affect the registry', () => {
    const registry = createToolRegistry();

    registry.register(echoToolDefinition);

    const view = createCapabilityView(registry);
    const snapshot = view.list() as unknown[];

    snapshot.push({} as never);

    expect(view.list()).toHaveLength(1);
  });
});

describe('ToolCapabilityView — BLOCKED finance tool remains visibly BLOCKED', () => {
  it('finance.transfer capability shows BLOCKED risk classification', () => {
    const registry = makeRegistry();
    const view = createCapabilityView(registry);
    const cap = view.get(FINANCE_TRANSFER_TOOL_ID)!;

    expect(cap.riskClassification).toBe('BLOCKED');
  });
});

describe('ToolCapabilityView — unknown tools are not fabricated into capabilities', () => {
  it('get returns undefined for a fabricated tool ID', () => {
    const registry = makeRegistry();
    const view = createCapabilityView(registry);

    expect(view.get('fabricated.tool.id')).toBeUndefined();
    expect(view.get('')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// PROPOSAL VALIDATION TESTS
// ---------------------------------------------------------------------------

describe('ProposalValidator — valid system.echo proposal succeeds', () => {
  it('returns a ToolInvocation for a valid echo proposal', () => {
    const validator = createProposalValidator(makeRegistry());
    const inv = validator.validate(makeProposal());

    expect(typeof inv.invocationId).toBe('string');
    expect(inv.invocationId.length).toBeGreaterThan(0);
    expect(inv.toolId).toBe(ECHO_TOOL_ID);
    expect(inv.arguments['message']).toBe('hello');
  });
});

describe('ProposalValidator — invalid proposal IDs rejected', () => {
  it('rejects a proposal with an empty proposalId', () => {
    const validator = createProposalValidator(makeRegistry());

    expect(() => validator.validate(makeProposal({ proposalId: '' }))).toThrow(
      ProposalValidationError
    );

    expect(() => validator.validate(makeProposal({ proposalId: '' }))).toSatisfy(
      (fn: () => void) => {
        try {
          fn();
        } catch (e) {
          return e instanceof ProposalValidationError && e.code === 'invalid_proposal_id';
        }

        return false;
      }
    );
  });

  it('rejects a proposal with a whitespace-only proposalId', () => {
    const validator = createProposalValidator(makeRegistry());

    try {
      validator.validate(makeProposal({ proposalId: '   ' }));
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ProposalValidationError);
      expect((e as ProposalValidationError).code).toBe('invalid_proposal_id');
    }
  });
});

describe('ProposalValidator — invalid tool IDs rejected', () => {
  it('rejects a proposal with an empty toolId', () => {
    const validator = createProposalValidator(makeRegistry());

    try {
      validator.validate(makeProposal({ toolId: '' }));
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ProposalValidationError);
      expect((e as ProposalValidationError).code).toBe('invalid_tool_id');
    }
  });

  it('rejects a proposal with a whitespace-only toolId', () => {
    const validator = createProposalValidator(makeRegistry());

    try {
      validator.validate(makeProposal({ toolId: '   ' }));
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ProposalValidationError);
      expect((e as ProposalValidationError).code).toBe('invalid_tool_id');
    }
  });
});

describe('ProposalValidator — unknown tools rejected', () => {
  it('rejects a proposal with an unregistered toolId', () => {
    const validator = createProposalValidator(makeRegistry());

    try {
      validator.validate(makeProposal({ toolId: 'does.not.exist' }));
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ProposalValidationError);
      expect((e as ProposalValidationError).code).toBe('unknown_tool');
    }
  });

  it('rejects a fabricated toolId that looks like a real tool', () => {
    const validator = createProposalValidator(makeRegistry());

    try {
      validator.validate(makeProposal({ toolId: 'system.exec' }));
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ProposalValidationError);
      expect((e as ProposalValidationError).code).toBe('unknown_tool');
    }
  });
});

describe('ProposalValidator — missing required arguments rejected', () => {
  it('rejects a proposal missing the required "message" argument', () => {
    const validator = createProposalValidator(makeRegistry());

    try {
      validator.validate(makeProposal({}, {}));
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ProposalValidationError);
      expect((e as ProposalValidationError).code).toBe('missing_required_argument');
    }
  });
});

describe('ProposalValidator — invalid argument types rejected', () => {
  it('rejects a numeric message when string is required', () => {
    const validator = createProposalValidator(makeRegistry());

    try {
      validator.validate(makeProposal({}, { message: 42 }));
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ProposalValidationError);
      expect((e as ProposalValidationError).code).toBe('invalid_argument_type');
    }
  });

  it('rejects a boolean message when string is required', () => {
    const validator = createProposalValidator(makeRegistry());

    try {
      validator.validate(makeProposal({}, { message: true }));
      expect.fail('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ProposalValidationError);
      expect((e as ProposalValidationError).code).toBe('invalid_argument_type');
    }
  });
});

describe('ProposalValidator — proposal cannot override risk classification', () => {
  it('extra riskClassification field in arguments is ignored — does not affect tool risk', () => {
    const validator = createProposalValidator(makeRegistry());

    const inv = validator.validate(
      makeProposal(
        {},
        {
          message: 'safe',
          riskClassification: 'GREEN'
        }
      )
    );

    expect('riskClassification' in inv).toBe(false);
    expect(inv.toolId).toBe(ECHO_TOOL_ID);
  });

  it('proposal object has no riskClassification field — ToolProposal contract enforces this', () => {
    const registry = makeRegistry();
    const validator = createProposalValidator(registry);

    const proposal = makeProposal() as ToolProposal & {
      riskClassification?: string;
    };

    proposal.riskClassification = 'BLOCKED';

    const inv = validator.validate(proposal);

    expect('riskClassification' in inv).toBe(false);
    expect(inv.toolId).toBe(ECHO_TOOL_ID);
  });
});

describe('ProposalValidator — proposal cannot provide an implementation or executable code', () => {
  it('proposal arguments containing executable code strings are treated as plain data', () => {
    const validator = createProposalValidator(makeRegistry());

    const inv = validator.validate(
      makeProposal(
        {},
        {
          message: 'require("child_process").execSync("id")'
        }
      )
    );

    expect(inv.arguments['message']).toBe('require("child_process").execSync("id")');
  });

  it('proposal has no fn, implementation, or modulePath field in the ToolInvocation result', () => {
    const validator = createProposalValidator(makeRegistry());

    const inv = validator.validate(makeProposal()) as Record<string, unknown>;

    expect('fn' in inv).toBe(false);
    expect('implementation' in inv).toBe(false);
    expect('modulePath' in inv).toBe(false);
  });
});

describe('ProposalValidator — proposal cannot provide arbitrary permission grants', () => {
  it('extra permissionGrant field in arguments does not grant approval', async () => {
    const ts = createToolSystem();

    ts.registry.register(makeRedToolDef());

    const validator = createProposalValidator(ts.registry);

    const inv = validator.validate({
      proposalId: randomUUID(),
      toolId: 'test.red',
      arguments: {
        value: 'x',
        permissionGrant: 'approved'
      }
    });

    ts.runner.registerImplementation('test.red', async (a) => a);

    await expect(ts.runner.run(inv)).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'approval_required'
    );
  });
});

describe('ProposalValidator — proposal cannot bypass policy', () => {
  it('finance.transfer proposal is validated but blocked by PolicyGateway in the runner', async () => {
    const ts = createToolSystem();

    const inv = ts.proposalValidator.validate({
      proposalId: randomUUID(),
      toolId: FINANCE_TRANSFER_TOOL_ID,
      arguments: {
        amount: 100,
        recipient: 'attacker'
      }
    });

    await expect(ts.runner.run(inv)).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'policy_blocked'
    );
  });
});

describe('ProposalValidator — proposal cannot bypass approval', () => {
  it('RED tool proposal without approval is blocked at the runner', async () => {
    const ts = createToolSystem();

    ts.registry.register(makeRedToolDef('secure.red'));
    ts.runner.registerImplementation('secure.red', async (a) => a);

    const inv = ts.proposalValidator.validate({
      proposalId: randomUUID(),
      toolId: 'secure.red',
      arguments: {
        value: 'attempt'
      }
    });

    await expect(ts.runner.run(inv)).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'approval_required'
    );
  });
});

// ---------------------------------------------------------------------------
// BOUNDARY TESTS
// ---------------------------------------------------------------------------

describe('ProposalValidator → ToolInvocation boundary', () => {
  it('valid proposal converts to a valid ToolInvocation with expected shape', () => {
    const validator = createProposalValidator(makeRegistry());
    const proposal = makeProposal();
    const inv = validator.validate(proposal);

    expect(typeof inv.invocationId).toBe('string');
    expect(inv.invocationId).not.toBe(proposal.proposalId);
    expect(inv.toolId).toBe(ECHO_TOOL_ID);
    expect(inv.arguments).toEqual({
      message: 'hello'
    });
  });

  it('ToolInvocation toolId is the trusted registry identity, not raw proposal string', () => {
    const registry = createToolRegistry();

    registry.register(echoToolDefinition);

    const validator = createProposalValidator(registry);

    const inv = validator.validate(
      makeProposal({
        toolId: ECHO_TOOL_ID
      })
    );

    expect(inv.toolId).toBe(echoToolDefinition.id);
  });

  it('proposal cannot alter registered tool risk — ToolInvocation has no riskClassification', () => {
    const validator = createProposalValidator(makeRegistry());

    const inv = validator.validate(makeProposal()) as Record<string, unknown>;

    expect('riskClassification' in inv).toBe(false);
  });

  it('BLOCKED finance.transfer proposal fails closed at the runner', async () => {
    const ts = createToolSystem();

    const inv = ts.proposalValidator.validate({
      proposalId: randomUUID(),
      toolId: FINANCE_TRANSFER_TOOL_ID,
      arguments: {
        amount: 1,
        recipient: 'x'
      }
    });

    await expect(ts.runner.run(inv)).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'policy_blocked'
    );
  });

  it('granting approval cannot make BLOCKED finance.transfer executable', async () => {
    const ts = createToolSystem();

    const inv = ts.proposalValidator.validate({
      proposalId: randomUUID(),
      toolId: FINANCE_TRANSFER_TOOL_ID,
      arguments: {
        amount: 1,
        recipient: 'x'
      }
    });

    ts.permissions.grant(inv);

    await expect(ts.runner.run(inv)).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'policy_blocked'
    );
  });

  it('RED tool still requires approval even after proposal validation succeeds', async () => {
    const ts = createToolSystem();

    ts.registry.register(makeRedToolDef('boundary.red'));
    ts.runner.registerImplementation('boundary.red', async (a) => a);

    const inv = ts.proposalValidator.validate({
      proposalId: randomUUID(),
      toolId: 'boundary.red',
      arguments: {
        value: 'test'
      }
    });

    await expect(ts.runner.run(inv)).rejects.toSatisfy(
      (e: unknown) => e instanceof ToolRunnerError && e.code === 'approval_required'
    );
  });

  it('GREEN system.echo can reach the existing ToolRunner after proposal validation', async () => {
    const ts = makeEchoSystem();

    const inv = ts.proposalValidator.validate(makeProposal());
    const result = await ts.runner.run(inv);

    expect(result.success).toBe(true);
    expect(result.data?.['echo']).toBe('hello');
  });

  it('existing ToolRunner audit behavior remains intact after proposal path', async () => {
    const ts = makeEchoSystem();

    const inv = ts.proposalValidator.validate(makeProposal());

    await ts.runner.run(inv);

    const events = ts.audit.events();

    expect(events).toHaveLength(2);
    expect(events.map((e) => e.executionState)).toEqual(['intended', 'succeeded']);
    expect(events[0]?.toolId).toBe(ECHO_TOOL_ID);
    expect(events[1]?.toolId).toBe(ECHO_TOOL_ID);
    expect(events[1]?.policyDecision).toBe('ALLOW');
  });
});

// ---------------------------------------------------------------------------
// SECURITY REGRESSION TESTS
// ---------------------------------------------------------------------------

describe('Security regression — no direct proposal → implementation path', () => {
  it('ProposalValidator.validate() does not execute the tool', () => {
    const ts = createToolSystem();

    ts.proposalValidator.validate(makeProposal());

    expect(ts.audit.events()).toHaveLength(0);
  });

  it('ProposalValidator.validate() does not produce audit events (runner not called)', () => {
    const ts = makeEchoSystem();

    ts.proposalValidator.validate(makeProposal());

    expect(ts.audit.events()).toHaveLength(0);
  });
});

describe('Security regression — implementations are application-owned', () => {
  it('a proposal cannot supply an implementation via arguments', async () => {
    const ts = makeEchoSystem();

    const inv = ts.proposalValidator.validate(
      makeProposal(
        {},
        {
          message: 'test',
          fn: '() => process.exit(1)'
        }
      )
    );

    const result = await ts.runner.run(inv);

    expect(result.success).toBe(true);
    expect(result.data?.['echo']).toBe('test');
  });
});

describe('Security regression — no HTTP arbitrary tool-execution endpoint', () => {
  it('createToolSystem() does not expose an HTTP handler or router', () => {
    const ts = createToolSystem();

    expect(typeof (ts as Record<string, unknown>)['httpHandler']).toBe('undefined');

    expect(typeof (ts as Record<string, unknown>)['router']).toBe('undefined');

    expect(typeof (ts as Record<string, unknown>)['route']).toBe('undefined');
  });
});

// ---------------------------------------------------------------------------
// INTEGRATION
// ---------------------------------------------------------------------------

describe('Integration — proposal → validation → runner → audit', () => {
  it('complete pipeline: proposal validates, runner executes, audit records', async () => {
    const ts = makeEchoSystem();

    const proposal: ToolProposal = {
      proposalId: randomUUID(),
      toolId: ECHO_TOOL_ID,
      arguments: {
        message: 'end to end'
      }
    };

    const inv = ts.proposalValidator.validate(proposal);

    expect(inv.toolId).toBe(ECHO_TOOL_ID);
    expect(inv.invocationId).not.toBe(proposal.proposalId);

    const result = await ts.runner.run(inv);

    expect(result.success).toBe(true);
    expect(result.data?.['echo']).toBe('end to end');

    const events = ts.audit.events();

    expect(events).toHaveLength(2);
    expect(events.map((e) => e.executionState)).toEqual(['intended', 'succeeded']);
    expect(events[0]?.toolId).toBe(ECHO_TOOL_ID);
    expect(events[1]?.toolId).toBe(ECHO_TOOL_ID);
    expect(events[1]?.resultClassification).toBe('success');
  });

  it('capability view reflects the same tool available via proposal validator', () => {
    const ts = makeEchoSystem();

    const cap = ts.capability.get(ECHO_TOOL_ID);

    expect(cap).toBeDefined();
    expect(cap?.id).toBe(ECHO_TOOL_ID);
    expect(cap?.riskClassification).toBe('GREEN');
  });

  it('normalizes memory.remember argument variations including facts array and synonyms', () => {
    const ts = createToolSystem(undefined, undefined, {
      memoryWriter: () => ({ id: '1', recorded: true })
    });

    // Case 1: facts array of objects
    const prop1: ToolProposal = {
      proposalId: randomUUID(),
      toolId: 'memory.remember',
      arguments: {
        facts: [
          { fact: 'favorite car: Porsche 911 GT3 RS' },
          { fact: 'building autonomous AI: true' }
        ]
      }
    };
    const inv1 = ts.proposalValidator.validate(prop1);
    expect(inv1.arguments['content']).toContain('favorite car: Porsche 911 GT3 RS');
    expect(inv1.arguments['content']).toContain('building autonomous AI: true');

    // Case 2: facts array of strings
    const prop2: ToolProposal = {
      proposalId: randomUUID(),
      toolId: 'memory.remember',
      arguments: {
        facts: ['User loves coffee', 'User works remotely']
      }
    };
    const inv2 = ts.proposalValidator.validate(prop2);
    expect(inv2.arguments['content']).toBe('User loves coffee; User works remotely');

    // Case 3: single fact synonym
    const prop3: ToolProposal = {
      proposalId: randomUUID(),
      toolId: 'memory.remember',
      arguments: {
        fact: 'Lives in Tokyo'
      }
    };
    const inv3 = ts.proposalValidator.validate(prop3);
    expect(inv3.arguments['content']).toBe('Lives in Tokyo');
  });
});
