import { useEffect, useState, type FormEvent } from 'react';

const statuses = { todo: 'К выполнению', doing: 'В работе', done: 'Готово' };
const priorities = { low: 'Низкий', normal: 'Обычный', high: 'Высокий' };
type Status = keyof typeof statuses;
type Priority = keyof typeof priorities;
type Task = { id: number; title: string; completed: boolean; status: Status; priority: Priority };
type History = {
  id: number; title: string; at: string;
} & ({ kind: 'created' | 'deleted' } |
  { kind: 'status'; previous: Status; value: Status } |
  { kind: 'priority'; previous: Priority; value: Priority });
type Phase = 'loading' | 'ready' | 'error';
const views = { list: 'Список', cards: 'Карточки', board: 'Канбан' };
type View = keyof typeof views;
const order = Object.keys(statuses) as Status[];
const queryView = new URLSearchParams(location.search).get('view');
const initialView: View = queryView === 'list' || queryView === 'cards' ? queryView : 'board';
const taskId = Number(/^\/tasks\/([1-9]\d*)\/?$/.exec(location.pathname)?.[1]) || null;

function describe(event: History) {
  switch (event.kind) {
    case 'created': return 'Задача создана';
    case 'deleted': return 'Задача удалена';
    case 'status': return `${statuses[event.previous]} → ${statuses[event.value]}`;
    case 'priority': return `Приоритет: ${priorities[event.previous]} → ${priorities[event.value]}`;
  }
}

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
  const [priority, setPriority] = useState<Priority>('normal');
  const [view, setView] = useState<View>(initialView);
  const [dragging, setDragging] = useState<number | null>(null);
  const [destination, setDestination] = useState<Status | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [events, setEvents] = useState<History[] | null>(null);
  const [historyError, setHistoryError] = useState(false);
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
  useEffect(() => {
    if (!historyOpen && !taskId) return;
    let active = true;
    request<History[]>(taskId ? '/' + taskId + '/history' : '/history').then(
      data => { if (active) { setEvents(data); setHistoryError(false); } },
      () => { if (active) setHistoryError(true); },
    );
    return () => { active = false; };
  }, [historyOpen, tasks]);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || adding || phase !== 'ready') return;
    setError('');
    setAdding(true);
    try {
      const task = await request<Task>('', 'POST', { title: trimmed, priority });
      setTasks(current => [task, ...current]);
      setTitle('');
    } catch { setError('Не удалось добавить задачу. Попробуйте ещё раз.'); }
    finally { setAdding(false); }
  }

  async function change(task: Task, patch: { status?: Status; priority?: Priority } | null) {
    if (busy.includes(task.id)) return;
    setError('');
    setBusy(current => [...current, task.id]);
    try {
      if (!patch) {
        await request<void>('/' + task.id, 'DELETE');
        setTasks(current => current.filter(item => item.id !== task.id));
      } else {
        const updated = await request<Task>('/' + task.id, 'PATCH', patch);
        setTasks(current => current.map(item => item.id === task.id ? updated : item));
      }
    } catch {
      setError(patch ? 'Не удалось обновить задачу.' : 'Не удалось удалить задачу.');
    } finally { setBusy(current => current.filter(id => id !== task.id)); }
  }

  function move(id: number, status: Status) {
    const task = tasks.find(item => item.id === id);
    if (task && task.status !== status) void change(task, { status });
    setDragging(null);
    setDestination(null);
  }

  function columnAt(x: number, y: number) {
    return document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-column]')?.dataset.column as Status | undefined;
  }

  const taskLink = (task: Task) => '/tasks/' + task.id + '?view=' + view;
  function renderTask(task: Task, draggable: boolean, detail = false) {
    const pending = busy.includes(task.id);
    return <li className={'task' + (dragging === task.id ? ' dragging' : '')} key={task.id}
      draggable={draggable && !pending}
      onDragStart={event => {
        event.dataTransfer.setData('text/plain', String(task.id));
        event.dataTransfer.effectAllowed = 'move';
        setDragging(task.id);
      }}
      onDragEnd={() => { setDragging(null); setDestination(null); }}>
      <div className="task-header">
        {draggable && <button className="grip" type="button" disabled={pending}
          aria-label={'Переместить: ' + task.title} title="Перетащите или используйте стрелки ← →"
          onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const target = order[order.indexOf(task.status) + (event.key === 'ArrowLeft' ? -1 : 1)];
            if (target) move(task.id, target);
          }}
          onPointerDown={event => {
            if (event.pointerType === 'mouse') return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setDragging(task.id);
          }}
          onPointerMove={event => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              const target = columnAt(event.clientX, event.clientY);
              setDestination(target ?? null);
              if (!target && event.clientY > window.innerHeight - 55) window.scrollBy(0, 25);
              if (!target && event.clientY < 55) window.scrollBy(0, -25);
            }
          }}
          onPointerUp={event => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const target = columnAt(event.clientX, event.clientY);
            if (target) move(task.id, target);
            else { setDragging(null); setDestination(null); }
          }}
          onPointerCancel={() => { setDragging(null); setDestination(null); }}>⠿</button>}
        <input type="checkbox" aria-label={task.title} checked={task.completed} disabled={pending}
          onChange={() => void change(task, { status: task.completed ? 'todo' : 'done' })} />
        {detail ? <span className="detail-state">{task.completed ? 'Выполнена' : 'Не выполнена'}</span>
          : <a className={task.completed ? 'task-title done' : 'task-title'} draggable={false} href={taskLink(task)}>{task.title}</a>}
        <button type="button" className="delete" aria-label={'Удалить: ' + task.title}
          disabled={pending} onClick={() => void change(task, null)}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4-4v5m4-5v5" />
          </svg>
        </button>
      </div>
      <div className="task-controls">
        <select aria-label={'Приоритет: ' + task.title} value={task.priority} disabled={pending}
          className={'priority-' + task.priority}
          onChange={event => void change(task, { priority: event.target.value as Priority })}>
          {Object.entries(priorities).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
    </li>;
  }

  function renderHistory() {
    return historyError ? <p role="alert">Не удалось загрузить историю.</p>
      : events === null ? <p role="status">Загружаем историю…</p>
      : events.length === 0 ? <p>Пока нет событий.</p>
      : <ul>{events.map(event => <li key={event.id}>
        <div>{!taskId && <strong>{event.title}</strong>}<p>{describe(event)}</p></div>
        <time dateTime={event.at}>{new Date(event.at).toLocaleString('ru-RU', {
          day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
        })}</time>
      </li>)}</ul>;
  }

  if (taskId) {
    const task = tasks.find(item => item.id === taskId);
    return <main className="task-page">
      <a className="back" href={'/?view=' + view}>← Назад к задачам</a>
      {phase === 'loading' ? <p role="status">Загружаем задачу…</p>
        : phase === 'error' ? <button className="retry" onClick={load}>Повторить загрузку</button>
        : !task ? <h1>Задача не найдена</h1>
        : <><h1>{task.title}</h1>
          <section className="card">
            {error && <p className="error" role="alert">{error}</p>}
            <ul>{renderTask(task, false, true)}</ul>
          </section></>}
      <section className="card history"><h2>История задачи</h2>{renderHistory()}</section>
    </main>;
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
            <input id="title" type="text" value={title} onChange={event => setTitle(event.target.value)}
              placeholder="Например, отправить отчёт" maxLength={200} readOnly={adding} />
            <select aria-label="Приоритет новой задачи" value={priority} disabled={adding}
              onChange={event => setPriority(event.target.value as Priority)}>
              {Object.entries(priorities).map(([key, label]) => <option key={key} value={key}>{label} приоритет</option>)}
            </select>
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
        <div className="view-switch" role="group" aria-label="Вид задач">
          {(Object.keys(views) as View[]).map(option => <button key={option} type="button"
            aria-pressed={option === view} onClick={() => {
              setView(option);
              window.history.replaceState(null, '', '/?view=' + option);
            }}>{views[option]}</button>)}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {phase === 'loading' && <p className="panel" role="status">Загружаем задачи…</p>}
        {phase === 'error' && <div className="panel">
          <p role="alert">Не удалось загрузить список задач.</p>
          <button type="button" className="retry" onClick={load}>Повторить</button>
        </div>}
        {phase === 'ready' && <>
          {tasks.length === 0 && <p className="empty-note">Пока нет задач</p>}
          {view !== 'board' ? <ul className={'task-view ' + view}>
            {tasks.map(task => renderTask(task, false))}
          </ul> : <>
          <p className="board-hint">Перетащите карточку за ⠿. С клавиатуры — стрелками на ручке.</p>
          <div className="board">{order.map(status => {
            const column = tasks.filter(task => task.status === status);
            return <section className={'column' + (destination === status ? ' drop-target' : '')}
              key={status} aria-label={statuses[status]} data-column={status}
              onDragOver={event => {
                if (dragging === null) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setDestination(status);
              }}
              onDragLeave={event => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setDestination(current => current === status ? null : current);
                }
              }}
              onDrop={event => {
                if (dragging === null) return;
                event.preventDefault();
                move(dragging, status);
              }}>
              <h3>{statuses[status]} <span>{column.length}</span></h3>
              {column.length === 0 && <p className="column-empty">Нет задач</p>}
              <ul>{column.map(task => renderTask(task, true))}</ul>
            </section>;
          })}</div></>}
        </>}
      </section>
      <details className="card history" onToggle={event => setHistoryOpen(event.currentTarget.open)}>
        <summary>История задач</summary>
        {historyOpen && renderHistory()}
      </details>
    </main>
  );
}
