import fs from 'node:fs/promises';
import path from 'node:path';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import type { Page } from 'playwright';
import type { BoundingBox, RawIssue, TabStop } from '@a11yscope/shared';

export interface Tier2KeyboardFocusOutput {
  tabStops: TabStop[];
  issues: RawIssue[];
  reflowPassed: boolean;
  textSpacingPassed: boolean;
  tabOrderOverlayPath?: string;
}

function boxIntersectionArea(a: BoundingBox, b: BoundingBox): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return xOverlap * yOverlap;
}

/**
 * Tier 2 Engine (High-Precision):
 * - 2.1.1 Non-semantic clickable controls (eliminates inherited cursor:pointer false positives)
 * - 2.4.1 Bypass Blocks / Skip Link check
 * - 2.1.2 Keyboard Trap detection
 * - 2.4.7 Focus Visible (CSS diff + 80ms transition-aware pixelmatch diff)
 * - 2.4.11 Focus Not Obscured (verifies true top paint-layer occlusion via elementFromPoint)
 * - 2.5.3 Label in Name
 * - 1.4.10 Reflow (400% zoom) & 1.4.12 Text Spacing
 */
export async function runTier2KeyboardAndFocusChecks(
  page: Page,
  stateLabel: string,
  scanId: string,
  artifactsRoot: string,
  maxTabStops = 40,
): Promise<Tier2KeyboardFocusOutput> {
  const issues: RawIssue[] = [];
  const tabStops: TabStop[] = [];
  const url = page.url();
  const scanArtifactsDir = path.join(artifactsRoot, scanId);

  // 1. High-precision 2.1.1 non-semantic clickable detector
  const nonSemanticClickables = await page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll('div, span'));
    const bad: Array<{ selector: string; html: string; text: string }> = [];

    for (const el of candidates) {
      if (el.getAttribute('aria-hidden') === 'true') continue;
      if (el.closest('a, button, label, summary, select, [role="button"], [role="link"], [role="menuitem"], [role="tab"]')) {
        continue;
      }

      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (rect.width < 12 || rect.height < 12 || style.display === 'none' || style.visibility === 'hidden') {
        continue;
      }

      const parentCursor = el.parentElement ? window.getComputedStyle(el.parentElement).cursor : 'auto';
      const hasExplicitPointer = style.cursor === 'pointer' && parentCursor !== 'pointer';
      const hasClickAttr = el.hasAttribute('onclick') || el.hasAttribute('ng-click');
      const hasRole = el.hasAttribute('role');
      const tabIndexAttr = el.getAttribute('tabindex');
      const isFocusable = tabIndexAttr !== null && Number.parseInt(tabIndexAttr, 10) >= 0;

      // Require compact interactive leaf/button-sized control rather than giant page wrapper divs
      const isButtonSized = rect.width <= 420 && rect.height <= 120;
      const text = (el.textContent || '').trim();

      if ((hasClickAttr || (hasExplicitPointer && isButtonSized && text.length > 0 && text.length <= 60)) && (!hasRole || !isFocusable)) {
        const cls = typeof el.className === 'string' && el.className.trim()
          ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
          : '';
        bad.push({
          selector: el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}${cls}`,
          html: el.outerHTML.slice(0, 280),
          text: text.slice(0, 60),
        });
      }
    }
    return bad.slice(0, 15);
  });

  for (const item of nonSemanticClickables) {
    issues.push({
      ruleId: 'wcag22:non-semantic-clickable',
      wcagCriteria: ['2.1.1', '4.1.2'],
      engine: 'E2_STATEFUL_KEYBOARD',
      severity: 'critical',
      title: `Clickable control (${item.selector}) is not keyboard focusable`,
      description: `Control "${item.text || item.selector}" responds to pointer clicks without native <button>/<a> semantics or a non-negative tabindex.`,
      url,
      stateLabel,
      selector: item.selector,
      htmlSnippet: item.html,
      reproductionSteps: [
        `Load ${url}`,
        `Attempt to reach "${item.text || item.selector}" using Tab key`,
        'Keyboard focus skips past the control.',
      ],
      confidence: 0.92,
      fixSuggestion: 'Replace with a native <button type="button"> or <a href="..."> element.',
    });
  }

  // 2. Gather visible fixed/sticky overlays for WCAG 2.2 SC 2.4.11 Focus Not Obscured
  const stickyOverlays = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('*'));
    const overlays: Array<{ selector: string; box: BoundingBox }> = [];
    for (const el of all) {
      const style = window.getComputedStyle(el);
      if (style.position !== 'fixed' && style.position !== 'sticky') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 20 || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        continue;
      }
      const cls = typeof el.className === 'string' && el.className.trim()
        ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
        : '';
      overlays.push({
        selector: el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}${cls}`,
        box: { x: r.x, y: r.y, width: r.width, height: r.height },
      });
    }
    return overlays;
  });

  // 3. Reset focus and walk Tab stops
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    window.scrollTo(0, 0);
  });

  const seenSelectors: string[] = [];
  let skipLinkChecked = false;

  for (let i = 1; i <= maxTabStops; i++) {
    const prevUrl = page.url();
    await page.keyboard.press('Tab');
    await page.waitForTimeout(80);

    const activeInfo = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body || el === document.documentElement) return null;

      const r = el.getBoundingClientRect();
      const s = window.getComputedStyle(el);
      const cls = typeof el.className === 'string' && el.className.trim()
        ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
        : '';
      const selector = el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}${cls}`;
      const accessibleName =
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        (el.innerText || el.textContent || '').trim();

      // Paint-order check at center point of focused element
      const cx = Math.min(window.innerWidth - 1, Math.max(0, r.left + r.width / 2));
      const cy = Math.min(window.innerHeight - 1, Math.max(0, r.top + r.height / 2));
      const topElAtCenter = document.elementFromPoint(cx, cy);
      const centerPaintedByOverlay = Boolean(
        topElAtCenter && topElAtCenter !== el && !el.contains(topElAtCenter) && !topElAtCenter.contains(el),
      );

      return {
        selector,
        tagName: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || el.tagName.toLowerCase(),
        accessibleName: accessibleName.slice(0, 120),
        visibleText: (el.innerText || el.textContent || '').trim().slice(0, 120),
        html: el.outerHTML.slice(0, 300),
        box: r.width > 0 && r.height > 0 ? { x: r.x, y: r.y, width: r.width, height: r.height } : null,
        outlineStyle: s.outlineStyle,
        outlineWidth: s.outlineWidth,
        boxShadow: s.boxShadow,
        borderColor: s.borderColor,
        backgroundColor: s.backgroundColor,
        centerPaintedByOverlay,
      };
    });

    if (!activeInfo) break;

    const unexpectedNavigation = page.url() !== prevUrl;
    if (unexpectedNavigation) {
      issues.push({
        ruleId: 'wcag22:on-focus-context-change',
        wcagCriteria: ['3.2.1'],
        engine: 'E2_STATEFUL_KEYBOARD',
        severity: 'critical',
        title: `Focusing ${activeInfo.selector} unexpectedly navigated to ${page.url()}`,
        description: 'WCAG 3.2.1 prohibits changing context solely when a component receives focus.',
        url,
        stateLabel,
        selector: activeInfo.selector,
        htmlSnippet: activeInfo.html,
        reproductionSteps: [`Load ${prevUrl}`, `Press Tab ${i} times`, `URL unexpectedly changed to ${page.url()}`],
        confidence: 0.99,
      });
      break;
    }

    // Bypass blocks (2.4.1) check on first Tab stop
    if (i === 1 && !skipLinkChecked) {
      skipLinkChecked = true;
      const isSkip =
        activeInfo.visibleText.toLowerCase().includes('skip') ||
        activeInfo.accessibleName.toLowerCase().includes('skip');
      const hasMain = (await page.locator('main, [role="main"]').count()) > 0;
      if (!isSkip && !hasMain) {
        issues.push({
          ruleId: 'wcag22:bypass-blocks-missing',
          wcagCriteria: ['2.4.1'],
          engine: 'E2_STATEFUL_KEYBOARD',
          severity: 'moderate',
          title: 'No Skip Link or <main> landmark found for bypassing repeated navigation',
          description: 'Keyboard users need a skip link or landmark mechanism to bypass repeated navigation blocks.',
          url,
          stateLabel,
          selector: 'body',
          htmlSnippet: '<body>...</body>',
          reproductionSteps: [`Load ${url}`, 'Press Tab once', 'First stop is not a Skip link and no <main> landmark exists.'],
          confidence: 0.94,
          fixSuggestion: 'Add <a href="#main-content" class="sr-only focus:not-sr-only">Skip to main content</a> as the first child of <body>.',
        });
      }
    }

    // 2.4.7 Focus Visible: compare computed focus indicator + pixelmatch diff
    let focusVisible =
      (activeInfo.outlineStyle !== 'none' && Number.parseFloat(activeInfo.outlineWidth) >= 1) ||
      (activeInfo.boxShadow !== 'none' && activeInfo.boxShadow.length > 0);

    if (!focusVisible && activeInfo.box && activeInfo.box.width > 4 && activeInfo.box.height > 4) {
      try {
        const clip = {
          x: Math.max(0, Math.floor(activeInfo.box.x - 4)),
          y: Math.max(0, Math.floor(activeInfo.box.y - 4)),
          width: Math.min(400, Math.ceil(activeInfo.box.width + 8)),
          height: Math.min(200, Math.ceil(activeInfo.box.height + 8)),
        };
        const focusedBuf = await page.screenshot({ clip });
        const unfocusedStyles = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          el?.blur?.();
          if (!el) return null;
          const s = window.getComputedStyle(el);
          return { borderColor: s.borderColor, backgroundColor: s.backgroundColor };
        });
        await page.waitForTimeout(60);
        const blurredBuf = await page.screenshot({ clip });
        await page.locator(activeInfo.selector).first().focus().catch(() => {});

        if (
          unfocusedStyles &&
          (unfocusedStyles.borderColor !== activeInfo.borderColor ||
            unfocusedStyles.backgroundColor !== activeInfo.backgroundColor)
        ) {
          focusVisible = true;
        } else {
          const pngA = PNG.sync.read(focusedBuf);
          const pngB = PNG.sync.read(blurredBuf);
          if (pngA.width === pngB.width && pngA.height === pngB.height) {
            const diffPixels = pixelmatch(pngA.data, pngB.data, undefined, pngA.width, pngB.height, { threshold: 0.1 });
            focusVisible = diffPixels > 10;
          }
        }
      } catch {
        // Fallback if offscreen
      }
    }

    if (!focusVisible) {
      issues.push({
        ruleId: 'wcag22:focus-not-visible',
        wcagCriteria: ['2.4.7'],
        engine: 'E2_STATEFUL_KEYBOARD',
        severity: 'serious',
        title: `Missing visible keyboard focus indicator on ${activeInfo.selector}`,
        description: 'Element receives keyboard focus without a visible outline, box-shadow, border, or pixel change.',
        url,
        stateLabel,
        selector: activeInfo.selector,
        htmlSnippet: activeInfo.html,
        reproductionSteps: [`Load ${url}`, `Press Tab ${i} times to focus ${activeInfo.selector}`, 'No visible focus ring renders.'],
        confidence: 0.91,
        fixSuggestion: 'Add :focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }.',
      });
    }

    // 2.4.11 Focus Not Obscured: require geometric overlap AND elementFromPoint occlusion
    let obscuredBy: string | null = null;
    let obscuredPercent = 0;
    if (activeInfo.box && activeInfo.centerPaintedByOverlay) {
      const area = activeInfo.box.width * activeInfo.box.height;
      for (const overlay of stickyOverlays) {
        if (overlay.selector === activeInfo.selector) continue;
        const overlap = boxIntersectionArea(activeInfo.box, overlay.box);
        if (area > 0 && overlap > 0) {
          const pct = Math.round((overlap / area) * 100);
          if (pct > obscuredPercent) {
            obscuredPercent = pct;
            obscuredBy = overlay.selector;
          }
        }
      }
    }

    if (obscuredPercent >= 95 && obscuredBy) {
      issues.push({
        ruleId: 'wcag22:focus-obscured',
        wcagCriteria: ['2.4.11'],
        engine: 'E2_STATEFUL_KEYBOARD',
        severity: 'serious',
        title: `Focused element ${activeInfo.selector} hidden behind ${obscuredBy}`,
        description: 'WCAG 2.2 SC 2.4.11 requires focused UI controls not be completely obscured by sticky headers, footers, or banners.',
        url,
        stateLabel,
        selector: activeInfo.selector,
        htmlSnippet: activeInfo.html,
        reproductionSteps: [`Load ${url}`, `Press Tab ${i} times`, `Focused element is covered (${obscuredPercent}%) by ${obscuredBy}.`],
        confidence: 0.96,
        fixSuggestion: 'Add scroll-margin-top / scroll-margin-bottom equal to the sticky header/footer height.',
      });
    }

    // 2.5.3 Label in Name (ignore icon/punctuation-only text)
    const normalizedVis = activeInfo.visibleText.replace(/\s+/g, ' ').trim();
    const normalizedAx = activeInfo.accessibleName.replace(/\s+/g, ' ').trim();
    if (
      normalizedVis.length >= 3 &&
      /[a-zA-Z0-9]{2,}/.test(normalizedVis) &&
      normalizedAx.length >= 3 &&
      !normalizedAx.toLowerCase().includes(normalizedVis.toLowerCase())
    ) {
      issues.push({
        ruleId: 'wcag22:label-in-name',
        wcagCriteria: ['2.5.3'],
        engine: 'E2_STATEFUL_KEYBOARD',
        severity: 'moderate',
        title: `Accessible name omits visible label on ${activeInfo.selector}`,
        description: `Visible text "${normalizedVis}" is missing from accessible name "${normalizedAx}", breaking voice-control activation.`,
        url,
        stateLabel,
        selector: activeInfo.selector,
        htmlSnippet: activeInfo.html,
        reproductionSteps: [`Inspect ${activeInfo.selector}`, `Visible: "${normalizedVis}", Accessible Name: "${normalizedAx}"`],
        confidence: 0.92,
      });
    }

    tabStops.push({
      index: i,
      selector: activeInfo.selector,
      tagName: activeInfo.tagName,
      role: activeInfo.role,
      accessibleName: activeInfo.accessibleName,
      visibleText: activeInfo.visibleText,
      box: activeInfo.box,
      focusVisible,
      obscuredBy,
      obscuredPercent,
      unexpectedNavigation,
    });

    seenSelectors.push(activeInfo.selector);
    if (seenSelectors.length >= 8) {
      const tail = seenSelectors.slice(-6);
      const uniqueTail = new Set(tail);
      if (uniqueTail.size <= 2 && seenSelectors.length < maxTabStops) {
        issues.push({
          ruleId: 'wcag22:keyboard-trap',
          wcagCriteria: ['2.1.2'],
          engine: 'E2_STATEFUL_KEYBOARD',
          severity: 'critical',
          title: `Keyboard trap cycling inside ${Array.from(uniqueTail).join(', ')}`,
          description: 'Repeated Tab presses remained trapped within a 1-2 element loop.',
          url,
          stateLabel,
          selector: activeInfo.selector,
          htmlSnippet: activeInfo.html,
          reproductionSteps: [`Load ${url}`, `Tab through page until stop ${i}`, 'Focus loops indefinitely without escaping.'],
          confidence: 0.9,
          fixSuggestion: 'Allow Tab out of the component or ensure Escape closes it cleanly.',
        });
        break;
      }
    }
  }

  // 4. Visual Tab-Order Annotated Screenshot (relative path for API serving)
  let tabOrderOverlayPath: string | undefined;
  if (tabStops.length > 0) {
    try {
      await page.evaluate((stops) => {
        const layer = document.createElement('div');
        layer.id = '__a11yscope_tab_overlay__';
        layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
        for (const s of stops) {
          if (!s.box) continue;
          const badge = document.createElement('div');
          badge.textContent = String(s.index);
          badge.style.cssText = `position:fixed;left:${Math.max(2, s.box.x - 6)}px;top:${Math.max(2, s.box.y - 6)}px;background:${s.focusVisible ? '#2563eb' : '#dc2626'};color:#fff;font:bold 11px/16px sans-serif;min-width:18px;height:18px;padding:0 4px;border-radius:9px;text-align:center;box-shadow:0 1px 3px rgba(0,0,0,.4);`;
          layer.appendChild(badge);
        }
        document.body.appendChild(layer);
      }, tabStops.slice(0, 35));

      await fs.mkdir(scanArtifactsDir, { recursive: true });
      const fileName = `tab-order-${Date.now()}.png`;
      await page.screenshot({ path: path.join(scanArtifactsDir, fileName), fullPage: false });
      await page.evaluate(() => document.getElementById('__a11yscope_tab_overlay__')?.remove());
      tabOrderOverlayPath = `${scanId}/${fileName}`;
    } catch {
      tabOrderOverlayPath = undefined;
    }
  }

  // 5. 400% Reflow (1.4.10)
  const originalViewport = page.viewportSize();
  let reflowPassed = true;
  try {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.waitForTimeout(150);
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 4,
    );
    if (hasHorizontalOverflow) {
      reflowPassed = false;
      issues.push({
        ruleId: 'wcag22:reflow-400-percent',
        wcagCriteria: ['1.4.10'],
        engine: 'E2_STATEFUL_KEYBOARD',
        severity: 'serious',
        title: 'Horizontal scrolling required at 320px width (400% zoom Reflow failure)',
        description: 'WCAG 1.4.10 requires content to reflow at 320 CSS px without two-dimensional scrolling.',
        url,
        stateLabel,
        selector: 'html',
        htmlSnippet: '<html>',
        reproductionSteps: [`Load ${url}`, 'Set viewport width to 320px (400% zoom)', 'Page overflows horizontally.'],
        confidence: 0.96,
        fixSuggestion: 'Use responsive CSS layouts and avoid fixed-width containers > 320px.',
      });
    }
  } finally {
    if (originalViewport) {
      await page.setViewportSize(originalViewport);
    }
  }

  // 6. Text Spacing (1.4.12)
  let textSpacingPassed = true;
  const spacingClipped = await page.evaluate(() => {
    const style = document.createElement('style');
    style.id = '__a11yscope_spacing_test__';
    style.textContent = `
      * { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
      p { margin-bottom: 2em !important; }
    `;
    document.head.appendChild(style);
    const clipped: string[] = [];
    for (const el of Array.from(document.querySelectorAll('p, a, button, label, h1, h2, h3'))) {
      const cs = window.getComputedStyle(el);
      if ((cs.overflow === 'hidden' || cs.overflowY === 'hidden') && el.scrollHeight > el.clientHeight + 6) {
        clipped.push(el.id ? `#${el.id}` : el.tagName.toLowerCase());
      }
    }
    style.remove();
    return clipped.slice(0, 5);
  });

  if (spacingClipped.length > 0) {
    textSpacingPassed = false;
    issues.push({
      ruleId: 'wcag22:text-spacing-clipping',
      wcagCriteria: ['1.4.12'],
      engine: 'E2_STATEFUL_KEYBOARD',
      severity: 'moderate',
      title: `Text clipped under WCAG 1.4.12 Text Spacing overrides`,
      description: 'Fixed height + overflow:hidden clips text when users apply WCAG 1.4.12 spacing overrides.',
      url,
      stateLabel,
      selector: spacingClipped[0],
      htmlSnippet: `<${spacingClipped[0]}>`,
      reproductionSteps: [`Load ${url}`, 'Apply WCAG 1.4.12 line/letter/word spacing overrides', 'Text clips vertically.'],
      confidence: 0.9,
      fixSuggestion: 'Use min-height instead of fixed height and avoid overflow: hidden on text blocks.',
    });
  }

  return {
    tabStops,
    issues,
    reflowPassed,
    textSpacingPassed,
    tabOrderOverlayPath,
  };
}
