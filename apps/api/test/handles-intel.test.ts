import { describe, expect, it } from 'vitest';
import {
  analyzePageTeardownFromHtml,
  generateSeoKeywords,
  inspectTrackingTagsFromHtml
} from '../src/tools/handles-intel.js';

describe('Handles Marketing Intelligence (Ideas 11-20)', () => {
  it('analyzes landing page SEO, headings, CTAs, and pricing cues', () => {
    const html = `
      <html>
        <head>
          <title>Ultron Marketing Suite - Scale Your Brand</title>
          <meta name="description" content="Automate your social media, ads, and marketing analytics in one workspace." />
        </head>
        <body>
          <h1>Grow Faster with AI</h1>
          <button>Get Started</button>
          <p>Pricing starts at $29/mo</p>
        </body>
      </html>
    `;
    const res = analyzePageTeardownFromHtml('https://example.com', html);
    expect(res.seoScore).toBe(100);
    expect(res.hasPricing).toBe(true);
    expect(res.headings).toContain('Grow Faster with AI');
    expect(res.ctas).toContain('Get Started');
  });

  it('detects Meta Pixel, GTM, GA4, TikTok Pixel, and Hotjar tags', () => {
    const html = `
      <script src="https://connect.facebook.net/en_US/fbevents.js"></script>
      <script>GTM-ABC1234</script>
      <script>gtag('config', 'G-XYZ987654');</script>
      <script src="https://analytics.tiktok.com/i18n/pixel/events.js"></script>
      <script src="https://static.hotjar.com/c/hotjar-123.js"></script>
    `;
    const tags = inspectTrackingTagsFromHtml('https://example.com', html);
    expect(tags.metaPixel).toBe(true);
    expect(tags.gtmIds).toContain('GTM-ABC1234');
    expect(tags.ga4Ids).toContain('G-XYZ987654');
    expect(tags.tiktokPixel).toBe(true);
    expect(tags.hotjar).toBe(true);
  });

  it('generates structured SEO keywords and hashtags', () => {
    const kw = generateSeoKeywords('Instagram Reels');
    expect(kw).toHaveLength(5);
    expect(kw[0]?.hashtag).toBe('#InstagramReelsStrategy');
  });
});
