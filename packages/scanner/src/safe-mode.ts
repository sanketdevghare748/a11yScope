import type { Page, Route } from 'playwright';
import type { SafeModeConfig } from '@a11yscope/shared';

export const DEFAULT_SAFE_MODE: SafeModeConfig = {
  enabled: true,
  blockHttpMethods: ['DELETE', 'PATCH', 'PUT'],
  blockedUrlPatterns: [
    '/logout',
    '/signout',
    '/delete',
    '/remove',
    '/checkout',
    '/billing/charge',
    '/payments/confirm',
    '/account/close',
  ],
  blockedButtonKeywords: [
    'delete',
    'remove',
    'destroy',
    'erase',
    'cancel subscription',
    'close account',
    'deactivate',
    'checkout',
    'place order',
    'pay now',
    'confirm payment',
    'logout',
    'log out',
    'sign out',
    'reset password',
  ],
};

/**
 * Installs network-level Safe-Mode guards on a Playwright page so exploring an
 * authenticated dashboard cannot accidentally trigger destructive mutations.
 */
export async function attachSafeModeGuards(page: Page, config: SafeModeConfig): Promise<void> {
  if (!config.enabled) return;

  await page.route('**/*', async (route: Route) => {
    const req = route.request();
    const method = req.method().toUpperCase();
    const url = req.url().toLowerCase();

    const blockedByMethod = (config.blockHttpMethods as string[]).includes(method);
    const blockedByUrl = config.blockedUrlPatterns.some((pattern) =>
      url.includes(pattern.toLowerCase()),
    );

    if (blockedByMethod || blockedByUrl) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          a11yscopeSafeModeBlocked: true,
          method,
          url: req.url(),
        }),
      });
      return;
    }

    await route.continue();
  });
}

export function isDestructiveLabel(label: string, config: SafeModeConfig): boolean {
  if (!config.enabled) return false;
  const normalized = label.trim().toLowerCase();
  if (!normalized) return false;
  return config.blockedButtonKeywords.some((kw) => normalized.includes(kw.toLowerCase()));
}
