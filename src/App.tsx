import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';

const statuses = { todo: 'К выполнению', doing: 'В работе', done: 'Готово' };
const priorities = { low: 'Низкий', normal: 'Обычный', high: 'Высокий' };
type Status = keyof typeof statuses;
type Priority = keyof typeof priorities;
type Project = { id: number; name: string };
type ProjectFilter = number | 'all' | 'none';
type Task = { id: number; title: string; completed: boolean; status: Status; priority: Priority;
  projectId: number | null; tags: string[] };
type History = {
  id: number; title: string; at: string;
} & ({ kind: 'created' | 'deleted' | 'restored' } |
  { kind: 'status'; previous: Status; value: Status } |
  { kind: 'priority'; previous: Priority; value: Priority } |
  { kind: 'project'; previous: string | null; value: string | null } |
  { kind: 'tags' | 'title'; previous: string; value: string });
type Phase = 'loading' | 'ready' | 'error';
const views = { list: 'Список', cards: 'Карточки', board: 'Канбан' };
type View = keyof typeof views;
const order = Object.keys(statuses) as Status[];
function readRoute(url: URL) {
  const params = url.searchParams;
  const queryView = params.get('view');
  const view: View = queryView === 'list' || queryView === 'cards' ? queryView : 'board';
  const projectParam = params.get('project');
  const project: ProjectFilter = projectParam === 'none' ? 'none' :
    projectParam && /^[1-9]\d*$/.test(projectParam) && Number.isSafeInteger(Number(projectParam)) ? Number(projectParam) : 'all';
  const id = Number(/^\/tasks\/([1-9]\d*)\/?$/.exec(url.pathname)?.[1]);
  return { view, project, search: params.get('q') ?? '', tag: params.get('tag'),
    taskId: Number.isSafeInteger(id) && id > 0 ? id : null };
}
const initialRoute = readRoute(new URL(window.location.href));

function describe(event: History) {
  switch (event.kind) {
    case 'created': return 'Задача создана';
    case 'deleted': return 'Задача удалена';
    case 'restored': return 'Задача восстановлена';
    case 'title': return `Название: «${event.previous}» → «${event.value}»`;
    case 'status': return `${statuses[event.previous]} → ${statuses[event.value]}`;
    case 'priority': return `Приоритет: ${priorities[event.previous]} → ${priorities[event.value]}`;
    case 'project': return `Проект: ${event.previous ?? 'Без проекта'} → ${event.value ?? 'Без проекта'}`;
    case 'tags': return `Хештеги: ${(JSON.parse(event.value) as string[]).map(tag => '#' + tag).join(' ') || 'без хештегов'}`;
  }
}

async function request<T>(path = '', method = 'GET', body?: object): Promise<T> {
  const response = await fetch(path.startsWith('/api/') ? path : '/api/tasks' + path, {
    method,
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.error === 'string' ? body.error : 'Запрос не выполнен.');
  }
  return response.status === 204 ? undefined as T : response.json();
}

export function App() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState<ProjectFilter>(initialRoute.project);
  const [projectName, setProjectName] = useState('');
  const [projectError, setProjectError] = useState('');
  const [projectPending, setProjectPending] = useState(false);
  const [search, setSearch] = useState(initialRoute.search);
  const [tagFilter, setTagFilter] = useState(initialRoute.tag);
  const [newTags, setNewTags] = useState('');
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<Priority>('normal');
  const [view, setView] = useState<View>(initialRoute.view);
  const [taskId, setTaskId] = useState(initialRoute.taskId);
  const pane = useRef<HTMLElement>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [destination, setDestination] = useState<Status | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyResult, setHistoryResult] = useState<{ route: string; events: History[] | null } | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<number[]>([]);
  const [deleted, setDeleted] = useState<Task | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const filters = new URLSearchParams({ view });
  if (project !== 'all') filters.set('project', String(project));
  if (search) filters.set('q', search);
  if (tagFilter) filters.set('tag', tagFilter);
  const boardUrl = '/?' + filters.toString();
  const historyRoute = taskId ? '/' + taskId + '/history' : '/history';

  function navigate(href: string) {
    window.history.pushState(null, '', href);
    applyRoute(readRoute(new URL(window.location.href)));
  }

  function applyRoute(route: ReturnType<typeof readRoute>) {
    setTaskId(route.taskId);
    setView(route.view);
    setProject(route.project);
    setSearch(route.search);
    setTagFilter(route.tag);
    setSidebarOpen(false);
    setError('');
    if (pane.current) {
      pane.current.scrollTop = 0;
      pane.current.focus({ preventScroll: true });
    }
  }

  function openLink(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
      event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(event.currentTarget.href);
  }
  function projectUrl(id: ProjectFilter) {
    const next = new URLSearchParams(filters);
    if (id === 'all') next.delete('project');
    else next.set('project', String(id));
    next.delete('tag');
    return '/?' + next.toString();
  }

  async function load() {
    setPhase('loading');
    try {
      const [list, projectList] = await Promise.all([request<Task[]>(), request<Project[]>('/api/projects')]);
      setTasks(list);
      setProjects(projectList);
      setPhase('ready');
    } catch { setPhase('error'); }
  }
  useEffect(() => {
    void load();
    function onRouteChange() { applyRoute(readRoute(new URL(window.location.href))); }
    window.addEventListener('popstate', onRouteChange);
    return () => window.removeEventListener('popstate', onRouteChange);
  }, []);
  useEffect(() => {
    if (!taskId) window.history.replaceState(null, '', boardUrl);
  }, [boardUrl, taskId]);
  useEffect(() => {
    if (!historyOpen && !taskId) return;
    let active = true;
    request<History[]>(historyRoute).then(
      data => { if (active) setHistoryResult({ route: historyRoute, events: data }); },
      () => { if (active) setHistoryResult({ route: historyRoute, events: null }); },
    );
    return () => { active = false; };
  }, [historyOpen, historyRoute, taskId, tasks]);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || adding || phase !== 'ready') return;
    setError('');
    setAdding(true);
    try {
      const task = await request<Task>('', 'POST', { title: trimmed, priority,
        projectId: typeof project === 'number' ? project : null, tags: splitTags(newTags) });
      setTasks(current => [task, ...current]);
      setTitle('');
      setNewTags('');
      setTagFilter(null);
      setSearch('');
    } catch (error) { setError(error instanceof Error ? error.message : 'Не удалось добавить задачу.'); }
    finally { setAdding(false); }
  }

  async function change(task: Task, patch: { title?: string; status?: Status; priority?: Priority; projectId?: number | null; tags?: string[] } | null) {
    if (busy.includes(task.id)) return;
    setError('');
    setBusy(current => [...current, task.id]);
    try {
      if (!patch) {
        await request<void>('/' + task.id, 'DELETE');
        setTasks(current => current.filter(item => item.id !== task.id));
        setDeleted(task);
      } else {
        const updated = await request<Task>('/' + task.id, 'PATCH', patch);
        setTasks(current => current.map(item => item.id === task.id ? updated : item));
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Не удалось обновить задачу.');
    } finally { setBusy(current => current.filter(id => id !== task.id)); }
  }

  async function undo() {
    if (!deleted || restoring) return;
    setError('');
    setRestoring(true);
    try {
      const task = await request<Task>('/' + deleted.id + '/restore', 'POST');
      setTasks(current => [...current.filter(item => item.id !== task.id), task].sort((a, b) => b.id - a.id));
      setDeleted(current => current?.id === task.id ? null : current);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Не удалось восстановить задачу.');
    } finally { setRestoring(false); }
  }

  const undoNotice = deleted && <div className="undo-notice">
    <span role="status">Задача «{deleted.title}» удалена</span>
    <button type="button" className="retry" disabled={restoring} onClick={() => void undo()}>Отменить</button>
    <button type="button" className="dismiss" aria-label="Закрыть уведомление" onClick={() => setDeleted(null)}>×</button>
  </div>;

  function splitTags(value: string) { return value.split(/[\s,]+/u).filter(Boolean); }

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!projectName.trim() || projectPending) return;
    setProjectError('');
    setProjectPending(true);
    try {
      const result = await request<Project>('/api/projects', 'POST', { name: projectName });
      setProjects(current => [...current, result]);
      setProject(result.id);
      setProjectName('');
      setTagFilter(null);
      setSearch('');
    } catch (error) {
      setProjectError(error instanceof Error ? error.message : 'Не удалось создать проект.');
    } finally { setProjectPending(false); }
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

  const taskLink = (task: Task) => '/tasks/' + task.id + '?' + filters.toString();
  const projectTasks = tasks.filter(task => project === 'all' ||
    (project === 'none' ? task.projectId === null : task.projectId === project));
  const tags = [...new Set(projectTasks.flatMap(task => task.tags))].sort();
  const query = search.trim().normalize('NFC').toLowerCase();
  const visibleTasks = projectTasks.filter(task => (!tagFilter || task.tags.includes(tagFilter)) &&
    (!query || task.title.normalize('NFC').toLowerCase().includes(query) ||
      task.tags.some(tag => ('#' + tag).includes(query))));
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
              const pane = event.currentTarget.closest('main');
              const bounds = pane?.getBoundingClientRect();
              if (bounds && event.clientY > bounds.bottom - 55) pane?.scrollBy(0, 25);
              if (bounds && event.clientY < bounds.top + 55) pane?.scrollBy(0, -25);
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
          : <a className={task.completed ? 'task-title done' : 'task-title'} draggable={false}
            href={taskLink(task)} onClick={openLink}>{task.title}</a>}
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
      {!detail && (task.tags.length > 0 || (project === 'all' && task.projectId !== null)) &&
        <div className="task-meta">
          {project === 'all' && task.projectId !== null &&
            <span className="project-label">{projects.find(item => item.id === task.projectId)?.name}</span>}
          {task.tags.map(tag => <button type="button" className="tag" key={tag}
            aria-pressed={tagFilter === tag} onClick={() => setTagFilter(current => current === tag ? null : tag)}>
            #{tag}
          </button>)}
        </div>}
    </li>;
  }

  function renderHistory() {
    const events = historyResult?.route === historyRoute ? historyResult.events : undefined;
    return events === null ? <p role="alert">Не удалось загрузить историю.</p>
      : events === undefined ? <p role="status">Загружаем историю…</p>
      : events.length === 0 ? <p>Пока нет событий.</p>
      : <ul>{events.map(event => <li key={event.id}>
        <div>{!taskId && <strong>{event.title}</strong>}<p>{describe(event)}</p></div>
        <time dateTime={event.at}>{new Date(event.at).toLocaleString('ru-RU', {
          day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
        })}</time>
      </li>)}</ul>;
  }

  const task = taskId ? tasks.find(item => item.id === taskId) : undefined;
  const taskDetails = taskId ? <div className="task-page">
      <a className="back" href={boardUrl} onClick={openLink}>← Назад к задачам</a>
      {error && <p className="error" role="alert">{error}</p>}
      {phase === 'loading' ? <p role="status">Загружаем задачу…</p>
        : phase === 'error' ? <button className="retry" onClick={load}>Повторить загрузку</button>
        : !task ? <h1>{deleted ? 'Задача удалена' : 'Задача не найдена'}</h1>
        : <><h1>{task.title}</h1>
          <section className="card">
            <ul>{renderTask(task, false, true)}</ul>
            <form className="detail-editor" key={task.id + ':' + JSON.stringify([task.title, task.tags, task.projectId])}
              onSubmit={event => {
                event.preventDefault();
                const values = new FormData(event.currentTarget);
                const id = values.get('project');
                void change(task, { title: String(values.get('title') ?? ''), projectId: id ? Number(id) : null,
                  tags: splitTags(String(values.get('tags') ?? '')) });
              }}>
              <label>Название задачи
                <input type="text" name="title" defaultValue={task.title} maxLength={200} required />
              </label>
              <div>
                <label htmlFor="detail-project">Проект</label>
                <select id="detail-project" name="project" defaultValue={task.projectId ?? ''}>
                  <option value="">Без проекта</option>
                  {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </div>
              <label>Хештеги
                <input type="text" name="tags" maxLength={350} defaultValue={task.tags.map(tag => '#' + tag).join(' ')}
                  placeholder="#релиз #дизайн" />
              </label>
              <button type="submit" className="primary" disabled={busy.includes(task.id)}>Сохранить</button>
            </form>
          </section></>}
      <section className="card history"><h2>История задачи</h2>{renderHistory()}</section>
    </div> : null;

  return (
    <div className="workspace">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">✓</span>
          <span className="brand-name">План на день</span>
        </div>
        <form className="search-bar" role="search" onSubmit={event => {
          event.preventDefault();
          if (taskId) navigate(boardUrl);
        }}>
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></svg>
          <label className="sr-only" htmlFor="task-search">Поиск по задачам</label>
          <input id="task-search" type="search" placeholder="Поиск задач…" value={search}
            enterKeyHint="search"
            onChange={event => setSearch(event.target.value)} />
        </form>
        <button type="button" className="sidebar-toggle" aria-controls="project-sidebar"
          aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(value => !value)}>Проекты</button>
      </header>
      <aside id="project-sidebar" className={'sidebar' + (sidebarOpen ? ' sidebar-open' : '')} aria-label="Проекты">
        <h2>Проекты</h2>
        <div className="project-list">
          {([['all', 'Все задачи'], ['none', 'Без проекта'], ...projects.map(item => [item.id, item.name])] as
            [ProjectFilter, string][]).map(([id, name]) =>
            <button type="button" key={id} aria-pressed={id === project} onClick={() => {
              if (taskId) { navigate(projectUrl(id)); return; }
              setProject(id); setTagFilter(null); setSidebarOpen(false);
            }}>{name}</button>)}
        </div>
        <form className="project-form" onSubmit={createProject}>
          <label htmlFor="project-name">Новый проект</label>
          <input id="project-name" type="text" placeholder="Например, Сайт" maxLength={60}
            value={projectName} onChange={event => setProjectName(event.target.value)} />
          <button type="submit" className="retry" disabled={!projectName.trim() || projectPending || phase !== 'ready'}>Создать проект</button>
          {projectError && <p className="error" role="alert">{projectError}</p>}
        </form>
      </aside>
      <main ref={pane} tabIndex={-1}>
      <div className="workspace-content">
      {taskDetails ?? <>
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
          <label htmlFor="new-tags" className="new-tags-label">Хештеги</label>
          <input id="new-tags" type="text" placeholder="#релиз #дизайн" maxLength={350} value={newTags}
            readOnly={adding} onChange={event => setNewTags(event.target.value)} />
        </form>
        <div className="section-title">
          <h2 id="tasks-heading">Мои задачи</h2>
          {phase === 'ready' && visibleTasks.length > 0 &&
            <span className="count">{visibleTasks.filter(task => task.completed).length} из {visibleTasks.length} выполнено</span>}
        </div>
        {tags.length > 0 && <div className="tag-filters" role="group" aria-label="Фильтр по хештегам">
          <button className="tag" type="button" aria-pressed={!tagFilter} onClick={() => setTagFilter(null)}>Все хештеги</button>
          {tags.map(tag => <button className="tag" type="button" key={tag} aria-pressed={tagFilter === tag}
            onClick={() => setTagFilter(current => current === tag ? null : tag)}>#{tag}</button>)}
        </div>}
        <div className="view-switch" role="group" aria-label="Вид задач">
          {(Object.keys(views) as View[]).map(option => <button key={option} type="button"
            aria-pressed={option === view} onClick={() => setView(option)}>{views[option]}</button>)}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {phase === 'loading' && <p className="panel" role="status">Загружаем задачи…</p>}
        {phase === 'error' && <div className="panel">
          <p role="alert">Не удалось загрузить список задач.</p>
          <button type="button" className="retry" onClick={load}>Повторить</button>
        </div>}
        {phase === 'ready' && <>
          {visibleTasks.length === 0 && <p className="empty-note">{query || tagFilter ? 'Ничего не найдено' : 'Пока нет задач'}</p>}
          {view !== 'board' ? <ul className={'task-view ' + view}>
            {visibleTasks.map(task => renderTask(task, false))}
          </ul> : <>
          <p className="board-hint">Перетащите карточку за ⠿. С клавиатуры — стрелками на ручке.</p>
          <div className="board">{order.map(status => {
            const column = visibleTasks.filter(task => task.status === status);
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
      <details className="card history" open={historyOpen} onToggle={event => setHistoryOpen(event.currentTarget.open)}>
        <summary>История задач</summary>
        {historyOpen && renderHistory()}
      </details>
      </>}
      {undoNotice}
      </div>
    </main>
    </div>
  );
}
