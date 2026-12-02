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
const list = db.prepare('SELECT * FROM tasks ORDER BY id DESC');
const create = db.prepare('INSERT INTO tasks (title) VALUES (?) RETURNING *');
const update = db.prepare('UPDATE tasks SET completed = ? WHERE id = ? RETURNING *');
const remove = db.prepare('DELETE FROM tasks WHERE id = ?');
const task = (row: Record<string, unknown>) => ({
  id: Number(row.id), title: String(row.title), completed: row.completed === 1,
});
const validId = (id: string) => /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));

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
app.post('/api/tasks', (req, res) => {
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  if (!title || title.length > 200) {
    res.status(400).json({ error: 'Введите название задачи длиной от 1 до 200 символов.' });
    return;
  }
  res.status(201).json(task(create.get(title)!));
});
app.patch('/api/tasks/:id', (req, res) => {
  if (!validId(req.params.id)) {
    res.status(404).json({ error: 'Задача не найдена.' });
    return;
  }
  if (typeof req.body?.completed !== 'boolean') {
    res.status(400).json({ error: 'Поле completed должно быть логическим значением.' });
    return;
  }
  const row = update.get(Number(req.body.completed), Number(req.params.id));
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
