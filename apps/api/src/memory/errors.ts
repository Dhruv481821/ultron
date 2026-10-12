/**
 * Typed memory errors (ADR-025). Messages are fixed and safe: they never
 * contain memory content, SQL, identifiers supplied by a caller or stack
 * traces.
 */

export type MemoryErrorCode =
  | 'invalid_input'
  | 'sensitive_opt_in_required'
  | 'duplicate_memory'
  | 'not_found'
  | 'already_superseded'
  | 'immutable_field'
  | 'integrity_error'
  | 'limit_exceeded'
  | 'storage_error';

const SAFE_MESSAGES: Record<MemoryErrorCode, string> = {
  invalid_input: 'The memory input is invalid.',
  sensitive_opt_in_required: 'Sensitive memory requires an explicit opt-in.',
  duplicate_memory: 'An identical memory already exists in this scope.',
  not_found: 'No such memory exists in this scope.',
  already_superseded: 'The memory has already been corrected; correct the latest version.',
  immutable_field: 'That field cannot be changed after creation; use a correction.',
  integrity_error: 'A stored memory record could not be verified.',
  limit_exceeded: 'The memory collection is larger than this operation allows.',
  storage_error: 'The memory could not be stored or read.'
};

export class MemoryError extends Error {
  public readonly code: MemoryErrorCode;
  /** Name of the offending input field, when one applies. Never a value. */
  public readonly field: string | undefined;
  /** For duplicate_memory only: the id of the identical record in the same scope. */
  public readonly existingId: string | undefined;

  public constructor(code: MemoryErrorCode, options: { field?: string; existingId?: string } = {}) {
    super(SAFE_MESSAGES[code]);
    this.name = 'MemoryError';
    this.code = code;
    this.field = options.field;
    this.existingId = options.existingId;
  }
}
