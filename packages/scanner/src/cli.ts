#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { captureInteractiveStorageState } from './auth-loader.js';
import { runAccessibilityAudit } from './runner.js';
import { DEFAULT_SAFE_MODE } from './safe-mode.js';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main() {
  const cmd = process.argv[2];

  if (cmd === 'login') {
    const loginUrl = getArg('--url');
    const postPattern = getArg('--wait-url') || 'dashboard|home|app';
    const out = getArg('--out') || '.auth/session.storageState.json';
    if (!loginUrl) {
      console.error('Usage: a11yscope-agent login --url <loginUrl> [--wait-url <regex>] [--out <path>]');
      process.exit(1);
    }
    console.log(`Opening Chromium for interactive SSO/MFA login at ${loginUrl}...`);
    await captureInteractiveStorageState({
      loginUrl,
      postLoginUrlPattern: postPattern,
      outputPath: out,
    });
    console.log(`Saved authenticated storageState to ${out}`);
    return;
  }

  if (cmd === 'scan') {
    const targetUrl = getArg('--url');
    if (!targetUrl) {
      console.error('Usage: a11yscope-agent scan --url <targetUrl> [--auth <storageState.json>] [--max-pages 5] [--out report.json]');
      process.exit(1);
    }

    const authFile = getArg('--auth');
    const maxPages = Number.parseInt(getArg('--max-pages') || '5', 10);
    const outFile = getArg('--out') || './artifacts/latest-report.json';

    const report = await runAccessibilityAudit(`cli_${Date.now()}`, {
      targetUrl,
      maxPages,
      maxInteractiveStatesPerPage: 8,
      includeSubdomains: false,
      auth: authFile
        ? { mode: 'storage_state', encryptedStorageState: authFile }
        : { mode: 'none' },
      safeMode: DEFAULT_SAFE_MODE,
      screenReaderMode: process.platform === 'win32' ? 'both' : 'virtual_sr',
      ai: {
        provider: (process.env.AI_PROVIDER as 'none' | 'gemini' | 'openai' | 'anthropic') || 'none',
        redactPii: true,
      },
      viewports: [{ name: 'desktop', width: 1440, height: 900 }],
    });

    await fs.mkdir(path.dirname(outFile), { recursive: true });
    await fs.writeFile(outFile, JSON.stringify(report, null, 2), 'utf8');
    console.log(
      `Scan complete: Score=${report.score}/100 | Pages=${report.pagesScanned} | States=${report.statesExplored} | Clustered Issues=${report.clusteredIssues.length} | Report=${outFile}`,
    );
    return;
  }

  console.log('a11yscope-agent commands:\n  login --url <loginUrl> [--wait-url <regex>] [--out <path>]\n  scan --url <targetUrl> [--auth <storageState.json>] [--max-pages 5] [--out report.json]');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
