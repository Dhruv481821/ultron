import { LLMProviderError } from './provider.js';

export const MAX_PROMPT_CHARS = 100_000;
export const MAX_RESPONSE_BYTES = 1024 * 1024; // 1 MiB

/**
 * Reads a response stream up to `maxBytes`, cancelling the stream if exceeded.
 * Defends against memory exhaustion attacks without modifying the underlying text.
 */
export async function readBoundedText(
  response: Response,
  maxBytes: number = MAX_RESPONSE_BYTES
): Promise<string> {
  const declared = Number(response.headers.get('content-length'));

  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new LLMProviderError('response_too_large', 'Response exceeded maximum allowed size');
  }

  if (response.body === null) {
    return '';
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let total = 0;
  let text = '';

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new LLMProviderError('response_too_large', 'Response exceeded maximum allowed size');
    }

    text += decoder.decode(value, { stream: true });
  }

  return text + decoder.decode();
}

/**
 * Standardizes transport failures (network drops, connection refused, timeouts)
 * without leaking credentials, authorization headers, or internal topology.
 */
export function describeTransportFailure(
  providerName: string,
  error: unknown,
  timeoutMs: number
): LLMProviderError {
  if (error instanceof Error && error.name === 'AbortError') {
    return new LLMProviderError(
      'request_timeout',
      `${providerName} request timed out after ${timeoutMs.toString()}ms`
    );
  }

  return new LLMProviderError(
    'provider_unavailable',
    `Could not connect to ${providerName} endpoint`
  );
}
