import express, { type ErrorRequestHandler } from 'express';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dbPath = resolve(process.env.DB_PATH ?? 'data/tasks.sqlite');
mkdirSync(dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec(`
  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1))
  ) STRICT
`);
db.exec('BEGIN IMMEDIATE');
try {
  const columns = db.prepare('PRAGMA table_info(tasks)').all();
  if (!columns.some(column => column.name === 'status')) {
    db.exec(`ALTER TABLE tasks ADD COLUMN status TEXT NOT NULL DEFAULT 'todo'
      CHECK (status IN ('todo', 'doing', 'done'));
      UPDATE tasks SET status = 'done' WHERE completed = 1;`);
  }
  if (!columns.some(column => column.name === 'priority')) {
    db.exec(`ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'
      CHECK (priority IN ('low', 'normal', 'high'));`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_history (
      id INTEGER PRIMARY KEY,
      task_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      previous TEXT,
      value TEXT,
      at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS task_created AFTER INSERT ON tasks BEGIN
      INSERT INTO task_history(task_id, title, kind) VALUES (NEW.id, NEW.title, 'created');
    END;
    CREATE TRIGGER IF NOT EXISTS task_deleted AFTER DELETE ON tasks BEGIN
      INSERT INTO task_history(task_id, title, kind) VALUES (OLD.id, OLD.title, 'deleted');
    END;
    CREATE TRIGGER IF NOT EXISTS task_status_changed AFTER UPDATE ON tasks
      WHEN OLD.status <> NEW.status BEGIN
      INSERT INTO task_history(task_id, title, kind, previous, value)
      VALUES (NEW.id, NEW.title, 'status', OLD.status, NEW.status);
    END;
    CREATE TRIGGER IF NOT EXISTS task_priority_changed AFTER UPDATE ON tasks
      WHEN OLD.priority <> NEW.priority BEGIN
      INSERT INTO task_history(task_id, title, kind, previous, value)
      VALUES (NEW.id, NEW.title, 'priority', OLD.priority, NEW.priority);
    END;
    COMMIT;
  `);
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}
const list = db.prepare('SELECT * FROM tasks ORDER BY id DESC');
const history = db.prepare('SELECT id, title, kind, previous, value, at FROM task_history ORDER BY id DESC LIMIT 100');
const historyForTask = db.prepare('SELECT id, title, kind, previous, value, at FROM task_history WHERE task_id = ? ORDER BY id DESC');
const create = db.prepare('INSERT INTO tasks (title, priority) VALUES (?, ?) RETURNING *');
const update = db.prepare(`UPDATE tasks SET
  status = COALESCE(?, status), priority = COALESCE(?, priority),
  completed = CASE WHEN ? IS NULL THEN completed WHEN ? = 'done' THEN 1 ELSE 0 END
  WHERE id = ? RETURNING *`);
const remove = db.prepare('DELETE FROM tasks WHERE id = ?');
const task = (row: Record<string, unknown>) => ({
  id: Number(row.id), title: String(row.title), completed: row.completed === 1,
  status: row.status, priority: row.priority,
});
const validId = (id: string) => /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
const isPriority = (v: unknown): v is string => v === 'low' || v === 'normal' || v === 'high';
const isStatus = (v: unknown): v is string => v === 'todo' || v === 'doing' || v === 'done';

const app = express();
app.disable('x-powered-by');
app.use('/api', express.json({ limit: '8kb' }));
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.get('/api/tasks', (_req, res) => {
  res.json(list.all().map(task));
});
app.get('/api/tasks/history', (_req, res) => res.json(history.all()));
app.get('/api/tasks/:id/history', (req, res) => {
  if (!validId(req.params.id)) { res.status(404).json({ error: 'Задача не найдена.' }); return; }
  res.json(historyForTask.all(Number(req.params.id)));
});
app.post('/api/tasks', (req, res) => {
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  if (!title || title.length > 200) {
    res.status(400).json({ error: 'Введите название задачи длиной от 1 до 200 символов.' });
    return;
  }
  const priority: unknown = req.body.priority === undefined ? 'normal' : req.body.priority;
  if (!isPriority(priority)) {
    res.status(400).json({ error: 'Некорректный приоритет.' });
    return;
  }
  res.status(201).json(task(create.get(title, priority)!));
});
app.patch('/api/tasks/:id', (req, res) => {
  if (!validId(req.params.id)) {
    res.status(404).json({ error: 'Задача не найдена.' });
    return;
  }
  const { completed, status, priority } = req.body ?? {};
  if ((completed === undefined && status === undefined && priority === undefined) ||
      (completed !== undefined && typeof completed !== 'boolean') ||
      (status !== undefined && !isStatus(status)) ||
      (priority !== undefined && !isPriority(priority)) ||
      (completed !== undefined && status !== undefined && completed !== (status === 'done'))) {
    res.status(400).json({ error: 'Некорректный статус или приоритет.' });
    return;
  }
  const nextStatus: string | null = status ?? (completed === undefined ? null : completed ? 'done' : 'todo');
  const row = update.get(nextStatus, priority ?? null, nextStatus, nextStatus, Number(req.params.id));
  if (!row) {
    res.status(404).json({ error: 'Задача не найдена.' });
    return;
  }
  res.json(task(row));
});
app.delete('/api/tasks/:id', (req, res) => {
  if (!validId(req.params.id) || !remove.run(Number(req.params.id)).changes) {
    res.status(404).json({ error: 'Задача не найдена.' });
    return;
  }
  res.status(204).end();
});
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Маршрут не найден.' });
});
app.use(express.static(resolve('dist')));
app.get(/^\/tasks\/[1-9]\d*\/?$/, (_req, res) => res.sendFile(resolve('dist/index.html')));
const onError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) { next(error); return; }
  if (error.status === 400 || error.status === 413) {
    res.status(error.status).json({ error: 'Некорректное тело запроса.' });
    return;
  }
  console.error(error);
  res.status(500).json({ error: 'Ошибка сервера.' });
};
app.use(onError);

const host = process.env.HOST ?? '127.0.0.1';
const server = app.listen(Number(process.env.PORT ?? 3001), host, (error?: Error) => {
  if (error) {
    console.error(error);
    db.close();
    process.exitCode = 1;
    return;
  }
  const address = server.address();
  if (address && typeof address === 'object') console.log(`Listening on http://${host}:${address.port}`);
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => db.close()));
}
