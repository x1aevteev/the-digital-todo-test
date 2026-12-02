import { DatabaseSync } from 'node:sqlite';

const examples = [
  ['Согласовать план на неделю', 'todo', 'high'],
  ['Обновить список контактов', 'todo', 'low'],
  ['Подготовить черновик презентации', 'todo', 'high'],
  ['Разобрать входящие заявки', 'todo', 'normal'],
  ['Подобрать примеры для встречи', 'todo', 'low'],
  ['Проверить форму обратной связи', 'doing', 'high'],
  ['Собрать отчёт по релизу', 'doing', 'normal'],
  ['Обновить страницу команды', 'doing', 'low'],
  ['Подготовить чек-лист запуска', 'doing', 'high'],
  ['Разобрать замечания к макету', 'doing', 'normal'],
  ['Отправить клиенту итоги встречи', 'done', 'high'],
  ['Сверить список требований', 'done', 'normal'],
  ['Проверить мобильную вёрстку', 'done', 'high'],
  ['Обновить инструкции для команды', 'done', 'low'],
  ['Собрать обратную связь по демо', 'done', 'normal'],
];

const db = new DatabaseSync(process.env.DB_PATH ?? 'data/tasks.sqlite', { timeout: 5000 });
try {
  db.exec('BEGIN IMMEDIATE');
  db.exec('CREATE TABLE IF NOT EXISTS demo_seed (name TEXT PRIMARY KEY) STRICT');
  if (db.prepare('INSERT OR IGNORE INTO demo_seed VALUES (?)').run('board-demo-v1').changes) {
    const create = db.prepare('INSERT INTO tasks (title) VALUES (?) RETURNING id');
    const setStatus = db.prepare('UPDATE tasks SET status = ?, completed = ? WHERE id = ?');
    const setPriority = db.prepare('UPDATE tasks SET priority = ? WHERE id = ?');
    const history = db.prepare('SELECT id FROM task_history WHERE task_id = ? ORDER BY id');
    const setTime = db.prepare('UPDATE task_history SET at = ? WHERE id = ?');
    for (const [index, [title, status, priority]] of examples.entries()) {
      const { id } = create.get(title);
      if (priority !== 'normal') setPriority.run(priority, id);
      if (status !== 'todo') setStatus.run('doing', 0, id);
      if (status === 'done') setStatus.run('done', 1, id);
      for (const [step, event] of history.all(id).entries()) {
        const time = new Date(Date.now() - ((15 - index) * 6 - step) * 3_600_000).toISOString();
        setTime.run(time, event.id);
      }
    }
    console.log(`Добавлено демозадач: ${examples.length}`);
  } else console.log('Демозадачи уже добавлены.');
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
} finally {
  db.close();
}
