export interface PageTeardownResult {
  url: string;
  title: string;
  metaDescription: string;
  headings: string[];
  ctas: string[];
  hasPricing: boolean;
  seoScore: number;
  recommendations: string[];
}

export interface TagInspectionResult {
  url: string;
  metaPixel: boolean;
  gtmIds: string[];
  ga4Ids: string[];
  tiktokPixel: boolean;
  hotjar: boolean;
  summary: string;
}

export interface LinkAuditResult {
  url: string;
  finalUrl: string;
  statusCode: number;
  redirected: boolean;
  hasOgTitle: boolean;
  hasOgImage: boolean;
  healthy: boolean;
}

export async function fetchPageHtml(url: string, timeoutMs = 6000): Promise<{ html: string; finalUrl: string; statusCode: number }> {
  const normalized = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(normalized, { method: 'GET', redirect: 'follow', signal: controller.signal });
    const html = await res.text();
    return { html, finalUrl: res.url || normalized, statusCode: res.status };
  } finally {
    clearTimeout(timer);
  }
}

export function analyzePageTeardownFromHtml(url: string, html: string): PageTeardownResult {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim();
  const metaDescription = (
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)?.[1] ??
    html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i)?.[1] ??
    ''
  ).trim();
  const headings = Array.from(html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi))
    .map((m) => (m[1] ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 5);
  const ctas = Array.from(html.matchAll(/<(?:button|a)[^>]*>([\s\S]*?)<\/(?:button|a)>/gi))
    .map((m) => (m[1] ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
    .filter((t) => t.length >= 2 && t.length <= 40)
    .filter((t) => /(start|buy|try|book|sign|get|join|demo|shop|order|contact|learn)/i.test(t))
    .slice(0, 8);
  const hasPricing = /(\$\d+|pricing|plans|per\s+month|\/mo|₹\d+)/i.test(html);

  let seoScore = 40;
  const recommendations: string[] = [];
  if (title.length >= 10) seoScore += 20;
  else recommendations.push('Add a clear 30-60 char <title> tag.');
  if (metaDescription.length >= 30) seoScore += 20;
  else recommendations.push('Add a compelling meta description (120-160 chars).');
  if (headings.length > 0) seoScore += 10;
  else recommendations.push('Include at least one descriptive <h1> headline.');
  if (ctas.length > 0) seoScore += 10;
  else recommendations.push('Add a clear above-the-fold CTA button.');

  return {
    url,
    title,
    metaDescription,
    headings,
    ctas,
    hasPricing,
    seoScore: Math.min(100, seoScore),
    recommendations
  };
}

export function inspectTrackingTagsFromHtml(url: string, html: string): TagInspectionResult {
  const metaPixel = /connect\.facebook\.net|fbq\s*\(/i.test(html);
  const gtmIds = Array.from(new Set(Array.from(html.matchAll(/GTM-[A-Z0-9]{4,10}/g)).map((m) => m[0])));
  const ga4Ids = Array.from(new Set(Array.from(html.matchAll(/G-[A-Z0-9]{6,12}/g)).map((m) => m[0])));
  const tiktokPixel = /analytics\.tiktok\.com|ttq\.load/i.test(html);
  const hotjar = /static\.hotjar\.com|hj\s*\(/i.test(html);

  const detected: string[] = [];
  if (metaPixel) detected.push('Meta Pixel');
  if (gtmIds.length) detected.push(`GTM (${gtmIds.join(', ')})`);
  if (ga4Ids.length) detected.push(`GA4 (${ga4Ids.join(', ')})`);
  if (tiktokPixel) detected.push('TikTok Pixel');
  if (hotjar) detected.push('Hotjar');

  return {
    url,
    metaPixel,
    gtmIds,
    ga4Ids,
    tiktokPixel,
    hotjar,
    summary: detected.length > 0 ? `Detected: ${detected.join(', ')}` : 'No marketing pixels or analytics tags detected.'
  };
}

export function generateSeoKeywords(topic: string): Array<{ keyword: string; intent: string; hashtag: string }> {
  const clean = topic.trim() || 'marketing';
  const slug = clean.replace(/[^a-zA-Z0-9]/g, '');
  return [
    { keyword: `best ${clean} strategy`, intent: 'Commercial', hashtag: `#${slug}Strategy` },
    { keyword: `${clean} automation tools`, intent: 'Transactional', hashtag: `#${slug}Tools` },
    { keyword: `how to scale ${clean}`, intent: 'Informational', hashtag: `#${slug}Growth` },
    { keyword: `${clean} tips 2026`, intent: 'Informational', hashtag: `#${slug}Tips` },
    { keyword: `${clean} ROI calculator`, intent: 'Commercial', hashtag: `#${slug}ROI` }
  ];
}

export async function triggerHandleWebhook(
  webhookUrl: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; statusCode: number | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    return { ok: res.ok, statusCode: res.status };
  } catch {
    return { ok: false, statusCode: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function auditWebsiteLink(url: string): Promise<LinkAuditResult> {
  const { html, finalUrl, statusCode } = await fetchPageHtml(url);
  const hasOgTitle = /property=["']og:title["']/i.test(html);
  const hasOgImage = /property=["']og:image["']/i.test(html);
  return {
    url,
    finalUrl,
    statusCode,
    redirected: finalUrl.replace(/\/+$/, '') !== url.trim().replace(/\/+$/, ''),
    hasOgTitle,
    hasOgImage,
    healthy: statusCode >= 200 && statusCode < 400
  };
}
