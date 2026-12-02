import { useEffect, useState, type FormEvent } from 'react';

type Task = { id: number; title: string; completed: boolean };
type Phase = 'loading' | 'ready' | 'error';

async function request<T>(path = '', method = 'GET', body?: object): Promise<T> {
  const response = await fetch('/api/tasks' + path, {
    method,
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error('Task request failed');
  return response.status === 204 ? undefined as T : response.json();
}

export function App() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [title, setTitle] = useState('');
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<number[]>([]);

  async function load() {
    setPhase('loading');
    try {
      setTasks(await request<Task[]>());
      setPhase('ready');
    } catch { setPhase('error'); }
  }
  useEffect(() => { void load(); }, []);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || adding || phase !== 'ready') return;
    setError('');
    setAdding(true);
    try {
      const task = await request<Task>('', 'POST', { title: trimmed });
      setTasks(current => [task, ...current]);
      setTitle('');
    } catch { setError('Не удалось добавить задачу. Попробуйте ещё раз.'); }
    finally { setAdding(false); }
  }

  async function change(task: Task, deleting = false) {
    if (busy.includes(task.id)) return;
    setError('');
    setBusy(current => [...current, task.id]);
    try {
      if (deleting) {
        await request<void>('/' + task.id, 'DELETE');
        setTasks(current => current.filter(item => item.id !== task.id));
      } else {
        const updated = await request<Task>('/' + task.id, 'PATCH', { completed: !task.completed });
        setTasks(current => current.map(item => item.id === task.id ? updated : item));
      }
    } catch {
      setError(deleting ? 'Не удалось удалить задачу.' : 'Не удалось изменить статус задачи.');
    } finally { setBusy(current => current.filter(id => id !== task.id)); }
  }

  return (
    <main>
      <header className="hero">
        <div className="eyebrow"><span aria-hidden="true">✓</span> Личный планер</div>
        <h1>План на день</h1>
        <p>Запишите дела и отмечайте выполненное.</p>
      </header>
      <section className="card" aria-labelledby="tasks-heading">
        <form onSubmit={add}>
          <label htmlFor="title">Новая задача</label>
          <div className="entry">
            <input id="title" value={title} onChange={event => setTitle(event.target.value)}
              placeholder="Например, отправить отчёт" maxLength={200} readOnly={adding} />
            <button type="submit" className="primary" disabled={!title.trim() || adding || phase !== 'ready'}>
              {adding ? 'Добавляем…' : 'Добавить'}
            </button>
          </div>
        </form>
        <div className="section-title">
          <h2 id="tasks-heading">Мои задачи</h2>
          {phase === 'ready' && tasks.length > 0 &&
            <span className="count">{tasks.filter(task => task.completed).length} из {tasks.length} выполнено</span>}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {phase === 'loading' && <p className="panel" role="status">Загружаем задачи…</p>}
        {phase === 'error' && <div className="panel">
          <p role="alert">Не удалось загрузить список задач.</p>
          <button type="button" className="retry" onClick={load}>Повторить</button>
        </div>}
        {phase === 'ready' && (tasks.length === 0
          ? <div className="panel"><strong>Пока нет задач</strong><p>Добавьте первую задачу выше.</p></div>
          : <ul>{tasks.map(task => (
            <li key={task.id}>
              <label className={task.completed ? 'done' : undefined}>
                <input type="checkbox" checked={task.completed} disabled={busy.includes(task.id)}
                  onChange={() => void change(task)} />
                <span>{task.title}</span>
              </label>
              <button type="button" className="delete" aria-label={'Удалить: ' + task.title}
                disabled={busy.includes(task.id)} onClick={() => void change(task, true)}>
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
                  stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" />
                </svg>
              </button>
            </li>
          ))}</ul>)}
      </section>
    </main>
  );
}
