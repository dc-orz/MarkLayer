import { resolve } from 'node:path';
import { chromium, expect, test } from '@playwright/test';

// Run from the repository root after building apps/extension.
// bunx playwright test e2e/extension-spa.spec.ts --workers=1
const extension = resolve(__dirname, '../apps/extension/.output/chrome-mv3');
const site = 'https://mail.example.test';

// Both routes reuse the same text node, so hiding a missing text anchor cannot mask a leaked draft.
const mailbox = `<!doctype html>
  <style>body { padding: 80px; font: 22px sans-serif; }</style>
  <button onclick="go('/inbox')">Inbox</button>
  <button onclick="go('/archive')">Archive</button>
  <h1></h1>
  <p>Shared subject</p>
  <script>
    function render() { document.querySelector('h1').textContent = location.pathname; }
    function go(path) { history.pushState({}, '', path); render(); }
    addEventListener('popstate', render);
    render();
  </script>`;

test('SPA navigation isolates selection drafts, history and share links', async () => {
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
    await context.route(`${site}/**`, (route) => route.fulfill({ contentType: 'text/html', body: mailbox }));
    // Stand in for the share API. No room is created on a live service.
    const snapshots: { id: string; note: string; page: string }[] = [];
    await context.route('**/api/*', async (route) => {
      const request = route.request();
      if (request.method() === 'POST') {
        const body = request.postDataJSON();
        const id = new URL(request.url()).pathname.split('/').pop()!;
        snapshots.push({ id, note: body.ops[0].comment, page: body.url });
      }
      await route.fulfill({
        json: { ok: true },
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        },
      });
    });
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const id = new URL(worker.url()).hostname;
    await expect.poll(() => worker.evaluate('chrome.action.onClicked.hasListeners()')).toBe(true);
    const cdp = await context.browser()!.newBrowserCDPSession();
    const page = context.pages()[0] ?? (await context.newPage());
    const marker = page.locator('mark-layer [data-marker]');
    const button = (name: string) => page.getByRole('button', { name, exact: true });

    // A toolbar click grants activeTab. Injecting the content script directly would bypass that path.
    async function activate() {
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
      const tab = targetInfos.find((target) => target.url === page.url());
      if (!tab) throw new Error('No tab target for the mailbox');
      await cdp.send('Extensions.triggerAction', { id, targetId: tab.targetId });
      await expect(page.locator('mark-layer')).toBeAttached();
      await expect(button('Selection')).toBeVisible();
    }

    async function annotate(note: string) {
      await button('Selection').click();
      await page.getByText('Shared subject', { exact: true }).evaluate((el) => {
        window.getSelection()!.selectAllChildren(el);
        el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      const input = page.getByPlaceholder('Add a comment (optional)…');
      await input.fill(note);
      await input.press('Enter');
      await expect(marker).toContainText(note);
      await button('Move').click();
    }

    async function share() {
      await button('Share').click();
      const dialog = page.getByRole('dialog');
      const link = await dialog.locator('code').first().textContent();
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      return link;
    }

    await page.goto(`${site}/inbox`);
    await activate();
    await annotate('Inbox note');
    await button('Archive').click();
    await expect(page).toHaveURL(`${site}/archive`);
    await expect(marker).toHaveCount(0);
    await annotate('Archive note');

    await page.goBack();
    await expect(marker).toContainText('Inbox note');
    await page.goForward();
    await expect(marker).toContainText('Archive note');

    // Drop the in-memory route cache and verify each saved draft through the same UI.
    page.once('dialog', (dialog) => dialog.accept());
    await page.reload();
    await activate();
    await expect(marker).toContainText('Archive note');
    await button('Inbox').click();
    await expect(marker).toContainText('Inbox note');

    // A jump inside the document keeps its draft. A hash router gets a separate canvas.
    const replace = (href: string) => page.evaluate((url) => history.replaceState({}, '', url), href);
    await replace('#heading');
    await expect(marker).toContainText('Inbox note');
    await replace('#/settings');
    await expect(marker).toHaveCount(0);
    await replace('/inbox');
    await expect(marker).toContainText('Inbox note');
    await replace('/inbox?folder=other');
    await expect(marker).toHaveCount(0);
    await replace('/archive');
    await expect(marker).toContainText('Archive note');

    const archive = await share();
    await replace('/inbox');
    await expect(marker).toContainText('Inbox note');
    const inbox = await share();
    expect(inbox).not.toBe(archive);
    await replace('/archive');
    expect(await share()).toBe(archive);
    await expect.poll(() => snapshots.length).toBe(2);
    expect(snapshots.map((s) => s.page)).toEqual([`${site}/archive`, `${site}/inbox`]);
    expect(snapshots.map((s) => s.note)).toEqual(['Archive note', 'Inbox note']);
    expect(archive).toContain(snapshots[0].id);
    expect(inbox).toContain(snapshots[1].id);
  } finally {
    await context.close();
  }
});
