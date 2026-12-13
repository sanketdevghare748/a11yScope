import type { CDPSession, Page } from 'playwright';
import type { RawIssue, ScreenReaderMode, ScreenReaderSpeechEvent } from '@a11yscope/shared';

export interface Tier3ScreenReaderOutput {
  speechEvents: ScreenReaderSpeechEvent[];
  issues: RawIssue[];
}

interface CdpAxNode {
  nodeId: string;
  ignored?: boolean;
  backendDOMNodeId?: number;
  role?: { value?: string };
  name?: { value?: string };
  properties?: Array<{ name: string; value: { value: unknown } }>;
}

const GENERIC_LINK_NAMES = new Set([
  'click here',
  'here',
  'read more',
  'learn more',
  'more',
  'details',
  'view',
  'view more',
  'see more',
  'link',
  'go',
]);

async function resolveCssSelector(cdp: CDPSession, backendNodeId?: number): Promise<string | null> {
  if (!backendNodeId) return null;
  try {
    const { node } = (await cdp.send('DOM.describeNode', { backendNodeId })) as {
      node?: { localName?: string; attributes?: string[] };
    };
    if (!node?.localName) return null;
    const attrs = node.attributes || [];
    let idAttr = '';
    let classAttr = '';
    for (let i = 0; i < attrs.length; i += 2) {
      if (attrs[i] === 'id' && attrs[i + 1]) idAttr = attrs[i + 1];
      if (attrs[i] === 'class' && attrs[i + 1]) classAttr = attrs[i + 1];
    }
    if (idAttr && !/\s/.test(idAttr)) {
      return `#${idAttr.replace(/([^\w-])/g, '\\$1')}`;
    }
    if (classAttr) {
      const classes = classAttr
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((c) => c.replace(/([^\w-])/g, '\\$1'))
        .join('.');
      if (classes) return `${node.localName}.${classes}`;
    }
    return node.localName;
  } catch {
    return null;
  }
}

/**
 * Tier 3 Screen Reader Engine (Dual-Mode):
 * - Cross-platform Chromium Blink AXTree + Virtual Speech Simulation + CDP Selector Resolution
 * - Catches real NVDA issues: unnamed controls, missing/duplicate unlabeled landmarks (D-key),
 *   skipped/empty heading hierarchy (H-key), ambiguous Elements List links (2.4.4),
 *   redundant role/media words in announcements (4.1.2 / 1.1.1), and missing live regions (4.1.3).
 * - Real Windows NVDA execution via @guidepup/guidepup when running on Windows worker.
 */
export async function runTier3ScreenReaderChecks(
  page: Page,
  stateLabel: string,
  mode: ScreenReaderMode,
): Promise<Tier3ScreenReaderOutput> {
  const speechEvents: ScreenReaderSpeechEvent[] = [];
  const issues: RawIssue[] = [];
  const url = page.url();

  const cdp = await page.context().newCDPSession(page);
  try {
    const axTree = (await cdp.send('Accessibility.getFullAXTree')) as { nodes?: CdpAxNode[] };
    const nodes = axTree.nodes || [];
    let step = 1;

    let hasMainLandmark = false;
    const unlabeledNavs: CdpAxNode[] = [];
    const unlabeledAsides: CdpAxNode[] = [];
    const headingLevels: Array<{ level: number; name: string; node: CdpAxNode }> = [];
    let ambiguousLinkCount = 0;
    let redundantRoleCount = 0;

    for (const node of nodes) {
      if (node.ignored) continue;
      const role = node.role?.value || '';
      const name = (node.name?.value || '').trim();

      if (role === 'main') hasMainLandmark = true;
      if (role === 'navigation' && !name) unlabeledNavs.push(node);
      if (role === 'complementary' && !name) unlabeledAsides.push(node);

      if (role === 'heading') {
        const levelProp = node.properties?.find((p) => p.name === 'level')?.value?.value;
        const level = typeof levelProp === 'number' ? levelProp : 0;
        if (level > 0) {
          headingLevels.push({ level, name, node });
          speechEvents.push({
            step: step++,
            engine: 'virtual_sr',
            action: `NVDA H-key -> heading level ${level}`,
            spokenPhrase: name ? `${name}, heading level ${level}` : `[EMPTY] heading level ${level}`,
          });
        }
      }

      if (['button', 'link', 'textbox', 'combobox', 'checkbox', 'radio', 'menuitem', 'tab'].includes(role)) {
        const phrase = name ? `${name}, ${role}` : `[UNNAMED] ${role}`;
        if (speechEvents.length < 80) {
          speechEvents.push({
            step: step++,
            engine: 'virtual_sr',
            action: `AXTree focus -> ${role}`,
            spokenPhrase: phrase,
          });
        }

        if (!name) {
          const resolvedSel = (await resolveCssSelector(cdp, node.backendDOMNodeId)) || `[role="${role}"]`;
          issues.push({
            ruleId: 'sr:unnamed-interactive-control',
            wcagCriteria: ['4.1.2', '1.1.1'],
            engine: 'E3_SCREEN_READER_NVDA',
            severity: 'critical',
            title: `Screen reader announces unnamed ${role}`,
            description: `NVDA / Screen readers announce only "${role}" with no label, leaving non-sighted users unaware of its action.`,
            url,
            stateLabel,
            selector: resolvedSel,
            htmlSnippet: `<${role}> (AXNode ${node.nodeId})`,
            reproductionSteps: [`Open ${url}`, `Navigate to ${resolvedSel} in NVDA`],
            nvdaSpokenActual: `${role}`,
            nvdaSpokenExpected: `<Descriptive label>, ${role}`,
            confidence: 0.98,
            fixSuggestion: 'Provide visible text, aria-label, or an associated <label for="..."> element.',
          });
        }

        // Ambiguous standalone link names in NVDA Elements List (Insert+F7 / K-key)
        if (role === 'link' && name && GENERIC_LINK_NAMES.has(name.toLowerCase()) && ambiguousLinkCount < 5) {
          ambiguousLinkCount += 1;
          const resolvedSel = (await resolveCssSelector(cdp, node.backendDOMNodeId)) || 'a';
          issues.push({
            ruleId: 'sr:ambiguous-link-text',
            wcagCriteria: ['2.4.4'],
            engine: 'E3_SCREEN_READER_NVDA',
            severity: 'moderate',
            title: `Generic link label "${name}" lacks context in NVDA Elements List`,
            description: `Screen reader users jumping by links (K or Insert+F7) hear "${name}, link" without knowing where it leads.`,
            url,
            stateLabel,
            selector: resolvedSel,
            htmlSnippet: `<a>${name}</a>`,
            reproductionSteps: [`Open ${url}`, 'Open NVDA Elements List (Insert+F7) -> Links', `Link reads only "${name}"`],
            nvdaSpokenActual: `${name}, link`,
            nvdaSpokenExpected: `${name} <destination topic>, link`,
            confidence: 0.88,
            fixSuggestion: 'Use descriptive link text or add aria-label describing the destination.',
          });
        }

        // Redundant role word inside accessible name (e.g. "Search button, button")
        if (
          (role === 'button' || role === 'link') &&
          name &&
          new RegExp(`\\b${role}\\b`, 'i').test(name) &&
          redundantRoleCount < 4
        ) {
          redundantRoleCount += 1;
          const resolvedSel = (await resolveCssSelector(cdp, node.backendDOMNodeId)) || role;
          issues.push({
            ruleId: 'sr:redundant-role-in-label',
            wcagCriteria: ['4.1.2'],
            engine: 'E3_SCREEN_READER_NVDA',
            severity: 'minor',
            title: `Accessible name "${name}" repeats role "${role}" in NVDA speech`,
            description: `NVDA automatically appends "${role}", causing a redundant announcement ("${name}, ${role}").`,
            url,
            stateLabel,
            selector: resolvedSel,
            htmlSnippet: `<${role} aria-label="${name}">`,
            reproductionSteps: [`Open ${url}`, `Focus ${resolvedSel} with NVDA`],
            nvdaSpokenActual: `${name}, ${role}`,
            nvdaSpokenExpected: `${name.replace(new RegExp(`\\b${role}\\b`, 'ig'), '').trim()}, ${role}`,
            confidence: 0.86,
            fixSuggestion: `Remove the word "${role}" from aria-label/text; the browser already announces the role.`,
          });
        }
      }

      // Redundant image alt prefix ("image of ...", "photo of ...")
      if (role === 'image' && name && /^(image|picture|photo|graphic|icon)\s+of\b/i.test(name) && redundantRoleCount < 5) {
        redundantRoleCount += 1;
        const resolvedSel = (await resolveCssSelector(cdp, node.backendDOMNodeId)) || 'img';
        issues.push({
          ruleId: 'sr:redundant-image-alt-prefix',
          wcagCriteria: ['1.1.1'],
          engine: 'E3_SCREEN_READER_NVDA',
          severity: 'minor',
          title: `Image alt text starts with redundant media prefix ("${name.slice(0, 40)}")`,
          description: 'NVDA already announces "graphic" for images, so starting alt text with "Image of..." repeats the role.',
          url,
          stateLabel,
          selector: resolvedSel,
          htmlSnippet: `<img alt="${name.slice(0, 60)}">`,
          reproductionSteps: [`Open ${url}`, `Navigate to ${resolvedSel} in NVDA`],
          nvdaSpokenActual: `${name.slice(0, 50)}, graphic`,
          nvdaSpokenExpected: `${name.replace(/^(image|picture|photo|graphic|icon)\s+of\s+/i, '').slice(0, 50)}, graphic`,
          confidence: 0.9,
          fixSuggestion: 'Remove "Image of" / "Photo of" from the alt attribute.',
        });
      }
    }

    // Check missing <main> landmark
    if (!hasMainLandmark) {
      issues.push({
        ruleId: 'sr:missing-main-landmark',
        wcagCriteria: ['1.3.1', '2.4.1'],
        engine: 'E3_SCREEN_READER_NVDA',
        severity: 'moderate',
        title: 'Missing <main> landmark for NVDA D-key landmark navigation',
        description: 'NVDA users press D to jump across landmarks; without <main>, primary content cannot be quickly reached.',
        url,
        stateLabel,
        selector: 'body',
        htmlSnippet: '<body>',
        reproductionSteps: [`Open ${url}`, 'Press D in NVDA to jump to main landmark'],
        nvdaSpokenActual: 'No next landmark',
        nvdaSpokenExpected: 'main landmark',
        confidence: 0.95,
        fixSuggestion: 'Wrap the primary page content in a single <main> element.',
      });
    }

    // Check duplicate unlabeled <nav> / <aside> landmarks (NVDA announces "navigation, navigation")
    if (unlabeledNavs.length >= 2) {
      const firstNavSel = (await resolveCssSelector(cdp, unlabeledNavs[0].backendDOMNodeId)) || 'nav';
      issues.push({
        ruleId: 'sr:duplicate-unlabeled-landmarks',
        wcagCriteria: ['1.3.1', '2.4.1'],
        engine: 'E3_SCREEN_READER_NVDA',
        severity: 'moderate',
        title: `${unlabeledNavs.length} <nav> landmarks have no unique aria-label for NVDA D-key navigation`,
        description: `NVDA announces every unlabeled navigation landmark identically ("navigation landmark"), making them indistinguishable.`,
        url,
        stateLabel,
        selector: firstNavSel,
        htmlSnippet: '<nav> (multiple unlabeled landmarks)',
        reproductionSteps: [`Open ${url}`, 'Press D repeatedly in NVDA', 'Multiple landmarks announce only "navigation".'],
        nvdaSpokenActual: 'navigation landmark (repeated)',
        nvdaSpokenExpected: 'Primary navigation landmark / Footer navigation landmark',
        confidence: 0.93,
        fixSuggestion: 'Add distinct aria-label attributes (e.g. aria-label="Main" and aria-label="Footer") to each <nav>.',
      });
    }

    if (unlabeledAsides.length >= 2) {
      const firstAsideSel = (await resolveCssSelector(cdp, unlabeledAsides[0].backendDOMNodeId)) || 'aside';
      issues.push({
        ruleId: 'sr:duplicate-unlabeled-asides',
        wcagCriteria: ['1.3.1', '2.4.1'],
        engine: 'E3_SCREEN_READER_NVDA',
        severity: 'moderate',
        title: `${unlabeledAsides.length} complementary <aside> landmarks lack unique labels`,
        description: 'Multiple unlabeled complementary landmarks sound identical when navigating via NVDA landmarks.',
        url,
        stateLabel,
        selector: firstAsideSel,
        htmlSnippet: '<aside>',
        reproductionSteps: [`Open ${url}`, 'Navigate landmarks in NVDA (D key)'],
        nvdaSpokenActual: 'complementary landmark (repeated)',
        nvdaSpokenExpected: '<Section Name> complementary landmark',
        confidence: 0.92,
        fixSuggestion: 'Add unique aria-label or aria-labelledby attributes to each <aside>.',
      });
    }

    // Check heading hierarchy skips & empty headings (NVDA H-key / 1-6 keys)
    for (let i = 0; i < headingLevels.length; i++) {
      const cur = headingLevels[i];
      if (!cur.name) {
        const sel = (await resolveCssSelector(cdp, cur.node.backendDOMNodeId)) || `h${cur.level}`;
        issues.push({
          ruleId: 'sr:empty-heading',
          wcagCriteria: ['1.3.1', '2.4.6'],
          engine: 'E3_SCREEN_READER_NVDA',
          severity: 'serious',
          title: `Empty <h${cur.level}> heading breaks NVDA H-key navigation`,
          description: `NVDA announces "heading level ${cur.level}" with no text.`,
          url,
          stateLabel,
          selector: sel,
          htmlSnippet: `<h${cur.level}></h${cur.level}>`,
          reproductionSteps: [`Open ${url}`, 'Press H in NVDA'],
          nvdaSpokenActual: `heading level ${cur.level}`,
          nvdaSpokenExpected: `<Heading text>, heading level ${cur.level}`,
          confidence: 0.97,
          fixSuggestion: 'Provide heading text or remove the empty heading element.',
        });
      }
      if (i > 0) {
        const prev = headingLevels[i - 1];
        if (cur.level > prev.level + 1) {
          const sel = (await resolveCssSelector(cdp, cur.node.backendDOMNodeId)) || `h${cur.level}`;
          issues.push({
            ruleId: 'sr:skipped-heading-level',
            wcagCriteria: ['1.3.1', '2.4.6'],
            engine: 'E3_SCREEN_READER_NVDA',
            severity: 'moderate',
            title: `Heading hierarchy jumps from H${prev.level} to H${cur.level} ("${cur.name.slice(0, 36)}")`,
            description: `Screen reader users rely on sequential heading levels (H1 -> H2 -> H3) to understand page outline and jump sections.`,
            url,
            stateLabel,
            selector: sel,
            htmlSnippet: `<h${cur.level}>${cur.name.slice(0, 60)}</h${cur.level}>`,
            reproductionSteps: [`Open ${url}`, `Press H in NVDA after "${prev.name.slice(0, 30)}" (H${prev.level})`, `Jumps to H${cur.level}.`],
            nvdaSpokenActual: `${cur.name.slice(0, 40)}, heading level ${cur.level}`,
            nvdaSpokenExpected: `${cur.name.slice(0, 40)}, heading level ${prev.level + 1}`,
            confidence: 0.91,
            fixSuggestion: `Use <h${prev.level + 1}> instead of <h${cur.level}> (style visually with CSS if needed).`,
          });
          break; // Report first major hierarchy break per page state to avoid noise
        }
      }
    }

    // Check aria-live / status message support (4.1.3)
    const liveRegions = await page.locator('[aria-live], [role="status"], [role="alert"]').count();
    const hasInteractiveFormsOrButtons =
      (await page.locator('form, input, [role="combobox"], [aria-haspopup]').count()) > 0;

    if (liveRegions === 0) {
      speechEvents.push({
        step: step++,
        engine: 'virtual_sr',
        action: 'Check live regions (4.1.3)',
        spokenPhrase: 'No aria-live / status / alert regions detected on initial state.',
        liveRegionUpdate: false,
      });
      if (hasInteractiveFormsOrButtons) {
        issues.push({
          ruleId: 'sr:missing-live-region-status',
          wcagCriteria: ['4.1.3'],
          engine: 'E3_SCREEN_READER_NVDA',
          severity: 'moderate',
          title: 'Interactive page has no aria-live / status / alert region for NVDA announcements',
          description: 'Dynamic status messages (form errors, filter counts, toast alerts) may be silent to NVDA without role="status", role="alert", or aria-live.',
          url,
          stateLabel,
          selector: 'body',
          htmlSnippet: '<body> (no [aria-live], [role="status"], [role="alert"])',
          reproductionSteps: [`Open ${url}`, 'Trigger form validation or async UI update', 'Verify NVDA announces status without moving focus.'],
          nvdaSpokenActual: '(No live region container present)',
          nvdaSpokenExpected: 'Status announced automatically via aria-live="polite"',
          confidence: 0.78,
          needsHumanReview: true,
          fixSuggestion: 'Add a persistent <div role="status" aria-live="polite"> container for dynamic toast/validation updates.',
        });
      }
    } else {
      speechEvents.push({
        step: step++,
        engine: 'virtual_sr',
        action: 'Check live regions (4.1.3)',
        spokenPhrase: `Detected ${liveRegions} aria-live / status / alert region(s) ready for NVDA announcements.`,
        liveRegionUpdate: true,
      });
    }
  } finally {
    await cdp.detach().catch(() => {});
  }

  // 2. Real NVDA integration hook (executes on Windows worker pool when enabled)
  const windowsNvdaReady =
    process.platform === 'win32' && process.env.WINDOWS_NVDA_WORKER_ENABLED === 'true';

  if ((mode === 'real_nvda' || mode === 'both') && windowsNvdaReady) {
    try {
      const guidepupPkg = '@guidepup/guidepup';
      const { nvda } = (await import(guidepupPkg)) as {
        nvda: {
          start: (opts?: { capture?: boolean }) => Promise<void>;
          nextHeading: () => Promise<void>;
          nextLandmark: () => Promise<void>;
          next: () => Promise<void>;
          spokenPhraseLog: () => Promise<string[]>;
          stop: () => Promise<void>;
        };
      };
      await nvda.start({ capture: true });
      await nvda.nextHeading();
      await nvda.nextLandmark();
      await nvda.next();
      const phrases = await nvda.spokenPhraseLog();
      phrases.forEach((phrase, idx) => {
        speechEvents.push({
          step: speechEvents.length + idx + 1,
          engine: 'real_nvda',
          action: 'NVDA Speech Viewer',
          spokenPhrase: phrase,
        });
      });
      await nvda.stop();
    } catch (err) {
      speechEvents.push({
        step: speechEvents.length + 1,
        engine: 'real_nvda',
        action: 'NVDA Runner Error',
        spokenPhrase: `NVDA startup error: ${(err as Error).message}`,
      });
    }
  } else if (mode === 'real_nvda' && !windowsNvdaReady) {
    speechEvents.push({
      step: speechEvents.length + 1,
      engine: 'virtual_sr',
      action: 'NVDA Worker Fallback',
      spokenPhrase:
        'Real NVDA requires a Windows worker (WINDOWS_NVDA_WORKER_ENABLED=true); executed Chromium AXTree + Virtual SR parity checks.',
    });
  }

  return { speechEvents, issues };
}
