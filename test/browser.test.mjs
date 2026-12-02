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
  await page.getByRole('button', { name: 'Отменить' }).click();
  await waitForStatus(true);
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

test('projects, search and hashtag filters work together', { timeout: 20000 }, async (t) => {
  const start = await serverFixture(t);
  const { origin } = await start();
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.goto(origin);
  await page.getByLabel('Новый проект').fill('Редизайн сайта');
  await page.getByRole('button', { name: 'Создать проект' }).click();
  await page.getByRole('button', { name: 'Редизайн сайта', pressed: true }).waitFor();
  const add = async (title, tags) => {
    await page.getByLabel('Новая задача').fill(title);
    await page.getByLabel('Хештеги', { exact: true }).fill(tags);
    await page.getByRole('button', { name: 'Добавить' }).click();
    await page.getByRole('link', { name: title, exact: true }).waitFor();
  };
  await add('Подготовить макет', '#Дизайн #релиз');
  await add('Написать тесты', '#qa');
  const filter = page.getByRole('group', { name: 'Фильтр по хештегам' });
  await filter.getByRole('button', { name: '#дизайн' }).click();
  await page.getByRole('link', { name: 'Написать тесты' }).waitFor({ state: 'detached' });
  await filter.getByRole('button', { name: 'Все хештеги' }).click();
  await page.getByRole('searchbox').fill('#qa');
  await page.getByRole('link', { name: 'Подготовить макет' }).waitFor({ state: 'detached' });
  await page.getByRole('link', { name: 'Написать тесты' }).click();
  await page.getByRole('searchbox', { name: 'Поиск по задачам' }).waitFor();
  await page.getByRole('complementary', { name: 'Проекты' }).waitFor();
  await page.getByLabel('Название задачи', { exact: true }).fill('Добавить тесты');
  await page.getByLabel('Проект', { exact: true }).selectOption('');
  await page.getByLabel('Хештеги', { exact: true }).fill('#проверка');
  await page.getByRole('button', { name: 'Сохранить' }).click();
  await page.getByText('Хештеги: #проверка', { exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Добавить тесты', exact: true }).waitFor();
  await page.getByText('Название: «Написать тесты» → «Добавить тесты»', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Назад к задачам' }).click();
  assert.equal(await page.getByRole('searchbox').inputValue(), '#qa');
  await page.getByRole('button', { name: 'Редизайн сайта', pressed: true }).waitFor();
  await page.getByRole('button', { name: 'Без проекта' }).click();
  await page.getByRole('searchbox').fill('');
  await page.getByRole('link', { name: 'Добавить тесты' }).waitFor();
  await page.getByRole('link', { name: 'Подготовить макет' }).waitFor({ state: 'detached' });
});

test('workspace keeps search pinned while content scrolls', { timeout: 20000 }, async (t) => {
  const start = await serverFixture(t);
  const { origin } = await start();
  for (let index = 1; index <= 16; index++) {
    const response = await fetch(origin + '/api/tasks', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Задача ' + index }) });
    assert.equal(response.status, 201);
  }
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(origin);
  await page.getByRole('link', { name: 'Задача 16', exact: true }).waitFor();
  const search = page.getByRole('searchbox');
  const sidebar = page.locator('#project-sidebar');
  const main = page.getByRole('main');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 720 });
    const searchBefore = await search.boundingBox();
    const sidebarBefore = await sidebar.boundingBox();
    const scrolled = await main.evaluate(pane => { pane.scrollTop = 500; return pane.scrollTop; });
    assert.ok(scrolled > 0);
    assert.deepEqual(await search.boundingBox(), searchBefore);
    assert.deepEqual(await sidebar.boundingBox(), sidebarBefore);
    assert.equal(await page.evaluate(() => window.scrollY), 0);
  }
  assert.equal(await sidebar.isVisible(), false);
  await page.getByRole('button', { name: 'Проекты', exact: true }).click();
  await sidebar.waitFor();
  await sidebar.getByRole('button', { name: 'Все задачи', exact: true }).click();
  await sidebar.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 320, height: 720 });
  await page.getByRole('link', { name: 'Задача 16', exact: true }).click();
  await page.getByRole('heading', { name: 'Задача 16', exact: true }).waitFor();
  const [logo, box, toggle] = await Promise.all([
    page.locator('.brand-mark').boundingBox(), search.boundingBox(),
    page.getByRole('button', { name: 'Проекты', exact: true }).boundingBox(),
  ]);
  assert.ok(logo && box && toggle && logo.x >= 0 && logo.x + logo.width < box.x &&
    box.x + box.width < toggle.x && toggle.x + toggle.width <= 320);
  await page.getByRole('button', { name: 'Проекты', exact: true }).click();
  await sidebar.waitFor();
  await sidebar.getByRole('button', { name: 'Без проекта', exact: true }).click();
  await page.waitForURL(/project=none/);
});

test('task navigation preserves the document, header and browser history', { timeout: 20000 }, async (t) => {
  const start = await serverFixture(t);
  const { origin } = await start();
  const response = await fetch(origin + '/api/tasks', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Проверить переход без перезагрузки' }) });
  assert.equal(response.status, 201);
  const task = await response.json();
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.goto(origin + '/?view=list&q=переход');
  const link = page.getByRole('link', { name: task.title, exact: true });
  await link.waitFor();
  const header = await page.locator('.topbar').elementHandle();
  const documentRequests = [];
  const listRequests = [];
  page.on('request', request => {
    if (request.isNavigationRequest()) documentRequests.push(request.url());
    if (new URL(request.url()).pathname === '/api/tasks') listRequests.push(request.url());
  });
  await link.click();
  await page.getByRole('heading', { name: task.title, exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/tasks/' + task.id);
  assert.equal(await page.evaluate(oldHeader => oldHeader === document.querySelector('.topbar'), header), true);
  await page.goBack();
  await link.waitFor();
  assert.equal(await page.getByRole('searchbox').inputValue(), 'переход');
  assert.equal(await page.getByRole('button', { name: 'Список' }).getAttribute('aria-pressed'), 'true');
  await page.goForward();
  await page.getByRole('heading', { name: task.title, exact: true }).waitFor();
  await page.getByRole('link', { name: 'Назад к задачам' }).click();
  await link.waitFor();
  assert.deepEqual(documentRequests, []);
  assert.deepEqual(listRequests, []);
  await page.goto(origin + '/tasks/' + task.id + '?view=list');
  await page.getByRole('heading', { name: task.title, exact: true }).waitFor();
});
