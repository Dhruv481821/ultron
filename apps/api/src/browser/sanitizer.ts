import type { UntrustedWebContentV1, WebLinkCandidate } from '@ultron/contracts';
import * as parse5 from 'parse5';
import { canonicalizeUrl } from './url-policy.js';

export const MAX_TITLE_LENGTH = 200;
export const MAX_TEXT_LENGTH_CHARS = 64 * 1024; // 64 KiB (D10)
export const MAX_LINKS_COUNT = 50; // At most 50 links (D10)
export const MAX_LINK_TEXT_LENGTH = 200;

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
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'dd',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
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

/**
 * Strips C0/C1 control characters (preserving \n and \t), bidirectional controls,
 * zero-width characters, and Unicode tag characters (ADR-029 Section 8).
 */
export function sanitizeString(input: string): string {
  return (
    input
      // Strip C0 and C1 controls except newline (\x0A) and tab (\x09)
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, '')
      // Strip bidirectional controls
      .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
      // Strip zero-width spaces / joiners
      .replace(/[\u200B\u200C\u200D\uFEFF]/g, '')
      // Strip Unicode tag characters
      .replace(/[\u{E0000}-\u{E007F}]/gu, '')
  );
}

/**
 * Normalizes text whitespace: collapses repeated spaces and tabs, bounds newlines.
 */
export function normalizeWhitespace(text: string): string {
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

/**
 * Determines whether an element has hidden attributes or display:none styling.
 */
function isElementHidden(node: any): boolean {
  if (!node.attrs || !Array.isArray(node.attrs)) {
    return false;
  }

  for (const attr of node.attrs) {
    const name = attr.name.toLowerCase();
    const val = (attr.value ?? '').toLowerCase();

    if (name === 'hidden') return true;
    if (name === 'aria-hidden' && val === 'true') return true;
    if (name === 'style' && /display\s*:\s*none/i.test(val)) return true;
  }

  return false;
}

/**
 * Collect raw text from child nodes of an AST element.
 */
function extractChildText(node: any): string {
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

/**
 * Checks if link text appears to claim a different hostname than its destination URL.
 */
function detectHostMismatch(text: string, destinationHost: string): boolean {
  const trimmed = text.trim();
  // Check if text looks like a URL or domain: e.g. "https://google.com" or "paypal.com"
  const domainMatch = trimmed.match(
    /^(?:https?:\/\/)?([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?(?:\/.*)?$/i
  );
  if (domainMatch && domainMatch[1]) {
    const claimedHost = domainMatch[1].toLowerCase();
    if (claimedHost !== destinationHost.toLowerCase()) {
      return true;
    }
  }
  return false;
}

/**
 * HTML Parser, Sanitizer, and Result Envelope Generator (Phase 5a Milestone M5, ADR-029).
 *
 * Spec-compliant AST parsing with parse5:
 * - Omits scripts, stylesheets, comments, and hidden nodes.
 * - Enforces title (200 chars), text (64 KiB), and link (50 links) bounds.
 * - Validates link targets through Stage A policy; drops non-http/private links.
 * - Always emits strictly bounded UntrustedWebContentV1 envelope with untrusted: true.
 */
export function sanitizeHtml(
  rawHtml: string,
  requestedUrl: string,
  finalUrl: string
): UntrustedWebContentV1 {
  const document = parse5.parse(rawHtml);

  let rawTitle = '';
  const textParts: string[] = [];
  const rawLinks: Array<{ text: string; href: string }> = [];

  function traverse(node: any) {
    const nodeName = node.nodeName?.toLowerCase();

    // 1. Skip non-content tags and hidden nodes
    if (IGNORED_TAGS.has(nodeName) || isElementHidden(node)) {
      return;
    }

    // 2. Extract <title>
    if (nodeName === 'title') {
      rawTitle = extractChildText(node);
      return;
    }

    // 3. Extract <a> links
    if (nodeName === 'a') {
      const hrefAttr = node.attrs?.find((a: any) => a.name.toLowerCase() === 'href');
      if (hrefAttr && typeof hrefAttr.value === 'string') {
        const linkText = extractChildText(node);
        rawLinks.push({ text: linkText, href: hrefAttr.value });
      }
    }

    // 4. Extract text nodes
    if (nodeName === '#text' && typeof node.value === 'string') {
      textParts.push(node.value);
    }

    // Insert newline before/after block tags for natural readability
    const isBlock = BLOCK_TAGS.has(nodeName);
    if (isBlock && textParts.length > 0 && !textParts[textParts.length - 1]?.endsWith('\n')) {
      textParts.push('\n');
    }

    if (node.childNodes && Array.isArray(node.childNodes)) {
      for (const child of node.childNodes) {
        traverse(child);
      }
    }

    if (isBlock && textParts.length > 0 && !textParts[textParts.length - 1]?.endsWith('\n')) {
      textParts.push('\n');
    }
  }

  traverse(document);

  // Clean Title
  const cleanTitle = normalizeWhitespace(sanitizeString(rawTitle)).slice(0, MAX_TITLE_LENGTH);

  // Clean Text & Check Cap
  const rawFullText = sanitizeString(textParts.join(''));
  const normalizedText = normalizeWhitespace(rawFullText);

  let text = normalizedText;
  let textTruncated = false;
  if (text.length > MAX_TEXT_LENGTH_CHARS) {
    text = text.slice(0, MAX_TEXT_LENGTH_CHARS);
    textTruncated = true;
  }

  // Validate Links against policy
  const validCandidates: WebLinkCandidate[] = [];
  let linksOmitted = 0;

  for (const rawLink of rawLinks) {
    const trimmedHref = rawLink.href.trim();
    if (!trimmedHref || trimmedHref.startsWith('#')) {
      linksOmitted++;
      continue;
    }

    let resolvedUrl: string;
    try {
      // Base tag is deliberately ignored per ADR-029; resolve against finalUrl
      resolvedUrl = new URL(trimmedHref, finalUrl).href;
    } catch {
      linksOmitted++;
      continue;
    }

    const canonResult = canonicalizeUrl(resolvedUrl);
    if (!canonResult.ok) {
      linksOmitted++;
      continue;
    }

    const cleanLinkText = normalizeWhitespace(sanitizeString(rawLink.text)).slice(
      0,
      MAX_LINK_TEXT_LENGTH
    );
    const destinationHost = canonResult.host;
    const isMismatch = detectHostMismatch(cleanLinkText, destinationHost);

    validCandidates.push({
      text: cleanLinkText,
      url: canonResult.canonicalUrl,
      ...(isMismatch ? { flag: 'different_host' } : {})
    });
  }

  // Cap Links at 50
  let linksTruncated = false;
  let links: WebLinkCandidate[];

  if (validCandidates.length > MAX_LINKS_COUNT) {
    links = validCandidates.slice(0, MAX_LINKS_COUNT);
    linksTruncated = true;
    linksOmitted += validCandidates.length - MAX_LINKS_COUNT;
  } else {
    links = validCandidates;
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
