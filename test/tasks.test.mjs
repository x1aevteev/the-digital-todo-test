import assert from 'node:assert/strict';
import test from 'node:test';
import { serverFixture } from './server.mjs';

function api(server) {
  return async (method, suffix, status, body) => {
    const response = await fetch(`${server.origin}/api/tasks${suffix}`, {
      method,
      ...(body === undefined ? {} : {
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
      }),
      signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.status, status, `${method} ${suffix || '/api/tasks'}`);
    if (status === 204) return assert.equal(await response.text(), '');
    return response.json();
  };
}

test('task lifecycle and SQLite persistence across server restarts', { timeout: 15000 }, async (t) => {
  const start = await serverFixture(t);
  const first = await start();
  const request = api(first);
  assert.deepEqual(await request('GET', '', 200), []);
  const task = await request('POST', '', 201, { title: 'Проверить задачи' });
  assert.ok(task.id);
  assert.equal(task.title, 'Проверить задачи');
  assert.equal(task.completed, false);
  const path = `/${task.id}`;
  assert.equal((await request('PATCH', path, 200, { completed: true })).completed, true);
  assert.equal((await request('PATCH', path, 200, { completed: false })).completed, false);
  await request('PATCH', path, 200, { completed: true });
  await first.stop();

  const afterRestart = api(await start());
  assert.deepEqual(await afterRestart('GET', '', 200), [{ ...task, completed: true, status: 'done' }]);
  await afterRestart('DELETE', path, 204);
  assert.deepEqual(await afterRestart('GET', '', 200), []);
});

test('board status, priority and history survive restart and deletion', async (t) => {
  const start = await serverFixture(t);
  const first = await start();
  const request = api(first);
  const task = await request('POST', '', 201, { title: 'Важная задача', priority: 'high' });
  const path = `/${task.id}`;
  await request('PATCH', path, 400, { status: 'archived' });
  await request('PATCH', path, 400, { priority: 'urgent' });
  const updated = await request('PATCH', path, 200, { status: 'doing', priority: 'low' });
  assert.equal(updated.completed, false);
  await first.stop();
  const restarted = api(await start());
  assert.deepEqual(await restarted('GET', '', 200), [updated]);
  await restarted('DELETE', path, 204);
  const events = await restarted('GET', '/history', 200);
  assert.equal(events[0].kind, 'deleted');
  assert.equal(events.at(-1).kind, 'created');
  assert.ok(events.every(event => event.title === task.title));
  assert.ok(events.some(event => event.kind === 'status' && event.value === 'doing'));
  assert.ok(events.some(event => event.kind === 'priority' && event.previous === 'high' && event.value === 'low'));
});

test('rejects invalid input and reports missing tasks', { timeout: 15000 }, async (t) => {
  const start = await serverFixture(t);
  const request = api(await start());
  assert.equal(typeof (await request('POST', '', 400, { title: '  ' })).error, 'string');
  assert.equal(typeof (await request('POST', '', 400, { title: 12 })).error, 'string');
  const task = await request('POST', '', 201, { title: 'Проверить валидацию' });
  const path = `/${task.id}`;
  assert.equal(typeof (await request('PATCH', path, 400, { completed: 'true' })).error, 'string');
  assert.equal((await request('GET', '', 200))[0].completed, false);
  await request('DELETE', path, 204);
  assert.equal(typeof (await request('PATCH', path, 404, { completed: true })).error, 'string');
  assert.equal(typeof (await request('DELETE', path, 404)).error, 'string');
});
