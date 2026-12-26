import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type {
  Activity,
  AgentNode,
  ChecklistState,
  Model,
  TaskNode,
  TaskStatus,
  WaitKind,
  WaitState,
  Waiting,
} from '../types'

const PANE = 'task-progress'
const TITLE = 'Progress'
const MAIN = 'main'
const EMPTY: Model = { tasks: [], agents: [], activity: {} }

// Bump the tag when a node's fields change: it declines what an earlier
// version stored, which outlives a reload.
const model = atom({ plugin: 'task-progress', key: 'model' } as const, EMPTY, {
  shape: 'model-1',
})
const hideDone = atom({ plugin: 'task-progress', key: 'hideDone' } as const, false)
// The Clear button asks once more before it forgets the tree.
const confirmClear = atom({ plugin: 'task-progress', key: 'confirmClear' } as const, false)
// The checklist mirrored last: its header, and a number that grows with each new list.
const checklist = atom(
  { plugin: 'task-progress', key: 'checklist' } as const,
  {} as Record<string, ChecklistState>,
  { shape: 'checklist-1' },
)
// The live page's document versions, by path: db_write needs the one it replaces.
const pageVersion = atom(
  { plugin: 'task-progress', key: 'pageVersion' } as const,
  {} as Record<string, number>,
)

// The values below are kept with the conversation (lasts: 'transcript'), as
// every write of them says: a project thread's process can end while it waits
// on its person and start again for the next wake, which reaches it before the
// mod has loaded. Lost, a wait it showed could never be taken down.

// Each session's project, as its wakes named it: kept here and not in the
// hooks' closure, since a reload sends no wake again.
const projectOf = atom(
  { plugin: 'task-progress', key: 'project' } as const,
  {} as Record<string, { id: string; name?: string }>,
)

// Each session's thread, as its wakes named it (<thread ts="cmsg_…">), so the
// page can link to it.
const threadOf = atom({ plugin: 'task-progress', key: 'thread' } as const, {} as Record<string, string>)

// The sessions that have queued their document for the page, at their first
// checklist update: their waits are written as they change.
const pageSent = atom({ plugin: 'task-progress', key: 'pageSent' } as const, {} as Record<string, boolean>)

// Kept values come back from the transcript file, which can be edited: a
// project or thread read back is used only in the shape a wake gives it.
const KEPT_PROJECT = /^chan_[A-Za-z0-9]+$/
const KEPT_THREAD = /^cmsg_[A-Za-z0-9]+$/
async function readProjects($: Pick<EngineInterface, 'state'>): Promise<Record<string, Project>> {
  const all = await read($, projectOf)
  return Object.fromEntries(
    Object.entries(all)
      .filter(([, p]) => KEPT_PROJECT.test(p?.id ?? '') && (p.name === undefined || typeof p.name === 'string'))
      .map(([k, p]) => [k, p.name === undefined ? { id: p.id } : { id: p.id, name: p.name.slice(0, 80) }]),
  )
}
// A wait read back: its kind, its text cut as an ask's is, and an ISO time;
// anything else in it is dropped, and a wait not in that shape is none.
const WAIT_KINDS: readonly string[] = ['decision', 'question', 'permission']
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/
const keptWaiting = (w: unknown): Waiting | undefined => {
  if (typeof w !== 'object' || w === null) return undefined
  const { kind, text, since } = w as Record<string, unknown>
  if (typeof kind !== 'string' || !WAIT_KINDS.includes(kind) || typeof since !== 'string' || !ISO_TIME.test(since))
    return undefined
  const line = typeof text === 'string' ? waitText(text) : undefined
  return { kind: kind as WaitKind, ...(line === undefined ? {} : { text: line }), since }
}
const keptWait = (w: unknown): WaitState => {
  const { asked, held } = typeof w === 'object' && w !== null ? (w as Record<string, unknown>) : {}
  const a = keptWaiting(asked)
  const h = keptWaiting(held)
  return { ...(a === undefined ? {} : { asked: a }), ...(h === undefined ? {} : { held: h }) }
}
async function readThreads($: Pick<EngineInterface, 'state'>): Promise<Record<string, string>> {
  const all = await read($, threadOf)
  return Object.fromEntries(Object.entries(all).filter(([, t]) => KEPT_THREAD.test(String(t))))
}

// What each session waits on its person for, kept across a reload and a restart.
const waitingOf = atom(
  { plugin: 'task-progress', key: 'waiting' } as const,
  {} as Record<string, WaitState>,
)

const NUDGE = `# Task progress pane

The person follows this session in a live pane of progress bars built from your task list. The pane is empty unless you keep the list, so:
- A question you can answer without tool calls needs no task list.
- Any other work with more than one step, or covering more than one item (files, modules, sections, checks), gets a task list: one task per step or item, created as soon as you know them and before you start on any of them. Finding them first (loading the task tools, listing files) is fine; reading or checking an item is working on it, so the list comes before that. Do this even when the work looks small. Use TaskCreate, or TodoWrite where the session has only that.
- When a step or item has parts, create each part as its own task right after it, with metadata {"parent": "<its task id>"}, so it nests underneath. Nest as deep as the work goes.
- Set a task to in_progress when you start it, and to completed as soon as it is done, not all at the end.
- A step much larger or smaller than its siblings may carry metadata {"weight": <number>}; 1 is the default.
- Set the task you are working on to in_progress before you spawn subagents for it; their work then nests under it.`

// A project thread's checklist card: the one view of progress its person sees.
// Its tool is the thread server's update_progress_checklist, whatever prefix the
// server's name gives it, with the list in `text`. Older threads sent it as a
// send_message with live_status "update" and the list in `message`.
const CHECKLIST_SUFFIX = '__update_progress_checklist'
const LEGACY_CHECKLIST_TOOL = 'mcp__claude-code-remote__send_message'

const isChecklistTool = (name: string): boolean =>
  name.endsWith(CHECKLIST_SUFFIX) || name === LEGACY_CHECKLIST_TOOL

// The field a checklist call carries its list in, or undefined when the call
// is not a checklist update.
const checklistField = (e: Record<string, unknown>): 'text' | 'message' | undefined => {
  const tool = typeof e.tool === 'string' ? e.tool : ''
  if (tool.endsWith(CHECKLIST_SUFFIX)) return typeof e.text === 'string' ? 'text' : undefined
  if (tool === LEGACY_CHECKLIST_TOOL && e.live_status === 'update' && typeof e.message === 'string')
    return 'message'
  return undefined
}

// The thread server's own name for its checklist tool, preferred when more than
// one server's tool ends in the suffix.
const KNOWN_CHECKLIST_TOOL = 'mcp__hearthbot__update_progress_checklist'

const pickChecklistTool = (names: Iterable<string>): string | undefined => {
  const tools = [...names].filter(isChecklistTool)
  return (
    tools.find(t => t === KNOWN_CHECKLIST_TOOL) ??
    tools.find(t => t !== LEGACY_CHECKLIST_TOOL) ??
    tools[0]
  )
}

// The checklist tool's `workers` name a step by its place among the ✓ ✱ ○ lines,
// counted from 1. The mod's "⤷" lines begin with those marks too, so after the
// mod adds them a step's place moves down: move each worker with it. A worker
// that named a "⤷" line is dropped: the mod rewrites those lines, so its number
// would land on some other line. One past the end stays past the end, so the
// server still reports it.
const MARK_LINE = /^\s*(?:\*\*)?\s*[✓✱○]/
const stepPlaces = (text: string): number[] => {
  // For each line counted as a step by the server, whether it is one of the
  // list's own steps (true) or a line the mod wrote (false).
  const own: boolean[] = []
  for (const raw of text.split('\n'))
    if (MARK_LINE.test(raw)) own.push(!AGENT_LINE.test(raw) && !TITLE_ROW.test(raw))
  // The server's numbers of the list's own steps, in order.
  const places: number[] = []
  own.forEach((isOwn, i) => {
    if (isOwn) places.push(i + 1)
  })
  return places
}

const remapWorkers = (workers: unknown, sentText: string, renderedText: string): unknown => {
  if (!Array.isArray(workers)) return workers
  const before = stepPlaces(sentText)
  const after = stepPlaces(renderedText)
  const lineCount = (text: string) => text.split('\n').filter(raw => MARK_LINE.test(raw)).length
  const beforeEnd = lineCount(sentText)
  const afterEnd = lineCount(renderedText)
  return workers.flatMap(w => {
    if (!isRecord(w) || typeof w.step !== 'number') return [w]
    if (w.step > beforeEnd) return [{ ...w, step: w.step - beforeEnd + afterEnd }]
    const k = before.indexOf(w.step)
    const step = k >= 0 ? after[k] : undefined
    return step === undefined ? [] : [{ ...w, step }]
  })
}

const checklistHow = (tool: string): string =>
  tool === LEGACY_CHECKLIST_TOOL ? `${tool} with live_status "update"` : tool

const checklistNudge = (tool: string, stepFigures = false) => `# Task progress in the checklist

This is a project thread: its person follows progress on the thread's checklist card (${checklistHow(tool)}), not in a task list or pane, so keep progress there. The task-progress mod adds to each of your updates: a first row with the header, a done/total summary and a bar (the card drops the header line itself), an indent and a "›" per level before each step's text, nesting the steps under that first row, and a "⤷" line for each subagent under the step it was spawned for. So:
- Mark the step you are on ✱ and update the checklist before you spawn subagents for it; they then show under it.
- Break a large step into sub-steps on their own lines, indented two spaces under it, each with its own ✓, ✱ or ○.
- Update the checklist again when a subagent reports, so the card shows it finished.
- Start each update with a header line naming the task, then the steps.
- Leave the title row, the summary,${stepFigures ? ' the "· done/total · N%" count after a step that has parts,' : ''} the indents, the "›" marks and the "⤷" lines out of your own updates: the mod writes them.`

// ---- reading what the model wrote ------------------------------------------

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

const metaOf = (x: unknown): Record<string, unknown> =>
  isRecord(x) && isRecord(x.metadata) ? x.metadata : {}

const PARENT_KEYS = ['parent', 'parentId', 'parentTaskId', 'parent_id', 'parent_task_id']

const parentOf = (meta: Record<string, unknown>): string | undefined => {
  for (const key of PARENT_KEYS) {
    const value = meta[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return undefined
}

const clearsParent = (meta: Record<string, unknown>): boolean =>
  PARENT_KEYS.some(key => key in meta && meta[key] === null)

const weightOf = (meta: Record<string, unknown>): number | undefined => {
  const value = meta.weight
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(n) && n > 0 ? n : undefined
}

const taskIdOf = (result: unknown): string | undefined => {
  if (!isRecord(result) || !isRecord(result.task)) return undefined
  const id = result.task.id
  return typeof id === 'string' ? id : typeof id === 'number' ? String(id) : undefined
}

const statusOf = (value: unknown): TaskStatus | 'deleted' | undefined =>
  value === 'pending' || value === 'in_progress' || value === 'completed' || value === 'deleted'
    ? value
    : undefined

// ---- changing the model ----------------------------------------------------

const upsertTask = (m: Model, node: TaskNode): Model => ({
  ...m,
  tasks: m.tasks.some(t => t.id === node.id)
    ? m.tasks.map(t => (t.id === node.id ? node : t))
    : [...m.tasks, node],
})

const upsertAgent = (m: Model, node: AgentNode): Model => ({
  ...m,
  agents: m.agents.some(a => a.id === node.id)
    ? m.agents.map(a => (a.id === node.id ? node : a))
    : [...m.agents, node],
})

// A task first seen at an update: created before the mod loaded.
const stub = (id: string, loop: string, now: number): TaskNode => ({
  id,
  subject: `Task ${id}`,
  status: 'pending',
  agentId: loop === MAIN ? undefined : loop,
  createdAt: now,
})

type Change = {
  subject?: string
  activeForm?: string
  status?: TaskStatus | 'deleted'
  meta: Record<string, unknown>
}

const applyUpdate = (m: Model, id: string, loop: string, change: Change, now: number): Model => {
  if (change.status === 'deleted') return { ...m, tasks: m.tasks.filter(t => t.id !== id) }
  const before = m.tasks.find(t => t.id === id) ?? stub(id, loop, now)
  const parent = parentOf(change.meta)
  const status = change.status ?? before.status
  const after: TaskNode = {
    ...before,
    subject: change.subject ?? before.subject,
    activeForm: change.activeForm ?? before.activeForm,
    status,
    parentTask: clearsParent(change.meta) ? undefined : (parent ?? before.parentTask),
    weight: weightOf(change.meta) ?? before.weight,
    startedAt:
      status === 'in_progress' && before.status !== 'in_progress' ? now : before.startedAt,
    completedAt:
      status === 'completed' ? (before.status === 'completed' ? before.completedAt : now) : undefined,
  }
  return upsertTask(m, after)
}

// TodoWrite replaces a loop's whole list: mirror it under ids of our own. A todo
// keeps its id while its text stays the same, so whatever nests under it stays put.
const applyTodos = (m: Model, loop: string, todos: unknown, now: number): Model => {
  if (!Array.isArray(todos)) return m
  const prefix = `todo:${loop}:`
  const old = m.tasks.filter(t => t.id.startsWith(prefix))
  const taken = new Set<string>()
  let next = old.reduce((n, t) => {
    const k = Number(t.id.slice(prefix.length))
    return Number.isInteger(k) && k >= n ? k + 1 : n
  }, 0)
  const fresh: TaskNode[] = []
  for (const todo of todos) {
    if (!isRecord(todo) || typeof todo.content !== 'string') continue
    const status: TaskStatus =
      todo.status === 'completed' || todo.status === 'in_progress' ? todo.status : 'pending'
    const was = old.find(t => t.subject === todo.content && !taken.has(t.id))
    const id = was?.id ?? `${prefix}${next++}`
    taken.add(id)
    fresh.push({
      id,
      subject: todo.content,
      activeForm: typeof todo.activeForm === 'string' ? todo.activeForm : undefined,
      status,
      agentId: loop === MAIN ? undefined : loop,
      createdAt: was?.createdAt ?? now,
      startedAt:
        status === 'in_progress' && was?.status !== 'in_progress' ? now : was?.startedAt,
      completedAt: status === 'completed' ? (was?.completedAt ?? now) : undefined,
    })
  }
  return { ...m, tasks: [...m.tasks.filter(t => !t.id.startsWith(prefix)), ...fresh] }
}

// ---- the project thread's checklist ----------------------------------------

// A step line: an indent, then ✓ (done), ✱ (in progress) or ○ (pending), the whole
// line possibly in bold (the step just finished).
const STEP = /^(\s*)(?:\*\*)?\s*([✓✱○])\s+(.+?)\s*(?:\*\*)?\s*$/
// What the mod adds, so that a list it rewrote reads as its writer wrote it.
const SUMMARY = /\s+·\s+\d+\/\d+\s+·\s+\d+%(?:\s+(?:[▰▱]|🟩|⬜)+)?$/
// The count a step with parts of its own carries (subtaskProgress): no bar.
const STEP_FIGURE = /\s+·\s+\d+\/\d+\s+·\s+\d+%$/
const AGENT_MARK = '⤷'
// The card drops the header line and trims the indents, so the mod writes the
// header with its summary and a bar as a row of its own (the title row) and,
// after a sub-step's mark, an indent of blank braille cells (U+2800, which no
// trim removes) and a "›" per level.
const INDENT = '⠀⠀'
const AGENT_LINE = /^\s*(?:\*\*)?\s*[✓✱○✗]\s+[⠀\s]*⤷\s/
const TITLE_ROW = /^\s*(?:\*\*)?\s*[✓✱○]\s+.+?\s+·\s+\d+\/\d+\s+·\s+\d+%\s+(?:[▰▱]|🟩|⬜)+\s*(?:\*\*)?\s*$/
// The checklist bar is colored emoji squares, since the card shows plain text
// and can't color characters; the old ▰▱ bar is still read as the mod's own.
const BAR_DONE = '🟩'
const BAR_LEFT = '⬜'
const BAR_CELLS = 5
const DEPTH_MARK = '›'
const DEPTH_PREFIX = /^(?:[⠀›]\s*)+/
// A step line in three parts: up to its text, the text, and the bold and space after.
const STEP_PARTS = /^(\s*(?:\*\*)?\s*[✓✱○]\s+)(.+?)(\s*(?:\*\*)?\s*)$/

type Step = { line: number; depth: number; status: TaskStatus; subject: string }
// headerLine: the index of the header in lines, -1 when the list has none.
type Checklist = { header: string; headerLine: number; lines: string[]; steps: Step[] }

const NO_LIST: ChecklistState = { header: '', list: 0 }

// A step's or header's text as its identity: bold marks and runs of spaces are
// how it was written this time, not what it says.
const plain = (text: string): string => text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()

const STEP_STATUS: Record<string, TaskStatus> = {
  '✓': 'completed',
  '✱': 'in_progress',
  '○': 'pending',
}

// A step's text without what the mod wrote into it: the "›" run (whose length is
// the step's depth when the card came back without its indents) and, on the
// first step, the summary. Text that would be left empty stays as written.
// titled: the list came back with the mod's title row, under which the mod
// nests every step one level, so one level of its marks is the title's.
const ownText = (
  written: string,
  indentDepth: number,
  isFirst: boolean,
  titled = false,
  stepFigures = false,
): { depth: number; text: string } => {
  const marks = DEPTH_PREFIX.exec(written)?.[0] ?? ''
  const count = (c: string) => marks.split(c).length - 1
  const marked = Math.max(count(DEPTH_MARK), Math.floor(count('⠀') / INDENT.length))
  const depth = Math.max(indentDepth, titled ? marked - 1 : marked)
  let text = written.slice(marks.length)
  if (isFirst) text = text.replace(SUMMARY, '')
  // With subtaskProgress the mod writes a step's count of its parts; without it,
  // a count at the end of a step is the writer's own and stays.
  else if (stepFigures) text = text.replace(STEP_FIGURE, '')
  return text.trim() === '' ? { depth: indentDepth, text: written } : { depth, text }
}

const parseChecklist = (text: string, stepFigures = false): Checklist => {
  const lines = text.split('\n')
  let header = ''
  let headerLine = -1
  const steps: Step[] = []
  const titled = lines.some(raw => TITLE_ROW.test(raw))
  lines.forEach((raw, line) => {
    if (AGENT_LINE.test(raw) || TITLE_ROW.test(raw)) return
    const match = STEP.exec(raw)
    if (match === null) {
      if (headerLine === -1 && raw.trim() !== '' && steps.length === 0) {
        header = plain(raw.replace(SUMMARY, ''))
        headerLine = line
      }
      return
    }
    const [, indent = '', mark = '', written = ''] = match
    const { depth, text } = ownText(
      written,
      Math.floor(indent.replace(/\t/g, '  ').length / 2),
      steps.length === 0,
      titled,
      stepFigures,
    )
    steps.push({
      line,
      depth,
      status: STEP_STATUS[mark] ?? 'pending',
      subject: plain(text),
    })
  })
  return { header, headerLine, lines, steps }
}

// The part of the model beneath some tasks and agents, them included: the tasks
// under them and the agents' own tasks, the agents spawned for any of those, and
// so on down. One place answers "what belongs to this", for the card and for
// retiring a list.
const subtree = (m: Model, taskIds: Iterable<string>, agentIds: Iterable<string> = []): Model => {
  const tasks = new Set(taskIds)
  const agents = new Set(agentIds)
  for (let grew = true; grew; ) {
    grew = false
    for (const t of m.tasks)
      if (
        !tasks.has(t.id) &&
        ((t.parentTask !== undefined && tasks.has(t.parentTask)) ||
          (t.agentId !== undefined && agents.has(t.agentId)))
      ) {
        tasks.add(t.id)
        grew = true
      }
    for (const a of m.agents)
      if (
        !agents.has(a.id) &&
        ((a.parentTask !== undefined && tasks.has(a.parentTask)) ||
          (a.parentAgentId !== undefined && agents.has(a.parentAgentId)))
      ) {
        agents.add(a.id)
        grew = true
      }
  }
  return {
    tasks: m.tasks.filter(t => tasks.has(t.id)),
    agents: m.agents.filter(a => agents.has(a.id)),
    activity: {},
  }
}

const checklistPrefix = (loop: string, list: number) => `check:${loop}:${list}:`

// The ids of a list's steps, in order: a step keeps its id while its text and
// its parent stay the same, so the agents under it stay put. A new step never
// takes an id an agent still names, so a step that left takes its agents along.
const stepIds = (m: Model, prefix: string, steps: Step[]): string[] => {
  const old = m.tasks.filter(t => t.id.startsWith(prefix))
  const used = [
    ...old.map(t => t.id),
    ...m.agents.flatMap(a => (a.parentTask?.startsWith(prefix) ? [a.parentTask] : [])),
  ]
  let next = used.reduce((n, id) => {
    const k = Number(id.slice(prefix.length))
    return Number.isInteger(k) && k >= n ? k + 1 : n
  }, 0)
  const taken = new Set<string>()
  const ids: string[] = []
  const stack: { depth: number; id: string }[] = []
  for (const step of steps) {
    while (stack.length > 0 && stack[stack.length - 1]!.depth >= step.depth) stack.pop()
    const parent = stack[stack.length - 1]?.id
    const was = old.find(t => t.subject === step.subject && t.parentTask === parent && !taken.has(t.id))
    const id = was?.id ?? `${prefix}${next++}`
    taken.add(id)
    ids.push(id)
    stack.push({ depth: step.depth, id })
  }
  return ids
}

// Mirror a checklist into the model. A new header, or startNew (the checklist
// tool's start_new), starts a new list: the old list's steps go, with the agents
// that ended under them.
const applyChecklist = (
  m: Model,
  state: ChecklistState,
  loop: string,
  list: Checklist,
  now: number,
  startNew = false,
): { m: Model; state: ChecklistState; ids: string[] } => {
  const isNew =
    startNew || (state.header !== '' && list.header !== '' && list.header !== state.header)
  const next: ChecklistState = {
    header: list.header !== '' ? list.header : state.header,
    list: isNew ? state.list + 1 : state.list,
  }
  const loopPrefix = `check:${loop}:`
  const prefix = checklistPrefix(loop, next.list)
  const gone = new Set(
    m.tasks.filter(t => t.id.startsWith(loopPrefix) && !t.id.startsWith(prefix)).map(t => t.id),
  )
  // The agents that ended under the old list go with everything beneath them, so
  // none of their work comes back as a ghost of a running agent.
  const ended = m.agents.filter(
    a => a.status !== 'running' && a.parentTask !== undefined && gone.has(a.parentTask),
  )
  const retired = subtree(m, [], ended.map(a => a.id))
  const dropTasks = new Set([...gone, ...retired.tasks.map(t => t.id)])
  const dropAgents = new Set(retired.agents.map(a => a.id))
  const base: Model = {
    ...m,
    tasks: m.tasks.filter(t => !dropTasks.has(t.id)),
    agents: m.agents.filter(a => !dropAgents.has(a.id)),
  }
  const ids = stepIds(base, prefix, list.steps)
  const fresh: TaskNode[] = list.steps.map((step, i) => {
    const id = ids[i]!
    const was = base.tasks.find(t => t.id === id)
    let parent: string | undefined
    for (let j = i - 1; j >= 0; j--)
      if (list.steps[j]!.depth < step.depth) {
        parent = ids[j]
        break
      }
    return {
      id,
      subject: step.subject,
      status: step.status,
      agentId: loop === MAIN ? undefined : loop,
      parentTask: parent,
      createdAt: was?.createdAt ?? now,
      startedAt:
        step.status === 'in_progress' && was?.status !== 'in_progress' ? now : was?.startedAt,
      completedAt: step.status === 'completed' ? (was?.completedAt ?? now) : undefined,
    }
  })
  return {
    m: { ...base, tasks: [...base.tasks.filter(t => !t.id.startsWith(prefix)), ...fresh] },
    state: next,
    ids,
  }
}

// The card knows only done, in progress and not started, so an agent that
// failed or was stopped shows as ended, with how it ended in its text.
const AGENT_STEP: Record<AgentNode['status'], string> = {
  running: '✱',
  completed: '✓',
  failed: '✓',
  stopped: '✓',
}

// The count is of the steps with no sub-steps, as the card lists them; a step
// under a finished one is finished too (closed). The percentage weighs the agents in.
const leafCounts = (list: Checklist): { count: number; doneCount: number; closed: boolean[] } => {
  let count = 0
  let doneCount = 0
  const closed: boolean[] = []
  list.steps.forEach((step, i) => {
    let parent = -1
    for (let j = i - 1; j >= 0; j--)
      if (list.steps[j]!.depth < step.depth) {
        parent = j
        break
      }
    closed[i] = step.status === 'completed' || (parent >= 0 && closed[parent] === true)
    const isLeaf = list.steps[i + 1] === undefined || list.steps[i + 1]!.depth <= step.depth
    if (!isLeaf) return
    count++
    if (closed[i]) doneCount++
  })
  return { count, doneCount, closed }
}

// A step's agents go after its own sub-steps: at the line of the last step in
// its block, the deeper step's agents before its parent's.
const blockEnds = (
  list: Checklist,
  ids: readonly string[],
): Map<number, { step: Step; id: string | undefined }[]> => {
  const endsAt = new Map<number, { step: Step; id: string | undefined }[]>()
  list.steps.forEach((step, i) => {
    let last = i
    while (list.steps[last + 1] !== undefined && list.steps[last + 1]!.depth > step.depth) last++
    const end = list.steps[last]!.line
    endsAt.set(end, [{ step, id: ids[i] }, ...(endsAt.get(end) ?? [])])
  })
  return endsAt
}

// The checklist as the card shows it: the header with the list's summary, and
// under each step the agents spawned for it. The writer's own lines stay as written,
// but for a "›" per level and the summary on the first step.
// ids: the steps' ids, in order, as applyChecklist gave them.
// stepFigures (subtaskProgress): an open step with sub-steps or agents of its
// own also gets their count and percentage.
const renderChecklist = (
  m: Model,
  list: Checklist,
  ids: readonly string[],
  stepFigures = false,
): string => {
  const mine = subtree(m, ids)
  const roots = buildTree(mine)
  const all = roots.map(measure).reduce(plus, ZERO)
  const nodeOf = new Map<string, Node>()
  const index = (n: Node) => {
    if (n.kind === 'task') nodeOf.set(n.task.id, n)
    n.children.forEach(index)
  }
  roots.forEach(index)
  const { count, doneCount, closed } = leafCounts(list)
  const endsAt = blockEnds(list, ids)

  const pct = percent(all)
  const summary = ` · ${doneCount}/${count} · ${pct}%`
  // The title row: the header as the card's first row, marked as the whole list
  // stands. Without a header the summary goes on the first step instead.
  const hasTitle = list.header !== ''
  const nest = hasTitle ? 1 : 0
  const running = mine.agents.some(a => a.status === 'running')
  const allDone = count > 0 && doneCount === count && !running
  const started = running || list.steps.some(s => s.status !== 'pending')
  const titleMark = allDone ? '✓' : started ? '✱' : '○'
  const filled = Math.max(0, Math.min(BAR_CELLS, Math.round((BAR_CELLS * pct) / 100)))
  const bar = BAR_DONE.repeat(filled) + BAR_LEFT.repeat(BAR_CELLS - filled)
  const titleRow = `${titleMark} ${list.header}${summary} ${bar}`
  const stepAt = new Map(list.steps.map(step => [step.line, step]))
  const firstStep = list.steps[0]?.line
  const lastStep = list.steps[list.steps.length - 1]?.line
  // The card sorts its rows by state and, folded, shows the last ones, so once
  // every step is done the title row goes last, where the folded card still shows it.
  const titleLast = hasTitle && allDone
  const out: string[] = []
  list.lines.forEach((raw, line) => {
    if (AGENT_LINE.test(raw) || TITLE_ROW.test(raw)) return
    if (line === list.headerLine) {
      out.push(`${list.header}${summary}`)
      return
    }
    const step = stepAt.get(line)
    if (step === undefined) {
      out.push(raw)
      return
    }
    if (line === firstStep && hasTitle && !titleLast) out.push(titleRow)
    // The writer's line as written, with an indent and a "›" per level before
    // its text (and, with no title row, the summary on the first step), in place
    // of any the mod wrote there before.
    const [, head = '', written = '', end = ''] = STEP_PARTS.exec(raw)!
    const own = ownText(written, 0, line === firstStep, false, stepFigures).text
    // Under a title row every step sits one level in, so the steps read as its parts.
    const level = step.depth + nest
    const depth = level > 0 ? `${INDENT.repeat(level)}${DEPTH_MARK.repeat(level)} ` : ''
    const i = list.steps.indexOf(step)
    const node = ids[i] === undefined ? undefined : nodeOf.get(ids[i]!)
    // A finished step is struck through on the card, so it goes without numbers.
    // With no title row the first step carries the list's summary instead: two
    // counts side by side could not be told apart.
    const tail = line === firstStep && !hasTitle ? summary : ''
    const parts =
      stepFigures && tail === '' && node !== undefined && !closed[i] ? units(node) : undefined
    const figures =
      parts !== undefined && parts.total > 0
        ? ` · ${parts.done}/${parts.total} · ${percent(measure(node!))}%`
        : ''
    out.push(`${head}${depth}${own}${figures}${tail}${end}`)
    for (const at of endsAt.get(line) ?? []) {
      const id = at.id
      if (id === undefined) continue
      const indent = '  '.repeat(at.step.depth + 1)
      const blank = INDENT.repeat(at.step.depth + 1 + nest)
      for (const a of mine.agents
        .filter(a => a.parentTask === id)
        .sort((x, y) => x.startedAt - y.startedAt)) {
        // How it ended is the only sign of a failure, so it is never cut.
        const ended = a.status === 'failed' || a.status === 'stopped' ? ` (${a.status})` : ''
        out.push(
          fit(`${indent}${AGENT_STEP[a.status]} ${blank}${AGENT_MARK} ${a.description}`, 60 - ended.length) +
            ended,
        )
      }
    }
    if (line === lastStep && titleLast) out.push(titleRow)
  })
  return out.join('\n')
}


// ---- the live page ---------------------------------------------------------
// A project's chat can't show a thread's card, but an artifact page can: the
// page in page/index.html reads one document per session from its database and
// redraws as each changes. With livePage set (or TASK_PROGRESS_PAGE), each
// checklist update is also written there, through the artifacts server's db_write.

type PageRow = {
  label: string
  state: 'done' | 'active' | 'todo' | 'stopped'
  depth: number
  agent?: true
  note?: string
}

// The project a thread works for, as its wake names it: the id always, the
// name when a wake carries one.
type Project = { id: string; name?: string }

type PageDoc = {
  title: string
  // Absent outside a project thread, and on documents from before 0.3.8.
  project?: Project
  // The thread's id in its project (cmsg_…), when a wake named it.
  thread?: string
  // What the thread waits on its person for; absent while it waits on nothing.
  waiting?: Waiting
  updatedAt: string
  // When the checklist was first all done; absent while it isn't.
  finishedAt?: string
  // The mod's version the thread runs, from its own plugin.json (from 1.3.0;
  // absent where that can't be read).
  modVersion?: string
  pct: number
  done: number
  total: number
  steps: PageRow[]
}

const STEP_STATE: Record<TaskStatus, PageRow['state']> = {
  completed: 'done',
  in_progress: 'active',
  pending: 'todo',
}

const AGENT_STATE: Record<AgentNode['status'], PageRow['state']> = {
  running: 'active',
  completed: 'done',
  failed: 'stopped',
  stopped: 'stopped',
}

// The list as the page shows it: every step at its own depth, with the agents
// spawned for it after its block, as on the card.
const pageDoc = (
  m: Model,
  list: Checklist,
  ids: readonly string[],
  now: number,
  project?: Project,
  extra: { thread?: string; waiting?: Waiting; modVersion?: string } = {},
): PageDoc => {
  const mine = subtree(m, ids)
  const { count, doneCount, closed } = leafCounts(list)
  // The page shows "n of m steps done" beside the percentage, so the two agree.
  const pct = count > 0 ? Math.round((100 * doneCount) / count) : 0
  const endsAt = blockEnds(list, ids)
  const steps: PageRow[] = []
  for (const [i, step] of list.steps.entries()) {
    // A step under a finished one is finished too, as the count has it.
    const state = closed[i] ? 'done' : STEP_STATE[step.status]
    steps.push({ label: step.subject, state, depth: step.depth })
    for (const at of endsAt.get(step.line) ?? []) {
      if (at.id === undefined) continue
      for (const a of mine.agents
        .filter(a => a.parentTask === at.id)
        .sort((x, y) => x.startedAt - y.startedAt))
        steps.push({
          label: a.description,
          state: AGENT_STATE[a.status],
          depth: at.step.depth + 1,
          agent: true,
          note: a.status,
        })
    }
  }
  return {
    title: list.header !== '' ? list.header : (list.steps[0]?.subject ?? 'Progress'),
    ...(project === undefined ? {} : { project: { ...project } }),
    ...(extra.thread === undefined ? {} : { thread: extra.thread }),
    ...(extra.waiting === undefined ? {} : { waiting: { ...extra.waiting } }),
    updatedAt: new Date(now).toISOString(),
    ...(extra.modVersion === undefined ? {} : { modVersion: extra.modVersion }),
    pct,
    done: doneCount,
    total: count,
    steps,
  }
}

// The version this process loaded, from the plugin's own plugin.json: read
// once a run (a process loads the mod once, so it can't change), and left out
// where it can't be read or isn't a plain x.y.z. The page flags a thread still
// going on a version older than the newest it has seen.
let modVersionFound: string | undefined
async function modVersionOf($: EngineInterface): Promise<string | undefined> {
  if (modVersionFound !== undefined) return modVersionFound
  const text = await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`).catch(() => '')
  let v: unknown
  try {
    v = (JSON.parse(text) as { version?: unknown }).version
  } catch {
    return undefined
  }
  if (typeof v !== 'string' || !/^\d+\.\d+\.\d+$/.test(v)) return undefined
  modVersionFound = v
  return v
}

// The version, only where the project has a page of the person's own to write
// (a team page is written only beside one): no page, no read.
async function modVersionFor($: EngineInterface, link: string, project: string | undefined): Promise<string | undefined> {
  return (await pageLinkOf($, link, project)) === '' ? undefined : modVersionOf($)
}

// The page's link as the person pasted it, with no query or hash: its id, or
// a link that get_artifact turns into one.
const pageSlug = (raw: string): string => raw.trim().replace(/[?#].*$/, '').replace(/\/+$/, '')

// One session's document: progress/<session id>, the id cut to safe characters.
const pageDocPath = (sessionId: string): string =>
  `progress/${sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120) || 'session'}`

// ---- finished checklists -----------------------------------------------------
// A session's document holds its current checklist. One that was finished moves
// to a document of its own, progress/<session id>_past_<when it finished>,
// before another checklist takes its place, so the page can list them all.

const isDoneDoc = (d: PageDoc): boolean => d.total > 0 && d.done >= d.total

// A document the page holds, where it has the shape this mod writes.
const keptDoc = (d: Record<string, unknown> | undefined): PageDoc | undefined =>
  d !== undefined &&
  typeof d.title === 'string' &&
  typeof d.updatedAt === 'string' &&
  typeof d.done === 'number' &&
  typeof d.total === 'number' &&
  Array.isArray(d.steps)
    ? (d as unknown as PageDoc)
    : undefined

// Whether a checklist goes on with the work of a finished one before it. Under
// the same title it does, however its steps are reworded or added to, unless
// none of them is done: that is the work begun again. Under another title it
// does only while three quarters of the finished steps are still there, done.
// With no header there is no title to go by: it does while one finished step
// is still there, done, as it was or with words added or taken off its end.
const goesOn = (was: PageDoc, now: PageDoc, isUntitled: boolean): boolean => {
  if (!isDoneDoc(was)) return isUntitled || now.title === was.title
  const labels = (d: PageDoc) => d.steps.filter(s => s?.agent !== true && s?.state === 'done').map(s => s?.label ?? '')
  const before = labels(was)
  const after = labels(now)
  if (isUntitled) return before.some(b => after.some(a => a !== '' && b !== '' && (a.startsWith(b) || b.startsWith(a))))
  if (now.title === was.title) return now.done > 0
  let kept = 0
  for (const l of before) {
    const i = after.indexOf(l)
    if (i < 0) continue
    after.splice(i, 1)
    kept += 1
  }
  return kept >= before.length * 0.75
}

const finishOf = (d: PageDoc): string => (Number.isFinite(Date.parse(d.finishedAt ?? '')) ? d.finishedAt! : d.updatedAt)

// The finished checklist as it is kept: dated when it finished, waiting on
// nothing, with what the thread has learned since of its project and its id.
const pastDoc = (was: PageDoc, now: PageDoc): PageDoc => {
  const { waiting: _, ...rest } = was
  const project = mergeProject(was.project, now.project)
  const thread = was.thread ?? now.thread
  return {
    ...rest,
    ...(project === undefined ? {} : { project: { ...project } }),
    ...(thread === undefined ? {} : { thread }),
    // Nothing updates this document again, so no agent stays running on it.
    steps: was.steps.map(s => (s?.agent === true && s.state === 'active' ? { ...s, state: 'done' as const, note: 'ended' } : s)),
    updatedAt: finishOf(was),
    finishedAt: finishOf(was),
  }
}

const pastDocPath = (docPath: string, was: PageDoc): string =>
  `${docPath}_past_${finishOf(was).replace(/[^0-9]/g, '')}`

// The artifacts server, by its tools' names: the step text goes to no other
// server, whatever tools it has.
const pickPageServer = (names: Iterable<string>): string | undefined =>
  [...names].flatMap(n => /^mcp__((?:claude[_-]ai[_-])?claude[_-]artifacts)__db_write$/i.exec(n)?.slice(1, 2) ?? [])[0]

// What the page writer uses of a hook's $.
type PageDollar = Pick<EngineInterface, 'env' | 'tool' | 'mcp' | 'session' | 'state' | 'fs'>

// What a wait's change uses of a hook's $.
type WaitDollar = PageDollar & Pick<EngineInterface, 'clock'>

// A wait begun or ended: kept for the session. Answers the page write it
// calls for, a change of the waiting field alone, where the wait shown changed
// and this session has sent its document to the page (at its first checklist
// update; the write queues behind that one); until then, that update carries it.
async function changeWait(
  $: WaitDollar,
  change: (w: WaitState) => WaitState,
): Promise<{ change: PageChange; project?: string } | undefined> {
  const session = await $.session.id()
  let before: Waiting | undefined
  let after: Waiting | undefined
  await update(
    $,
    waitingOf,
    v => {
      const was = keptWait(v[session])
      const now = change(was)
      before = shownWait(was)
      after = shownWait(now)
      const { [session]: _, ...rest } = v
      const kept: WaitState = {
        ...(now.asked === undefined ? {} : { asked: now.asked }),
        ...(now.held === undefined ? {} : { held: now.held }),
      }
      return kept.asked === undefined && kept.held === undefined ? rest : { ...rest, [session]: kept }
    },
    { lasts: 'transcript' },
  )
  if (sameWait(before, after)) return undefined
  if ((await read($, pageSent))[session] !== true) return undefined
  const project = (await readProjects($))[session]?.id
  const updatedAt = new Date(await $.clock.now()).toISOString()
  return {
    change: { op: 'update', data: { waiting: after ?? { __delete__: true }, updatedAt } },
    ...(project === undefined ? {} : { project }),
  }
}

// A document with the session's wait as it stands now.
async function withWait(
  $: Pick<EngineInterface, 'state'>,
  session: string | undefined,
  doc: PageDoc,
): Promise<PageDoc> {
  const shown = session === undefined ? undefined : shownWait(keptWait((await read($, waitingOf).catch(() => undefined))?.[session]))
  return shown === undefined ? doc : { ...doc, waiting: { ...shown } }
}

// How long a checklist call waits for its page write.
const PAGE_WAIT = 5000

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// The read mode a db_write refusal asks shared_live to name.
const SHARED_MODE = /shared_live\W+(?:to\s+)?\W*(users|org|public)\b/i
const SLUG_FIELD = /"slug"\s*:\s*"([0-9a-f-]{36})"/i

// A version number out of a db_write or db_get answer.
const versionIn = (texts: string): number | undefined => {
  if (/"exists"\s*:\s*false/.test(texts)) return undefined
  const v = /"version"\s*:\s*(\d+)/.exec(texts)?.[1]
  return v === undefined ? undefined : Number(v)
}

const textOf = (r: { content?: readonly { text?: string }[] }): string =>
  (r.content ?? []).map(b => b.text ?? '').join('\n')

// The page's id once looked up, and its read mode as a refusal named it
// (db_write must echo it), kept across one session's writes.
type PageCache = { page?: { link: string; slug: string; sharedLive?: string } }

// A project thread's wake names its project: <project id="chan_…" name="…"
// type="project">. Only the first wake, which comes inside the coordinator's
// relay with its tags escaped (&lt;project id="…" name="…"&gt;), carries the
// name; later wakes name the id alone. So the tag is read in both forms, its
// attributes as quoted values, and an escaped tag's values unescaped twice.
// An escaped tag's quotes may be escaped too (&quot;).
const PROJECT_TAG = /(<|&lt;)project\s+id=(?:"|&quot;)(chan_[A-Za-z0-9]+)(?:"|&quot;)((?:\s+[A-Za-z_:-]+=(?:"[^"]*"|&quot;(?:(?!&quot;)[^"])*&quot;))*)/
const NAME_ATTR = /\sname=(?:"([^"]*)"|&quot;((?:(?!&quot;)[^"])*)&quot;)/

// An attribute's text with the entities a wake writes turned back into characters.
const unescapeAttr = (s: string): string =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (whole, dec, hex, named) => {
    if (named !== undefined)
      return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[named.toLowerCase()]!
    const code = dec !== undefined ? Number(dec) : parseInt(hex, 16)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })

// What a relay quotes, the person's cited words and the sender's note, ahead
// of the wake it carries: a tag in there names nothing.
const QUOTED = /<(cited|note)\b[^>]*>[\s\S]*?<\/\1>/g

// The project a wake names, if any; its name cut to a tag's length.
const projectIn = (text: string): Project | undefined => {
  const at = PROJECT_TAG.exec(text.replace(QUOTED, ''))
  if (at === null) return undefined
  const attr = NAME_ATTR.exec(at[3] ?? '')
  const raw = attr?.[1] ?? attr?.[2] ?? ''
  const once = unescapeAttr(raw)
  const name = (at[1] === '<' ? once : unescapeAttr(once)).trim().slice(0, 80)
  return name === '' ? { id: at[2]! } : { id: at[2]!, name }
}

// What a thread knows of its project after one more sighting: the first
// project named stays; a later one for the same project may add its name.
const mergeProject = (known: Project | undefined, seen: Project | undefined): Project | undefined => {
  if (seen === undefined) return known
  if (known === undefined) return seen
  return known.name === undefined && seen.id === known.id && seen.name !== undefined ? seen : known
}

// What a thread knows of its project after one more wake.
const learnProject = (known: Project | undefined, text: string): Project | undefined =>
  mergeProject(known, projectIn(text))

// The project as the thread's session context names it, in plain text and
// not as a tag: Project: "Name" (id: `chan_…`).
const WHERE_PROJECT = /^Project: "([^\n]{1,200}?)" \(id: `(chan_[A-Za-z0-9]+)`\)/m
const projectInWhere = (text: string): Project | undefined => {
  const at = WHERE_PROJECT.exec(text)
  if (at === null) return undefined
  const name = at[1]!.trim().slice(0, 80)
  return name === '' ? { id: at[2]! } : { id: at[2]!, name }
}

// A thread's project as its transcript names it, for a thread whose wakes, as
// the mod saw them, left the name out: the first wake can reach the session
// before the mod has loaded, and later wakes name the id alone. The session
// context and that first wake are both in the transcript. Only a user row
// that is one of those, from its first character, is read: a wake
// (<wake …>, or the coordinator's relay that carries the first) or the
// session context (<session-context …>). Text a reminder, a skill or a tool
// quotes counts for nothing. Answers undefined when the transcript could not
// be read, so a later update can try again.
const WAKE_ROW = /^\s*<(?:wake|coordinator-relay|relay)[\s>]/
const CONTEXT_ROW = /^\s*<session-context[\s>]/
async function projectFromTranscript(
  $: Pick<EngineInterface, 'session'>,
  known: Project | undefined,
): Promise<{ project: Project | undefined } | undefined> {
  const rows = await $.session.messages().catch(() => undefined)
  if (!Array.isArray(rows)) return undefined
  let p = known
  for (const row of rows) {
    if (row.role !== 'user' || typeof row.text !== 'string') continue
    if (CONTEXT_ROW.test(row.text)) p = mergeProject(p, projectInWhere(row.text))
    else if (WAKE_ROW.test(row.text)) p = learnProject(p, row.text)
    if (p?.name !== undefined) break
  }
  return { project: p }
}

// The thread a wake is for: <thread ts="cmsg_…">.
const THREAD_TAG = /<thread\s+ts="(cmsg_[A-Za-z0-9]+)"/
const threadIn = (text: string): string | undefined => THREAD_TAG.exec(text)?.[1]

// ---- waiting on the person -------------------------------------------------
// A project thread waits on its person when it posts a decision card, when it
// asks a question in a reply, and while the engine holds it at a permission
// prompt. The first two end at the person's next message; the last when the
// engine moves on.

const WAIT_TEXT = 200

const waitText = (text: string): string | undefined => {
  const line = text.replace(/\s+/g, ' ').trim()
  if (line === '') return undefined
  return line.length > WAIT_TEXT ? `${line.slice(0, WAIT_TEXT - 1)}…` : line
}

// The question a reply opens with: a sentence ending in "?" in its first
// paragraph, where a reply that needs an answer puts its ask. Code, links,
// headings, quotes and bold lead-ins are left out first, so a "?" in a URL, a
// snippet or a title never counts.
const questionIn = (text: string): string | undefined => {
  const first = text.trim().split(/\n\s*\n/)[0] ?? ''
  const prose = first
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    // A heading or a quote asks nothing, nor does a bold question with its
    // answer after it on the same line ("**Why did CI fail?** A flaky test.").
    .replace(/^\s*[#>].*$/gm, ' ')
    .replace(/\*\*[^*\n]*\?\*\*(?=[ \t]*[^\s])/g, ' ')
    .replace(/\*\*|__/g, '')
    .replace(/^\s*[-*]\s+/gm, '')
  const asked = prose
    .split(/(?<=[.!?:])\s+|\n/)
    .map(x => x.trim())
    .find(x => x.endsWith('?') && x.length > 1)
  return asked === undefined ? undefined : waitText(asked)
}

// The tools a thread asks with or takes an ask back with, by their name's end.
// Only the thread server's count: the one with the checklist tool beside them,
// so a message to another service (a chat connector's post_message) is no ask.
// Resolving the thread takes back whatever it asked: it needs nothing more.
const ASK_TOOL = /^(mcp__.+__)(?:request_decision|close_decision|post_message|set_thread_resolved)$/
const askServer = (tool: string): string | undefined => ASK_TOOL.exec(tool)?.[1]
const isThreadServer = (prefix: string, names: Iterable<string>): boolean =>
  `${prefix}update_progress_checklist` === KNOWN_CHECKLIST_TOOL ||
  [...names].includes(`${prefix}update_progress_checklist`)

const askOf = (
  call: Record<string, unknown>,
  ownThread?: string,
): { kind: WaitKind; text?: string } | 'closed' | 'resolved' | undefined => {
  const tool = typeof call.tool === 'string' ? call.tool : ''
  // Its own thread only: a call that names a thread may be for another.
  if (tool.endsWith('__set_thread_resolved'))
    return call.resolved === true && (call.thread_id === undefined || call.thread_id === ownThread) ? 'resolved' : undefined
  if (tool.endsWith('__request_decision'))
    return { kind: 'decision', text: typeof call.question === 'string' ? waitText(call.question) : undefined }
  if (tool.endsWith('__close_decision')) return 'closed'
  if (tool.endsWith('__post_message') && typeof call.text === 'string') {
    const text = questionIn(call.text)
    return text === undefined ? undefined : { kind: 'question', text }
  }
  return undefined
}

// Whether a prompt is the person's own word: a wake carrying a message the
// person wrote (theirs, a decision they picked, or theirs passed on by the
// coordinator), or, without a wake, one the engine stamps as theirs (typed at
// the prompt, sent through Remote Control, or an SDK host's turn). A wake that
// only reports something (a device linked, another thread's activity), a
// background task's notification, a schedule or another session leaves a wait
// as it was.
const PERSON_ORIGINS = new Set(['composer', 'bridge', 'sdk'])
const fromPerson = (text: string, origin: string): boolean => {
  if (!/<wake[\s>]/.test(text)) return PERSON_ORIGINS.has(origin)
  // The message the wake is for, not one shown beside it as context.
  const trigger = [...text.matchAll(/<message\b[^>]*>/g)].some(
    m => /\btrigger="true"/.test(m[0]) && /\bfrom="human"/.test(m[0]),
  )
  const reason = /<wake\b[^>]*\breason="([^"]*)"/.exec(text)?.[1] ?? ''
  return (
    trigger ||
    /<cited\b[^>]*\bauthor="user"/.test(text) ||
    (/decision/i.test(reason) && !/expire|close|withdraw|cancel/i.test(reason))
  )
}

// Whether the person has spoken since the thread last asked them, as the
// transcript holds it, for a wait whose answer the mod may not have seen: the
// answer's wake can start the thread's process again and reach it before the
// mod has loaded. Read from the newest row back: a wake carrying the person's
// word answers; the thread's own ask, met first, or neither in the rows read,
// means the wait stands. Undefined when the transcript could not be read.
// An ask counts by its shape, on the thread server or on one the tool list
// doesn't name yet, so it still stands while that server connects; a server
// listed without the checklist tool beside it (a chat connector) asks nothing.
// One refused or still in flight does not count, as it made no wait. The
// whole transcript is read (its newest 4096 rows), so an answer stays in
// reach however many calls the turn made before the mod loaded. A wake counts
// only as a row's own start, reminders left out first, so text that quotes one
// (a reminder's example, a compaction's summary) answers nothing; a wake that
// joined a running turn beside tool results still does.
const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g
const WAKE_START = /^\s*<(?:wake|coordinator-relay|relay)[\s>]/
const isAskUse = (
  use: { tool?: unknown; input?: unknown; text?: unknown; isError?: unknown },
  names: readonly string[],
): boolean => {
  if (typeof use.tool !== 'string') return false
  const prefix = askServer(use.tool)
  if (prefix === undefined) return false
  if (names.some(n => n.startsWith(prefix)) && !isThreadServer(prefix, names)) return false
  if (use.isError === true || use.text === undefined) return false
  const input = typeof use.input === 'object' && use.input !== null ? (use.input as Record<string, unknown>) : {}
  return typeof askOf({ ...input, tool: use.tool }) === 'object'
}
async function answeredInTranscript(
  $: Pick<EngineInterface, 'session'>,
  names: readonly string[],
): Promise<boolean | undefined> {
  const rows = await $.session.messages().catch(() => undefined)
  if (!Array.isArray(rows)) return undefined
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    if (row.role === 'assistant') {
      if ((row.toolUses ?? []).some(u => isAskUse(u, names))) return false
    } else if (typeof row.text === 'string') {
      const text = row.text.replace(REMINDER, ' ')
      if (WAKE_START.test(text) && fromPerson(text, '')) return true
    }
  }
  return false
}

// A wait the mod saw no answer to ends when the transcript shows one: held up
// to it at the turn's first call, and again at each reply of the thread's
// (`reply`), as an answer may join the turn unheard; never after the turn's
// own ask (`turn`: 'checked' or 'asked' per session). A hold that this run's
// engine never reported (`heldHere`) died with an earlier process and goes
// too. Answers the page write its end calls for.
async function settleAnswered(
  $: WaitDollar,
  turn: Map<string, 'checked' | 'asked'>,
  heldHere: Set<string>,
  reply: boolean,
): Promise<{ change: PageChange; project?: string } | undefined> {
  const session = await $.session.id()
  const kept = keptWait((await read($, waitingOf))[session])
  const staleHold = kept.held !== undefined && !heldHere.has(session)
  const seen = turn.get(session)
  const standing = kept.asked
  let answered = false
  if (standing === undefined) turn.set(session, 'checked')
  else if (seen === undefined || (seen === 'checked' && reply)) {
    const names = (await $.tool.list().catch(() => [])).map(t => t.name)
    const found = await answeredInTranscript($, names)
    if (found !== undefined) {
      turn.set(session, 'checked')
      answered = found
    }
  }
  if (!answered && !staleHold) return undefined
  // Only the ask that was found standing: one the turn made meanwhile, in a
  // call running beside this one, stays; so does a hold reported meanwhile.
  return changeWait($, w => ({
    ...(answered && w.asked?.since === standing?.since && w.asked?.text === standing?.text ? {} : { asked: w.asked }),
    ...(staleHold && !heldHere.has(session) ? {} : { held: w.held }),
  }))
}

// What the engine holds the session for, as the page shows it: a permission
// or sandbox prompt, or a dialog (a question asked at the terminal). Others
// are left out: a headless session names "input needed" where it may only be
// waiting for its next message, which is no ask.
const HELD: Record<string, { kind: WaitKind; text: string }> = {
  'permission prompt': { kind: 'permission', text: 'A permission prompt is open' },
  'sandbox request': { kind: 'permission', text: 'A sandbox request is open' },
  'dialog open': { kind: 'question', text: 'A dialog is open' },
}

// The wait the page shows: the engine's hold first, as nothing moves until
// it is answered, then what the thread asked.
const shownWait = (w: WaitState | undefined): Waiting | undefined => w?.held ?? w?.asked

const sameWait = (a: Waiting | undefined, b: Waiting | undefined): boolean =>
  a?.kind === b?.kind && a?.text === b?.text

// The page for this thread's project. The setting holds entries split by
// commas, semicolons or line breaks, `chan_…=<link>` for one project; a thread
// no entry names has no page. A setting of one bare link, with no entries, is
// the page for every thread, as before projects had their own.
const pageFor = (setting: string, project: string | undefined): string => {
  const entries = setting.split(/[\s,;]+/).filter(x => x !== '')
  const named = entries.map(x => /^(chan_[A-Za-z0-9]+)=(.+)$/.exec(x))
  if (named.every(at => at === null)) return entries.length === 1 ? entries[0]! : ''
  return named.find(at => at !== null && at[1] === project)?.[2] ?? ''
}

// ---- the team page -------------------------------------------------------------

// A team page (page/index.html shared with a team as Contributor) rolls up its
// members' progress. Each member's threads write only under their own id
// there, people/<id>/progress/<session>, beside a people/<id> document that
// lists them; the page's rules refuse anything else. A thread writes there
// only for a project switched on in its own page's picker (`team: true` on
// projects/<project id>), so nothing reaches a team page unless its person
// chose it.

// The team page setting: the option, else the environment variable. One link.
async function teamSettingOf($: Pick<EngineInterface, 'env'>, option: string): Promise<string> {
  const setting = option !== '' ? option : ((await $.env.get('TASK_PROGRESS_TEAM_PAGE').catch(() => undefined)) ?? '')
  return setting.trim()
}

// What a run knows of the team page: its id once looked up, the member's id
// there (from db_whoami), the pages whose people/<id> document it has made
// sure of, each project's switch as last read, and the documents it wrote.
export type TeamState = {
  cache: PageCache
  member?: { slug: string; id: string }
  listed: Set<string>
  switches: Map<string, { at: number; on: boolean; looks: Looks }>
  wrote: Set<string>
  copied: Map<string, string>
  shared: Set<string>
  cleaned: Map<string, boolean>
  own?: { at: number; found: OwnPage | undefined }
  ownBusy?: Promise<OwnPage | undefined>
}

export const newTeamState = (): TeamState => ({
  cache: {},
  listed: new Set(),
  switches: new Map(),
  wrote: new Set(),
  copied: new Map(),
  shared: new Set(),
  cleaned: new Map(),
})

// A project's look on the thread's own page, as the team page takes it: its
// picks (projects/<id>) whole, and its repo brand's logo and color only (not
// which repo they came from, nor how strong the find was).
type Looks = { projects?: Record<string, unknown>; brands?: Record<string, unknown>; unread?: true }

// A switch is read again once this old, so turning it on or off takes effect
// within a minute.
const SWITCH_TTL = 60 * 1000

// The member's id in a db_whoami answer: the top-level "id" of the JSON it
// answers with, on its own or as one line of the answer.
const memberIdIn = (text: string): string | undefined => {
  for (const part of [text, ...text.split('\n')]) {
    try {
      const got: unknown = JSON.parse(part.trim())
      const id = typeof got === 'object' && got !== null ? (got as { id?: unknown }).id : undefined
      if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)) return id
    } catch {
      // not this part
    }
  }
  return undefined
}

// The one document a db_get answers with: what its untrusted-document tag
// holds, as JSON; undefined where it holds none.
const storedDoc = (text: string): Record<string, unknown> | undefined => {
  const body = /<(untrusted-document-[^\s>]+)[^>]*>([\s\S]*?)<\/\1>/.exec(text)?.[2]?.trim()
  if (body === undefined || body === '') return undefined
  try {
    const doc: unknown = JSON.parse(body)
    return typeof doc === 'object' && doc !== null && !Array.isArray(doc) ? (doc as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

// Whether a project is switched onto the team page, read from the thread's
// own page, with the project's look there. No own page, or a project never
// switched on, is off. A read that fails keeps the last answer.
async function teamSwitch(
  $: PageDollar,
  option: string,
  project: string,
  personal: PageCache,
  team: TeamState,
  now: number,
): Promise<{ on: boolean; looks: Looks }> {
  const was = team.switches.get(project)
  const last = { on: was?.on ?? false, looks: was?.looks ?? {} }
  if (was !== undefined && now - was.at < SWITCH_TTL) return last
  const link = await pageLinkOf($, option, project)
  let on = false
  const looks: Looks = {}
  if (link !== '') {
    const at = await pageAt($, link, personal)
    if (typeof at === 'string') return last
    const got = await $.mcp.call(at.server, 'db_get', { slug: at.page.slug, path: `projects/${project}` })
    if (got.isError) return last
    looks.projects = storedDoc(textOf(got))
    on = looks.projects?.team === true
    // What this run copied is written again after each read, in case it was
    // taken from the team page meanwhile (by another thread's switch-off); a
    // take-back that failed is tried again.
    for (const [key, text] of [...team.copied])
      if (text !== '' && (key.endsWith(`/projects/${project}`) || key.endsWith(`/brands/${project}`))) team.copied.delete(key)
    for (const [key, done] of [...team.cleaned]) if (!done && key.endsWith(` ${project}`)) team.cleaned.delete(key)
    // A repo brand its person turned off ("Use my picks instead") stays home.
    if (on && looks.projects?.repo !== 'off') {
      const brand = await $.mcp.call(at.server, 'db_get', { slug: at.page.slug, path: brandDocPath(project) })
      // A read that fails keeps the last brand, or, with none, leaves the
      // team page's copy as it is this time.
      if (brand.isError && was?.looks.brands === undefined) looks.unread = true
      const stored = brand.isError ? was?.looks.brands : storedDoc(textOf(brand))
      const { logo, color, updatedAt } = stored ?? {}
      const kept = Object.fromEntries(
        Object.entries({ logo, color, updatedAt }).filter(([, v]) => typeof v === 'string'),
      )
      if (Object.keys(kept).length > 0) looks.brands = kept
    }
  }
  team.switches.set(project, { at: now, on, looks })
  return { on, looks }
}

// Whether a document is no longer on a page (cleared there).
async function clearedAt($: PageDollar, at: { server: string; page: { slug: string } }, path: string): Promise<boolean> {
  const got = await $.mcp.call(at.server, 'db_get', { slug: at.page.slug, path })
  return !got.isError && /"exists"\s*:\s*false/.test(textOf(got))
}

// The member's id on a team page, asked once a page (db_whoami); undefined
// once known, else why not.
async function memberOn(
  $: PageDollar,
  at: { server: string; page: { slug: string } },
  team: TeamState,
): Promise<string | undefined> {
  if (team.member?.slug === at.page.slug) return undefined
  const got = await $.mcp.call(at.server, 'db_whoami', { slug: at.page.slug })
  const id = got.isError ? undefined : memberIdIn(textOf(got))
  if (id === undefined) return `failed: db_whoami on ${at.server} gave no id: ${textOf(got).slice(0, 200)}`
  team.member = { slug: at.page.slug, id }
  return undefined
}

// A person with a team page and no page of their own set finds it there: the
// link a thread of theirs wrote (`people/<id>/own/page`, `page`), or that they
// said not to make one (`noPage`). A link counts only where its page is the
// person's own (db_whoami there answers "owner"), so nobody else with a hand
// on the team page can point their threads elsewhere. Asked once a minute
// until found, a failure too; undefined where the team page can't say.
// `stored` says a link is there, confirmed or not: a thread offers no page then.
export type OwnPage = { page?: string; stored: boolean; declined: boolean; member: string; slug: string }
const OWN_PAGE_LINK = /^(https:\/\/claude\.ai\/artifact\/[A-Za-z0-9_-]{8,64}|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})$/
const ownPageDoc = (member: string): string => `people/${member}/own/page`
// A failed lookup is tried again after 10 s. A queued write waits for a slow
// one up to 30 s, so it still lands once the page is found (the checklist call
// itself waits no more than PAGE_WAIT, as for any slow write); only a lookup
// that hangs past that lets the writes behind it go on without the page.
const OWN_RETRY = 10 * 1000
const OWN_WAIT = 30 * 1000

async function ownPageViaTeam(
  $: PageDollar & Pick<EngineInterface, 'clock'>,
  teamOption: string,
  team: TeamState,
): Promise<OwnPage | undefined> {
  // Callers at once (the page's queue and the team's) share one lookup,
  // started before anything is awaited; one that hangs gives up after
  // OWN_WAIT, so writes queued behind it go on.
  if (team.ownBusy !== undefined) return team.ownBusy
  const busy = (async () => {
    const now = await $.clock.now()
    const was = team.own
    if (was !== undefined && (was.found?.page !== undefined || now - was.at < SWITCH_TTL)) return was.found
    const late = $.clock.sleep(OWN_WAIT).then(
      () => was?.found,
      () => new Promise<OwnPage | undefined>(() => {}),
    )
    return Promise.race([lookOwnPage($, teamOption, team, now), late])
  })().finally(() => {
    team.ownBusy = undefined
  })
  team.ownBusy = busy
  return busy
}

async function lookOwnPage(
  $: PageDollar,
  teamOption: string,
  team: TeamState,
  now: number,
): Promise<OwnPage | undefined> {
  const was = team.own
  // A lookup that fails is tried again after OWN_RETRY, not a whole minute.
  const failed = (): OwnPage | undefined => {
    team.own = { at: now - SWITCH_TTL + OWN_RETRY, found: was?.found }
    return was?.found
  }
  const link = await teamSettingOf($, teamOption)
  if (link === '') return (team.own = { at: now, found: undefined }).found
  const at = await pageAt($, link, team.cache)
  if (typeof at === 'string') return failed()
  if ((await memberOn($, at, team)) !== undefined || team.member === undefined) return failed()
  const got = await $.mcp.call(at.server, 'db_get', { slug: at.page.slug, path: ownPageDoc(team.member.id) })
  if (got.isError) return failed()
  const doc = storedDoc(textOf(got))
  const raw = typeof doc?.page === 'string' ? pageSlug(doc.page) : ''
  const named = OWN_PAGE_LINK.test(raw) ? raw : undefined
  let page: string | undefined
  if (named !== undefined) {
    const theirs = await pageAt($, named, {})
    if (typeof theirs !== 'string') {
      const who = await $.mcp.call(theirs.server, 'db_whoami', { slug: theirs.page.slug })
      if (!who.isError && /"role"\s*:\s*"owner"/.test(textOf(who))) page = named
    }
  }
  const found: OwnPage = { page, stored: raw !== '', declined: doc?.noPage === true, member: team.member.id, slug: at.page.slug }
  team.own = { at: now, found }
  // A stored link not confirmed this time (its page didn't answer) is tried
  // again soon too.
  if (named !== undefined && page === undefined) team.own.at = now - SWITCH_TTL + OWN_RETRY
  return found
}

// The own page link a write uses: the option or the environment variable
// where set (read there), else one found through the team page.
async function ownLink(
  $: PageDollar & Pick<EngineInterface, 'clock'>,
  option: string,
  teamOption: string,
  team: TeamState,
): Promise<string> {
  if ((await pageSettingOf($, option)) !== '') return option
  return (await ownPageViaTeam($, teamOption, team).catch(() => undefined))?.page ?? ''
}

// What a project thread is told when its person has a team page and no page
// of their own: offer to make one, once, and wait for a yes.
const ownPageOffer = (own: OwnPage, tool: string): string => {
  const decide = tool.replace(/update_progress_checklist$/, 'request_decision')
  return `# Your person's own progress page

This person's threads can write to their team's progress page, but they have no progress page of their own, so this thread's progress reaches neither. In this thread, offer once to make one${decide !== tool ? ` with a decision card (\`${decide}\`)` : ''}: "Make your own progress page?", with the options "Make it", "Not now" and "Don't ask again". Do nothing about it before they answer, and don't let it hold up their work.

- "Make it": publish page/index.html from github.com/noajoliver/task-progress as an artifact of theirs named "Thread progress", with a database (read: view, write: admin). Then record its link (https://claude.ai/artifact/<id>) on the team page: db_write on slug ${own.slug}, one op \`set\` on path \`${ownPageDoc(own.member)}\` with data {"page": "<link>"}. Tell them the link, that it is private to them, and that their threads write to it from their next update. A project shows on the team page once they switch it on in that project's "Name, icon and color" on their page.
- "Don't ask again": the same write with data {"noPage": true}.
- "Not now": nothing; a later thread asks again.

A subagent leaves this to the main conversation.`
}

// Writes one change to this session's document on the team page, where its
// project is switched on; a project switched off takes back what this run
// wrote there. Answers how it went, in a few words.
async function writeTeam(
  $: PageDollar & Pick<EngineInterface, 'clock'>,
  change: PageChange,
  option: string,
  teamOption: string,
  project: string | undefined,
  personal: PageCache,
  team: TeamState,
): Promise<string> {
  const link = await teamSettingOf($, teamOption)
  if (link === '' || project === undefined) return 'off'
  const now = await $.clock.now()
  const { on, looks } = await teamSwitch($, option, project, personal, team, now)
  // A project switched off that was on (this run copied its look, or its
  // picks say it was switched off) has its look taken back once a run;
  // nothing else to do when this run wrote nothing there.
  const wasOn = team.shared.has(project) || looks.projects?.team === false
  // Kept per team page, should the setting change during a run.
  const cleanKey = `${link} ${project}`
  if (!on && team.wrote.size === 0 && (!wasOn || team.cleaned.has(cleanKey))) return 'off'
  // Tried, at most once a switch read, until it succeeds.
  if (!on && wasOn && !team.cleaned.has(cleanKey)) team.cleaned.set(cleanKey, false)
  const at = await pageAt($, link, team.cache)
  if (typeof at === 'string') return at
  const asked = await memberOn($, at, team)
  if (asked !== undefined) return asked
  if (team.member === undefined) return 'failed: no member id'
  const path = `people/${team.member.id}/${pageDocPath(await $.session.id())}`
  if (!on) {
    let outcome = 'off'
    if (team.wrote.has(path)) {
      const gone = await writeAt($, link, { op: 'delete' }, team.cache, path)
      if (gone.startsWith('written') || (await clearedAt($, at, path))) {
        team.wrote.delete(path)
        outcome = `gone: ${path}`
      } else outcome = gone
    }
    // The project's look, from this run or an earlier one.
    if (wasOn && team.cleaned.get(cleanKey) !== true) {
      const gone = await syncLooks($, at, link, team, team.member.id, project, {})
      if (gone.startsWith('failed')) return outcome.startsWith('failed') ? outcome : gone
      team.cleaned.set(cleanKey, true)
      team.shared.delete(project)
    }
    return outcome
  }
  team.cleaned.delete(cleanKey)
  // A wait changes the document already there, if there is one: an update
  // refused because it is gone (cleared on the page) is no failure, and never
  // brings the card back.
  if (change.op === 'update') {
    const wrote = await writeAt($, link, change, team.cache, path)
    if (wrote.startsWith('written')) {
      team.wrote.add(path)
      // A pick changed while the thread waits reaches the team page too.
      const synced = await syncLooks($, at, link, team, team.member.id, project, looks)
      return synced.startsWith('failed') ? synced : wrote
    }
    if (await clearedAt($, at, path)) {
      team.wrote.delete(path)
      return `kept: ${path} was cleared`
    }
    return wrote
  }
  // The member's own document lists them on the page: made once a run.
  if (!team.listed.has(at.page.slug)) {
    const member = `people/${team.member.id}`
    const listed = await writeAt($, link, { op: 'set', data: { updatedAt: new Date(now).toISOString() } }, team.cache, member)
    if (!listed.startsWith('written')) return listed
    team.listed.add(at.page.slug)
  }
  const wrote = await writeAt($, link, change, team.cache, path)
  if (!wrote.startsWith('written')) return wrote
  team.wrote.add(path)
  // The project's look goes with it.
  const synced = await syncLooks($, at, link, team, team.member.id, project, looks)
  return synced.startsWith('failed') ? synced : wrote
}

// Makes a project's look on the team page what it is on the own page: each
// document there written where it changed, and taken back where the own page
// has none (or it stays home). What the team page holds is kept per run, a
// document's text or '' for none, so each is written or checked once until
// the switch is read again.
async function syncLooks(
  $: PageDollar,
  at: { server: string; page: { slug: string } },
  link: string,
  team: TeamState,
  member: string,
  project: string,
  looks: Looks,
): Promise<string> {
  for (const kind of ['projects', 'brands'] as const) {
    if (kind === 'brands' && looks.unread === true) continue
    const doc = looks[kind]
    const path = `people/${member}/${kind}/${project}`
    const key = `${at.page.slug} ${path}`
    const text = doc === undefined ? '' : JSON.stringify(doc)
    if (team.copied.get(key) === text) continue
    const done =
      doc === undefined
        ? await takeBack($, at, link, team.cache, path)
        : await writeAt($, link, { op: 'set', data: doc }, team.cache, path)
    if (done.startsWith('failed') || done.startsWith('kept')) return done
    team.copied.set(key, text)
    if (doc !== undefined) team.shared.add(project)
  }
  return 'written'
}

// Deletes a document from a page where it is there; answers how it went.
async function takeBack(
  $: PageDollar,
  at: { server: string; page: { slug: string } },
  link: string,
  cache: PageCache,
  path: string,
): Promise<string> {
  const got = await $.mcp.call(at.server, 'db_get', { slug: at.page.slug, path })
  if (got.isError) return `failed: db_get on ${at.server} refused: ${textOf(got).slice(0, 200)}`
  if (/"exists"\s*:\s*false/.test(textOf(got))) return `gone: ${path}`
  const gone = await writeAt($, link, { op: 'delete' }, cache, path)
  return gone.startsWith('written') || (await clearedAt($, at, path)) ? `gone: ${path}` : gone
}

// ---- a project's own logo and color ------------------------------------------

// What a thread finds of its project's look in the repo it works in: a small
// logo as a data URL, a brand color as #rrggbb, and the repo folder they came
// from, and how strong the find is (see brandIn), so a stronger find from
// another repo can replace it. The page shows them over the picker's choice.
export type Brand = { logo?: string; color?: string; from: string; score: number }

// Where a repo usually keeps its logo or favicon, most specific first. Only
// SVG and PNG: the page shows them in an <img>, where an SVG runs no script.
// A logo larger than this is left out: it rides in one page document.
export const LOGO_MAX = 24 * 1024
const STYLE_MAX = 256 * 1024

// A color as #rrggbb, from #rgb or #rrggbb; anything else is no color.
export const hexColor = (raw: unknown): string | undefined => {
  if (typeof raw !== 'string') return undefined
  const m = /^\s*#([0-9a-f]{3}|[0-9a-f]{6})\s*$/i.exec(raw)
  if (m === null) return undefined
  const h = m[1]!.toLowerCase()
  return '#' + (h.length === 3 ? [...h].map(c => c + c).join('') : h)
}

// A color shows on the page where it stands apart from both themes' grounds
// (white and near-black, and their tiles): a toolbar's white or black, or a
// faint hover tint, does not. The page applies the same test.
const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map(i => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const GROUNDS = ['#ffffff', '#f4f3f0', '#0e0e0e', '#1a1a1a']
export const colorShows = (hex: string): boolean =>
  GROUNDS.every(g => {
    const [x, y] = [luminance(hex), luminance(g)]
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) >= 1.8
  })

// The bodies of a stylesheet's top-level rules for the default theme: a
// selector list of :root, html or body alone, or @theme, outside any @media,
// @supports or other block; comments left out, nested rules cut away.
const DEFAULT_SELECTOR = /^(?:@theme(?:\s+[a-z-]+)?|(?::root|html|body)(?:\s*,\s*(?::root|html|body))*)$/
export const defaultBlocks = (css: string): string[] => {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: string[] = []
  // Each open block: whether it is a default one, and its own text so far.
  const open: { isDefault: boolean; text: string }[] = []
  let since = 0
  for (let i = 0; i < plain.length; i++) {
    const ch = plain[i]
    if (ch === '{') {
      const head = plain.slice(since, i).replace(/^[\s\S]*[;{}]/, '').trim()
      const isDefault = open.length === 0 && DEFAULT_SELECTOR.test(head)
      if (open.length > 0) open[open.length - 1]!.text += plain.slice(since, i).replace(/[^;{}]*$/, '')
      open.push({ isDefault, text: '' })
      since = i + 1
    } else if (ch === '}') {
      const block = open.pop()
      if (block !== undefined) {
        block.text += plain.slice(since, i)
        if (block.isDefault) out.push(block.text)
      }
      since = i + 1
    }
  }
  return out
}

// The brand color a stylesheet's default theme names: in its :root, html,
// body or @theme blocks, comments left out, --brand, then --primary, then
// --accent (with or without color- or -color). A name the default theme sets
// to something other than hex counts as unset; another theme's is never used.
export const styleColor = (css: string): string | undefined => {
  const blocks = defaultBlocks(css)
  // The cascade: the last declaration of a name in the default theme wins.
  const all = blocks.join(';')
  for (const name of ['brand', 'primary', 'accent']) {
    const decl = new RegExp(`--(?:color-)?${name}(?:-color)?\\s*:\\s*([^;}]*)`, 'g')
    const last = [...all.matchAll(decl)].at(-1)
    if (last === undefined) continue
    const c = hexColor(last[1]!.replace(/!important/i, ''))
    if (c !== undefined && colorShows(c)) return c
  }
  return undefined
}

// The brand color a page's own <style> elements name, read as one stylesheet:
// those for every medium only, so a dark or print theme's block is no default.
export const pageStyleColor = (html: string): string | undefined => {
  const css: string[] = []
  for (const m of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi)) {
    const media = /\smedia\s*=\s*["']?([^"'>]*)/i.exec(m[1]!)?.[1]?.trim().toLowerCase() ?? ''
    if (media === '' || media === 'all' || media === 'screen') css.push(m[2]!)
  }
  return css.length === 0 ? undefined : styleColor(css.join('\n'))
}

// The icons a page links to (<link rel="icon" href="…">, apple-touch-icon
// too), as paths beside the page: a local SVG or PNG only, never a URL, an
// absolute path or one that climbs out with "..".
export const pageIcons = (html: string): string[] => {
  const out: string[] = []
  for (const m of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0]
    const rel = /\srel\s*=\s*["']?([^"'>]*)/i.exec(tag)?.[1]?.toLowerCase() ?? ''
    if (!/(^|\s)(icon|apple-touch-icon)(\s|$)/.test(rel)) continue
    const href = (/\shref\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? '').replace(/^\.\//, '').replace(/[?#].*$/, '')
    if (!/^[A-Za-z0-9_][A-Za-z0-9_./-]*\.(svg|png)$/i.test(href) || href.split('/').includes('..')) continue
    out.push(href)
  }
  return [...new Set(out)].slice(0, 8)
}

// What finding a brand reads of the file system.
type BrandDollar = Pick<EngineInterface, 'fs' | 'env'>

// The thread's folder as it really is, for keeping reads inside it.
async function homeOf($: BrandDollar): Promise<string | undefined> {
  return (await $.fs.stat('.', { resolve: true }).catch(() => undefined))?.realPath
}

// A file to read: no link, and landing inside the thread's folder, so a repo
// can't point a logo at a file elsewhere on the machine.
async function isFile($: BrandDollar, path: string, max: number): Promise<boolean> {
  const st = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
  if (st === undefined || st.isLink || st.kind !== 'file' || st.size <= 0 || st.size > max) return false
  const home = await homeOf($)
  const real = st.realPath?.replace(/\\/g, '/')
  const base = home?.replace(/\\/g, '/').replace(/\/$/, '')
  return real !== undefined && base !== undefined && real.startsWith(base + '/')
}

const PNG_SIGNATURE = 'iVBORw0KGgo'

// A logo file as a data URL, or nothing where it isn't what its name says.
async function logoOf($: BrandDollar, path: string): Promise<string | undefined> {
  if (!(await isFile($, path, LOGO_MAX))) return undefined
  const { base64 } = await $.fs.read(path, { as: 'bytes' })
  if (/\.png$/i.test(path))
    return base64.startsWith(PNG_SIGNATURE) ? `data:image/png;base64,${base64}` : undefined
  const text = await $.fs.read(path)
  return /<svg[\s>]/i.test(text) ? `data:image/svg+xml;base64,${base64}` : undefined
}

// A path in a folder, with no ./ before one in the thread's own.
const joinPath = (root: string, path: string): string => (root === '.' ? path : `${root}/${path}`)

// Folders a search never enters: built output, dependencies, tests and their
// fixtures, and hidden ones (but .github).
const SKIP_DIRS = new Set([
  'node_modules', 'bower_components', 'vendor', 'dist', 'build', 'out', 'target', 'coverage', 'tmp',
  'test', 'tests', '__tests__', 'spec', 'fixtures', '__fixtures__', 'e2e', '__snapshots__', 'examples',
  'venv', 'site-packages', '__pycache__', 'Pods', 'DerivedData', 'third_party', 'third-party', 'external', 'deps',
  // Other companies' logos, kept for a list of them.
  'integrations', 'partners', 'providers', 'sponsors', 'customers', 'clients',
])
// Folders of a docs site, a demo or a playground: their theme is seldom the
// app's, so a file there counts as this many folders deeper.
const SIDE_DIRS = /^(docs?|website|storybook|storybook-static|_site|demos?|playground|sandbox|stories)$/i
const SIDE_DEPTH = 3
// How far a search goes: folders deep, folders read, files kept (only those
// that can hold a logo or a color count).
const WALK_DEPTH = 5
const WALK_DIRS = 300
const WALK_FILES = 4000
// Only a file that can be a logo, a stylesheet, a page or a manifest is kept
// and counted, so a large set of UI icons doesn't use up the search.
const isCandidate = (name: string): boolean =>
  /\.(css|scss|html?|webmanifest)$|^manifest\.json$/i.test(name) || logoKind(name) !== undefined

// A repo's files that can hold a logo or a color, folder by folder, shallow
// ones first, each folder's by name: paths from the thread's folder, with
// their depth below the repo (a docs or demo folder's counting deeper). A folder that is a repo of its own (a submodule,
// a nested clone) is another project's, and is left out.
async function walk($: BrandDollar, repo: string): Promise<{ path: string; name: string; depth: number }[]> {
  const files: { path: string; name: string; depth: number }[] = []
  // depth: folders below the repo; rank: that, with a side folder's extra.
  const queue: { dir: string; depth: number; rank: number }[] = [{ dir: repo, depth: 0, rank: 0 }]
  for (let read = 0; queue.length > 0 && read < WALK_DIRS && files.length < WALK_FILES; read++) {
    const { dir, depth, rank } = queue.shift()!
    const entries = [...(await $.fs.list(dir).catch(() => []))].sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
    if (depth > 0 && entries.some(e => e.name === '.git')) continue
    for (const e of entries) {
      if (e.isLink) continue
      if (e.kind === 'file' && isCandidate(e.name)) files.push({ path: joinPath(dir, e.name), name: e.name, depth: rank })
      else if (e.kind === 'dir' && depth + 1 <= WALK_DEPTH && !SKIP_DIRS.has(e.name) && (!e.name.startsWith('.') || e.name === '.github'))
        queue.push({ dir: joinPath(dir, e.name), depth: depth + 1, rank: rank + 1 + (SIDE_DIRS.test(e.name) ? SIDE_DEPTH : 0) })
    }
  }
  return files.slice(0, WALK_FILES)
}

// What a file's name says it is: 0 a logo (logo as a word of its name), 1 a
// brand mark, 2 an app or site icon (icon, favicon, app-icon or
// apple-touch-icon, a size after it at most); undefined for any other, such as
// a UI icon (logout.svg, icon-close.svg) or another company's sign-in logo.
// Within a kind the plain name comes first, and a variant for another ground
// (logo-white, logo-dark, logo-mono) after the rest.
const OTHERS = /(^|[-_.])(google|github|gitlab|facebook|twitter|linkedin|microsoft|apple(?!-touch-icon)|slack|discord|stripe|paypal|jira|atlassian)([-_.]|$)/
const VARIANT = /(^|[-_.])(white|dark|light|inverse|inverted|mono|monochrome|black|negative|reversed|alt|outline)([-_.]|$)/
const VARIANT_LAST = 100
export const logoKind = (name: string): number | undefined => {
  const m = /^(.*)\.(svg|png)$/i.exec(name)
  if (m === null) return undefined
  const base = m[1]!.toLowerCase()
  if (OTHERS.test(base)) return undefined
  const kind = /(^|[-_.])logos?([-_.]|$)/.test(base) ? 0
    : /(^|[-_.])(brand|brandmark|logomark|wordmark)([-_.]|$)/.test(base) ? 1
    : /^(favicon|apple-touch-icon|app-?icon|icon)([-_.]?\d+(x\d+)?)?$/.test(base) ? 2
    : undefined
  if (kind === undefined) return undefined
  const plain = /^(logo|brand|favicon|icon)$/.test(base)
  // A variant comes after every other of its kind, however deep.
  return kind + (plain ? 0 : 0.25) + (VARIANT.test(base) ? VARIANT_LAST : 0)
}

// A name for another theme (dark, light, print, high contrast) comes last.
const styleRank = (name: string): number =>
  /(^|[-_.])(dark|light|night|print|contrast|hc)([-_.]|$)/i.test(name) ? 4
    : /^_?(globals?|tokens?|theme|variables|vars|colou?rs|brand)\b/i.test(name) ? 0
    : /^_?(index|app|main|styles?|site|base)\b/i.test(name) ? 1
    : 2

const isManifest = (name: string): boolean => /\.webmanifest$/i.test(name) || /^manifest\.json$/i.test(name)

// The color one file names, by its kind; a read that fails names none.
async function colorOf($: BrandDollar, path: string, kind: 'css' | 'html' | 'manifest'): Promise<string | undefined> {
  if (!(await isFile($, path, STYLE_MAX).catch(() => false))) return undefined
  const text = await $.fs.read(path).catch(() => '')
  // SCSS and LESS comment a line with //, which a URL's :// is not.
  // Block comments go first, so a // inside one doesn't cut its end away.
  if (kind === 'css')
    return styleColor(/\.(scss|less)$/i.test(path) ? text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'(])\/\/[^\n]*/g, '$1') : text)
  if (kind === 'html') return pageStyleColor(text)
  try {
    const c = hexColor((JSON.parse(text) as { theme_color?: unknown }).theme_color)
    return c !== undefined && colorShows(c) ? c : undefined
  } catch {
    return undefined
  }
}

// A repo's logo and brand color, each the best its files offer, wherever they
// keep them: the logo a file named for it (logo, then brand or mark, then an
// app icon; SVG before PNG; shallow before deep), else an icon one of its pages
// links to; the color a stylesheet's or a page's own <style>'s default theme
// (shallow first, a theme-named stylesheet first among them), else a web
// manifest's theme_color, which is often the toolbar's ground.
async function brandIn($: BrandDollar, repo: string): Promise<{ logo?: string; color?: string; score: number }> {
  const files = await walk($, repo)
  let logo: string | undefined
  let logoScore = 0
  // A weaker kind of name counts as a folder deeper: a favicon at the top
  // beats a logo three folders down.
  const logos = files
    .map(f => ({ f, kind: logoKind(f.name) }))
    .filter((x): x is { f: (typeof files)[number]; kind: number } => x.kind !== undefined)
    .sort((x, y) => x.f.depth + x.kind - (y.f.depth + y.kind) || Number(/\.png$/i.test(x.f.name)) - Number(/\.png$/i.test(y.f.name)) || x.kind - y.kind)
    .slice(0, 30)
  for (const { f, kind } of logos) {
    logo = await logoOf($, f.path).catch(() => undefined)
    if (logo !== undefined) {
      logoScore = 3 - Math.floor(kind % VARIANT_LAST)
      break
    }
  }
  const pages = files.filter(f => /\.html?$/i.test(f.name)).sort((x, y) => x.depth - y.depth || Number(y.name === 'index.html') - Number(x.name === 'index.html')).slice(0, 10)
  for (const page of logo === undefined ? pages : []) {
    if (!(await isFile($, page.path, STYLE_MAX).catch(() => false))) continue
    const dir = page.path.includes('/') ? page.path.slice(0, page.path.lastIndexOf('/')) : '.'
    for (const icon of pageIcons(await $.fs.read(page.path).catch(() => ''))) {
      logo = await logoOf($, joinPath(dir, icon)).catch(() => undefined)
      if (logo !== undefined) break
    }
    if (logo !== undefined) {
      logoScore = 1
      break
    }
  }
  const styles = [
    ...files.filter(f => /\.(css|scss)$/i.test(f.name)).map(f => ({ f, kind: 'css' as const, rank: styleRank(f.name) })),
    ...pages.map(f => ({ f, kind: 'html' as const, rank: 3 })),
  ]
    // A theme-named stylesheet outweighs one folder's depth.
    .sort((x, y) => (x.rank === 4 ? 1 : 0) - (y.rank === 4 ? 1 : 0) || x.f.depth + x.rank * 0.6 - (y.f.depth + y.rank * 0.6))
    .slice(0, 40)
  let color: string | undefined
  let colorScore = 0
  for (const { f, kind } of styles) {
    color = await colorOf($, f.path, kind)
    if (color !== undefined) {
      colorScore = kind === 'css' ? 2 : 1.5
      break
    }
  }
  for (const f of color === undefined ? files.filter(f => isManifest(f.name)).slice(0, 10) : []) {
    color = await colorOf($, f.path, 'manifest')
    if (color !== undefined) {
      colorScore = 1
      break
    }
  }
  return { ...(logo === undefined ? {} : { logo }), ...(color === undefined ? {} : { color }), score: logoScore + colorScore }
}

// The repos a thread works in: its folder, then each folder in it that is a
// git repo (a cloud thread clones its repos side by side), by name.
async function reposOf($: BrandDollar): Promise<string[]> {
  const entries = await $.fs.list('.').catch(() => [])
  const dirs = entries
    .filter(e => e.kind === 'dir' && !e.name.startsWith('.'))
    .map(e => e.name)
    .sort()
    .slice(0, 40)
  const repos: string[] = []
  for (const d of dirs) if (await $.fs.exists(`${d}/.git`).catch(() => false)) repos.push(d)
  return ['.', ...repos]
}

// The repo the thread's folder is or sits in (a thread started in a
// monorepo's app folder): its own .git, or one in a folder above it, a few
// levels up but never the user's home folder or one above it, so a dotfiles
// repo in the home folder doesn't make a folder of personal files a repo.
// Only the existence of .git is asked; nothing above is read. Answers the
// path from that repo's folder down to the thread's, its first part the repo's
// name, or undefined where there is none.
async function repoAbove($: BrandDollar, home: string): Promise<string | undefined> {
  const parts = home.split('/').filter(x => x !== '')
  const user = ((await $.env.get('HOME').catch(() => undefined)) ?? (await $.env.get('USERPROFILE').catch(() => undefined)) ?? '')
    .replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()
  for (let up = 0; up <= 6 && up < parts.length; up++) {
    const at = parts.slice(0, parts.length - up)
    const path = (home.startsWith('/') ? '/' : '') + at.join('/')
    const low = path.toLowerCase()
    if (user !== '' && (low === user || user.startsWith(low + '/'))) return undefined
    if (await $.fs.exists(`${'../'.repeat(up)}.git`).catch(() => false)) return parts.slice(parts.length - up - 1).join('/')
  }
  return undefined
}

// The repo with the strongest find gives its logo and color, each searched
// for through the whole repo: a logo-named file and a stylesheet's color
// count for more than an icon, a page's own <style> or a manifest, so a
// backend repo's docs favicon doesn't stand in for the app's brand. Ties go
// to the first by name. Only git repos are searched: the thread's folder where
// it is one or sits inside one, and each repo in it; a plain folder of
// personal files never is.
export async function findBrand($: BrandDollar): Promise<Brand | undefined> {
  // A repo is named by its own folder's name, the thread's folder too, so two
  // threads in the same repo agree and two in different repos don't.
  const home = (await homeOf($))?.replace(/\\/g, '/').replace(/\/$/, '') ?? ''
  const homeName = home.slice(home.lastIndexOf('/') + 1) || '.'
  // Inside a repo, the thread's folder is named from that repo down (acme/apps/web).
  const ownRepo = await repoAbove($, home)
  let best: { from: string; logo?: string; color?: string; score: number } | undefined
  for (const repo of await reposOf($)) {
    if (repo === '.' && ownRepo === undefined) continue
    const found = await brandIn($, repo)
    if (found.score > 0 && (best === undefined || found.score > best.score)) best = { from: repo === '.' ? (ownRepo ?? homeName) : repo, ...found }
  }
  return best
}

// Two finds come from the same repo where their names start alike: a find
// from before 0.3.19 names the repo's app folder (shop/web), and is replaced.
const sameRepo = (a: string | undefined, b: string): boolean => a !== undefined && a.split('/')[0] === b.split('/')[0]

// How strong a stored find is. A find from before 0.3.24 kept no score: it
// counts as the least its fields can score, 1 for a logo and 1 for a color,
// so a manifest color alone doesn't replace an established logo and color.
const storedScore = (text: string): { score: number; kept: boolean } => {
  const at = /"score"\s*:\s*(\d+(?:\.\d+)?)/.exec(text)
  if (at !== null) return { score: Number(at[1]), kept: true }
  return { score: Number(/"logo"\s*:\s*"/.test(text)) + Number(/"color"\s*:\s*"/.test(text)), kept: false }
}

// Whether a thread's find replaces the project's stored document: a document
// that names no repo was not written by a thread (set by hand) and stays; one
// from the same repo is the same find again, or newer; one from another repo
// gives way only to a stronger find, so two repos of equal strength don't take
// turns over it. ownFolder is the thread's own folder: a find an earlier build
// made there, before scores were kept, is replaced too, but a scored find from
// a repo that happens to share the folder's name is compared like any other.
export const replacesStored = (stored: string, brand: Brand, ownFolder: string): boolean => {
  const from = storedFrom(stored)
  if (from === undefined) return false
  const { score, kept } = storedScore(stored)
  return sameRepo(from, brand.from) || (!kept && sameRepo(from, ownFolder)) || brand.score > score
}

// The repo folder a stored brand document names, as db_get gives it.
const storedFrom = (text: string): string | undefined => {
  const at = /"from"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text)
  try {
    return at === null ? undefined : (JSON.parse(at[1]!) as string)
  } catch {
    return undefined
  }
}

// A project's brand document on the page: one per project, the last thread's find.
const brandDocPath = (project: string): string => `brands/${project}`

// One write to a session's document: the whole document at a checklist
// update, or the fields that changed (a wait begun or ended) between them.
// A change is an update, which the artifacts server refuses where the document
// is gone (cleared from the page): a wait never brings a cleared card back.
type PageChange =
  | { op: 'set'; data: PageDoc | (Brand & { updatedAt: string }) | { updatedAt: string } | Record<string, unknown> }
  | { op: 'update'; data: Record<string, unknown> }
  | { op: 'delete' }

// The page setting: the option, else the environment variable. An
// environment the host won't read counts as unset.
async function pageSettingOf($: Pick<EngineInterface, 'env'>, option: string): Promise<string> {
  const setting = option !== '' ? option : ((await $.env.get('TASK_PROGRESS_PAGE').catch(() => undefined)) ?? '')
  return setting.trim()
}

// The page link for a project.
async function pageLinkOf($: Pick<EngineInterface, 'env'>, option: string, project: string | undefined): Promise<string> {
  return pageFor(await pageSettingOf($, option), project)
}

// Writes one update to the live page; answers how it went, in a few words.
// With `replaces`, a document already stored is written over only where it
// says yes to that document's text.
async function writePage(
  $: PageDollar,
  change: PageChange,
  option: string,
  project: string | undefined,
  cache: PageCache,
  docPath?: string,
  replaces?: (stored: string) => boolean,
): Promise<string> {
  const link = await pageLinkOf($, option, project)
  if (link === '') return 'off'
  return writeAt($, link, change, cache, docPath ?? pageDocPath(await $.session.id()), replaces)
}

// The artifacts server and the page's id for a link, the id looked up once
// and kept in the cache; or why not, in a few words.
async function pageAt(
  $: PageDollar,
  link: string,
  cache: PageCache,
): Promise<{ server: string; page: NonNullable<PageCache['page']> } | string> {
  let server = pickPageServer((await $.tool.list()).map(t => t.name))
  // A deferred server's tools may be missing from the list: ask for it by name.
  if (server === undefined) {
    const joined = await $.mcp.connect('claude-artifacts')
    if (!joined.isConnected) return `failed: no artifacts server (${joined.message})`
    server = joined.server
  }
  // db_get takes the artifact's id only, so a link is looked up once.
  if (cache.page === undefined || cache.page.link !== link) {
    const raw = pageSlug(link)
    if (UUID.test(raw)) cache.page = { link, slug: raw }
    else {
      const got = await $.mcp.call(server, 'get_artifact', { slug: raw })
      const slug = got.isError ? undefined : SLUG_FIELD.exec(textOf(got))?.[1]
      if (slug === undefined)
        return `failed: get_artifact on ${server} gave no id for ${raw}: ${textOf(got).slice(0, 200)}`
      cache.page = { link, slug }
    }
  }
  return { server, page: cache.page }
}

// Writes one change to one document of the page at a link. New documents given
// `beside` it go in the same call, which commits all or none.
async function writeAt(
  $: PageDollar,
  link: string,
  change: PageChange,
  cache: PageCache,
  path: string,
  replaces?: (stored: string) => boolean,
  beside: readonly (readonly [path: string, doc: PageDoc])[] = [],
): Promise<string> {
  const at = await pageAt($, link, cache)
  if (typeof at === 'string') return at
  const { server, page } = at
  let extra = beside
  const { slug } = page
  const write = (ifVersion: number | undefined) =>
    $.mcp.call(server, 'db_write', {
      slug,
      ops: [
        { op: change.op, path, ...('data' in change ? { data: change.data } : {}), ...(ifVersion === undefined ? {} : { ifVersion }) },
        ...extra.map(([to, data]) => ({ op: 'set', path: to, data })),
      ],
      ...(page.sharedLive === undefined ? {} : { shared_live: page.sharedLive }),
    })
  let wrote = await write((await read($, pageVersion))[path])
  // A shared page takes writes only when they name how it is shared, as the
  // refusal says; one that names no mode drops what was sent, since the page
  // may have been unshared.
  if (wrote.isError && /shared_live/.test(textOf(wrote))) {
    page.sharedLive = SHARED_MODE.exec(textOf(wrote))?.[1]
    wrote = await write((await read($, pageVersion))[path])
  }
  // A version this session doesn't know (a reload, or a first write over an
  // earlier run's document): read the one stored and write once more.
  if (wrote.isError) {
    const got = await $.mcp.call(server, 'db_get', { slug, path })
    if (replaces !== undefined && !got.isError && /"exists"\s*:\s*true/.test(textOf(got)) && !replaces(textOf(got)))
      return `kept: ${path} holds another find`
    // One already there went through in a call whose answer was lost.
    const missing: (typeof beside)[number][] = []
    for (const one of extra) {
      const there = await $.mcp.call(server, 'db_get', { slug, path: one[0] })
      if (there.isError || /"exists"\s*:\s*false/.test(textOf(there))) missing.push(one)
    }
    extra = missing
    wrote = await write(got.isError ? undefined : versionIn(textOf(got)))
  }
  const version = wrote.isError ? undefined : versionIn(textOf(wrote))
  await update($, pageVersion, v => {
    const { [path]: _, ...rest } = v
    return version === undefined ? rest : { ...rest, [path]: version }
  })
  return wrote.isError
    ? `failed: db_write on ${server} refused: ${textOf(wrote).slice(0, 200)}`
    : `written to ${path} on ${server}`
}

// What the page holds at a path: its document (none where it has none, or one
// this mod didn't write), or why it could not be read.
async function storedPage(
  $: PageDollar,
  link: string,
  cache: PageCache,
  path: string,
): Promise<{ exists: boolean; doc?: PageDoc } | string> {
  const at = await pageAt($, link, cache)
  if (typeof at === 'string') return at
  const got = await $.mcp.call(at.server, 'db_get', { slug: at.page.slug, path })
  if (got.isError) return `failed: db_get on ${at.server} refused: ${textOf(got).slice(0, 200)}`
  const doc = keptDoc(storedDoc(textOf(got)))
  return { exists: !/"exists"\s*:\s*false/.test(textOf(got)), ...(doc === undefined ? {} : { doc }) }
}

const bump = (was: Activity | undefined, tool: string, at: number): Activity => ({
  tool,
  calls: (was?.calls ?? 0) + 1,
  at,
})

// The task a loop is working on: the last one it set to in_progress. On a tie the
// later one in the list wins. A checklist step in progress wins over a task-list
// task: a thread that has both (a cloud project thread) shows only the checklist.
const currentTaskOf = (m: Model, loop: string): string | undefined => {
  const open = m.tasks.filter(t => (t.agentId ?? MAIN) === loop && t.status === 'in_progress')
  const steps = open.filter(t => t.id.startsWith(`check:${loop}:`))
  let best: TaskNode | undefined
  for (const t of steps.length > 0 ? steps : open) {
    if (best === undefined || (t.startedAt ?? t.createdAt) >= (best.startedAt ?? best.createdAt))
      best = t
  }
  return best?.id
}

// ---- the tree and its measure ----------------------------------------------

type Node =
  | { kind: 'task'; task: TaskNode; children: Node[]; at: number }
  | { kind: 'agent'; agent: AgentNode; children: Node[]; at: number }

type Measure = { done: number; total: number; count: number; doneCount: number }
const ZERO: Measure = { done: 0, total: 0, count: 0, doneCount: 0 }
const plus = (a: Measure, b: Measure): Measure => ({
  done: a.done + b.done,
  total: a.total + b.total,
  count: a.count + b.count,
  doneCount: a.doneCount + b.doneCount,
})

const byTime = (a: Node, b: Node) => a.at - b.at

const buildTree = (m: Model): Node[] => {
  const known = new Set(m.agents.map(a => a.id))
  // An agent whose spawn the mod never saw (it loaded mid-session) still gets a node.
  const ghosts: AgentNode[] = []
  for (const t of m.tasks) {
    if (t.agentId !== undefined && !known.has(t.agentId) && !ghosts.some(a => a.id === t.agentId)) {
      ghosts.push({
        id: t.agentId,
        description: `agent ${t.agentId.slice(0, 8)}`,
        subagentType: 'unknown',
        status: 'running',
        startedAt: t.createdAt,
      })
    }
  }
  const agents = [...m.agents, ...ghosts]

  // Every node, by key, in the order the model holds them.
  const nodes = new Map<string, Node>()
  for (const t of m.tasks)
    if (!nodes.has(`t:${t.id}`))
      nodes.set(`t:${t.id}`, { kind: 'task', task: t, children: [], at: t.createdAt })
  for (const a of agents)
    if (!nodes.has(`a:${a.id}`))
      nodes.set(`a:${a.id}`, { kind: 'agent', agent: a, children: [], at: a.startedAt })

  // Where each node hangs: a task under its parent task, else under the agent that
  // made it; an agent under the task it was spawned for, else under its spawner.
  const parentKey = (key: string, n: Node): string | undefined => {
    const has = (k: string) => k !== key && nodes.has(k)
    if (n.kind === 'task') {
      const t = n.task
      if (t.parentTask !== undefined && has(`t:${t.parentTask}`)) return `t:${t.parentTask}`
      if (t.agentId !== undefined && has(`a:${t.agentId}`)) return `a:${t.agentId}`
      return undefined
    }
    const a = n.agent
    if (a.parentTask !== undefined && has(`t:${a.parentTask}`)) return `t:${a.parentTask}`
    if (a.parentAgentId !== undefined && has(`a:${a.parentAgentId}`)) return `a:${a.parentAgentId}`
    return undefined
  }
  const parent = new Map<string, string | undefined>()
  for (const [key, n] of nodes) parent.set(key, parentKey(key, n))

  // A loop of parents (A under B under A) would hide all of its members: cut each
  // loop at its earliest node, which then stands as a root.
  const order = [...nodes.keys()]
  const settled = new Set<string>()
  for (const start of order) {
    const path: string[] = []
    const onPath = new Set<string>()
    let key: string | undefined = start
    while (key !== undefined && !settled.has(key) && !onPath.has(key)) {
      path.push(key)
      onPath.add(key)
      key = parent.get(key)
    }
    if (key !== undefined && onPath.has(key)) {
      const loop = path.slice(path.indexOf(key))
      const first = loop.reduce((best, k) => {
        const a = nodes.get(k)!.at
        const b = nodes.get(best)!.at
        return a < b || (a === b && order.indexOf(k) < order.indexOf(best)) ? k : best
      })
      parent.set(first, undefined)
    }
    for (const k of path) settled.add(k)
  }

  const roots: Node[] = []
  for (const [key, n] of nodes) {
    const p = parent.get(key)
    if (p === undefined) roots.push(n)
    else nodes.get(p)!.children.push(n)
  }
  for (const n of nodes.values()) n.children.sort(byTime)
  return roots.sort(byTime)
}

const measure = (n: Node): Measure => {
  const below = n.children.map(measure).reduce(plus, ZERO)
  if (n.kind === 'task') {
    const w = n.task.weight ?? 1
    if (n.children.length === 0) {
      const isDone = n.task.status === 'completed'
      return { done: isDone ? w : 0, total: w, count: 1, doneCount: isDone ? 1 : 0 }
    }
    // A parent closes everything beneath it; otherwise it is as far as they are,
    // scaled to its own weight among its siblings.
    if (n.task.status === 'completed')
      return { done: w, total: w, count: below.count, doneCount: below.count }
    const share = below.total > 0 ? below.done / below.total : 0
    return { done: w * share, total: w, count: below.count, doneCount: below.doneCount }
  }
  // An agent with no tasks of its own is a unit of work, but not a task: it weighs 1
  // and is not counted. Once it ended, however it ended, nothing is left to do there.
  if (n.children.length === 0) {
    const isOver = n.agent.status !== 'running'
    return { done: isOver ? 1 : 0, total: 1, count: 0, doneCount: 0 }
  }
  if (n.agent.status === 'completed')
    return { done: below.total, total: below.total, count: below.count, doneCount: below.count }
  return below
}

// The parts beneath a node, as a step's count on the card: every task with no
// sub-tasks (agents under it or not), and every agent as one part, whatever
// tasks of its own it made, done once it ended. A completed task closes all
// beneath it. The node itself is not one of its parts, and a node with nothing
// beneath it has none.
type Units = { done: number; total: number }
const units = (n: Node): Units => {
  const add = (a: Units, b: Units): Units => ({ done: a.done + b.done, total: a.total + b.total })
  const below = (c: Node, shut: boolean): Units =>
    c.children.map(k => leaves(k, shut)).reduce(add, { done: 0, total: 0 })
  const leaves = (c: Node, closed: boolean): Units => {
    if (c.kind === 'agent') return { done: closed || c.agent.status !== 'running' ? 1 : 0, total: 1 }
    const shut = closed || c.task.status === 'completed'
    // An agent beneath a task does not make it a parent: the task is still a part.
    const own = c.children.some(k => k.kind === 'task') ? { done: 0, total: 0 } : { done: shut ? 1 : 0, total: 1 }
    return add(own, below(c, shut))
  }
  if (n.children.length === 0) return { done: 0, total: 0 }
  if (n.kind === 'agent') return leaves(n, false)
  return below(n, n.task.status === 'completed')
}

type Row = { depth: number; node: Node; m: Measure }

const flatten = (nodes: Node[], depth: number, hide: boolean, out: Row[]): void => {
  for (const node of nodes) {
    const isDone =
      node.kind === 'task' ? node.task.status === 'completed' : node.agent.status === 'completed'
    if (hide && isDone) continue
    out.push({ depth, node, m: measure(node) })
    flatten(node.children, depth + 1, hide, out)
  }
}

const fit = (text: string, width: number): string => {
  const room = Math.max(4, width)
  return text.length <= room ? text : `${text.slice(0, room - 1)}…`
}

const percent = (m: Measure): number => (m.total > 0 ? Math.round((100 * m.done) / m.total) : 0)

const agentsRunning = (m: Model): number => m.agents.filter(a => a.status === 'running').length

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

// A bar's figure: done/total tasks, or a percentage where only agents lie beneath.
const figure = (m: Measure): string => (m.count > 0 ? `${m.doneCount}/${m.count}` : `${percent(m)}%`)

const USAGE = 'Usage: /task-progress [open | close | clear]'

// ---- the mod ---------------------------------------------------------------

// The pane opens the first time its session has something to show (a task, a
// checklist step or a subagent), so a session that plans nothing, such as a
// project's coordinator, gets no empty pane. It opens by itself once a run,
// as it did at the start (which a /clear doesn't run again), so a pane the
// person closed stays closed.
type PaneState = { auto: boolean; opened: boolean }

async function openOnWork(
  $: Pick<EngineInterface, 'ui' | 'state'>,
  pane: PaneState,
  now?: Model,
): Promise<void> {
  if (!pane.auto || pane.opened) return
  const m = now ?? (await read($, model))
  if (m.tasks.length === 0 && m.agents.length === 0) return
  pane.opened = true
  await $.ui.open({ id: PANE, title: TITLE }).catch(() => undefined)
}

// Every change to the tree goes through here, so whatever first gives a
// session something to show opens its pane.
async function updateModel(
  $: Pick<EngineInterface, 'ui' | 'state' | 'session'>,
  pane: PaneState,
  fn: (m: Model) => Model,
): Promise<void> {
  const m = await update($, model, fn)
  await openOnWork($, pane, m).catch(() => undefined)
}

export const register: Register = (on, options) => {
  const flag = (name: string, fallback: boolean): boolean =>
    typeof options[name] === 'boolean' ? (options[name] as boolean) : fallback
  const autoOpen = flag('autoOpen', true)
  const pane: PaneState = { auto: autoOpen, opened: false }
  const nudge = flag('nudge', true)
  const band = flag('band', true)
  const activity = flag('activity', true)
  const card = flag('checklist', true)
  const stepFigures = flag('subtaskProgress', true)
  const livePageSetting = typeof options.livePage === 'string' ? options.livePage.trim() : ''
  const teamPageOption = typeof options.teamPage === 'string' ? options.teamPage.trim() : ''
  // The live page's writes, in order; its id once looked up; whether it is public.
  let pageWork: Promise<string> = Promise.resolve('off')
  const pageCache: PageCache = {}
  // Each session's repo logo and color: found once a run (null: none), being
  // sent, and sent (or kept another thread's).
  const brandFound = new Map<string, Brand | null>()
  const brandBusy = new Set<string>()
  const brandDone = new Map<string, true>()
  // The sessions whose transcript was read for their project's name, this run.
  const nameSought = new Set<string>()
  const nameFound = new Map<string, Project>()
  // What this run knows of each session's checklists on the page.
  type PageRun = {
    // What an earlier run left on the page is still to be read.
    isUnread: boolean
    // The run's first list, and how many took its place since.
    first?: { doc: PageDoc; isNew: boolean; isUntitled: boolean }
    lists: number
    // The list last sent, whether or not the page took it.
    last?: PageDoc
    // The number of the list the page holds, as far as this run knows: -1 is
    // one from before a restart. Only a write that went through changes it.
    holds?: number
    // Finished lists still to be kept, by path, each with its number. The one
    // the page holds is looked for before every write that would keep it: gone,
    // it was cleared there and is not brought back.
    owed: Map<string, { doc: PageDoc; list: number }>
    // The writes with finished lists in them refused in a row.
    refused: number
  }
  const pageRuns = new Map<string, PageRun>()
  // How the last page write went, as said on a call result.
  let reportedOutcome = ''
  // The sessions whose wait was held up to the transcript this turn: once a
  // turn, and not after an ask of the turn's own.
  const waitChecked = new Map<string, 'checked' | 'asked'>()
  // The sessions whose engine reported a hold in this run.
  const heldHere = new Set<string>()

  // Each turn of the main loop starts with its wait unchecked: its wake may
  // have reached the session where no hook heard it.
  on('turn.start', async (_, e, next) => {
    if (e.agentId === undefined) waitChecked.clear()
    return next(e)
  }).catch(($, e, next) => next(e))

  // Page writes go one after another, behind any still going.
  const queuePage = (work: () => Promise<string>): Promise<string> =>
    (pageWork = pageWork.then(
      () => work().catch((err: unknown) => `failed: ${err instanceof Error ? err.message : String(err)}`),
      () => 'failed',
    ))
  // The team page: what this run knows of it, its own queue of writes, the
  // last failure not yet followed by a write that went through, and the one
  // the checklist result last said. Its writes go one after another in a queue
  // of their own, so neither the checklist call nor the thread's own page ever
  // waits on them.
  const team = newTeamState()
  let teamWork: Promise<void> = Promise.resolve()
  let teamFailed = ''
  let teamReported = ''
  const queueTeam = (work: () => Promise<string>): void => {
    teamWork = teamWork.then(
      () =>
        work().then(
          outcome => {
            if (outcome.startsWith('failed')) teamFailed = outcome
            else if (outcome.startsWith('written')) teamFailed = ''
          },
          (err: unknown) => {
            teamFailed = `failed: ${err instanceof Error ? err.message : String(err)}`
          },
        ),
      () => undefined,
    )
  }

  // Its thread from the first wake that names one; and the person's own word
  // ends what the thread asked them.
  on('prompt.submit', async ($, e, next) => {
    if (PROJECT_TAG.test(e.text)) {
      const session = await $.session.id()
      await update(
        $,
        projectOf,
        v => {
          const learned = learnProject(v[session], e.text)
          return learned === v[session] || learned === undefined ? v : { ...v, [session]: learned }
        },
        { lasts: 'transcript' },
      )
    }
    const thread = threadIn(e.text)
    if (thread !== undefined) {
      const session = await $.session.id()
      await update($, threadOf, v => (v[session] === undefined ? { ...v, [session]: thread } : v), {
        lasts: 'transcript',
      })
    }
    if (fromPerson(e.text, e.origin.kind)) {
      try {
        const wrote = await changeWait($, w => ({ held: w.held }))
        if (wrote !== undefined)
          {
          void queuePage(async () => writePage($, wrote.change, (await ownLink($, livePageSetting, teamPageOption, team)), wrote.project, pageCache))
          queueTeam(async () => writeTeam($, wrote.change, (await ownLink($, livePageSetting, teamPageOption, team)), teamPageOption, wrote.project, pageCache, team))
        }
      } catch {
        // The wait stays shown until the next change.
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // A prompt the engine holds the session at (a permission prompt, above all)
  // is a wait while it lasts.
  on('session.state', async ($, e, next) => {
    try {
      const at = new Date(await $.clock.now()).toISOString()
      const by = e.status === 'waiting' ? HELD[e.waitingFor ?? ''] : undefined
      if (by !== undefined) heldHere.add(await $.session.id())
      const wrote = await changeWait($, w => {
        if (by === undefined) return { asked: w.asked }
        const held: Waiting = { ...by, since: at }
        return sameWait(w.held, held) ? w : { ...w, held }
      })
      if (wrote !== undefined)
        {
          void queuePage(async () => writePage($, wrote.change, (await ownLink($, livePageSetting, teamPageOption, team)), wrote.project, pageCache))
          queueTeam(async () => writeTeam($, wrote.change, (await ownLink($, livePageSetting, teamPageOption, team)), teamPageOption, wrote.project, pageCache, team))
        }
    } catch {
      // Only the page's wait is lost.
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'task-progress',
      description: 'Open the Progress pane; "clear" forgets the tree, "close" closes the pane',
    })
    // In the terminal alone the pane opens at the start, as it always has: it
    // waits there for a wide enough window, and no project chat runs there.
    // Elsewhere, and on a reload with work already kept, at its first work.
    void (async () => {
      const surfaces = await $.session.surfaces().catch(() => [] as readonly string[])
      if (pane.auto && surfaces.length > 0 && surfaces.every(x => x === 'terminal')) {
        pane.opened = true
        await $.ui.open({ id: PANE, title: TITLE })
      } else await openOnWork($, pane)
    })().catch(() => undefined)

    return next(e)
  })

  on('command.run', { command: 'task-progress' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'clear' || arg === 'reset') {
      await update($, model, () => EMPTY)
      await update($, confirmClear, () => false)
      return { text: 'Task progress cleared.' }
    }
    // A pane the person opened or closed is theirs: it no longer opens by itself.
    if (arg === 'close' || arg === '' || arg === 'open') pane.opened = true
    if (arg === 'close') {
      await $.ui.close({ id: PANE })
      return { text: 'Progress pane closed.' }
    }
    if (arg !== '' && arg !== 'open') return { text: USAGE }
    const opened = await $.ui.open({ id: PANE, title: TITLE })

    return {
      text: opened.isPlaced
        ? 'Progress pane opened.'
        : `The Progress pane is waiting for room: ${opened.reason}`,
    }
  })

  on('prompt.compose', async ($, e, next) => {
      const { sections } = await next(e)
      // A project thread, run in the cloud or over Remote Control, is known by
      // its checklist tool. Its person sees the card, not the pane, so with the
      // thread server's own tool it is coached to use the checklist even when it
      // also has a task list. Another server's tool of that name, or the older
      // send_message, counts only without a task list, since sessions that are
      // not project threads can have those too. The request's tools may
      // leave deferred ones out, so ask the session's too.
      const names = new Set(e.tools)
      try {
        for (const t of await $.tool.list()) names.add(t.name)
      } catch {
        // The request's own list stands.
      }
      // The thread server's own checklist tool wins over the older send_message.
      const tool = pickChecklistTool(names)
      const hasTaskList = names.has('TaskCreate') || names.has('TodoWrite')
      const isChecklist =
        tool !== undefined && (tool === KNOWN_CHECKLIST_TOOL || !hasTaskList)
      const added: { id: string; text: string; scope: 'session' }[] = []
      if (nudge && !(isChecklist && !card)) {
        const text = isChecklist ? checklistNudge(tool, stepFigures) : NUDGE
        added.push({ id: 'task-progress:nudge', text, scope: 'session' })
      }
      // A project thread whose person has a team page but no page of their own
      // offers to make one.
      if (tool === KNOWN_CHECKLIST_TOOL && !e.traits.includes('lean') && !e.traits.includes('teammate') && (await pageSettingOf($, livePageSetting)) === '') {
        // The lookup runs behind the request; the offer goes on once it has answered.
        void ownPageViaTeam($, teamPageOption, team).catch(() => undefined)
        const own = team.own?.found
        if (own !== undefined && !own.stored && !own.declined)
          added.push({ id: 'task-progress:own-page', text: ownPageOffer(own, tool), scope: 'session' })
      }
      return added.length === 0 ? { sections } : { sections: [...sections, ...added] }
    })

  // Every tool call: the loop's latest activity. A checklist update also mirrors
  // its steps and sends the card the list with its summary and the agents under
  // their steps. The checklist tool's name varies with its server's prefix, so
  // it is found here, in the one hook that sees every call.
  on('tool.call', async ($, e, next) => {
    const isTaskTool =
      e.tool === 'TaskCreate' || e.tool === 'TaskUpdate' || e.tool === 'TaskList' || e.tool === 'TaskGet'
    const loop = e.agentId ?? MAIN
    // Each part fails on its own: a failed activity write leaves the card alone,
    // and nothing after the call runs it a second time.
    if (activity && !isTaskTool) {
      try {
        const now = await $.clock.now()
        await update($, model, m => ({
          ...m,
          activity: { ...m.activity, [loop]: bump(m.activity[loop], e.tool, now) },
        }))
      } catch {
        // The activity line is a nicety; the call goes ahead.
      }
    }

    const call = e as Record<string, unknown>
    // A wait kept from before this run or this turn: did the person answer it
    // where no hook heard them? Every turn of a thread ends in a tool call, so
    // it is checked before the thread's reply.
    if (loop === MAIN) {
      try {
        const reply = askServer(String(call.tool)) !== undefined
        const wrote = await settleAnswered($, waitChecked, heldHere, reply)
        if (wrote !== undefined)
          {
          void queuePage(async () => writePage($, wrote.change, (await ownLink($, livePageSetting, teamPageOption, team)), wrote.project, pageCache))
          queueTeam(async () => writeTeam($, wrote.change, (await ownLink($, livePageSetting, teamPageOption, team)), teamPageOption, wrote.project, pageCache, team))
        }
      } catch {
        // Checked again at the next call.
      }
    }
    // A decision card, or a reply that asks a question, is a wait from the
    // moment it went out; taking a decision card back, or resolving the
    // thread, ends it.
    const prefix = loop === MAIN ? askServer(String(call.tool)) : undefined
    const ask =
      prefix !== undefined &&
      isThreadServer(prefix, prefix === 'mcp__hearthbot__' ? [] : (await $.tool.list().catch(() => [])).map(t => t.name))
        ? askOf(
            call,
            call.thread_id === undefined
              ? undefined
              : await (async () => (await readThreads($).catch(() => undefined))?.[await $.session.id()])(),
          )
        : undefined
    if (ask !== undefined) {
      const ran = await next(e)
      if (ran.deny !== undefined || ran.isError === true) return ran
      try {
        const at = new Date(await $.clock.now()).toISOString()
        const session = await $.session.id()
        const wrote = await changeWait($, w =>
          ask === 'resolved'
            ? { held: w.held }
            : ask === 'closed'
              ? w.asked?.kind === 'decision'
                ? { held: w.held }
                : w
              : { ...w, asked: { kind: ask.kind, ...(ask.text === undefined ? {} : { text: ask.text }), since: at } },
        )
        // The turn's own ask: its answer comes in a later turn.
        if (typeof ask === 'object') waitChecked.set(session, 'asked')
        if (wrote !== undefined)
          {
          void queuePage(async () => writePage($, wrote.change, (await ownLink($, livePageSetting, teamPageOption, team)), wrote.project, pageCache))
          queueTeam(async () => writeTeam($, wrote.change, (await ownLink($, livePageSetting, teamPageOption, team)), teamPageOption, wrote.project, pageCache, team))
        }
      } catch {
        // The message went out; only the page's wait is lost.
      }
      return ran
    }
    const field = card ? checklistField(call) : undefined
    if (field === undefined) return next(e)
    const sentText = String(call[field])
    const list = parseChecklist(sentText, stepFigures)
    // A start_new with no steps yet still ends the old list, so its agents do not
    // come back under the next update's steps. Its text goes as written.
    const startNew = call.start_new === true
    if (list.steps.length === 0 && !startNew) return next(e)
    let prepared: { applied: ReturnType<typeof applyChecklist>; now: number; rewritten: typeof e }
    try {
      const now = await $.clock.now()
      const state = (await read($, checklist))[loop] ?? NO_LIST
      const applied = applyChecklist(await read($, model), state, loop, list, now, startNew)
      if (list.steps.length === 0) {
        prepared = { applied, now, rewritten: e }
      } else {
        const text = renderChecklist(applied.m, list, applied.ids, stepFigures)
        const rewritten: Record<string, unknown> = { ...call, [field]: text }
        if (field === 'text' && 'workers' in call)
          rewritten.workers = remapWorkers(call.workers, sentText, text)
        prepared = { applied, now, rewritten: rewritten as typeof e }
      }
    } catch {
      return next(e)
    }
    const { applied, now, rewritten } = prepared
    const ran = await next(rewritten)
    if (ran.deny !== undefined || ran.isError === true) return ran
    try {
      await updateModel($, pane, m => applyChecklist(m, applied.state, loop, list, now).m)
      await update($, checklist, s => ({ ...s, [loop]: applied.state }))
    } catch {
      // The card went out; the mirror catches up at the next update.
    }
    // The live page: the main loop's list, once the card went out, so a refused
    // update never reaches the page. The call waits for the write, but no more
    // than PAGE_WAIT; a write still going on then finishes behind it. A failure
    // is said on the call's result, once for each new reason.
    // A start_new with no steps yet empties the page's card too.
    let pageNote: string | undefined
    if (loop === MAIN && (list.steps.length > 0 || startNew)) {
      const session = await $.session.id().catch(() => undefined)
      const mine = <T,>(v: Record<string, T> | undefined): T | undefined =>
        session === undefined ? undefined : v?.[session]
      const known = mine(await readProjects($).catch(() => undefined))
      const thread = mine(await readThreads($).catch(() => undefined))
      // From here a wait's change is queued for the page too; this document
      // reads the wait when its turn to be written comes, so neither one
      // written before it is overwritten with an older wait.
      // A state that can't be read counts as sent: the page is then looked at first.
      const sentBefore =
        session !== undefined && (await read($, pageSent).catch(() => ({ [session]: true }) as Record<string, boolean>))[session] === true
      if (session !== undefined)
        await update($, pageSent, v => (v[session] === true ? v : { ...v, [session]: true }), {
          lasts: 'transcript',
        }).catch(() => undefined)
      // A project with no name yet, or none known: the transcript is read for
      // it inside the page's queue, so the call waits no longer than PAGE_WAIT,
      // and once a run, once a read has answered. With no page set nothing is
      // read: writePage writes nowhere then.
      const named = async (): Promise<Project | undefined> => {
        if (session === undefined) return known
        // Read again in the queue: a job ahead of this one may have found it.
        const stored = mine(await readProjects($).catch(() => undefined))
        const current = mergeProject(mergeProject(stored, known), nameFound.get(session))
        if (current?.name !== undefined || nameSought.has(session)) return current
        if ((await pageSettingOf($, (await ownLink($, livePageSetting, teamPageOption, team)))) === '') return current
        const fromTranscript = await projectFromTranscript($, current)
        if (fromTranscript === undefined) return current
        nameSought.add(session)
        const found = mergeProject(current, fromTranscript.project)
        if (found === undefined || found === current) return current
        // Kept for the run too, should the stored copy not take it.
        nameFound.set(session, found)
        await update(
          $,
          projectOf,
          v => {
            const kept = mergeProject(v[session], found)
            return kept === v[session] || kept === undefined ? v : { ...v, [session]: kept }
          },
          { lasts: 'transcript' },
        ).catch(() => undefined)
        return found
      }
      let finishedAt: string | undefined
      let title: string | undefined
      const work = queuePage(async () => {
        const project = await named()
        const link = await ownLink($, livePageSetting, teamPageOption, team)
        const doc = pageDoc(applied.m, list, applied.ids, now, project, { thread, modVersion: await modVersionFor($, link, project?.id) })
        const pageLink = await pageLinkOf($, link, project?.id)
        if (session === undefined)
          return writePage($, { op: 'set', data: await withWait($, session, doc) }, link, project?.id, pageCache)
        const path = pageDocPath(session)
        const run: PageRun = pageRuns.get(session) ?? { isUnread: sentBefore, lists: 0, owed: new Map(), refused: 0 }
        pageRuns.set(session, run)
        // This list and the one it takes the place of are on record before
        // anything that can fail.
        const was = run.last
        const isUntitled = list.header === '' && !startNew
        const isSame = was !== undefined && !startNew && goesOn(was, doc, isUntitled)
        // A list that goes on with no header keeps the title it had.
        if (isUntitled && isSame) doc.title = title = was.title
        if (was !== undefined && !isSame) {
          if (isDoneDoc(was)) run.owed.set(pastDocPath(path, was), { doc: pastDoc(was, doc), list: run.lists })
          run.lists += 1
        }
        const finish = (at: string) => {
          doc.finishedAt = finishedAt = at
        }
        if (isDoneDoc(doc)) finish(isSame && isDoneDoc(was) ? finishOf(was) : doc.updatedAt)
        run.first ??= { doc, isNew: startNew, isUntitled }
        run.last = doc
        if (pageLink === '') return 'off'
        // After a restart, what the page holds came before this run's first
        // list. The page is not written over before it could be read.
        if (run.isUnread) {
          const left = await storedPage($, pageLink, pageCache, path)
          if (typeof left === 'string') return left
          run.isUnread = false
          const isLeft = left.doc !== undefined && !run.first.isNew && goesOn(left.doc, run.first.doc, run.first.isUntitled)
          if (left.doc !== undefined && isLeft && isUntitled && run.first.isUntitled && run.lists === 0)
            doc.title = title = left.doc.title
          if (left.exists) run.holds = isLeft ? 0 : -1
          if (left.doc !== undefined && isDoneDoc(left.doc)) {
            if (!isLeft)
              run.owed.set(pastDocPath(path, left.doc), { doc: pastDoc(left.doc, doc), list: -1 })
            else if (run.lists === 0 && isDoneDoc(doc)) finish(finishOf(left.doc))
          }
        }
        const held = [...run.owed].filter(([, one]) => one.list === run.holds)
        if (held.length > 0) {
          const there = await storedPage($, pageLink, pageCache, path)
          if (typeof there === 'string') return there
          if (!there.exists) for (const [at] of held) run.owed.delete(at)
        }
        // Finished lists are kept in the same write that takes their place on
        // the page, all or none: none is lost, and none shows twice. A page that
        // refuses them three times in a row (one that takes no new documents)
        // gets the current list alone, so the thread's card doesn't freeze.
        const keeping = [...run.owed].slice(0, 20)
        const data = await withWait($, session, doc)
        const send = (beside: typeof keeping) =>
          writeAt($, pageLink, { op: 'set', data }, pageCache, path, undefined, beside.map(([at, one]) => [at, one.doc] as const))
            // One that throws counts as refused too.
            .catch((err: unknown) => `failed: ${err instanceof Error ? err.message : String(err)}`)
        const wrote = await send(keeping)
        if (wrote.startsWith('written')) {
          run.refused = 0
          run.holds = run.lists
          for (const [at] of keeping) run.owed.delete(at)
        } else if (keeping.length > 0 && ++run.refused >= 3 && (await send([])).startsWith('written')) run.holds = run.lists
        return wrote
      })
      // The same document on the team page, once the thread's own page has
      // its write (so the project's name is learned once), with the wait as it
      // stands when this write's turn comes.
      queueTeam(async () => {
        await work.catch(() => undefined)
        const project = await named()
        const link = await ownLink($, livePageSetting, teamPageOption, team)
        const doc = pageDoc(applied.m, list, applied.ids, now, project, { thread, modVersion: await modVersionFor($, link, project?.id) })
        if (finishedAt !== undefined) doc.finishedAt = finishedAt
        if (title !== undefined) doc.title = title
        return writeTeam($, { op: 'set', data: await withWait($, session, doc) }, link, teamPageOption, project?.id, pageCache, team)
      })
      const project = known
      // The project's logo and color: found once a run, outside the page's
      // queue, where the thread has a page; written behind the update. A
      // project's document keeps the repo whose find is strongest: another
      // repo's find replaces it only when stronger, so threads in repos of equal
      // strength don't take turns over it. A failed write is tried again at
      // the next update.
      if (session !== undefined && project !== undefined && !brandBusy.has(session) && brandDone.get(session) !== true) {
        brandBusy.add(session)
        void (async () => {
          if ((await pageLinkOf($, (await ownLink($, livePageSetting, teamPageOption, team)), project.id)) === '') return
          if (!brandFound.has(session)) brandFound.set(session, (await findBrand($).catch(() => undefined)) ?? null)
          // A find an earlier build made in this thread's own folder, which a
          // search no longer takes where it is no repo, is replaced too.
          const own = (await homeOf($).catch(() => undefined))?.replace(/\\/g, '/').replace(/\/$/, '') ?? ''
          const ownFolder = own.slice(own.lastIndexOf('/') + 1) || '.'
          const brand = brandFound.get(session)
          if (brand === null || brand === undefined) {
            brandDone.set(session, true)
            return
          }
          const outcome = await queuePage(async () =>
            writePage(
              $,
              { op: 'set', data: { ...brand, updatedAt: new Date(now).toISOString() } },
              (await ownLink($, livePageSetting, teamPageOption, team)),
              project.id,
              pageCache,
              brandDocPath(project.id),
              stored => replacesStored(stored, brand, ownFolder),
            ),
          )
          if (outcome.startsWith('written') || outcome.startsWith('kept') || outcome === 'off') brandDone.set(session, true)
        })().finally(() => brandBusy.delete(session))
      }
      const waited = $.clock.sleep(PAGE_WAIT).then(
        () => `failed: no answer from the artifacts server within ${PAGE_WAIT / 1000} s`,
        () => new Promise<string>(() => {}),
      )
      const outcome = await Promise.race([work, waited])
      if (outcome !== reportedOutcome && outcome.startsWith('failed'))
        pageNote = `task-progress live page: ${outcome}`
      reportedOutcome = outcome
    }
    // A team page write that failed is said at the next update, once for each
    // new reason: it runs behind the thread's own page.
    const teamNote =
      teamFailed !== '' && teamFailed !== teamReported ? `task-progress team page: ${teamFailed}` : undefined
    if (teamNote !== undefined) teamReported = teamFailed
    const notes = [pageNote, teamNote].filter((n): n is string => n !== undefined)
    if (notes.length > 0)
      return { ...ran, context: [...(ran.context ?? []), ...notes] }
    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.tool !== 'TaskCreate' || ran.deny !== undefined) return ran
    const id = taskIdOf(ran.result)
    if (id === undefined) return ran
    const meta = metaOf(e)
    const now = await $.clock.now()
    const node: TaskNode = {
      id,
      subject: e.subject,
      activeForm: e.activeForm,
      status: 'pending',
      agentId: e.agentId,
      parentTask: parentOf(meta),
      weight: weightOf(meta),
      createdAt: now,
    }
    await updateModel($, pane, m => upsertTask(m, node))

    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.tool !== 'TaskUpdate' || ran.deny !== undefined) return ran
    if (isRecord(ran.result) && ran.result.success === false) return ran
    const loop = e.agentId ?? MAIN
    const now = await $.clock.now()
    const change: Change = {
      subject: e.subject,
      activeForm: e.activeForm,
      status: statusOf(e.status),
      meta: metaOf(e),
    }
    await updateModel($, pane, m => applyUpdate(m, e.taskId, loop, change, now))

    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.tool !== 'TodoWrite' || ran.deny !== undefined) return ran
    const loop = e.agentId ?? MAIN
    const now = await $.clock.now()
    await updateModel($, pane, m => applyTodos(m, loop, e.todos, now))

    return ran
  }).catch(($, e, next) => next(e))

  on('agent.spawn', async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.agentId === undefined) return ran
    const id = ran.agentId
    const spawner = e.parentAgentId ?? MAIN
    const now = await $.clock.now()
    await updateModel($, pane, m =>
      upsertAgent(m, {
        id,
        description: e.description || e.subagentType,
        subagentType: e.subagentType,
        parentAgentId: e.parentAgentId,
        parentTask: currentTaskOf(m, spawner),
        status: 'running',
        startedAt: now,
      }),
    )

    return ran
  }).catch(($, e, next) => next(e))

  on('agent.report', async ($, e, next) => {
    const now = await $.clock.now()
    // An agent spawned before the mod loaded is first seen here: keep it, so the
    // row its tasks made stops spinning.
    await updateModel($, pane, m =>
      m.agents.some(a => a.id === e.agentId)
        ? {
            ...m,
            agents: m.agents.map(a =>
              a.id === e.agentId ? { ...a, status: e.status, endedAt: now } : a,
            ),
          }
        : upsertAgent(m, {
            id: e.agentId,
            description: `agent ${e.agentId.slice(0, 8)}`,
            subagentType: e.subagentType,
            status: e.status,
            startedAt: m.tasks.find(t => t.agentId === e.agentId)?.createdAt ?? now,
            endedAt: now,
          }),
    )

    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Progress, Button } = $.ui.resolve(e)
    const m = await read($, model)
    const hide = await read($, hideDone)
    const confirming = await read($, confirmClear)
    const width = Math.max(20, e.props.bodyColumns)
    const roots = buildTree(m)
    const all = roots.map(measure).reduce(plus, ZERO)
    const running = agentsRunning(m)

    if (e.props.placement === 'widget') {
      return (
        <Box>
          <Progress
            label="Thread"
            value={all.done}
            max={all.total > 0 ? all.total : 1}
            valueText={all.total > 0 ? `${percent(all)}%` : 'no tasks'}
          />
        </Box>
      )
    }

    if (all.total === 0) {
      return (
        <Box flexDirection="column">
          <Text bold>Thread progress</Text>
          <Text dimColor>
            No tasks yet. Bars appear once Claude plans work with the task list; subtasks nest
            under their parent, and subagents under the task in progress.
          </Text>
        </Box>
      )
    }

    const rows: Row[] = []
    flatten(roots, 0, hide, rows)
    const mainAct = m.activity[MAIN]
    const barWidth = Math.max(8, width - 18)

    const drawRow = (row: Row) => {
      const indent = '  '.repeat(row.depth)
      const key = row.node.kind === 'task' ? `t:${row.node.task.id}` : `a:${row.node.agent.id}`
      if (row.node.kind === 'task') {
        const t = row.node.task
        const name = t.status === 'in_progress' && t.activeForm ? t.activeForm : t.subject
        if (row.node.children.length > 0) {
          return (
            <Box key={key}>
              <Progress
                label={fit(`${indent}${name}`, barWidth)}
                value={row.m.done}
                max={row.m.total}
                valueText={figure(row.m)}
              />
            </Box>
          )
        }
        if (t.status === 'in_progress') {
          return (
            <Box key={key}>
              <Progress label={fit(`${indent}${name}`, barWidth)} />
            </Box>
          )
        }
        if (t.status === 'completed') {
          return (
            <Box key={key}>
              <Text dimColor>{fit(`${indent}✓ ${t.subject}`, width)}</Text>
            </Box>
          )
        }
        return (
          <Box key={key}>
            <Text>{fit(`${indent}○ ${t.subject}`, width)}</Text>
          </Box>
        )
      }
      const a = row.node.agent
      const name = `${indent}⤷ ${a.description}`
      if (a.status === 'running') {
        const act = m.activity[a.id]
        return (
          <Box key={key} flexDirection="column">
            {row.node.children.length > 0 ? (
              <Progress
                label={fit(name, barWidth)}
                value={row.m.done}
                max={row.m.total}
                valueText={figure(row.m)}
              />
            ) : (
              <Progress label={fit(name, barWidth)} />
            )}
            {activity && act !== undefined && (
              <Text dimColor>{fit(`${indent}  ${act.tool} · ${plural(act.calls, 'call')}`, width)}</Text>
            )}
          </Box>
        )
      }
      if (a.status === 'completed') {
        return (
          <Box key={key}>
            <Text dimColor>{fit(`${indent}✓ ${a.description}`, width)}</Text>
          </Box>
        )
      }
      return (
        <Box key={key}>
          <Text color={a.status === 'failed' ? 'red' : undefined} dimColor={a.status === 'stopped'}>
            {fit(`${indent}✗ ${a.description} (${a.status})`, width)}
          </Text>
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Progress
          label="Thread"
          value={all.done}
          max={all.total}
          valueText={all.count > 0 ? `${percent(all)}% · ${all.doneCount}/${all.count}` : `${percent(all)}%`}
        />
        {activity && mainAct !== undefined && (
          <Text dimColor>{fit(`now: ${mainAct.tool} · ${plural(mainAct.calls, 'call')}`, width)}</Text>
        )}
        <Box flexDirection="column" overflowY="scroll">
          {rows.map(drawRow)}
        </Box>
        <Box gap={1}>
          <Button
            key="hide"
            label={hide ? 'Show done' : 'Hide done'}
            hotkey="h"
            onPress={async () => {
              await update($, confirmClear, () => false)
              await update($, hideDone, v => !v)
            }}
          />
          <Button
            key="clear"
            label={confirming ? 'Clear: press again' : 'Clear'}
            hotkey="c"
            onPress={async () => {
              if (confirming) await update($, model, () => EMPTY)
              await update($, confirmClear, v => !v)
            }}
          />
          {running > 0 && <Text dimColor>{plural(running, 'agent')} running</Text>}
        </Box>
      </Box>
    )
  })

  if (band) {
    on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
      if (e.props.hasSurvey) return next(e)
      const m = await read($, model)
      const all = buildTree(m).map(measure).reduce(plus, ZERO)
      if (all.total === 0) return next(e)
      const panes = await $.ui.panes()
      if (panes.some(p => p.id === PANE && p.isPlaced && p.isShown)) return next(e)

      const { Box, Text } = $.ui.resolve(e)
      const width = Math.max(20, e.props.bodyColumns)
      const cells = Math.max(5, Math.min(20, Math.floor(width / 4)))
      const filled = Math.max(0, Math.min(cells, Math.round((cells * all.done) / all.total)))
      const bar = '▰'.repeat(filled) + '▱'.repeat(cells - filled)
      const running = agentsRunning(m)
      const tail = running > 0 ? ` · ${plural(running, 'agent')} running` : ''
      const count = all.count > 0 ? ` · ${all.doneCount}/${all.count} tasks` : ''

      return (
        <Box>
          <Text dimColor>Progress </Text>
          <Text>{bar}</Text>
          <Text dimColor>{` ${percent(all)}%${count}${tail}`}</Text>
        </Box>
      )
    })
  }
}
