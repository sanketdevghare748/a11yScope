import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type { AuthConfig } from '@a11yscope/shared';

const ALGO = 'aes-256-gcm';

function getVaultKey(hexKey?: string): Buffer {
  const keyStr = hexKey || process.env.VAULT_ENCRYPTION_KEY || '';
  if (keyStr.length !== 64) {
    throw new Error('VAULT_ENCRYPTION_KEY must be a 64-character hex string (32 bytes).');
  }
  return Buffer.from(keyStr, 'hex');
}

export function encryptStorageState(plainJson: string, hexKey?: string): string {
  const key = getVaultKey(hexKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plainJson, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    data: encrypted.toString('hex'),
  });
}

export function decryptStorageState(payload: string, hexKey?: string): string {
  const parsed = JSON.parse(payload) as { iv: string; tag: string; data: string };
  const key = getVaultKey(hexKey);
  const decipher = crypto.createDecipheriv(ALGO, key, Buffer.from(parsed.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(parsed.tag, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(parsed.data, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

/**
 * Interactive headed capture for SSO / Okta / AzureAD / MFA apps.
 * User logs in manually once; Playwright saves storageState for headless reuse.
 */
export async function captureInteractiveStorageState(options: {
  loginUrl: string;
  postLoginUrlPattern: string;
  outputPath: string;
  timeoutMs?: number;
}): Promise<string> {
  const browser = await chromium.launch({ headless: false });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(options.loginUrl, { waitUntil: 'domcontentloaded' });

    await page.waitForURL(new RegExp(options.postLoginUrlPattern), {
      timeout: options.timeoutMs ?? 180_000,
    });

    await fs.mkdir(path.dirname(options.outputPath), { recursive: true });
    const state = await context.storageState();
    const json = JSON.stringify(state, null, 2);
    await fs.writeFile(options.outputPath, json, 'utf8');
    return json;
  } finally {
    await browser.close();
  }
}

/**
 * Creates a Playwright BrowserContext authenticated via storageState or scripted login.
 */
export async function createAuthenticatedContext(
  browser: Browser,
  auth: AuthConfig,
  viewport: { width: number; height: number },
): Promise<BrowserContext> {
  if (auth.mode === 'storage_state' && auth.encryptedStorageState) {
    let rawJson = auth.encryptedStorageState;
    if (!rawJson.trim().startsWith('{') || rawJson.includes('"tag":')) {
      try {
        const parsed = JSON.parse(rawJson);
        if (parsed.iv && parsed.tag && parsed.data) {
          rawJson = decryptStorageState(rawJson);
        }
      } catch {
        // Treat as file path if not JSON
        rawJson = await fs.readFile(auth.encryptedStorageState, 'utf8');
      }
    }
    const storageState = JSON.parse(rawJson);
    return browser.newContext({ viewport, storageState });
  }

  const context = await browser.newContext({ viewport });

  if (auth.mode === 'login_script' && auth.loginUrl) {
    const page = await context.newPage();
    await page.goto(auth.loginUrl, { waitUntil: 'networkidle', timeout: 30_000 }).catch(async () => {
      await page.goto(auth.loginUrl!, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    });

    let decryptedUser = '';
    let decryptedPass = '';
    if (auth.encryptedStorageState) {
      try {
        const creds = JSON.parse(decryptStorageState(auth.encryptedStorageState)) as {
          username?: string;
          password?: string;
        };
        decryptedUser = creds.username || '';
        decryptedPass = creds.password || '';
      } catch {
        // Ignore if not encrypted credential payload
      }
    }

    const userVal =
      decryptedUser ||
      (auth.usernameEnvOrValue && process.env[auth.usernameEnvOrValue]) ||
      auth.usernameEnvOrValue ||
      '';
    const passVal =
      decryptedPass ||
      (auth.passwordEnvOrValue && process.env[auth.passwordEnvOrValue]) ||
      auth.passwordEnvOrValue ||
      '';

    const userLoc = auth.usernameSelector
      ? page.locator(auth.usernameSelector).first()
      : page
          .locator(
            'input[type="email"]:visible, input[name*="email" i]:visible, input[name*="user" i]:visible, input[autocomplete="username"]:visible, input[type="text"]:visible',
          )
          .first();
    const passLoc = auth.passwordSelector
      ? page.locator(auth.passwordSelector).first()
      : page.locator('input[type="password"]:visible').first();
    const submitLoc = auth.submitSelector
      ? page.locator(auth.submitSelector).first()
      : page
          .locator(
            'button[type="submit"]:visible, input[type="submit"]:visible, button:has-text("Sign in"):visible, button:has-text("Log in"):visible, button:has-text("Login"):visible',
          )
          .first();

    if (userVal && (await userLoc.count()) > 0) {
      await userLoc.fill(userVal);
    }
    if (passVal && (await passLoc.count()) > 0) {
      await passLoc.fill(passVal);
    }
    if ((await submitLoc.count()) > 0) {
      await submitLoc.click();
    }
    if (auth.postLoginUrlPattern) {
      await page.waitForURL(new RegExp(auth.postLoginUrlPattern), { timeout: 30_000 });
    } else {
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    }
    await page.close();
  }

  return context;
}

/**
 * Detects whether an authenticated session silently expired and redirected to a login screen.
 */
export async function detectSessionExpired(page: Page, originalUrl: string): Promise<boolean> {
  const currentUrl = page.url().toLowerCase();
  const targetLower = originalUrl.toLowerCase();
  if (!targetLower.includes('login') && !targetLower.includes('signin')) {
    if (currentUrl.includes('/login') || currentUrl.includes('/signin') || currentUrl.includes('/sso')) {
      return true;
    }
  }
  const hasPasswordPrompt = await page.locator('input[type="password"]').count();
  return hasPasswordPrompt > 0 && !targetLower.includes('login');
}
