import { useState } from 'react';
import type { SocialHandle } from './handles-panel.js';

interface GrowthLabProps {
  handles: SocialHandle[];
  onAskUltron: (prompt: string) => void;
  onStatus: (msg: string) => void;
}

type LabTab = 'teardown' | 'seo-qr' | 'workspaces-hooks' | 'macros-moodboard' | 'kanban';

interface KanbanItem {
  id: string;
  title: string;
  platform: string;
  stage: 'Draft' | 'Scheduled' | 'Live';
}

export function HandlesGrowthLab({ handles, onAskUltron, onStatus }: GrowthLabProps) {
  const [tab, setTab] = useState<LabTab>('teardown');

  // #11, #17, #19: Teardown, Pixel/Tag Inspector & Link Audit
  const [inspectUrl, setInspectUrl] = useState(handles[0]?.url || 'https://example.com');
  const [teardownOut, setTeardownOut] = useState<string>('');
  const [tagsOut, setTagsOut] = useState<string>('');
  const [auditOut, setAuditOut] = useState<string>('');

  // #15 & #16: SEO Keywords & QR/Bio-Link
  const [seoTopic, setSeoTopic] = useState('AI Marketing');
  const [keywords, setKeywords] = useState<Array<{ keyword: string; intent: string; hashtag: string }>>([]);
  const [qrTarget, setQrTarget] = useState(handles[0]?.url || 'https://ultron-companion.vercel.app');

  // #12 & #13: Brand Workspaces & Webhooks
  const [workspaceName, setWorkspaceName] = useState('Personal Brand');
  const [webhookUrl, setWebhookUrl] = useState('');

  // #14 & #18: Moodboard & Browser Macros
  const [macroName, setMacroName] = useState('Daily Ads Spend Export');
  const [macroSteps, setMacroSteps] = useState('open -> wait 2s -> extract metrics');
  const [macros, setMacros] = useState<Array<{ name: string; steps: string }>>([
    { name: 'Instagram Check', steps: 'open instagram -> check notifications -> summarize' }
  ]);

  // #20: Content Calendar Kanban
  const [kanbanTitle, setKanbanTitle] = useState('');
  const [kanbanPlatform, setKanbanPlatform] = useState(handles[0]?.platform || 'instagram');
  const [kanban, setKanban] = useState<KanbanItem[]>([
    { id: 'k-1', title: 'AI Growth Reel', platform: 'instagram', stage: 'Draft' },
    { id: 'k-2', title: 'Product Launch Thread', platform: 'x', stage: 'Scheduled' }
  ]);

  const runTeardown = async () => {
    onStatus('Analyzing landing page & SEO...');
    try {
      const res = await fetch('/api/v1/handles/teardown', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: inspectUrl })
      });
      if (res.ok) {
        const data = (await res.json()) as {
          teardown?: { title: string; seoScore: number; hasPricing: boolean; ctas: string[]; recommendations: string[] };
        };
        if (data.teardown) {
          const t = data.teardown;
          setTeardownOut(
            `Title: ${t.title || 'N/A'} | SEO Score: ${t.seoScore}/100 | Pricing detected: ${t.hasPricing ? 'Yes' : 'No'} | CTAs: ${t.ctas.join(', ') || 'None'}${t.recommendations.length ? ` | Tips: ${t.recommendations.join(' ')}` : ''}`
          );
          onStatus(`Teardown complete (${t.seoScore}/100).`);
          return;
        }
      }
    } catch {
      // ignore
    }
    setTeardownOut('Connect local ULTRON API for live HTML teardown.');
  };

  const runTagInspect = async () => {
    onStatus('Inspecting Meta Pixel, GTM, GA4 & TikTok tags...');
    try {
      const res = await fetch('/api/v1/handles/inspect-tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: inspectUrl })
      });
      if (res.ok) {
        const data = (await res.json()) as { tags?: { summary: string } };
        if (data.tags) {
          setTagsOut(data.tags.summary);
          onStatus(data.tags.summary);
          return;
        }
      }
    } catch {
      // ignore
    }
    setTagsOut('Connect local ULTRON API for live Pixel/Tag inspection.');
  };

  const runLinkAudit = async () => {
    onStatus('Auditing HTTP status, redirects & OpenGraph...');
    try {
      const res = await fetch('/api/v1/handles/audit-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: inspectUrl })
      });
      if (res.ok) {
        const data = (await res.json()) as {
          audit?: { statusCode: number; redirected: boolean; hasOgTitle: boolean; hasOgImage: boolean; healthy: boolean };
        };
        if (data.audit) {
          const a = data.audit;
          setAuditOut(
            `HTTP ${a.statusCode} (${a.healthy ? 'Healthy' : 'Issue'}) · Redirected: ${a.redirected ? 'Yes' : 'No'} · og:title: ${a.hasOgTitle ? 'Yes' : 'No'} · og:image: ${a.hasOgImage ? 'Yes' : 'No'}`
          );
          onStatus(`Link audit complete (HTTP ${a.statusCode}).`);
          return;
        }
      }
    } catch {
      // ignore
    }
    setAuditOut('Connect local ULTRON API for live link audit.');
  };

  const runKeywords = async () => {
    try {
      const res = await fetch('/api/v1/handles/seo-keywords', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: seoTopic })
      });
      if (res.ok) {
        const data = (await res.json()) as { keywords?: Array<{ keyword: string; intent: string; hashtag: string }> };
        if (Array.isArray(data.keywords)) {
          setKeywords(data.keywords);
          return;
        }
      }
    } catch {
      // fallback below
    }
    const slug = seoTopic.replace(/[^a-zA-Z0-9]/g, '') || 'Growth';
    setKeywords([
      { keyword: `best ${seoTopic} strategy`, intent: 'Commercial', hashtag: `#${slug}Strategy` },
      { keyword: `${seoTopic} automation`, intent: 'Transactional', hashtag: `#${slug}AI` }
    ]);
  };

  const triggerWebhook = async () => {
    if (!webhookUrl.trim()) return;
    try {
      const res = await fetch('/api/v1/handles/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webhookUrl: webhookUrl.trim(),
          payload: { workspace: workspaceName, handlesCount: handles.length, timestamp: new Date().toISOString() }
        })
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; statusCode?: number };
        onStatus(data.ok ? `Webhook fired (HTTP ${data.statusCode}).` : 'Webhook request failed.');
        return;
      }
    } catch {
      // ignore
    }
    onStatus('Webhook dispatch requires local ULTRON API.');
  };

  const exportBioLinkHtml = () => {
    const links = handles
      .map((h) => `<li><a href="${h.url}" target="_blank" rel="noopener">${h.label}</a></li>`)
      .join('\n');
    const html = `<!doctype html><html><body style="font-family:sans-serif;max-width:420px;margin:40px auto"><h2>${workspaceName}</h2><ul>${links}</ul></body></html>`;
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ultron-bio-links.html';
    a.click();
    URL.revokeObjectURL(url);
    onStatus('Exported ultron-bio-links.html.');
  };

  return (
    <section className="companion-card" style={{ marginBottom: '16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
        <strong style={{ fontSize: '1rem' }}>Marketing &amp; Growth Lab (Ideas 11–20)</strong>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {[
            { id: 'teardown', label: 'Teardown & Tags' },
            { id: 'seo-qr', label: 'SEO & QR/Bio' },
            { id: 'workspaces-hooks', label: 'Workspaces & Hooks' },
            { id: 'macros-moodboard', label: 'Macros & Gallery' },
            { id: 'kanban', label: 'Content Kanban' }
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              className={tab === t.id ? 'companion-primary' : 'companion-secondary'}
              style={{ padding: '5px 10px', fontSize: '11.5px' }}
              onClick={() => setTab(t.id as LabTab)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'teardown' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <input
              className="companion-input"
              style={{ flex: 1, minWidth: '220px' }}
              value={inspectUrl}
              onChange={(e) => setInspectUrl(e.target.value)}
              placeholder="https://competitor-or-landing-page.com"
            />
            <button type="button" className="companion-primary" onClick={() => void runTeardown()}>Analyze Funnel (#11)</button>
            <button type="button" className="companion-secondary" onClick={() => void runTagInspect()}>Inspect Pixels (#17)</button>
            <button type="button" className="companion-secondary" onClick={() => void runLinkAudit()}>Audit Links/OG (#19)</button>
          </div>
          {teardownOut && <p style={{ fontSize: '12.5px', margin: 0 }}>{teardownOut}</p>}
          {tagsOut && <p style={{ fontSize: '12.5px', margin: 0 }}>{tagsOut}</p>}
          {auditOut && <p style={{ fontSize: '12.5px', margin: 0 }}>{auditOut}</p>}
        </div>
      )}

      {tab === 'seo-qr' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '14px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <strong>SEO Keyword &amp; Hashtag Tracker (#15)</strong>
            <div style={{ display: 'flex', gap: '6px' }}>
              <input className="companion-input" style={{ flex: 1 }} value={seoTopic} onChange={(e) => setSeoTopic(e.target.value)} />
              <button type="button" className="companion-primary" onClick={() => void runKeywords()}>Generate</button>
            </div>
            {keywords.map((k) => (
              <div key={k.keyword} style={{ fontSize: '12px', display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                <span>{k.keyword} ({k.intent})</span>
                <code>{k.hashtag}</code>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <strong>Smart QR &amp; Bio-Link Export (#16)</strong>
            <input className="companion-input" value={qrTarget} onChange={(e) => setQrTarget(e.target.value)} />
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=96x96&data=${encodeURIComponent(qrTarget)}`}
                alt="QR Code"
                width={72}
                height={72}
                style={{ borderRadius: '8px', background: '#fff', padding: '4px' }}
              />
              <button type="button" className="companion-secondary" onClick={exportBioLinkHtml}>
                Export Bio-Link HTML
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'workspaces-hooks' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '14px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <strong>Brand Workspace Switcher (#13)</strong>
            <select
              className="companion-input"
              value={workspaceName}
              onChange={(e) => {
                setWorkspaceName(e.target.value);
                onStatus(`Switched workspace context to ${e.target.value}.`);
              }}
            >
              <option value="Personal Brand">Personal Brand</option>
              <option value="Client Agency">Client Agency</option>
              <option value="E-Commerce Store">E-Commerce Store</option>
            </select>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <strong>Zapier / n8n Webhook Trigger (#12)</strong>
            <div style={{ display: 'flex', gap: '6px' }}>
              <input
                className="companion-input"
                style={{ flex: 1 }}
                placeholder="https://hooks.zapier.com/..."
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
              />
              <button type="button" className="companion-primary" onClick={() => void triggerWebhook()}>Trigger</button>
            </div>
          </div>
        </div>
      )}

      {tab === 'macros-moodboard' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <strong>Browser Macro Recorder (#18)</strong>
            <input className="companion-input" value={macroName} onChange={(e) => setMacroName(e.target.value)} placeholder="Macro name" />
            <input className="companion-input" value={macroSteps} onChange={(e) => setMacroSteps(e.target.value)} placeholder="Steps..." />
            <button
              type="button"
              className="companion-secondary"
              onClick={() => {
                if (macroName.trim()) setMacros((prev) => [...prev, { name: macroName.trim(), steps: macroSteps.trim() }]);
              }}
            >
              Save Macro
            </button>
            {macros.map((m) => (
              <div key={m.name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px' }}>
                <span><strong>{m.name}</strong>: {m.steps}</span>
                <button type="button" className="companion-primary" style={{ padding: '4px 8px', fontSize: '11px' }} onClick={() => onAskUltron(`Replay macro "${m.name}": ${m.steps}`)}>
                  Replay
                </button>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <strong>Brand Visual Moodboard (#14)</strong>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
              {handles.slice(0, 6).map((h) => (
                <div key={h.platform} style={{ padding: '8px', borderRadius: '8px', border: '1px solid var(--border-color)', textAlign: 'center', fontSize: '11px' }}>
                  <div>{h.label}</div>
                  <small style={{ opacity: 0.7 }}>{h.category || 'General'}</small>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'kanban' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <input
              className="companion-input"
              style={{ flex: 1, minWidth: '180px' }}
              placeholder="New post/campaign title..."
              value={kanbanTitle}
              onChange={(e) => setKanbanTitle(e.target.value)}
            />
            <select className="companion-input" value={kanbanPlatform} onChange={(e) => setKanbanPlatform(e.target.value)}>
              {handles.map((h) => (
                <option key={h.platform} value={h.platform}>{h.label}</option>
              ))}
            </select>
            <button
              type="button"
              className="companion-primary"
              onClick={() => {
                if (!kanbanTitle.trim()) return;
                setKanban((prev) => [...prev, { id: `k-${Date.now()}`, title: kanbanTitle.trim(), platform: kanbanPlatform, stage: 'Draft' }]);
                setKanbanTitle('');
              }}
            >
              Add to Kanban (#20)
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' }}>
            {(['Draft', 'Scheduled', 'Live'] as const).map((stage) => (
              <div key={stage} style={{ padding: '8px', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                <strong style={{ fontSize: '12px' }}>{stage}</strong>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
                  {kanban.filter((k) => k.stage === stage).map((item) => (
                    <div key={item.id} style={{ padding: '6px', borderRadius: '6px', background: 'var(--bg-surface-elevated)', fontSize: '11.5px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>{item.title} ({item.platform})</span>
                      {stage !== 'Live' && (
                        <button
                          type="button"
                          className="companion-secondary"
                          style={{ padding: '2px 6px', fontSize: '10px' }}
                          onClick={() =>
                            setKanban((prev) =>
                              prev.map((k) =>
                                k.id === item.id ? { ...k, stage: stage === 'Draft' ? 'Scheduled' : 'Live' } : k
                              )
                            )
                          }
                        >
                          →
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
