# Agent Architecture

Start with one orchestrated agent, not a multi-agent system. A single accountable control loop is easier to secure, test, observe, and pause. Specialized sub-agents are a future option only when measured context, reliability, or isolation needs exceed a well-designed single agent.

## Control loop

```mermaid
flowchart LR
 I[Intent]-->P[Plan]
 P-->V[Validate policy and state]
 V-->S[Select tool]
 S-->X[Execute via gateway]
 X-->O[Observe result]
 O-->K[Verify goal or replan]
 K-->P
```

The agent receives a task contract: goal, constraints, authorized capabilities, budget, deadline, workspace, and cancellation token. It decomposes work into small typed steps, declares assumptions, chooses only registered tools, observes normalized results, and verifies claims using independent checks where feasible. The orchestrator—not the model—enforces state transitions, tool calls, retry budgets, and policy.

Context is assembled from task state, minimal retrieved memory, tool observations, and policy summary. Summaries preserve provenance and omit secrets. Retries are bounded and classified: retry transient reads; never blindly retry uncertain writes. Long-running/background jobs persist checkpoints, leases, status, and cancellation; scheduled jobs use the same authorization path. Human-in-the-loop pauses at approval, ambiguity, missing data, safety signal, or repeated failure.

Future specialized roles (research, planning, verification) must have narrower capabilities than their parent and communicate through typed artifacts, never free-form authority transfer.

## MVP boundary

MVP is a single interactive, cancellable orchestrated agent with no durable background jobs, scheduler, or sub-agents. Checkpoints, leases, scheduled execution, and specialized agents are deferred. If introduced, each must use the same policy/approval path and may not transfer authority through free-form text.
