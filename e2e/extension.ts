import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';

// Run from the repository root after building apps/extension.
// bunx playwright test e2e/ --workers=1
const extension = resolve(__dirname, '../apps/extension/.output/chrome-mv3');

export async function launchExtension() {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1350, height: 910 },
    args: [
      '--enable-unsafe-extension-debugging',
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      '--disable-background-networking',
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });
  try {
    await context.route(/^https?:/, (route) => route.abort());
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const id = new URL(worker.url()).hostname;
    await expect.poll(() => worker.evaluate('chrome.action.onClicked.hasListeners()')).toBe(true);
    const cdp = await context.browser()!.newBrowserCDPSession();
    const page = context.pages()[0] ?? (await context.newPage());
    const button = (name: string) => page.getByRole('button', { name, exact: true });

    // A toolbar click grants activeTab. Injecting the content script directly would bypass that path.
    async function activate() {
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
      const tab = targetInfos.find((target) => target.url === page.url());
      if (!tab) throw new Error('No tab target for the test page');
      await cdp.send('Extensions.triggerAction', { id, targetId: tab.targetId });
      await expect(page.locator('mark-layer')).toBeAttached();
      await expect(button('Selection')).toBeVisible();
    }

    return { context, page, activate };
  } catch (error) {
    await context.close();
    throw error;
  }
}
