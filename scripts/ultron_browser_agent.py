#!/usr/bin/env python3
"""
ULTRON Interactive Playwright Browser Agent
===========================================
Navigates live JS-rendered websites, clicks elements, fills forms, scrolls,
and extracts page content with an on-page glowing AI cursor indicator.
"""

import json
import sys
import time


OVERLAY_JS = """
(() => {
  if (document.getElementById('ultron-agent-pill')) return;
  const pill = document.createElement('div');
  pill.id = 'ultron-agent-pill';
  pill.textContent = '✦ ULTRON Browser Agent active';
  Object.assign(pill.style, {
    position: 'fixed',
    bottom: '18px',
    left: '50%',
    transform: 'translateX(-50%)',
    background: 'rgba(9, 13, 22, 0.92)',
    color: '#e2e8f0',
    border: '1px solid #38bdf8',
    borderRadius: '999px',
    padding: '8px 18px',
    fontFamily: 'Segoe UI, sans-serif',
    fontSize: '13px',
    fontWeight: '600',
    zIndex: '2147483647',
    boxShadow: '0 8px 30px rgba(56, 189, 248, 0.25)'
  });
  document.body.appendChild(pill);
})();
"""


def run_browser_task(payload: dict) -> dict:
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        return {"success": False, "message": "Playwright is not installed."}

    url = str(payload.get("url", "")).strip()
    steps = payload.get("steps", [])
    headless = bool(payload.get("headless", True))

    if not url or not (url.startswith("http://") or url.startswith("https://")):
        return {"success": False, "message": "Valid http:// or https:// URL is required."}

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=headless)
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        try:
            page.goto(url, wait_until="domcontentloaded", timeout=20000)
            try:
                page.evaluate(OVERLAY_JS)
            except Exception:
                pass

            extracted = ""
            for step in steps:
                act = str(step.get("action", "")).lower()
                sel = str(step.get("selector", ""))
                txt = str(step.get("text", ""))

                if act == "click" and sel:
                    page.locator(sel).first.click(timeout=6000)
                elif act == "fill" and sel:
                    page.locator(sel).first.fill(txt, timeout=6000)
                elif act == "press" and txt:
                    page.keyboard.press(txt)
                elif act == "scroll":
                    amt = int(step.get("amount", 500))
                    page.mouse.wheel(0, amt)
                    time.sleep(0.3)
                elif act == "extract":
                    extracted = page.inner_text("body")[:3000]

            if not extracted:
                extracted = page.inner_text("body")[:1500]

            title = page.title()
            final_url = page.url
            if not headless:
                time.sleep(1.0)
            return {
                "success": True,
                "title": title,
                "url": final_url,
                "extractedText": extracted.strip(),
                "message": f"Browser task completed on '{title}' ({final_url}), sir."
            }
        except Exception as e:
            return {"success": False, "message": f"Browser automation error: {str(e)}"}
        finally:
            browser.close()


if __name__ == "__main__":
    raw = sys.argv[1] if len(sys.argv) > 1 else sys.stdin.read()
    data = json.loads(raw)
    print(json.dumps(run_browser_task(data)))
