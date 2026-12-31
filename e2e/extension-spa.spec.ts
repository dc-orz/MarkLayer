import { expect, test } from '@playwright/test';
import { launchExtension } from './extension';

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
  const { context, page, activate } = await launchExtension();
  try {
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
    const marker = page.locator('mark-layer [data-marker]');
    const button = (name: string) => page.getByRole('button', { name, exact: true });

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
