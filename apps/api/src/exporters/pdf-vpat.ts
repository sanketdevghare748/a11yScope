import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import type { ScanReport } from '@a11yscope/shared';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function loadImageDataUri(relPath: string | undefined, artifactsDir: string): Promise<string | null> {
  if (!relPath) return null;
  try {
    const buf = await fs.readFile(path.resolve(artifactsDir, relPath));
    return `data:image/png;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

export async function renderExecutiveHtmlReport(report: ScanReport, artifactsDir = './artifacts'): Promise<string> {
  const issueRows = (
    await Promise.all(
      report.clusteredIssues.map(async (c) => {
        const imgUri = await loadImageDataUri(c.screenshotPath, artifactsDir);
        const pct = Math.round(c.confidence * 100);
        return `
      <tr>
        <td>
          <span class="badge sev-${c.severity}">${c.severity.toUpperCase()}</span>
          <div style="margin-top:4px;font-size:10px;color:#475569;">${pct}% conf.</div>
        </td>
        <td><strong>${escapeHtml(c.wcagCriteria.join(', '))}</strong><br/>Level ${c.level}</td>
        <td>
          <strong>${escapeHtml(c.title)}</strong><br/>
          <small>${escapeHtml(c.description)}</small><br/>
          <code>${escapeHtml(c.sampleSelector)}</code>
          ${c.nvdaSpokenActual ? `<div class="nvda">NVDA Actual: "${escapeHtml(c.nvdaSpokenActual)}"</div>` : ''}
          ${imgUri ? `<div style="margin-top:6px;"><img src="${imgUri}" style="max-width:320px;border:1px solid #cbd5e1;border-radius:4px;" /></div>` : ''}
        </td>
        <td>${c.occurrenceCount}x across ${c.affectedUrls.length} page(s)</td>
      </tr>`;
      }),
    )
  ).join('\n');

  const pageRows = report.pageResults
    .map(
      (p) => `
      <tr>
        <td>${escapeHtml(p.url)}</td>
        <td><strong>${p.pageScore ?? '—'}/100</strong></td>
        <td>${p.stateCount}</td>
        <td>${p.reflowPassed ? 'Pass' : 'Fail'} / ${p.textSpacingPassed ? 'Pass' : 'Fail'}</td>
        <td>${p.rawIssues.length}</td>
      </tr>`,
    )
    .join('\n');

  const criteriaRows = report.criterionBreakdown
    .map(
      (sc) => `
      <tr>
        <td><strong>${sc.criterionId}</strong></td>
        <td>${escapeHtml(sc.name)}</td>
        <td>${sc.level}</td>
        <td>${sc.principle}</td>
        <td><span class="badge st-${sc.status}">${sc.status.replace('_', ' ').toUpperCase()}</span></td>
      </tr>`,
    )
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>AxLoom WCAG 2.2 AA Audit Report - ${escapeHtml(report.targetUrl)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1c1917; background: #ffffff; margin: 32px; line-height: 1.45; }
  h1 { font-size: 24px; margin-bottom: 4px; color: #1c1917; }
  .meta { color: #57534e; font-size: 13px; margin-bottom: 24px; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 28px; }
  .kpi { border: 1px solid #e7e5e4; border-radius: 8px; padding: 14px; background: #faf9f7; }
  .kpi .val { font-size: 26px; font-weight: 700; color: #c2410c; }
  .kpi .lbl { font-size: 12px; color: #57534e; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 28px; }
  th, td { border: 1px solid #e7e5e4; padding: 8px 10px; text-align: left; vertical-align: top; }
  th { background: #f5f5f4; font-weight: 600; }
  code { font-size: 11px; background: #f5f5f4; padding: 2px 4px; border-radius: 4px; }
  .nvda { margin-top: 4px; color: #c2410c; font-size: 11px; }
  .badge { display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; }
  .sev-critical { background: #fee2e2; color: #991b1b; }
  .sev-serious { background: #ffedd5; color: #9a3412; }
  .sev-moderate { background: #fef9c3; color: #854d0e; }
  .sev-minor { background: #e0f2fe; color: #075985; }
  .st-passed { background: #dcfce7; color: #166534; }
  .st-failed { background: #fee2e2; color: #991b1b; }
  .st-needs_review { background: #fef3c7; color: #92400e; }
</style>
</head>
<body>
  <h1>WCAG 2.2 AA &amp; Screen Reader Accessibility Report</h1>
  <div class="meta">
    Target: <strong>${escapeHtml(report.targetUrl)}</strong> |
    Role: ${escapeHtml(report.roleLabel || 'Public / Default')} |
    Completed: ${escapeHtml(report.completedAt)}
  </div>
  <div class="kpis">
    <div class="kpi"><div class="val">${report.score}/100</div><div class="lbl">WCAG 2.2 AA Readiness</div></div>
    <div class="kpi"><div class="val">${report.pagesScanned}</div><div class="lbl">Pages Crawled</div></div>
    <div class="kpi"><div class="val">${report.statesExplored}</div><div class="lbl">Interactive States</div></div>
    <div class="kpi"><div class="val">${report.clusteredIssues.length}</div><div class="lbl">Root-Cause Clusters (${report.totalRawIssues} raw)</div></div>
  </div>

  <h2>Multi-Page Coverage Breakdown</h2>
  <table>
    <thead><tr><th>Page URL</th><th>Score</th><th>States</th><th>Reflow / Text Spacing</th><th>Raw Issues</th></tr></thead>
    <tbody>${pageRows}</tbody>
  </table>

  <h2>Root-Cause Clustered Findings &amp; Visual Evidence</h2>
  <table>
    <thead><tr><th>Severity &amp; Confidence</th><th>WCAG</th><th>Issue, Selector &amp; Annotated Screenshot</th><th>Scope</th></tr></thead>
    <tbody>${issueRows || '<tr><td colspan="4">No automated issues found.</td></tr>'}</tbody>
  </table>

  <h2>Complete 55-Rule WCAG 2.2 Level A &amp; AA Matrix</h2>
  <table>
    <thead><tr><th>SC</th><th>Criterion</th><th>Level</th><th>Principle</th><th>Status</th></tr></thead>
    <tbody>${criteriaRows}</tbody>
  </table>
</body>
</html>`;
}

export async function generatePdfBuffer(report: ScanReport, artifactsDir = './artifacts'): Promise<Buffer> {
  const html = await renderExecutiveHtmlReport(report, artifactsDir);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    const pdf = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '16mm', right: '12mm', bottom: '16mm', left: '12mm' },
    });
    return Buffer.from(pdf);
  } finally {
    await browser.close();
  }
}

export function generateVpatMarkdown(report: ScanReport): string {
  const header = `# Voluntary Product Accessibility Template (VPAT 2.5 - WCAG 2.2 AA Draft)

- **Product / Target URL:** ${report.targetUrl}
- **Role Audited:** ${report.roleLabel || 'Default'}
- **Evaluation Date:** ${report.completedAt}
- **Readiness Score:** ${report.score}/100
- **Scope:** ${report.pagesScanned} pages, ${report.statesExplored} interactive states (DOM + Keyboard/Focus + Interactive Dropdowns/Modals + Screen Reader + Multimodal AI)

| Criteria | Level | Conformance Level | Remarks and Explanations |
| :--- | :---: | :--- | :--- |
`;

  const rows = report.criterionBreakdown.map((sc) => {
    const conformance =
      sc.status === 'passed'
        ? 'Supports'
        : sc.status === 'failed'
          ? 'Partially Supports'
          : 'Requires Human Verification';

    const related = report.clusteredIssues.filter((c) => c.wcagCriteria.includes(sc.criterionId));
    const remarks =
      related.length > 0
        ? related.map((r) => `${r.title} (${r.occurrenceCount}x)`).slice(0, 3).join('; ')
        : `Verified via ${sc.enginesUsed.join(', ')}.`;

    return `| ${sc.criterionId} ${sc.name} | ${sc.level} | ${conformance} | ${remarks.replaceAll('|', '/')} |`;
  });

  return header + rows.join('\n');
}
