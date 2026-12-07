import { useEffect, useRef, useState } from 'react'
import type { DesktopHostBridge, GitHistoryEntry } from './services/desktop'

type TaskPriority = 'high' | 'normal' | 'low'
type Task = { id: string; text: string; done: boolean; priority: TaskPriority; createdAt: string; completedAt?: string }
type Event = { id: string; text: string; at: string }
type WorkbookData = { note: string; tasks: Task[]; events: Event[]; updatedAt: string }
type Tab = 'tasks' | 'notes' | 'history'

const key = (id: string) => 'projectx.workbook.' + id
const uid = () => String(Date.now()) + '-' + Math.random().toString(36).slice(2, 7)
const blank = (): WorkbookData => ({ note: '', tasks: [], events: [], updatedAt: new Date().toISOString() })

function normalizeWorkbook(value: unknown): WorkbookData {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const tasks = Array.isArray(record.tasks) ? record.tasks.flatMap((item): Task[] => {
    if (typeof item === 'string') return [{ id: uid(), text: item, done: false, priority: 'normal', createdAt: new Date().toISOString() }]
    if (!item || typeof item !== 'object') return []
    const row = item as Record<string, unknown>
    if (typeof row.text !== 'string' || !row.text.trim()) return []
    const priority = ['high', 'normal', 'low'].includes(String(row.priority)) ? row.priority as TaskPriority : 'normal'
    return [{
      id: typeof row.id === 'string' ? row.id : uid(),
      text: row.text,
      done: row.done === true,
      priority,
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : new Date().toISOString(),
      completedAt: typeof row.completedAt === 'string' ? row.completedAt : undefined,
    }]
  }) : []
  const events = Array.isArray(record.events) ? record.events.flatMap((item): Event[] => {
    if (!item || typeof item !== 'object') return []
    const row = item as Record<string, unknown>
    if (typeof row.text !== 'string') return []
    return [{ id: typeof row.id === 'string' ? row.id : uid(), text: row.text, at: typeof row.at === 'string' ? row.at : new Date().toISOString() }]
  }) : []
  return {
    note: typeof record.note === 'string' ? record.note : '',
    tasks,
    events,
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : new Date().toISOString(),
  }
}

function load(id: string): WorkbookData {
  try { return normalizeWorkbook(JSON.parse(localStorage.getItem(key(id)) || '{}')) }
  catch { return blank() }
}

export default function ProjectWorkbook({ projectId, projectName, path, desktop }: { projectId: string; projectName: string; path?: string; desktop: DesktopHostBridge | null }) {
  const [data, setData] = useState<WorkbookData>(() => load(projectId))
  const [tab, setTab] = useState<Tab>('tasks')
  const [taskText, setTaskText] = useState('')
  const [taskPriority, setTaskPriority] = useState<TaskPriority>('normal')
  const [filter, setFilter] = useState<'pending' | 'all' | 'done'>('pending')
  const [commits, setCommits] = useState<GitHistoryEntry[]>([])
  const [historyStatus, setHistoryStatus] = useState('')
  const [notice, setNotice] = useState('')
  const backupInput = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!desktop || !path) return
    let cancelled = false
    void desktop.gitHistory(path).then((rows) => {
      if (!cancelled) { setCommits(rows); setHistoryStatus(rows.length ? '' : 'No commits found in this repository.') }
    }).catch((error) => {
      if (!cancelled) setHistoryStatus(error instanceof Error ? error.message : 'Git history unavailable.')
    })
    return () => { cancelled = true }
  }, [desktop, path])

  function update(next: WorkbookData) {
    const saved = { ...next, updatedAt: new Date().toISOString() }
    setData(saved)
    try { localStorage.setItem(key(projectId), JSON.stringify(saved)) }
    catch { setNotice('Local storage is full or unavailable. Download a backup before closing this Workbook.') }
  }

  function event(text: string, base = data): WorkbookData {
    return { ...base, events: [{ id: uid(), text, at: new Date().toISOString() }, ...base.events].slice(0, 100) }
  }

  function addTask() {
    const text = taskText.trim()
    if (!text) return
    const task: Task = { id: uid(), text, done: false, priority: taskPriority, createdAt: new Date().toISOString() }
    update(event('Added task: ' + text, { ...data, tasks: [...data.tasks, task] }))
    setTaskText('')
  }

  function toggleTask(id: string) {
    const task = data.tasks.find((item) => item.id === id)
    if (!task) return
    update(event((task.done ? 'Reopened: ' : 'Completed: ') + task.text, {
      ...data,
      tasks: data.tasks.map((item) => item.id === id ? { ...item, done: !item.done, completedAt: task.done ? undefined : new Date().toISOString() } : item),
    }))
  }

  function removeTask(id: string) {
    const task = data.tasks.find((item) => item.id === id)
    if (!task || !window.confirm('Remove this task from the Workbook?')) return
    update(event('Removed task: ' + task.text, { ...data, tasks: data.tasks.filter((item) => item.id !== id) }))
  }

  const tasks = data.tasks.filter((task) => filter === 'all' || (filter === 'pending' ? !task.done : task.done))
  const pending = data.tasks.filter((task) => !task.done).length

  async function exportCopy() {
    try {
      await navigator.clipboard.writeText(JSON.stringify({ schemaVersion: 1, projectId, projectName, data }, null, 2))
      setNotice('Workbook JSON copied to clipboard.')
    } catch { setNotice('Clipboard unavailable. Use Download backup instead.') }
  }

  function downloadBackup() {
    try {
      const payload = JSON.stringify({ schemaVersion: 1, projectId, projectName, data }, null, 2)
      const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = `${projectName.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'project'}-workbook-backup.json`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setNotice('Workbook backup downloaded.')
    } catch { setNotice('Unable to create a Workbook backup in this environment.') }
  }

  async function restoreBackup(file: File | null) {
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text()) as unknown
      const envelope = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
      if (typeof envelope.projectId === 'string' && envelope.projectId !== projectId) {
        throw new Error('This backup belongs to a different project. Open that project Workbook before restoring it.')
      }
      const next = normalizeWorkbook(envelope.data ?? envelope)
      if (!next.note && !next.tasks.length && !next.events.length) throw new Error('The selected file does not contain Workbook notes, tasks, or history.')
      update(next)
      setTab('tasks')
      setNotice('Workbook backup restored.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to restore this Workbook backup.')
    }
  }

  return <div className="workbook-v304">
    <header className="workbook-summary">
      <div><small>PROJECT WORKBOOK</small><strong>{pending} open tasks</strong><span>{data.tasks.length} total · saved on this device</span></div>
      <div className="workbook-backup-actions">
        <button type="button" onClick={() => void exportCopy()}>Copy JSON</button>
        <button type="button" onClick={downloadBackup}>Download</button>
        <button type="button" onClick={() => backupInput.current?.click()}>Restore</button>
        <input ref={backupInput} type="file" accept="application/json,.json" hidden onChange={(event) => {
          const file = event.currentTarget.files?.[0] || null
          if (file) void restoreBackup(file)
          event.currentTarget.value = ''
        }}/>
      </div>
    </header>
    <nav aria-label="Workbook sections">{(['tasks', 'notes', 'history'] as Tab[]).map((item) => <button key={item} type="button" className={tab === item ? 'active' : ''} aria-current={tab === item ? 'page' : undefined} onClick={() => setTab(item)}>{item === 'tasks' ? 'Tasks' : item === 'notes' ? 'Notes' : 'History'}</button>)}</nav>
    {tab === 'tasks' && <section className="workbook-pane">
      <form onSubmit={(event) => { event.preventDefault(); addTask() }}>
        <input value={taskText} onChange={(event) => setTaskText(event.target.value)} placeholder="What needs to get done?" aria-label="New project task"/>
        <select value={taskPriority} onChange={(event) => setTaskPriority(event.target.value as TaskPriority)} aria-label="Task priority"><option value="high">High</option><option value="normal">Normal</option><option value="low">Low</option></select>
        <button type="submit" disabled={!taskText.trim()}>Add task</button>
      </form>
      <div className="workbook-filters">{(['pending', 'all', 'done'] as const).map((item) => <button key={item} type="button" className={filter === item ? 'active' : ''} onClick={() => setFilter(item)}>{item === 'pending' ? 'Remaining' : item === 'done' ? 'Completed' : 'All'}</button>)}</div>
      <div className="workbook-task-list">{tasks.length ? tasks.map((task) => <div key={task.id} className={task.done ? 'done' : ''}>
        <label><input type="checkbox" checked={task.done} onChange={() => toggleTask(task.id)}/><span><b className={'task-priority ' + task.priority}>{task.priority}</b>{task.text}<small>{task.completedAt ? `Completed ${new Date(task.completedAt).toLocaleString()}` : `Added ${new Date(task.createdAt).toLocaleDateString()}`}</small></span></label>
        <button type="button" onClick={() => removeTask(task.id)} aria-label={'Delete ' + task.text}>×</button>
      </div>) : <p>{filter === 'pending' ? 'All caught up. Add the next action above.' : 'No tasks in this view.'}</p>}</div>
    </section>}
    {tab === 'notes' && <section className="workbook-pane">
      <label htmlFor={'workbook-notes-' + projectId}>Project notes</label>
      <textarea id={'workbook-notes-' + projectId} rows={9} value={data.note} onChange={(event) => update({ ...data, note: event.target.value })} onBlur={() => { if (data.note.trim()) update(event('Edited project notes.')) }} placeholder="Write decisions, specifications, discoveries and ideas…"/>
      <p>Autosaved locally. Include important decisions and next steps here.</p>
    </section>}
    {tab === 'history' && <section className="workbook-pane workbook-history">
      <h3>Git commit history</h3>
      {commits.length ? commits.map((row) => <article key={row.hash + '-' + row.date}><b>{row.hash}</b><span>{row.subject}</span><small>{row.date}</small></article>) : <p>{historyStatus || (!desktop || !path ? 'Connect a local Git repository to display its commit history.' : 'Reading local Git history…')}</p>}
      <h3>Workbook activity</h3>
      {data.events.length ? data.events.map((row) => <article key={row.id}><span>{row.text}</span><small>{new Date(row.at).toLocaleString()}</small></article>) : <p>Task and note changes will appear here.</p>}
    </section>}
    {notice && <p className="workbook-notice" role="status">{notice}</p>}
  </div>
}
