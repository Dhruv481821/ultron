/**
 * Bounded prompt construction for the ULTRON orchestrator.
 *
 * SECURITY BOUNDARY: This module constructs the full text that is sent to the
 * LLM. Only the static system preamble and the caller-supplied validated input
 * are included. Environment variables, API keys, database contents, filesystem
 * paths, credentials, and internal application state must never be injected
 * here. Prompt construction is deterministic and depends on no runtime state
 * beyond the validated input string.
 */

/**
 * Fixed system preamble sent before every user input.
 *
 * This is a plain-text instruction that establishes the model's role. It
 * contains no secrets, no configuration values, and no user-specific data.
 * Changes to this string are a deliberate product decision and must be
 * reviewed for security and behaviour impact.
 */
const SYSTEM_PREAMBLE =
  'You are ULTRON, a local-first personal AI assistant. ' +
  'Answer the user helpfully and concisely. ' +
  'Do not execute commands, access files, browse the web, or perform any action ' +
  'outside of generating a text response.';

/**
 * Build the prompt sent to the LLM for a given validated user input.
 *
 * The returned string contains only the static system preamble and the
 * provided input. It is deterministic: the same input always produces the
 * same prompt.
 *
 * @param input - Validated, non-empty user input. The caller is responsible
 *   for ensuring this value has already passed schema validation.
 */
export function buildPrompt(input: string): string {
  return `${SYSTEM_PREAMBLE}\n\nUser: ${input}\n\nAssistant:`;
}
