import React, { useEffect, useState } from 'react';
import type { PlanExecutionReportV1 } from '@ultron/contracts';

interface PlanPanelProps {
  apiBaseUrl: string;
  apiToken: string;
}

export const PlanPanel: React.FC<PlanPanelProps> = ({ apiBaseUrl, apiToken }) => {
  const [plans, setPlans] = useState<PlanExecutionReportV1[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // New Plan form state
  const [goal, setGoal] = useState('');
  const [creating, setCreating] = useState(false);
  const [expandedPlanId, setExpandedPlanId] = useState<string | null>(null);

  const fetchPlans = async () => {
    try {
      setLoading(true);
      setError(null);
      const headers: Record<string, string> = {};
      if (apiToken) {
        headers['Authorization'] = `Bearer ${apiToken}`;
      }
      const res = await fetch(`${apiBaseUrl}/v1/plans`, { headers });
      if (!res.ok) {
        throw new Error(`Failed to fetch plans: ${res.statusText}`);
      }
      const data = (await res.json()) as { plans: PlanExecutionReportV1[] };
      setPlans(data.plans || []);
      if (data.plans && data.plans.length > 0 && !expandedPlanId) {
        setExpandedPlanId(data.plans[0]?.planId || null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchPlans();
    const interval = setInterval(() => {
      void fetchPlans();
    }, 4000);
    return () => clearInterval(interval);
  }, [apiBaseUrl, apiToken]);

  const handleCreateDefaultPlan = async () => {
    try {
      setCreating(true);
      setError(null);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json'
      };
      if (apiToken) {
        headers['Authorization'] = `Bearer ${apiToken}`;
      }
      const res = await fetch(`${apiBaseUrl}/v1/plans`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          goal: goal || 'Inspect workspace and compute resource checksum',
          steps: [
            {
              id: 'step-1',
              description: 'Evaluate system telemetry',
              toolName: 'system.dateTime',
              parameters: {}
            },
            {
              id: 'step-2',
              description: 'Calculate baseline hash metric',
              toolName: 'math.calculate',
              parameters: { expression: '(1024 * 7) + 42' },
              dependsOnStepId: 'step-1'
            }
          ]
        })
      });

      if (!res.ok) {
        const errJson = await res.json();
        throw new Error(errJson?.error?.message || `Failed to create plan: ${res.statusText}`);
      }

      const created = (await res.json()) as PlanExecutionReportV1;
      setPlans((prev) => [created, ...prev]);
      setExpandedPlanId(created.planId);
      setGoal('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleResumePlan = async (planId: string) => {
    try {
      setError(null);
      const headers: Record<string, string> = {};
      if (apiToken) {
        headers['Authorization'] = `Bearer ${apiToken}`;
      }
      const res = await fetch(`${apiBaseUrl}/v1/plans/${planId}/resume`, {
        method: 'POST',
        headers
      });
      if (!res.ok) {
        const errJson = await res.json();
        throw new Error(errJson?.error?.message || `Failed to resume plan: ${res.statusText}`);
      }
      const updated = (await res.json()) as PlanExecutionReportV1;
      setPlans((prev) => prev.map((p) => (p.planId === planId ? updated : p)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'completed':
        return <span className="plan-badge-completed">✅ COMPLETED</span>;
      case 'paused_for_approval':
        return <span className="plan-badge-paused">⏸️ PAUSED FOR APPROVAL</span>;
      case 'running':
        return <span className="plan-badge-running">⚡ RUNNING</span>;
      case 'failed':
        return <span className="plan-badge-failed">❌ FAILED</span>;
      case 'stopped':
        return <span className="plan-badge-stopped">🛑 STOPPED</span>;
      default:
        return <span className="plan-badge-default">{status.toUpperCase()}</span>;
    }
  };

  return (
    <div className="plan-panel-container">
      <div className="plan-panel-header">
        <div>
          <h2>⚡ Autonomous Multi-Step Planning (ADR-031)</h2>
          <p className="plan-panel-subtitle">
            Autonomous multi-step execution loop with strict JIT approval boundaries, dependency
            tracking, and emergency stop enforcement.
          </p>
        </div>
        <button
          type="button"
          className="refresh-btn"
          onClick={() => void fetchPlans()}
          disabled={loading}
        >
          {loading ? 'Refreshing...' : '🔄 Refresh Plans'}
        </button>
      </div>

      {error && <div className="plan-error-banner">⚠️ {error}</div>}

      {/* Quick Plan Creation Bar */}
      <div className="plan-create-card">
        <h3>Launch Multi-Step Workflow</h3>
        <div className="plan-input-group">
          <input
            type="text"
            className="plan-goal-input"
            placeholder="e.g., Analyze system metrics and execute math verification..."
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
          <button
            type="button"
            className="plan-launch-btn"
            onClick={() => void handleCreateDefaultPlan()}
            disabled={creating}
          >
            {creating ? 'Dispatching...' : '🚀 Launch Workflow'}
          </button>
        </div>
      </div>

      {/* Plans List */}
      <div className="plans-list-container">
        <h3>Execution History ({plans.length})</h3>
        {plans.length === 0 ? (
          <div className="empty-plans-state">
            <span className="empty-icon">📋</span>
            <p>No multi-step workflows executed yet.</p>
            <p className="empty-subtext">
              Enter a goal above and click &quot;Launch Workflow&quot; to test autonomous execution.
            </p>
          </div>
        ) : (
          plans.map((plan) => {
            const isExpanded = expandedPlanId === plan.planId;
            return (
              <div
                key={plan.planId}
                className={`plan-card ${plan.status === 'paused_for_approval' ? 'plan-card-paused' : ''}`}
              >
                <div
                  className="plan-card-header"
                  onClick={() => setExpandedPlanId(isExpanded ? null : plan.planId)}
                >
                  <div className="plan-header-info">
                    <span className="plan-expand-caret">{isExpanded ? '▼' : '▶'}</span>
                    <strong className="plan-goal-title">{plan.goal}</strong>
                    <span className="plan-timestamp">
                      {new Date(plan.startedAt).toLocaleTimeString()}
                    </span>
                  </div>
                  <div className="plan-header-meta">
                    {getStatusBadge(plan.status)}
                    <span className="plan-step-count">
                      {plan.steps.filter((s) => s.status === 'completed').length} /{' '}
                      {plan.steps.length} Steps
                    </span>
                  </div>
                </div>

                {/* Paused Action Notice */}
                {plan.status === 'paused_for_approval' && (
                  <div className="plan-paused-action-banner">
                    <span>
                      ⏸️ Workflow is paused. Step{' '}
                      <strong>{plan.steps[plan.currentStepIndex]?.toolName}</strong> requires
                      explicit owner approval.
                    </span>
                    <button
                      type="button"
                      className="resume-plan-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleResumePlan(plan.planId);
                      }}
                    >
                      ⚡ Resume Plan
                    </button>
                  </div>
                )}

                {/* Expanded Steps View */}
                {isExpanded && (
                  <div className="plan-steps-timeline">
                    {plan.steps.map((step) => {
                      return (
                        <div key={step.id} className={`plan-step-row plan-step-${step.status}`}>
                          <div className="step-timeline-left">
                            <span className={`step-status-icon icon-${step.status}`}>
                              {step.status === 'completed' && '✅'}
                              {step.status === 'executing' && '⚡'}
                              {step.status === 'approval_required' && '⏸️'}
                              {step.status === 'failed' && '❌'}
                              {step.status === 'skipped' && '⏭️'}
                              {step.status === 'pending' && '⏳'}
                            </span>
                          </div>
                          <div className="step-timeline-body">
                            <div className="step-title-line">
                              <strong>
                                Step {step.index + 1}: {step.description}
                              </strong>
                              <span className="step-tool-badge">`{step.toolName}`</span>
                              <span
                                className={`step-risk-badge risk-${step.riskClass.toLowerCase()}`}
                              >
                                {step.riskClass}
                              </span>
                            </div>

                            {step.dependsOnStepId && (
                              <div className="step-dependency-tag">
                                ↳ Depends on: {step.dependsOnStepId}
                              </div>
                            )}

                            {step.result !== undefined && (
                              <pre className="step-result-preview">
                                {JSON.stringify(step.result, null, 2)}
                              </pre>
                            )}

                            {step.error && <div className="step-error-banner">⚠️ {step.error}</div>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
