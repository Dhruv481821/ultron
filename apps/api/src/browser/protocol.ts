import type { UntrustedWebContentV1 } from '@ultron/contracts';

export const IPC_MAGIC = 'UBP1'; // Ultron Browser Protocol v1
export const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB (D10)
export const MAX_METADATA_BYTES = 4 * 1024; // 4 KiB
export const MAX_RESPONSE_PAYLOAD_BYTES = 128 * 1024; // 128 KiB (D10, OP-2)

export interface BrowserIpcRequest {
  protocolVersion: 1;
  canonicalUrl: string;
  mediaType: string;
  charset: string;
  body: string | Buffer;
}

export class IpcProtocolError extends Error {
  constructor(
    message: string,
    public readonly code: string
  ) {
    super(message);
    this.name = 'IpcProtocolError';
  }
}

/**
 * Encodes an outbound request into the strict binary framing format:
 * [4-byte magic "UBP1"]
 * [4-byte big-endian metadata length L_meta]
 * [L_meta bytes of UTF-8 JSON metadata]
 * [4-byte big-endian body length L_body]
 * [L_body bytes of raw body content]
 */
export function encodeRequestFrame(request: BrowserIpcRequest): Buffer {
  const bodyBuf = Buffer.isBuffer(request.body) ? request.body : Buffer.from(request.body, 'utf8');

  if (bodyBuf.length > MAX_REQUEST_BODY_BYTES) {
    throw new IpcProtocolError(
      `Request body size (${bodyBuf.length} bytes) exceeds 2 MiB cap.`,
      'request_too_large'
    );
  }

  const metadataJson = JSON.stringify({
    protocolVersion: 1,
    canonicalUrl: request.canonicalUrl,
    mediaType: request.mediaType,
    charset: request.charset,
    bodyLength: bodyBuf.length
  });

  const metaBuf = Buffer.from(metadataJson, 'utf8');
  if (metaBuf.length > MAX_METADATA_BYTES) {
    throw new IpcProtocolError(
      `Request metadata size (${metaBuf.length} bytes) exceeds 4 KiB cap.`,
      'metadata_too_large'
    );
  }

  const magicBuf = Buffer.from(IPC_MAGIC, 'ascii');
  const metaLenBuf = Buffer.alloc(4);
  metaLenBuf.writeUInt32BE(metaBuf.length, 0);

  const bodyLenBuf = Buffer.alloc(4);
  bodyLenBuf.writeUInt32BE(bodyBuf.length, 0);

  return Buffer.concat([magicBuf, metaLenBuf, metaBuf, bodyLenBuf, bodyBuf]);
}

/**
 * Decodes an inbound request frame from binary stream buffer.
 */
export function decodeRequestFrame(buffer: Buffer): BrowserIpcRequest {
  if (buffer.length < 12) {
    throw new IpcProtocolError('Incomplete request frame header.', 'frame_too_short');
  }

  const magic = buffer.subarray(0, 4).toString('ascii');
  if (magic !== IPC_MAGIC) {
    throw new IpcProtocolError(`Invalid protocol magic: "${magic}".`, 'invalid_magic');
  }

  const metaLen = buffer.readUInt32BE(4);
  if (metaLen > MAX_METADATA_BYTES) {
    throw new IpcProtocolError(`Metadata length ${metaLen} exceeds cap.`, 'metadata_too_large');
  }

  if (buffer.length < 8 + metaLen + 4) {
    throw new IpcProtocolError('Incomplete metadata in request frame.', 'frame_too_short');
  }

  const metaJson = buffer.subarray(8, 8 + metaLen).toString('utf8');
  let parsedMeta: any;
  try {
    parsedMeta = JSON.parse(metaJson);
  } catch {
    throw new IpcProtocolError('Malformed JSON in request metadata.', 'malformed_metadata');
  }

  const bodyLenOffset = 8 + metaLen;
  const bodyLen = buffer.readUInt32BE(bodyLenOffset);
  if (bodyLen > MAX_REQUEST_BODY_BYTES) {
    throw new IpcProtocolError(`Body length ${bodyLen} exceeds 2 MiB cap.`, 'request_too_large');
  }

  const bodyOffset = bodyLenOffset + 4;
  if (buffer.length < bodyOffset + bodyLen) {
    throw new IpcProtocolError('Incomplete body in request frame.', 'frame_too_short');
  }

  const bodyBuf = buffer.subarray(bodyOffset, bodyOffset + bodyLen);

  return {
    protocolVersion: 1,
    canonicalUrl: parsedMeta.canonicalUrl,
    mediaType: parsedMeta.mediaType,
    charset: parsedMeta.charset,
    body: bodyBuf
  };
}

/**
 * Encodes an inbound response into the framed binary format:
 * [4-byte big-endian response JSON length]
 * [JSON bytes (max 128 KiB)]
 */
export function encodeResponseFrame(envelope: UntrustedWebContentV1): Buffer {
  const json = JSON.stringify(envelope);
  const payloadBuf = Buffer.from(json, 'utf8');

  if (payloadBuf.length > MAX_RESPONSE_PAYLOAD_BYTES) {
    throw new IpcProtocolError(
      `Response frame size (${payloadBuf.length} bytes) exceeds 128 KiB cap.`,
      'response_too_large'
    );
  }

  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(payloadBuf.length, 0);

  return Buffer.concat([lenBuf, payloadBuf]);
}

/**
 * Decodes and validates a container's stdout response frame:
 * Enforces 128 KiB byte cap and validates UntrustedWebContentV1 schema.
 */
export function decodeResponseFrame(buffer: Buffer): UntrustedWebContentV1 {
  if (buffer.length < 4) {
    throw new IpcProtocolError(
      'Response frame shorter than 4-byte length prefix.',
      'frame_too_short'
    );
  }

  const payloadLen = buffer.readUInt32BE(0);
  if (payloadLen > MAX_RESPONSE_PAYLOAD_BYTES) {
    throw new IpcProtocolError(
      `Reported response length ${payloadLen} exceeds 128 KiB cap.`,
      'response_too_large'
    );
  }

  if (buffer.length < 4 + payloadLen) {
    throw new IpcProtocolError('Incomplete response frame payload.', 'frame_too_short');
  }

  const payloadJson = buffer.subarray(4, 4 + payloadLen).toString('utf8');
  let parsed: any;
  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    throw new IpcProtocolError('Malformed JSON in container response frame.', 'malformed_json');
  }

  // Schema validation of UntrustedWebContentV1
  if (parsed.untrusted !== true) {
    throw new IpcProtocolError('Response frame missing untrusted: true marker.', 'invalid_schema');
  }
  if (typeof parsed.requestedUrl !== 'string' || typeof parsed.finalUrl !== 'string') {
    throw new IpcProtocolError(
      'Response frame missing requestedUrl or finalUrl.',
      'invalid_schema'
    );
  }
  if (typeof parsed.title !== 'string' || typeof parsed.text !== 'string') {
    throw new IpcProtocolError('Response frame missing title or text.', 'invalid_schema');
  }
  if (!Array.isArray(parsed.links)) {
    throw new IpcProtocolError('Response frame links must be an array.', 'invalid_schema');
  }

  return parsed as UntrustedWebContentV1;
}
