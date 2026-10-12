import { describe, expect, it } from 'vitest';
import { MemoryError } from '../src/memory/errors.js';
import {
  MAX_MEMORY_CONTENT_LENGTH,
  contentFingerprint,
  validateCreateInput,
  validateListOptions,
  validateScope,
  validateTimestamp,
  validateUpdateInput
} from '../src/memory/validation.js';

/* Deterministic memory validation (ADR-025). Synthetic fixtures only. */

const NOW = '2026-01-01T00:00:00.000Z';
const valid = () => ({
  type: 'fact',
  content: 'The synthetic project codename is Alpha.',
  source: { kind: 'user', reference: null },
  confidence: 0.9
});

function failure(work: () => unknown): { code: string; field: string | undefined } {
  try {
    work();
  } catch (error) {
    if (error instanceof MemoryError) {
      return { code: error.code, field: error.field };
    }

    throw error;
  }

  throw new Error('expected a MemoryError');
}

const create = (input: unknown) => validateCreateInput(input, { now: NOW });

describe('memory creation validation', () => {
  it('accepts a minimal valid input and applies safe defaults', () => {
    expect(create(valid())).toEqual({
      type: 'fact',
      content: 'The synthetic project codename is Alpha.',
      source: { kind: 'user', reference: null },
      confidence: 0.9,
      sensitivity: 'normal',
      accessScope: 'owner',
      expiresAt: null,
      pinned: false
    });
  });

  it.each(['type', 'content', 'source', 'confidence'])('requires %s', (field) => {
    const input: Record<string, unknown> = valid();

    delete input[field];

    expect(failure(() => create(input))).toEqual({ code: 'invalid_input', field });
  });

  it.each([null, 'text', 42, [], undefined])('rejects a non-object input (%j)', (input) => {
    expect(failure(() => create(input)).code).toBe('invalid_input');
  });

  it('rejects unknown fields instead of ignoring them', () => {
    expect(failure(() => create({ ...valid(), ownerId: 'someone-else' }))).toEqual({
      code: 'invalid_input',
      field: 'ownerId'
    });
  });

  it.each([
    ['type', 'secret'],
    ['type', 7],
    ['sensitivity', 'secret'],
    ['accessScope', 'public']
  ])('rejects an invalid %s (%j)', (field, value) => {
    expect(failure(() => create({ ...valid(), [field]: value })).field).toBe(field);
  });

  it('rejects empty, blank, oversized and control-character content without truncating', () => {
    for (const content of [
      '',
      '   ',
      'a'.repeat(MAX_MEMORY_CONTENT_LENGTH + 1),
      'bad\u0000byte',
      'bad\u001bescape',
      42
    ]) {
      expect(failure(() => create({ ...valid(), content })).field).toBe('content');
    }

    const atLimit = 'a'.repeat(MAX_MEMORY_CONTENT_LENGTH);

    expect(create({ ...valid(), content: atLimit }).content).toBe(atLimit);
    expect(create({ ...valid(), content: 'line one\nline two\ttabbed' }).content).toContain('\n');
  });

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -0.01,
    1.01,
    '0.5',
    null
  ])('rejects confidence %j', (confidence) => {
    expect(failure(() => create({ ...valid(), confidence })).field).toBe('confidence');
  });

  it('accepts the confidence bounds', () => {
    expect(create({ ...valid(), confidence: 0 }).confidence).toBe(0);
    expect(create({ ...valid(), confidence: 1 }).confidence).toBe(1);
  });

  it.each([
    [{ kind: 'conversation', reference: null }, 'source.kind'],
    [{ kind: 'user', reference: 'has spaces' }, 'source.reference'],
    [{ kind: 'user', reference: 'x'.repeat(129) }, 'source.reference'],
    [{ kind: 'task', reference: null }, 'source.reference'],
    [{ kind: 'import' }, 'source.reference'],
    [{ kind: 'user', reference: null, raw: 'transcript' }, 'raw'],
    ['user', 'source']
  ])('rejects the source %j', (source, field) => {
    expect(failure(() => create({ ...valid(), source })).field).toBe(field);
  });

  it('accepts task and import sources with an identifier reference', () => {
    expect(create({ ...valid(), source: { kind: 'task', reference: 'task-123' } }).source).toEqual({
      kind: 'task',
      reference: 'task-123'
    });
    expect(
      create({ ...valid(), source: { kind: 'import', reference: 'notes/2026' } }).source.kind
    ).toBe('import');
  });

  it('requires an explicit opt-in for sensitive memory and never infers it', () => {
    const sensitive = { ...valid(), sensitivity: 'sensitive' };

    expect(failure(() => create(sensitive)).code).toBe('sensitive_opt_in_required');
    expect(failure(() => create({ ...sensitive, sensitiveOptIn: false })).code).toBe(
      'sensitive_opt_in_required'
    );
    expect(failure(() => create({ ...sensitive, sensitiveOptIn: 'true' })).field).toBe(
      'sensitiveOptIn'
    );
    expect(create({ ...sensitive, sensitiveOptIn: true }).sensitivity).toBe('sensitive');
  });

  it('does not treat text that sounds sensitive as consent or as a label', () => {
    const result = create({ ...valid(), content: 'My synthetic diagnosis is none.' });

    expect(result.sensitivity).toBe('normal');
  });

  describe('sensitivity of a correction (inheritedSensitivity)', () => {
    const sensitiveTarget = { now: NOW, inheritedSensitivity: 'sensitive' as const };

    it('inherits sensitive when omitted and then requires the opt-in', () => {
      expect(failure(() => validateCreateInput(valid(), sensitiveTarget)).code).toBe(
        'sensitive_opt_in_required'
      );
      expect(
        validateCreateInput({ ...valid(), sensitiveOptIn: true }, sensitiveTarget).sensitivity
      ).toBe('sensitive');
    });

    it('requires the opt-in when sensitive is stated explicitly', () => {
      expect(
        failure(() =>
          validateCreateInput({ ...valid(), sensitivity: 'sensitive' }, sensitiveTarget)
        ).code
      ).toBe('sensitive_opt_in_required');
      expect(
        validateCreateInput(
          { ...valid(), sensitivity: 'sensitive', sensitiveOptIn: true },
          sensitiveTarget
        ).sensitivity
      ).toBe('sensitive');
    });

    it('rejects an explicit normal deterministically, with or without the opt-in', () => {
      for (const sensitiveOptIn of [undefined, false, true]) {
        const error = failure(() =>
          validateCreateInput(
            { ...valid(), sensitivity: 'normal', sensitiveOptIn },
            sensitiveTarget
          )
        );

        expect(error.code).toBe('invalid_input');
        expect(error.field).toBe('sensitivity');
      }
    });

    it('still allows normal to stay normal and a deliberate raise with the opt-in', () => {
      const normalTarget = { now: NOW, inheritedSensitivity: 'normal' as const };

      expect(validateCreateInput(valid(), normalTarget).sensitivity).toBe('normal');
      expect(
        validateCreateInput({ ...valid(), sensitivity: 'normal' }, normalTarget).sensitivity
      ).toBe('normal');
      expect(
        failure(() => validateCreateInput({ ...valid(), sensitivity: 'sensitive' }, normalTarget))
          .code
      ).toBe('sensitive_opt_in_required');
      expect(
        validateCreateInput(
          { ...valid(), sensitivity: 'sensitive', sensitiveOptIn: true },
          normalTarget
        ).sensitivity
      ).toBe('sensitive');
    });
  });

  it('only accepts a canonical, real, future expiry and does not rewrite it', () => {
    for (const expiresAt of [
      '2026-02-31T00:00:00.000Z',
      '2026-06-01',
      '2026-06-01T00:00:00Z',
      '2026-06-01T00:00:00.000+01:00',
      'tomorrow',
      NOW,
      '2025-12-31T23:59:59.999Z',
      20260601,
      undefined === null
    ]) {
      expect(failure(() => create({ ...valid(), expiresAt })).field).toBe('expiresAt');
    }

    expect(create({ ...valid(), expiresAt: '2026-06-01T12:30:00.000Z' }).expiresAt).toBe(
      '2026-06-01T12:30:00.000Z'
    );
    expect(create({ ...valid(), expiresAt: null }).expiresAt).toBeNull();
  });
});

describe('scope, update and list validation', () => {
  it('requires a well-formed owner and workspace', () => {
    expect(validateScope({ ownerId: 'owner-1', workspaceId: 'ws.main' })).toEqual({
      ownerId: 'owner-1',
      workspaceId: 'ws.main'
    });

    for (const scope of [
      undefined,
      null,
      {},
      { ownerId: 'o' },
      { workspaceId: 'w' },
      { ownerId: '', workspaceId: 'w' },
      { ownerId: 'o', workspaceId: 'has space' },
      { ownerId: 'x'.repeat(65), workspaceId: 'w' },
      { ownerId: "o'; DROP TABLE memory_items;--", workspaceId: 'w' },
      { ownerId: 'o', workspaceId: 'w', extra: true }
    ]) {
      expect(failure(() => validateScope(scope)).code).toBe('invalid_input');
    }
  });

  it('rejects any attempt to change an immutable field', () => {
    for (const field of [
      'id',
      'ownerId',
      'workspaceId',
      'type',
      'content',
      'source',
      'sensitivity'
    ]) {
      expect(failure(() => validateUpdateInput({ [field]: 'x' }, NOW))).toEqual({
        code: 'immutable_field',
        field
      });
    }
  });

  it('accepts only the mutable fields and requires at least one', () => {
    expect(validateUpdateInput({ pinned: true, confidence: 0.5 }, NOW)).toEqual({
      pinned: true,
      confidence: 0.5
    });
    expect(validateUpdateInput({ expiresAt: null }, NOW)).toEqual({ expiresAt: null });
    expect(failure(() => validateUpdateInput({}, NOW)).code).toBe('invalid_input');
    expect(failure(() => validateUpdateInput({ colour: 'red' }, NOW)).field).toBe('colour');
    expect(failure(() => validateUpdateInput({ pinned: 'yes' }, NOW)).field).toBe('pinned');
  });

  it('bounds list options', () => {
    expect(validateListOptions(undefined)).toMatchObject({ limit: 50, offset: 0 });
    expect(validateListOptions({ text: 'ALPHA' }).text).toBe('alpha');

    for (const options of [
      { limit: 0 },
      { limit: 201 },
      { limit: 1.5 },
      { offset: -1 },
      { type: 'bogus' },
      { text: '' },
      { text: 'x'.repeat(201) },
      { unknown: true }
    ]) {
      expect(failure(() => validateListOptions(options)).code).toBe('invalid_input');
    }
  });

  it('validates timestamps strictly', () => {
    expect(validateTimestamp(NOW, 't')).toBe(NOW);
    expect(failure(() => validateTimestamp('2026-13-01T00:00:00.000Z', 't')).field).toBe('t');
  });
});

describe('deterministic deduplication fingerprint', () => {
  it('ignores only surrounding and repeated whitespace and Unicode form', () => {
    const base = contentFingerprint('fact', 'Alpha is the codename');

    expect(contentFingerprint('fact', '  Alpha   is the\ncodename ')).toBe(base);
    expect(contentFingerprint('fact', 'Café')).toBe(contentFingerprint('fact', 'Café'));
  });

  it('does not merge different statements, cases or types', () => {
    const base = contentFingerprint('fact', 'Alpha is the codename');

    expect(contentFingerprint('fact', 'alpha is the codename')).not.toBe(base);
    expect(contentFingerprint('fact', 'Alpha is the code name')).not.toBe(base);
    expect(contentFingerprint('note', 'Alpha is the codename')).not.toBe(base);
  });
});
