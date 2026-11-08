import { describe, expect, it } from 'vitest';
import {
  MAX_LINKS_COUNT,
  MAX_TEXT_LENGTH_CHARS,
  MAX_TITLE_LENGTH,
  sanitizeHtml,
  sanitizeString
} from '../src/browser/sanitizer.js';

describe('Phase 5a M5: Parser, Sanitizer & Result Envelope (ADR-029 D8, D10, D12)', () => {
  const reqUrl = 'https://example.com:443/article';
  const finUrl = 'https://example.com:443/article';

  describe('Control Character Stripping (sanitizeString)', () => {
    it('strips C0/C1 controls while preserving newlines and tabs', () => {
      const input = 'Hello\x00\x07World\twith\nnewlines\x1Fand\x7Fcontrols';
      const cleaned = sanitizeString(input);
      expect(cleaned).toBe('HelloWorld\twith\nnewlinesandcontrols');
    });

    it('strips bidirectional override controls', () => {
      // \u202E is Right-to-Left Override
      const input = 'Safe\u202EText\u202DNormal';
      const cleaned = sanitizeString(input);
      expect(cleaned).toBe('SafeTextNormal');
    });

    it('strips zero-width and Unicode tag characters', () => {
      // \u200B zero-width space, \uFEFF zero-width no-break space, \u{E0001} language tag
      const input = 'Zero\u200BWidth\uFEFFSpace\u{E0001}Test';
      const cleaned = sanitizeString(input);
      expect(cleaned).toBe('ZeroWidthSpaceTest');
    });
  });

  describe('HTML Sanitization & Content Filtering', () => {
    it('strips scripts, styles, noscript, comments, and hidden elements', () => {
      const html = `
        <!DOCTYPE html>
        <html>
          <head>
            <title>My Article Title</title>
            <style>body { color: red; }</style>
            <script>alert("evil")</script>
          </head>
          <body>
            <!-- HTML comment should be ignored -->
            <h1>Article Header</h1>
            <p>This is visible article content.</p>
            <div hidden>This is hidden content.</div>
            <div aria-hidden="true">This is screen-reader hidden.</div>
            <span style="display: none;">Invisible styled text</span>
            <noscript>You do not have javascript enabled</noscript>
          </body>
        </html>
      `;

      const result = sanitizeHtml(html, reqUrl, finUrl);

      expect(result.untrusted).toBe(true);
      expect(result.title).toBe('My Article Title');
      expect(result.text).toContain('Article Header');
      expect(result.text).toContain('This is visible article content.');
      expect(result.text).not.toContain('color: red');
      expect(result.text).not.toContain('evil');
      expect(result.text).not.toContain('HTML comment');
      expect(result.text).not.toContain('hidden content');
      expect(result.text).not.toContain('screen-reader hidden');
      expect(result.text).not.toContain('Invisible styled text');
      expect(result.text).not.toContain('javascript enabled');
    });

    it('enforces title character bounds (200 characters)', () => {
      const longTitle = 'A'.repeat(300);
      const html = `<html><head><title>${longTitle}</title></head><body>Content</body></html>`;

      const result = sanitizeHtml(html, reqUrl, finUrl);
      expect(result.title.length).toBe(MAX_TITLE_LENGTH);
      expect(result.title).toBe('A'.repeat(MAX_TITLE_LENGTH));
    });

    it('enforces extracted text cap at 64 KiB with truncation flag', () => {
      const longText = '<p>' + 'Paragraph content text. '.repeat(5000) + '</p>';
      const html = `<html><body>${longText}</body></html>`;

      const result = sanitizeHtml(html, reqUrl, finUrl);
      expect(result.text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH_CHARS);
      expect(result.truncation.text).toBe(true);
    });
  });

  describe('Link Extraction, Policy Validation & Phishing Detection', () => {
    it('extracts and canonicalizes relative and absolute links', () => {
      const html = `
        <html>
          <body>
            <a href="/about">About Us</a>
            <a href="https://example.com:443/contact">Contact Us</a>
          </body>
        </html>
      `;

      const result = sanitizeHtml(html, reqUrl, finUrl);
      expect(result.links).toHaveLength(2);
      expect(result.links[0]?.url).toBe('https://example.com/about');
      expect(result.links[0]?.text).toBe('About Us');
      expect(result.links[1]?.url).toBe('https://example.com/contact');
      expect(result.links[1]?.text).toBe('Contact Us');
      expect(result.linksOmitted).toBe(0);
    });

    it('omits private, javascript, fragment-only, or invalid links', () => {
      const html = `
        <html>
          <body>
            <a href="#section1">Internal fragment</a>
            <a href="javascript:alert(1)">Javascript</a>
            <a href="http://127.0.0.1/admin">Private IP link</a>
            <a href="http://192.168.1.1:80/router">Router</a>
            <a href="https://valid.com:443/docs">Valid Public Doc</a>
          </body>
        </html>
      `;

      const result = sanitizeHtml(html, reqUrl, finUrl);
      expect(result.links).toHaveLength(1);
      expect(result.links[0]?.url).toBe('https://valid.com/docs');
      expect(result.linksOmitted).toBe(4);
    });

    it('flags links whose text looks like a different host (phishing heuristic)', () => {
      const html = `
        <html>
          <body>
            <a href="https://phishing-site.com:443/login">https://paypal.com</a>
            <a href="https://example.com:443/page">https://example.com</a>
          </body>
        </html>
      `;

      const result = sanitizeHtml(html, reqUrl, finUrl);
      expect(result.links).toHaveLength(2);

      const flagged = result.links.find((l) => l.url.includes('phishing-site.com'));
      expect(flagged?.flag).toBe('different_host');

      const normal = result.links.find((l) => l.url.includes('example.com'));
      expect(normal?.flag).toBeUndefined();
    });

    it('caps links at 50 links with truncation.links flag', () => {
      let linkHtml = '';
      for (let i = 1; i <= 65; i++) {
        linkHtml += `<a href="https://example.com:443/item-${i}">Item ${i}</a>\n`;
      }
      const html = `<html><body>${linkHtml}</body></html>`;

      const result = sanitizeHtml(html, reqUrl, finUrl);
      expect(result.links).toHaveLength(MAX_LINKS_COUNT);
      expect(result.truncation.links).toBe(true);
      expect(result.linksOmitted).toBe(15);
    });
  });
});
