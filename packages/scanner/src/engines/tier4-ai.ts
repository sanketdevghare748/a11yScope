import type { Page } from 'playwright';
import { redactPii, type AiConfig, type RawIssue } from '@a11yscope/shared';

interface AiEvaluationFinding {
  wcagCriteria: string[];
  severity: 'critical' | 'serious' | 'moderate' | 'minor';
  title: string;
  description: string;
  selector: string;
  confidence: number;
  fixSuggestion: string;
}

export interface Tier4AiResult {
  issues: RawIssue[];
  providerUsed: AiConfig['provider'];
  modelUsed?: string;
}

export function resolveAiModelName(aiConfig: AiConfig): string | undefined {
  if (aiConfig.provider === 'none') return undefined;
  if (aiConfig.model?.trim()) return aiConfig.model.trim();
  if (aiConfig.provider === 'gemini') return 'gemini-2.5-flash';
  if (aiConfig.provider === 'openai') return 'gpt-4o-mini';
  if (aiConfig.provider === 'anthropic') return 'claude-3-5-sonnet-latest';
  return undefined;
}

/**
 * Tier 4 Multimodal AI Auditor:
 * Evaluates subjective/visual WCAG 2.2 criteria missed by axe-core (alt text meaning 1.1.1,
 * sensory cues 1.3.3, images of text 1.4.5, vague error messages 3.3.1/3.3.3, CAPTCHA/auth 3.3.8)
 * with mandatory PII redaction before leaving the server.
 */
export async function runTier4AiAudit(
  page: Page,
  stateLabel: string,
  aiConfig: AiConfig,
): Promise<Tier4AiResult> {
  const modelUsed = resolveAiModelName(aiConfig);
  if (aiConfig.provider === 'none') {
    return { issues: [], providerUsed: 'none' };
  }

  const apiKey =
    aiConfig.apiKey ||
    (aiConfig.provider === 'gemini'
      ? process.env.GEMINI_API_KEY
      : aiConfig.provider === 'openai'
        ? process.env.OPENAI_API_KEY
        : process.env.ANTHROPIC_API_KEY);

  if (!apiKey) {
    return { issues: [], providerUsed: aiConfig.provider, modelUsed };
  }

  const url = page.url();
  const snapshot = await page.evaluate(() => {
    const imgs = Array.from(document.querySelectorAll('img')).slice(0, 15).map((img) => ({
      src: img.getAttribute('src')?.slice(0, 120) || '',
      alt: img.getAttribute('alt'),
      context: (img.parentElement?.textContent || '').trim().slice(0, 100),
    }));
    const instructions = Array.from(document.querySelectorAll('p, label, [role="alert"], .error, .help'))
      .slice(0, 25)
      .map((el) => (el.textContent || '').trim().slice(0, 160))
      .filter(Boolean);
    const hasPassword = document.querySelectorAll('input[type="password"]').length > 0;
    const hasPasteBlock = Array.from(document.querySelectorAll('input[type="password"]')).some(
      (i) => i.hasAttribute('onpaste'),
    );
    return { imgs, instructions, hasPassword, hasPasteBlock, title: document.title };
  });

  const payloadText = aiConfig.redactPii
    ? redactPii(JSON.stringify(snapshot, null, 2))
    : JSON.stringify(snapshot, null, 2);

  const screenshotBase64 = (await page.screenshot({ fullPage: false, type: 'jpeg', quality: 60 })).toString('base64');

  const prompt = `You are a senior WCAG 2.2 AA accessibility auditor. Analyze the screenshot and redacted DOM metadata below ONLY for rules static DOM scanners miss:
- 1.1.1: Unhelpful/filename alt text (e.g. "image1.png", "photo")
- 1.3.3: Sensory-only instructions ("click the green circle on the right")
- 1.4.3 / 1.4.5: Low-contrast text over background photos or large images of text
- 2.4.6 / 3.3.2: Vague headings/labels or missing required-field/format hints
- 3.3.8: Accessible Authentication barriers (CAPTCHA puzzles, blocked password paste)
Return strictly JSON: { "findings": [{ "wcagCriteria": ["1.1.1"], "severity": "moderate", "title": "...", "description": "...", "selector": "...", "confidence": 0.85, "fixSuggestion": "..." }] }.

Page Metadata:
${payloadText}`;

  try {
    let rawJsonText = '';

    if (aiConfig.provider === 'gemini') {
      const model = aiConfig.model || 'gemini-2.5-flash';
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: prompt },
                  { inlineData: { mimeType: 'image/jpeg', data: screenshotBase64 } },
                ],
              },
            ],
            generationConfig: { responseMimeType: 'application/json' },
          }),
        },
      );
      const data = (await resp.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      rawJsonText = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    } else if (aiConfig.provider === 'openai') {
      const model = aiConfig.model || 'gpt-4o-mini';
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${screenshotBase64}` } },
              ],
            },
          ],
        }),
      });
      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      rawJsonText = data.choices?.[0]?.message?.content || '{}';
    } else if (aiConfig.provider === 'anthropic') {
      const model = aiConfig.model || 'claude-3-5-sonnet-latest';
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 1500,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: screenshotBase64 } },
                { type: 'text', text: prompt },
              ],
            },
          ],
        }),
      });
      const data = (await resp.json()) as {
        content?: Array<{ text?: string }>;
      };
      rawJsonText = data.content?.[0]?.text || '{}';
    }

    const parsed = JSON.parse(rawJsonText) as { findings?: AiEvaluationFinding[] };
    const issues: RawIssue[] = (parsed.findings || []).map((f) => ({
      ruleId: `ai:${f.wcagCriteria[0] || 'heuristic'}`,
      wcagCriteria: f.wcagCriteria,
      engine: 'E4_MULTIMODAL_AI',
      severity: f.severity,
      title: f.title,
      description: f.description,
      url,
      stateLabel,
      selector: f.selector || 'body',
      htmlSnippet: '[Redacted AI Visual Audit]',
      reproductionSteps: [`Load ${url}`, `State: ${stateLabel}`, `AI Vision check flagged ${f.selector}`],
      confidence: f.confidence ?? 0.75,
      needsHumanReview: (f.confidence ?? 0.75) < 0.85,
      fixSuggestion: f.fixSuggestion,
    }));
    return { issues, providerUsed: aiConfig.provider, modelUsed };
  } catch {
    return { issues: [], providerUsed: aiConfig.provider, modelUsed };
  }
}
