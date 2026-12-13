import fs from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright';

/**
 * Scrolls the target element into view, draws a high-contrast bounding box + callout badge
 * explaining the issue, captures a contextual PNG screenshot, and cleans up the overlay.
 * Returns the relative artifact path (e.g. "<scanId>/issue-abc.png").
 */
export async function captureAnnotatedElementScreenshot(
  page: Page,
  selector: string,
  badgeText: string,
  scanId: string,
  artifactsRoot: string,
  fileSlug: string,
  secondarySelector?: string | null,
): Promise<string | undefined> {
  try {
    const scanDir = path.join(artifactsRoot, scanId);
    await fs.mkdir(scanDir, { recursive: true });
    const fileName = `${fileSlug}.png`;
    const fullPath = path.join(scanDir, fileName);

    const targetLoc = page.locator(selector).first();
    const exists = (await targetLoc.count()) > 0;
    if (!exists) return undefined;

    await targetLoc.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(80);

    const clip = await page.evaluate(
      ({ sel, secSel, label }) => {
        const el = document.querySelector(sel) as HTMLElement | null;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return null;

        const root = document.createElement('div');
        root.id = '__a11yscope_issue_callout__';
        root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';

        const box = document.createElement('div');
        box.style.cssText = `position:fixed;left:${Math.max(0, r.left - 3)}px;top:${Math.max(0, r.top - 3)}px;width:${r.width + 6}px;height:${r.height + 6}px;border:3px solid #dc2626;background:rgba(220,38,38,0.12);border-radius:4px;box-sizing:border-box;`;
        root.appendChild(box);

        const tag = document.createElement('div');
        tag.textContent = label.slice(0, 72);
        const tagTop = r.top > 32 ? r.top - 28 : r.bottom + 6;
        tag.style.cssText = `position:fixed;left:${Math.max(4, Math.min(window.innerWidth - 260, r.left))}px;top:${Math.max(4, tagTop)}px;background:#dc2626;color:#fff;font:600 11px/16px -apple-system,sans-serif;padding:4px 8px;border-radius:4px;box-shadow:0 2px 6px rgba(0,0,0,0.35);max-width:340px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`;
        root.appendChild(tag);

        if (secSel) {
          const sec = document.querySelector(secSel) as HTMLElement | null;
          if (sec) {
            const sr = sec.getBoundingClientRect();
            const secBox = document.createElement('div');
            secBox.style.cssText = `position:fixed;left:${sr.left}px;top:${sr.top}px;width:${sr.width}px;height:${sr.height}px;border:2px dashed #f59e0b;background:rgba(245,158,11,0.10);box-sizing:border-box;`;
            root.appendChild(secBox);
          }
        }

        document.body.appendChild(root);

        const padX = 140;
        const padY = 100;
        const x = Math.max(0, Math.floor(r.left - padX));
        const y = Math.max(0, Math.floor(r.top - padY));
        const maxW = window.innerWidth - x;
        const maxH = window.innerHeight - y;
        return {
          x,
          y,
          width: Math.max(120, Math.min(maxW, Math.ceil(r.width + padX * 2))),
          height: Math.max(90, Math.min(maxH, Math.ceil(r.height + padY * 2))),
        };
      },
      { sel: selector, secSel: secondarySelector || null, label: badgeText },
    );

    if (!clip) return undefined;

    await page.screenshot({ path: fullPath, clip });
    await page.evaluate(() => document.getElementById('__a11yscope_issue_callout__')?.remove());
    return `${scanId}/${fileName}`;
  } catch {
    await page.evaluate(() => document.getElementById('__a11yscope_issue_callout__')?.remove()).catch(() => {});
    return undefined;
  }
}
