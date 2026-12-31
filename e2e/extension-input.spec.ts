import { expect, test } from '@playwright/test';
import { launchExtension } from './extension';

// Model a drawer that restores focus to its button unless an outside region
// explicitly opts in to free focus, like react-focus-lock's FreeFocusInside.
const drawer = `<!doctype html>
  <style>body { padding: 80px; font: 22px sans-serif; }</style>
  <aside>
    <button autofocus>Drawer action</button>
    <input placeholder="Search" />
    <p>Selected sentence</p>
  </aside>
  <script>
    document.addEventListener('focusin', (event) => {
      if (!event.target.closest('aside, [data-no-focus-lock]')) document.querySelector('button').focus();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'r' && event.target.tagName !== 'INPUT') event.preventDefault();
    });
  </script>`;

for (const mode of ['click', 'type', 'selection tool']) {
  test(`typing in a selection comment inside a focus-locked drawer (${mode})`, async () => {
    const { context, page, activate } = await launchExtension();
    try {
      const url = 'https://example.test/drawer';
      await context.route(url, (route) => route.fulfill({ contentType: 'text/html', body: drawer }));
      await page.goto(url);
      await activate();
      const tool = page.getByRole('button', { name: mode === 'selection tool' ? 'Selection' : 'Move', exact: true });
      if (mode === 'selection tool') await tool.click();
      await page.locator('aside p').evaluate((el) => {
        window.getSelection()!.selectAllChildren(el);
        el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      const input = page.getByPlaceholder('Add a comment (optional)…');
      await expect(input).toBeVisible();
      if (mode === 'selection tool') {
        await expect(input).toBeFocused();
      } else {
        // A selection is still available for copy until typing starts.
        await page.keyboard.press('ControlOrMeta+c');
        expect(await page.evaluate(() => getSelection()?.toString())).toBe('Selected sentence');
        if (mode === 'click') {
          await input.click();
          await expect(input).toBeFocused();
        }
      }
      // fill() skips the keydown listeners that used to switch tools.
      await page.keyboard.type('crop text');
      await expect(input).toHaveValue('crop text');
      await expect(tool).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Shift+Enter');
      const session = await context.newCDPSession(page);
      await session.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
      // The IME consumes Enter. Send the key event without a separate newline character.
      const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
      await session.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...enter });
      await session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
      await expect(input).toHaveValue('crop text\nzhong');
      await session.send('Input.insertText', { text: '\u4e2d' });
      await expect(input).toHaveValue('crop text\n\u4e2d');
      await page.keyboard.press('Enter');
      await expect(page.locator('mark-layer [data-marker]')).toContainText('crop text');
      const search = page.getByPlaceholder('Search', { exact: true });
      await search.click();
      await page.keyboard.type('rotate');
      await expect(search).toHaveValue('rotate');
      await page.locator('aside button').click();
      await page.keyboard.press('c');
      await expect(page.getByRole('button', { name: 'Comment', exact: true })).toHaveAttribute('aria-pressed', 'true');
    } finally {
      await context.close();
    }
  });
}
