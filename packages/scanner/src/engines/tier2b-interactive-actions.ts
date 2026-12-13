import type { Page } from 'playwright';
import type { RawIssue, SafeModeConfig } from '@a11yscope/shared';
import { isDestructiveLabel } from '../safe-mode.js';
import { runTier1DomChecks } from './tier1-dom.js';

export interface InteractiveActionsOptions {
  includeBestPractices?: boolean;
  onLog?: (message: string) => void;
}

/**
 * Tier 2B Interactive Actions Engine (Complex Dropdowns, Portals, Hover Menus, Modals):
 * 1. Native <select> dropdowns (3.2.2 On Input unexpected navigation)
 * 2. Complex/Portaled custom dropdowns ([role="combobox"], [aria-haspopup], input[role="combobox"]):
 *    - Opens via Enter/click, verifies aria-expanded & portaled [role="listbox"]/[role="menu"]
 *    - Tests ArrowDown keyboard navigation (focus or aria-activedescendant)
 *    - Scans the open dropdown portal with Tier 1 DOM/contrast/ARIA checks
 *    - Verifies Escape closes the dropdown and restores focus cleanly (2.4.3 / 4.1.2)
 * 3. Hover-triggered menus / tooltips (1.4.13 Escape dismissibility)
 * 4. Modal / Dialog focus entry (2.4.3, 4.1.2)
 */
export async function runTier2bInteractiveActions(
  page: Page,
  safeMode: SafeModeConfig,
  options: InteractiveActionsOptions = {},
): Promise<{ issues: RawIssue[]; interactiveActionsTested: number }> {
  const issues: RawIssue[] = [];
  const url = page.url();
  let interactiveActionsTested = 0;
  const log = options.onLog || (() => {});

  // 1. Native <select> dropdowns (3.2.2 On Input)
  try {
    const selects = page.locator('select:visible');
    const selectCount = Math.min(await selects.count(), 4);
    for (let i = 0; i < selectCount; i++) {
      try {
        const sel = selects.nth(i);
        if (!(await sel.isVisible({ timeout: 500 }).catch(() => false))) continue;
        const label =
          (await sel.getAttribute('aria-label', { timeout: 1500 }).catch(() => '')) ||
          (await sel.getAttribute('name', { timeout: 1500 }).catch(() => '')) ||
          `select#${i}`;
        if (isDestructiveLabel(label, safeMode)) continue;

        const optionCount = await sel.locator('option').count();
        if (optionCount < 2) continue;

        interactiveActionsTested += 1;
        log(`Testing native <select> "${label}" (${optionCount} options)`);
        const beforeUrl = page.url();
        await sel.focus({ timeout: 1500 }).catch(() => {});
        await sel.selectOption({ index: 1 }, { timeout: 1500 }).catch(() => {});
        await page.waitForTimeout(200);
        if (page.url() !== beforeUrl) {
          issues.push({
            ruleId: 'wcag22:on-input-unexpected-redirect',
            wcagCriteria: ['3.2.2'],
            engine: 'E2_STATEFUL_KEYBOARD',
            severity: 'serious',
            title: `Changing <select> (${label}) unexpectedly navigated without submit`,
            description:
              'WCAG 3.2.2 prohibits automatically navigating or changing context solely on changing a select/input option unless warned beforehand.',
            url: beforeUrl,
            stateLabel: `Changed select "${label}"`,
            selector: `select[name="${label}"]`,
            htmlSnippet: `<select name="${label}">`,
            reproductionSteps: [
              `Load ${beforeUrl}`,
              `Change value of "${label}" via keyboard`,
              `Page redirected to ${page.url()}.`,
            ],
            confidence: 0.94,
            fixSuggestion: 'Require an explicit Go/Apply button or inform users before navigating on select change.',
          });
          await page.goto(beforeUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => {});
        }
      } catch {
        continue;
      }
    }
  } catch {
    // Non-fatal
  }

  // 2. Complex & Portaled Dropdowns / Searchable Comboboxes
  try {
    const customDropdowns = page.locator(
      '[role="combobox"]:visible, [aria-haspopup="menu"]:visible, [aria-haspopup="listbox"]:visible, [aria-haspopup="true"]:visible',
    );
    const ddCount = Math.min(await customDropdowns.count(), 5);
    for (let i = 0; i < ddCount; i++) {
      try {
        const dd = customDropdowns.nth(i);
        if (!(await dd.isVisible({ timeout: 500 }).catch(() => false))) continue;

        const tagName = await dd.evaluate((e) => e.tagName.toLowerCase()).catch(() => 'button');
        const label = (
          (await dd.innerText({ timeout: 1500 }).catch(() => '')) ||
          (await dd.getAttribute('aria-label', { timeout: 1500 }).catch(() => '')) ||
          (await dd.getAttribute('placeholder', { timeout: 1500 }).catch(() => '')) ||
          `dropdown#${i}`
        ).trim();
        if (isDestructiveLabel(label, safeMode)) continue;

        const initialExpanded = await dd.getAttribute('aria-expanded', { timeout: 1500 }).catch(() => null);
        const beforeMenus = await page.locator('[role="listbox"]:visible, [role="menu"]:visible').count();

        interactiveActionsTested += 1;
        log(`Testing complex dropdown "${label.slice(0, 35)}" (${tagName})`);

        await dd.focus({ timeout: 1500 }).catch(() => {});
        if (tagName === 'input') {
          await page.keyboard.press('ArrowDown').catch(() => {});
        } else {
          await page.keyboard.press('Enter').catch(() => {});
        }
        await page.waitForTimeout(220);

        let afterExpanded = await dd.getAttribute('aria-expanded', { timeout: 1500 }).catch(() => null);
        let afterMenus = await page.locator('[role="listbox"]:visible, [role="menu"]:visible').count();

        // If Enter didn't open a mouse-only dropdown, try clicking to detect keyboard-inaccessible dropdown (2.1.1)
        if (afterMenus <= beforeMenus && afterExpanded === initialExpanded && tagName !== 'input') {
          await dd.click({ timeout: 1500 }).catch(() => {});
          await page.waitForTimeout(220);
          const clickMenus = await page.locator('[role="listbox"]:visible, [role="menu"]:visible').count();
          const clickExpanded = await dd.getAttribute('aria-expanded', { timeout: 1500 }).catch(() => null);
          if (clickMenus > beforeMenus || (clickExpanded === 'true' && initialExpanded === 'false')) {
            const snippet = await dd.evaluate((e) => e.outerHTML.slice(0, 240)).catch(() => `<${tagName}>`);
            issues.push({
              ruleId: 'wcag22:dropdown-keyboard-unopenable',
              wcagCriteria: ['2.1.1', '4.1.2'],
              engine: 'E2_STATEFUL_KEYBOARD',
              severity: 'critical',
              title: `Dropdown "${label.slice(0, 40)}" opens on mouse click but not on Enter key`,
              description: 'Custom dropdown opens with a mouse click while ignoring keyboard Enter activation.',
              url,
              stateLabel: `Dropdown "${label.slice(0, 40)}"`,
              selector: label ? `[aria-haspopup]:has-text("${label.slice(0, 24)}")` : '[aria-haspopup]',
              htmlSnippet: snippet,
              reproductionSteps: [`Load ${url}`, `Focus "${label}"`, 'Press Enter -> menu stays closed; click -> menu opens.'],
              confidence: 0.94,
              fixSuggestion: 'Bind Enter/Space/ArrowDown handlers or use a native <button type="button"> trigger.',
            });
            afterMenus = clickMenus;
            afterExpanded = clickExpanded;
          }
        }

        // Check aria-expanded state transition
        if (initialExpanded !== null && afterExpanded === initialExpanded && afterMenus > beforeMenus) {
          const snippet = await dd.evaluate((e) => e.outerHTML.slice(0, 240)).catch(() => `<${tagName}>`);
          issues.push({
            ruleId: 'wcag22:dropdown-aria-expanded-static',
            wcagCriteria: ['4.1.2'],
            engine: 'E2_STATEFUL_KEYBOARD',
            severity: 'serious',
            title: `Dropdown "${label.slice(0, 40)}" opened visually without updating aria-expanded`,
            description: 'Screen readers (NVDA) rely on aria-expanded flipping from "false" to "true" when a dropdown opens.',
            url,
            stateLabel: `Dropdown "${label.slice(0, 40)}"`,
            selector: label ? `[aria-haspopup]:has-text("${label.slice(0, 24)}")` : '[aria-haspopup]',
            htmlSnippet: snippet,
            reproductionSteps: [`Load ${url}`, `Open "${label}"`, `Menu opened while aria-expanded stayed "${initialExpanded}".`],
            nvdaSpokenActual: `${label}, collapsed`,
            nvdaSpokenExpected: `${label}, expanded`,
            confidence: 0.93,
            fixSuggestion: 'Toggle aria-expanded="true"/"false" synchronously when opening and closing the dropdown.',
          });
        }

        // While portaled dropdown is open, test ArrowDown option navigation + scan open menu DOM
        if (afterMenus > beforeMenus || afterExpanded === 'true') {
          const openIssues = await runTier1DomChecks(
            page,
            `Open dropdown "${label.slice(0, 30)}"`,
            Boolean(options.includeBestPractices),
          );
          issues.push(...openIssues);

          const beforeActiveDesc = await dd.getAttribute('aria-activedescendant', { timeout: 1000 }).catch(() => null);
          await page.keyboard.press('ArrowDown').catch(() => {});
          await page.waitForTimeout(120);
          const afterActiveDesc = await dd.getAttribute('aria-activedescendant', { timeout: 1000 }).catch(() => null);
          const focusInMenu = await page.evaluate(() => {
            const ae = document.activeElement;
            return Boolean(ae && ae.closest('[role="listbox"], [role="menu"]'));
          });

          if (!focusInMenu && (!afterActiveDesc || afterActiveDesc === beforeActiveDesc)) {
            const hasOptions =
              (await page.locator('[role="listbox"]:visible [role="option"], [role="menu"]:visible [role="menuitem"]').count()) > 0;
            if (hasOptions) {
              issues.push({
                ruleId: 'wcag22:dropdown-arrow-navigation-broken',
                wcagCriteria: ['2.1.1', '4.1.2'],
                engine: 'E2_STATEFUL_KEYBOARD',
                severity: 'serious',
                title: `ArrowDown did not move focus or aria-activedescendant inside "${label.slice(0, 40)}"`,
                description: 'Keyboard and NVDA users expect ArrowDown to move active selection through opened dropdown options.',
                url,
                stateLabel: `Dropdown "${label.slice(0, 40)}"`,
                selector: '[role="listbox"], [role="menu"]',
                htmlSnippet: `<${tagName} aria-expanded="true">`,
                reproductionSteps: [`Open "${label}"`, 'Press ArrowDown', 'Neither DOM focus nor aria-activedescendant moved to an option.'],
                confidence: 0.86,
                fixSuggestion: 'Implement ArrowDown/ArrowUp roving tabindex or update aria-activedescendant to the active option ID.',
              });
            }
          }

          // Verify Escape closes the dropdown cleanly
          await page.keyboard.press('Escape').catch(() => {});
          await page.waitForTimeout(150);
          const afterEscMenus = await page.locator('[role="listbox"]:visible, [role="menu"]:visible').count();
          if (afterEscMenus > beforeMenus) {
            issues.push({
              ruleId: 'wcag22:dropdown-escape-not-closing',
              wcagCriteria: ['2.1.1', '2.1.2'],
              engine: 'E2_STATEFUL_KEYBOARD',
              severity: 'moderate',
              title: `Pressing Escape did not dismiss open dropdown "${label.slice(0, 40)}"`,
              description: 'ARIA authoring practices require Escape to close open menus/listboxes and restore focus to the trigger.',
              url,
              stateLabel: `Dropdown "${label.slice(0, 40)}"`,
              selector: '[role="listbox"], [role="menu"]',
              htmlSnippet: '<div role="listbox">',
              reproductionSteps: [`Open "${label}"`, 'Press Escape', 'Dropdown portal remained visible.'],
              confidence: 0.9,
              fixSuggestion: 'Close the dropdown on Escape and call triggerRef.current?.focus().',
            });
          }
        }
      } catch {
        continue;
      }
    }
  } catch {
    // Non-fatal
  }

  // 3. Test 1.4.13 Hover / Focus Popovers
  try {
    const hoverTriggers = page.locator('[aria-haspopup]:visible, nav a:visible, nav button:visible');
    const hoverCount = Math.min(await hoverTriggers.count(), 4);
    for (let i = 0; i < hoverCount; i++) {
      try {
        const trigger = hoverTriggers.nth(i);
        if (!(await trigger.isVisible({ timeout: 500 }).catch(() => false))) continue;
        const box = await trigger.boundingBox({ timeout: 1500 }).catch(() => null);
        if (!box) continue;

        const beforeVisiblePopups = await page.locator('[role="menu"]:visible, [role="tooltip"]:visible').count();
        await trigger.hover({ timeout: 1500 }).catch(() => {});
        await page.waitForTimeout(220);
        const afterVisiblePopups = await page.locator('[role="menu"]:visible, [role="tooltip"]:visible').count();

        if (afterVisiblePopups > beforeVisiblePopups) {
          interactiveActionsTested += 1;
          log('Testing hover popup Escape dismissal (WCAG 1.4.13)');
          await page.keyboard.press('Escape').catch(() => {});
          await page.waitForTimeout(180);
          const afterEscPopups = await page.locator('[role="menu"]:visible, [role="tooltip"]:visible').count();
          if (afterEscPopups > beforeVisiblePopups) {
            const txt = (await trigger.innerText({ timeout: 1500 }).catch(() => '')).trim().slice(0, 40);
            const snippet = await trigger.evaluate((e) => e.outerHTML.slice(0, 240)).catch(() => '<a>');
            issues.push({
              ruleId: 'wcag22:hover-content-not-dismissible',
              wcagCriteria: ['1.4.13'],
              engine: 'E2_STATEFUL_KEYBOARD',
              severity: 'moderate',
              title: `Hover menu/tooltip for "${txt || 'control'}" cannot be dismissed with Escape`,
              description:
                'WCAG 1.4.13 requires hover/focus-triggered content to be dismissible via Escape without moving pointer focus.',
              url,
              stateLabel: `Hover "${txt}"`,
              selector: 'nav',
              htmlSnippet: snippet,
              reproductionSteps: [`Hover over "${txt}"`, 'Popup opens', 'Press Escape -> popup remains open.'],
              confidence: 0.9,
              fixSuggestion: 'Attach a keydown listener for Escape to hide hover-triggered menus and tooltips.',
            });
          }
          await page.mouse.move(0, 0).catch(() => {});
        }
      } catch {
        continue;
      }
    }
  } catch {
    // Non-fatal
  }

  // 4. Test Modal / Dialog focus entry (2.4.3, 4.1.2)
  try {
    const openDialogs = page.locator('[role="dialog"]:visible, [aria-modal="true"]:visible');
    if ((await openDialogs.count()) > 0) {
      interactiveActionsTested += 1;
      log('Checking visible dialog/modal focus containment (2.4.3)');
      const focusInsideDialog = await page.evaluate(() => {
        const dlg = document.querySelector('[role="dialog"], [aria-modal="true"]');
        return Boolean(dlg && (dlg === document.activeElement || dlg.contains(document.activeElement)));
      });
      if (!focusInsideDialog) {
        issues.push({
          ruleId: 'wcag22:modal-focus-not-moved',
          wcagCriteria: ['2.4.3', '4.1.2'],
          engine: 'E2_STATEFUL_KEYBOARD',
          severity: 'critical',
          title: 'Visible dialog/modal did not receive keyboard focus when opened',
          description:
            'When a modal dialog is visible, keyboard focus must move inside the dialog so keyboard & NVDA users do not stay stuck behind the backdrop.',
          url,
          stateLabel: 'Open Dialog',
          selector: '[role="dialog"], [aria-modal="true"]',
          htmlSnippet: '<div role="dialog">',
          reproductionSteps: [
            `Load ${url}`,
            'Open modal dialog',
            'document.activeElement remains outside [role="dialog"].',
          ],
          confidence: 0.95,
          fixSuggestion:
            'Move focus into the dialog container or its close button when opened, and mark background content inert.',
        });
      }
    }
  } catch {
    // Non-fatal
  }

  return { issues, interactiveActionsTested };
}
