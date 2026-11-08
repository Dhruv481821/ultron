import * as parse5 from 'parse5';

const IPC_MAGIC = 'UBP1';
const MAX_RESPONSE_PAYLOAD_BYTES = 128 * 1024; // 128 KiB
const MAX_TITLE_LENGTH = 200;
const MAX_TEXT_LENGTH_CHARS = 64 * 1024;
const MAX_LINKS_COUNT = 50;

const IGNORED_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'canvas',
  'iframe'
]);

const BLOCK_TAGS = new Set([
  'article',
  'aside',
  'blockquote',
  'br',
  'dd',
  'div',
  'dl',
  'dt',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'p',
  'pre',
  'section',
  'table',
  'tr'
]);

function sanitizeString(input) {
  return input
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\u200B\u200C\u200D\uFEFF]/g, '')
    .replace(/[\u{E0000}-\u{E007F}]/gu, '');
}

function normalizeWhitespace(text) {
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

function isElementHidden(node) {
  if (!node.attrs || !Array.isArray(node.attrs)) return false;
  for (const attr of node.attrs) {
    const name = attr.name.toLowerCase();
    const val = (attr.value ?? '').toLowerCase();
    if (name === 'hidden') return true;
    if (name === 'aria-hidden' && val === 'true') return true;
    if (name === 'style' && /display\s*:\s*none/i.test(val)) return true;
  }
  return false;
}

function extractChildText(node) {
  let text = '';
  if (!node.childNodes) return text;
  for (const child of node.childNodes) {
    if (child.nodeName === '#text' && typeof child.value === 'string') {
      text += child.value;
    } else if (child.childNodes) {
      text += extractChildText(child);
    }
  }
  return text;
}

function sanitizeHtml(rawHtml, requestedUrl, finalUrl) {
  const document = parse5.parse(rawHtml);
  let rawTitle = '';
  const textParts = [];
  const rawLinks = [];

  function traverse(node) {
    const nodeName = node.nodeName?.toLowerCase();
    if (IGNORED_TAGS.has(nodeName) || isElementHidden(node)) return;

    if (nodeName === 'title') {
      rawTitle = extractChildText(node);
      return;
    }

    if (nodeName === 'a') {
      const hrefAttr = node.attrs?.find((a) => a.name.toLowerCase() === 'href');
      if (hrefAttr && typeof hrefAttr.value === 'string') {
        rawLinks.push({ text: extractChildText(node), href: hrefAttr.value });
      }
    }

    if (nodeName === '#text' && typeof node.value === 'string') {
      textParts.push(node.value);
    }

    const isBlock = BLOCK_TAGS.has(nodeName);
    if (isBlock && textParts.length > 0 && !textParts[textParts.length - 1]?.endsWith('\n')) {
      textParts.push('\n');
    }

    if (node.childNodes) {
      for (const child of node.childNodes) {
        traverse(child);
      }
    }

    if (isBlock && textParts.length > 0 && !textParts[textParts.length - 1]?.endsWith('\n')) {
      textParts.push('\n');
    }
  }

  traverse(document);

  const cleanTitle = normalizeWhitespace(sanitizeString(rawTitle)).slice(0, MAX_TITLE_LENGTH);
  const rawFullText = sanitizeString(textParts.join(''));
  let text = normalizeWhitespace(rawFullText);
  let textTruncated = false;
  if (text.length > MAX_TEXT_LENGTH_CHARS) {
    text = text.slice(0, MAX_TEXT_LENGTH_CHARS);
    textTruncated = true;
  }

  const validLinks = [];
  let linksOmitted = 0;

  for (const raw of rawLinks) {
    const trimmed = raw.href.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      linksOmitted++;
      continue;
    }

    let resolved;
    try {
      resolved = new URL(trimmed, finalUrl).href;
    } catch {
      linksOmitted++;
      continue;
    }

    validLinks.push({
      text: normalizeWhitespace(sanitizeString(raw.text)).slice(0, 200),
      url: resolved
    });
  }

  let linksTruncated = false;
  let links = validLinks;
  if (validLinks.length > MAX_LINKS_COUNT) {
    links = validLinks.slice(0, MAX_LINKS_COUNT);
    linksTruncated = true;
    linksOmitted += validLinks.length - MAX_LINKS_COUNT;
  }

  return {
    untrusted: true,
    requestedUrl,
    finalUrl,
    title: cleanTitle,
    text,
    links,
    linksOmitted,
    truncation: {
      text: textTruncated,
      links: linksTruncated
    }
  };
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }

  const buffer = Buffer.concat(chunks);
  if (buffer.length < 12) {
    process.stderr.write('Frame too short\n');
    process.exit(1);
  }

  const magic = buffer.subarray(0, 4).toString('ascii');
  if (magic !== IPC_MAGIC) {
    process.stderr.write('Invalid IPC magic\n');
    process.exit(1);
  }

  const metaLen = buffer.readUInt32BE(4);
  const metaJson = buffer.subarray(8, 8 + metaLen).toString('utf8');
  const metadata = JSON.parse(metaJson);

  const bodyLenOffset = 8 + metaLen;
  const bodyLen = buffer.readUInt32BE(bodyLenOffset);
  const bodyBuf = buffer.subarray(bodyLenOffset + 4, bodyLenOffset + 4 + bodyLen);
  const bodyText = bodyBuf.toString('utf8');

  const envelope = sanitizeHtml(bodyText, metadata.canonicalUrl, metadata.canonicalUrl);
  const responseJson = JSON.stringify(envelope);
  const payloadBuf = Buffer.from(responseJson, 'utf8');

  if (payloadBuf.length > MAX_RESPONSE_PAYLOAD_BYTES) {
    process.stderr.write('Response exceeded 128 KiB limit\n');
    process.exit(1);
  }

  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(payloadBuf.length, 0);

  process.stdout.write(Buffer.concat([lenBuf, payloadBuf]));
  process.exit(0);
}

main().catch((err) => {
  process.stderr.write(err.stack || err.message || 'Fatal error\n');
  process.exit(1);
});
