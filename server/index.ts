import express, { type ErrorRequestHandler } from 'express';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { configureDemoAuth } from './demo-auth.ts';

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
  db.exec(`CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
  ) STRICT`);
  if (!columns.some(column => column.name === 'project_id')) {
    db.exec('ALTER TABLE tasks ADD COLUMN project_id INTEGER REFERENCES projects(id)');
  }
  if (!columns.some(column => column.name === 'tags')) {
    db.exec("ALTER TABLE tasks ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'");
  }
  if (!columns.some(column => column.name === 'deleted_at')) {
    db.exec('ALTER TABLE tasks ADD COLUMN deleted_at TEXT');
  }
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
    CREATE TRIGGER IF NOT EXISTS task_project_changed AFTER UPDATE ON tasks
      WHEN OLD.project_id IS NOT NEW.project_id BEGIN
      INSERT INTO task_history(task_id, title, kind, previous, value)
      VALUES (NEW.id, NEW.title, 'project',
        (SELECT name FROM projects WHERE id = OLD.project_id),
        (SELECT name FROM projects WHERE id = NEW.project_id));
    END;
    CREATE TRIGGER IF NOT EXISTS task_tags_changed AFTER UPDATE ON tasks
      WHEN OLD.tags <> NEW.tags BEGIN
      INSERT INTO task_history(task_id, title, kind, previous, value)
      VALUES (NEW.id, NEW.title, 'tags', OLD.tags, NEW.tags);
    END;
    CREATE TRIGGER IF NOT EXISTS task_renamed AFTER UPDATE ON tasks
      WHEN OLD.title <> NEW.title BEGIN
      INSERT INTO task_history(task_id, title, kind, previous, value)
      VALUES (NEW.id, NEW.title, 'title', OLD.title, NEW.title);
    END;
    CREATE TRIGGER IF NOT EXISTS task_visibility_changed AFTER UPDATE ON tasks
      WHEN OLD.deleted_at IS NOT NEW.deleted_at BEGIN
      INSERT INTO task_history(task_id, title, kind)
      VALUES (NEW.id, NEW.title, CASE WHEN NEW.deleted_at IS NULL THEN 'restored' ELSE 'deleted' END);
    END;
    COMMIT;
  `);
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}
const list = db.prepare('SELECT * FROM tasks WHERE deleted_at IS NULL ORDER BY id DESC');
const history = db.prepare('SELECT id, title, kind, previous, value, at FROM task_history ORDER BY id DESC LIMIT 100');
const historyForTask = db.prepare('SELECT id, title, kind, previous, value, at FROM task_history WHERE task_id = ? ORDER BY id DESC');
const allProjects = db.prepare('SELECT id, name FROM projects ORDER BY id');
const addProject = db.prepare('INSERT INTO projects (name) VALUES (?) ON CONFLICT(name) DO NOTHING RETURNING *');
const findProject = db.prepare('SELECT id FROM projects WHERE id = ?');
const create = db.prepare('INSERT INTO tasks (title, priority, project_id, tags) VALUES (?, ?, ?, ?) RETURNING *');
const update = db.prepare(`UPDATE tasks SET
  title = COALESCE(?, title),
  status = COALESCE(?, status), priority = COALESCE(?, priority),
  project_id = CASE WHEN ? THEN ? ELSE project_id END, tags = COALESCE(?, tags),
  completed = CASE WHEN ? IS NULL THEN completed WHEN ? = 'done' THEN 1 ELSE 0 END
  WHERE id = ? AND deleted_at IS NULL RETURNING *`);
const remove = db.prepare("UPDATE tasks SET deleted_at = datetime('now') WHERE id = ? AND deleted_at IS NULL");
const restore = db.prepare('UPDATE tasks SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL RETURNING *');
const task = (row: Record<string, unknown>) => ({
  id: Number(row.id), title: String(row.title), completed: row.completed === 1,
  status: row.status, priority: row.priority, projectId: row.project_id,
  tags: JSON.parse(String(row.tags)),
});
const validId = (id: string) => /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
const isPriority = (v: unknown): v is string => v === 'low' || v === 'normal' || v === 'high';
const isStatus = (v: unknown): v is string => v === 'todo' || v === 'doing' || v === 'done';
function normalizeTags(input: unknown): string[] | null {
  if (!Array.isArray(input) || input.length > 10) return null;
  const tags = new Set<string>();
  for (const raw of input) {
    if (typeof raw !== 'string') return null;
    const tag = raw.trim().replace(/^#/, '').normalize('NFC').toLowerCase();
    if (!/^[\p{L}\p{M}\p{N}_-]{1,32}$/u.test(tag)) return null;
    tags.add(tag);
  }
  return [...tags].sort();
}
const isProject = (value: unknown): value is number | null => value === null ||
  (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && Boolean(findProject.get(value)));

const app = express();
app.disable('x-powered-by');
configureDemoAuth(app);
app.use('/api', express.json({ limit: '8kb' }));
app.use('/api', (_req, res, next) => {
  if (!res.hasHeader('Cache-Control')) res.set('Cache-Control', 'no-store');
  next();
});
app.get('/api/projects', (_req, res) => res.json(allProjects.all()));
app.post('/api/projects', (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 60) { res.status(400).json({ error: 'Введите название до 60 символов.' }); return; }
  const project = addProject.get(name);
  if (!project) { res.status(409).json({ error: 'Проект с таким названием уже есть.' }); return; }
  res.status(201).json(project);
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
  const projectId: unknown = req.body.projectId === undefined ? null : req.body.projectId;
  const tags = normalizeTags(req.body.tags === undefined ? [] : req.body.tags);
  if (!isProject(projectId) || !tags) {
    res.status(400).json({ error: 'Некорректный проект или хештеги.' });
    return;
  }
  res.status(201).json(task(create.get(title, priority, projectId, JSON.stringify(tags))!));
});
app.patch('/api/tasks/:id', (req, res) => {
  if (!validId(req.params.id)) {
    res.status(404).json({ error: 'Задача не найдена.' });
    return;
  }
  const { completed, status, priority, projectId, tags: inputTags, title: inputTitle } = req.body ?? {};
  const title = typeof inputTitle === 'string' ? inputTitle.trim() : null;
  const tags = inputTags === undefined ? undefined : normalizeTags(inputTags);
  if ((completed === undefined && status === undefined && priority === undefined && projectId === undefined && tags === undefined && inputTitle === undefined) ||
      (inputTitle !== undefined && (!title || title.length > 200)) ||
      (completed !== undefined && typeof completed !== 'boolean') ||
      (status !== undefined && !isStatus(status)) ||
      (priority !== undefined && !isPriority(priority)) ||
      (projectId !== undefined && !isProject(projectId)) || tags === null ||
      (completed !== undefined && status !== undefined && completed !== (status === 'done'))) {
    res.status(400).json({ error: 'Некорректные данные задачи.' });
    return;
  }
  const nextStatus: string | null = status ?? (completed === undefined ? null : completed ? 'done' : 'todo');
  const row = update.get(title, nextStatus, priority ?? null, Number(projectId !== undefined), projectId ?? null,
    tags === undefined ? null : JSON.stringify(tags), nextStatus, nextStatus, Number(req.params.id));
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
app.post('/api/tasks/:id/restore', (req, res) => {
  const row = validId(req.params.id) ? restore.get(Number(req.params.id)) : undefined;
  if (!row) { res.status(404).json({ error: 'Удалённая задача не найдена.' }); return; }
  res.json(task(row));
});
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Маршрут не найден.' });
});
app.use(express.static(resolve('dist'), { cacheControl: !process.env.TODO_DEMO_AUTH_FILE }));
app.get(/^\/tasks\/[1-9]\d*\/?$/, (_req, res) => res.sendFile(resolve('dist/index.html'), {
  cacheControl: !process.env.TODO_DEMO_AUTH_FILE,
}));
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
