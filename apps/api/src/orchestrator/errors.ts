import type { OrchestrationErrorCode } from '@ultron/contracts';

/**
 * Typed error thrown by the orchestrator.
 *
 * The message is safe to log and return to API consumers. It contains no
 * secrets, no raw provider response bodies, no stack frames, and no internal
 * topology detail.
 */
export class OrchestrationError extends Error {
  readonly code: OrchestrationErrorCode;

  constructor(code: OrchestrationErrorCode, message: string) {
    super(message);
    this.name = 'OrchestrationError';
    this.code = code;
  }
}
