import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from 'playwright';
import { WCAG_CRITERION_MAP, type IssueSeverity, type RawIssue } from '@a11yscope/shared';

function mapAxeTagToWcag(tags: string[]): string[] {
  const matched: string[] = [];
  for (const tag of tags) {
    const m = /^wcag(\d)(\d)(\d+)$/.exec(tag);
    if (m) {
      const candidate = `${m[1]}.${m[2]}.${m[3]}`;
      if (WCAG_CRITERION_MAP.has(candidate)) {
        matched.push(candidate);
      }
    }
  }
  return matched;
}

function mapImpact(impact?: string | null): IssueSeverity {
  if (impact === 'critical') return 'critical';
  if (impact === 'serious') return 'serious';
  if (impact === 'moderate') return 'moderate';
  return 'minor';
}

/**
 * Tier 1 Engine: Deterministic WCAG 2.2 A/AA DOM & Computed-Style Rules.
 * - Optional includeBestPractices toggle (OFF by default) controls axe best-practice rules.
 */
export async function runTier1DomChecks(
  page: Page,
  stateLabel: string,
  includeBestPractices = false,
): Promise<RawIssue[]> {
  const issues: RawIssue[] = [];
  const url = page.url();

  const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
  if (includeBestPractices) {
    tags.push('best-practice');
  }

  const axeResults = await new AxeBuilder({ page }).withTags(tags).analyze();

  for (const violation of axeResults.violations) {
    const wcagCriteria = mapAxeTagToWcag(violation.tags);
    const isBestPractice = wcagCriteria.length === 0;

    if (isBestPractice && !includeBestPractices) continue;

    for (const node of violation.nodes) {
      const selector = node.target.join(' ');
      issues.push({
        ruleId: `axe:${violation.id}`,
        wcagCriteria: isBestPractice ? ['Best Practice'] : wcagCriteria,
        engine: 'E1_DOM',
        severity: mapImpact(violation.impact),
        title: violation.help,
        description: violation.description,
        url,
        stateLabel,
        selector,
        htmlSnippet: node.html.slice(0, 400),
        reproductionSteps: [`Load ${url}`, `State: ${stateLabel}`, `Inspect ${selector}`],
        confidence: 0.99,
        isBestPractice,
        fixSuggestion: node.failureSummary || violation.helpUrl,
      });
    }
  }

  return issues;
}
