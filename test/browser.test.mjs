import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { serverFixture } from './server.mjs';

test('browser lifecycle and responsive layout', { timeout: 30000 }, async (t) => {
  const start = await serverFixture(t);
  const server = await start();
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(4000);

  const title = 'Проверить сохранение задач';
  const field = page.getByRole('textbox', { name: 'Новая задача' });
  const checkbox = page.getByRole('checkbox', { name: title, exact: true });
  const add = page.getByRole('button', { name: 'Добавить' });
  const remove = page.getByRole('button', { name: `Удалить: ${title}`, exact: true });
  const waitForStatus = (checked) => page.getByRole('checkbox', { name: title, exact: true, checked }).waitFor();

  const assertLayout = async (width, height) => {
    await page.setViewportSize({ width, height });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `Horizontal overflow at ${width}px`);
    for (const control of [field, add, checkbox, remove]) {
      const box = await control.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1,
        `${control} should fit within ${width}px`);
    }
  };

  await page.goto(server.origin);
  await field.fill(title);
  await field.press('Enter');
  await waitForStatus(false);
  await page.getByRole('combobox', { name: `Приоритет: ${title}` }).selectOption('high');
  await page.locator('select.priority-high').waitFor();
  for (const view of ['Список', 'Карточки', 'Канбан']) {
    await page.getByRole('button', { name: view }).click();
    await page.getByRole('link', { name: title, exact: true }).click();
    await page.getByRole('heading', { name: title, exact: true }).waitFor();
    await page.getByRole('heading', { name: 'История задачи' }).waitFor();
    await page.getByRole('link', { name: 'Назад к задачам' }).click();
    assert.equal(await page.getByRole('button', { name: view }).getAttribute('aria-pressed'), 'true');
  }
  await page.getByRole('button', { name: `Переместить: ${title}` }).dragTo(page.getByRole('region', { name: 'В работе' }));
  await page.getByRole('region', { name: 'В работе' }).getByRole('checkbox', { name: title }).waitFor();
  await page.getByText('История задач', { exact: true }).click();
  await page.getByText('К выполнению → В работе', { exact: true }).waitFor();
  await checkbox.click();
  await waitForStatus(true);
  await checkbox.click();
  await waitForStatus(false);
  await checkbox.click();
  await waitForStatus(true);

  await page.reload();
  await waitForStatus(true);
  await assertLayout(1440, 900);

  const port = new URL(server.origin).port;
  await server.stop();
  assert.equal((await start(port)).origin, server.origin);
  await page.reload();
  await waitForStatus(true);
  await assertLayout(390, 844);
  await assertLayout(320, 680);
  await remove.click();
  await checkbox.waitFor({ state: 'detached' });
  const [list] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/tasks')),
    page.reload(),
  ]);
  assert.deepEqual(await list.json(), []);
  await page.getByText('Пока нет задач').waitFor();
  assert.equal(await page.getByRole('checkbox').count(), 0);
});

test('browser shows loading and recovers after an API error', { timeout: 15000 }, async (t) => {
  const start = await serverFixture(t);
  const { origin } = await start();
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);

  let release;
  const pendingRequest = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/tasks', async (route) => {
    await pendingRequest;
    await route.fulfill({ status: 503, json: { error: 'Temporary test outage' } });
  }, { times: 1 });

  try {
    await page.goto(origin);
    await page.getByRole('status').filter({ hasText: 'Загружаем задачи' }).waitFor();
  } finally {
    release();
  }
  await page.getByRole('alert').filter({ hasText: 'Не удалось загрузить список задач' }).waitFor();
  await page.getByRole('button', { name: 'Повторить' }).click();
  await page.getByText('Пока нет задач').waitFor();
  assert.equal(await page.getByRole('alert').count(), 0);
});
