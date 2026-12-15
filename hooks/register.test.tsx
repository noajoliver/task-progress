import { expect, test } from 'claude-code/testing'
import type { Engine, Mounted } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'task-progress',
  component: 'Pane',
  requestId: 'task-progress',
  props: {
    title: 'Progress',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const BAND = {
  plugin: 'task-progress',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 3,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 3 },
    view: {},
  },
} as const

const PROVIDER = { plugin: 'engine', tier: 'core' } as const

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

// A bar's label and figure, however the surface reports a Progress: as an element
// of its own, or (the terminal) as a Text of the label with the figure inside.
const barText = async (ui: Pick<Mounted, 'find' | 'findAll'>, label: RegExp) => {
  const bar = (await ui.findAll({ type: 'Progress' })).find(b => label.test(String(b.props.label)))
  const text = bar
    ? `${String(bar.props.label)} ${String(bar.props.valueText ?? '')}`
    : ((await ui.find({ type: 'Text', text: label }))?.text ?? '')
  return text.replace(/\s+/g, ' ').trim()
}

// The engine beneath the plugin: each hook here answers for it.
const engine = (on: On) => {
  let n = 0
  let t = 1_700_000_000_000
  on('clock.now', () => ({ value: t++ }))
  on('command.register', () => ({ value: { command: 'task-progress' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', (_, e) => {
    if (e.tool === 'TaskCreate') return { result: { task: { id: String(++n), subject: e.subject } } }
    if (e.tool === 'TaskUpdate')
      return { result: { success: true, taskId: e.taskId, updatedFields: ['status'] } }
    return { result: {} }
  })
  on('agent.spawn', () => ({ model: 'm', agentId: 'agent-1' }))
  on('agent.report', (_, e) => ({ text: e.text }))
}

const plan = async ($: Engine) => {
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Build the parser', description: 'd' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Ship it', description: 'd' })
  await $.tool.call({
    tool: 'TaskCreate',
    subject: 'Tokenizer',
    description: 'd',
    metadata: { parent: '1' },
  })
  await $.tool.call({
    tool: 'TaskCreate',
    subject: 'Grammar',
    description: 'd',
    metadata: { parent: '1' },
  })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  await $.agent.spawn({
    tool_use_id: 'toolu_1',
    prompt: 'look around',
    description: 'Survey the codebase',
    subagentType: 'Explore',
    provider: PROVIDER,
    parentModel: 'm',
    background: false,
    fork: false,
  })
  await $.tool.call({
    tool: 'TaskCreate',
    subject: 'Read files',
    description: 'd',
    agentId: 'agent-1',
  })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '5', status: 'completed', agentId: 'agent-1' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '3', status: 'completed' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
}

test('tasks, subtasks and a subagent nest, and every surface draws the pane', async ($, on) => {
  engine(on)
  await plan($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    // Build is two thirds along (Tokenizer and the agent's task done, Grammar not)
    // and Ship it has not started: a third of the thread, 2 of its 4 leaves.
    expect(await barText(ui, /^\s*Thread/)).toBe('Thread 33% · 2/4')
    // A parent task with children is a bar of its own.
    expect(await barText(ui, /Build the parser/)).toBe('Build the parser 2/3')
    // The agent, under the task in progress when it was spawned, with its task.
    expect(await barText(ui, /Survey the codebase/)).toBe('⤷ Survey the codebase 1/1')
    expect((await ui.find({ type: 'Text', text: /Read files/ }))?.text).toMatch(/✓ Read files/)
    // Leaves: done, pending.
    expect((await ui.find({ type: 'Text', text: /Tokenizer/ }))?.text).toMatch(/✓ Tokenizer/)
    expect((await ui.find({ type: 'Text', text: /Grammar/ }))?.text).toMatch(/○ Grammar/)
    expect((await ui.find({ type: 'Text', text: /Ship it/ }))?.text).toMatch(/○ Ship it/)
    // The main loop's latest tool.
    expect((await ui.find({ type: 'Text', text: /now:/ }))?.text).toBe('now: Bash · 1 call')
    expect((await ui.find({ type: 'Text', text: /running/ }))?.text).toBe('1 agent running')
    await ui.unmount()
  }
})

test('an agent that reported is done, and hiding done rows hides it', async ($, on) => {
  engine(on)
  await plan($)
  await $.agent.report({
    agentId: 'agent-1',
    subagentType: 'Explore',
    provider: PROVIDER,
    status: 'completed',
    text: 'done',
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Survey/ }))?.text).toMatch(/✓ Survey the codebase/)
  expect(await ui.find({ type: 'Text', text: /agent running/ })).toBeUndefined()

  await ui.press({ key: 'hide' })
  expect(await ui.find({ type: 'Text', text: /Tokenizer/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Grammar/ })).toBeDefined()
  await ui.unmount()
})

test('the band sums the thread while the pane is not on screen', async ($, on) => {
  engine(on)
  on('ui.panes', () => ({ value: [] }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })

  // With no tasks the band is left to the engine.
  const quiet = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await quiet.find({ type: 'Text', text: /engine/ }))?.text).toBe('engine')
  await quiet.unmount()

  await plan($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /tasks/ }))?.text).toBe(
      ' 33% · 2/4 tasks · 1 agent running',
    )
    await ui.unmount()
  }
})

test('the nudge joins the system prompt, and the nudge option removes it', async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'hi', scope: 'shared' }] }))
  const { sections } = await $.prompt.compose({
    model: 'm',
    promptModel: 'm',
    surfaces: [],
    tools: [],
    outputStyle: null,
    traits: [],
  })
  expect(sections.map(s => s.id)).toEqual(['intro', 'task-progress:nudge'])
  expect(sections[1]?.scope).toBe('session')
})

test('with nudge off the prompt is left alone', { options: { nudge: false } }, async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'hi', scope: 'shared' }] }))
  const { sections } = await $.prompt.compose({
    model: 'm',
    promptModel: 'm',
    surfaces: [],
    tools: [],
    outputStyle: null,
    traits: [],
  })
  expect(sections.map(s => s.id)).toEqual(['intro'])
})

test('a value an earlier version stored is declined', async ($, on) => {
  on('state.get', () => ({ value: { value: { tasks: [{ id: 'x' }] }, version: 1 } }))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /No tasks yet/ })).toBeDefined()
  await ui.unmount()
})

const SPAWN = {
  tool_use_id: 'toolu_2',
  prompt: 'p',
  description: 'Helper',
  subagentType: 'general-purpose',
  provider: PROVIDER,
  parentModel: 'm',
  background: false,
  fork: false,
} as const

test('an agent that failed without tasks does not hold the thread short of 100%', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.agent.spawn(SPAWN)
  await $.agent.report({
    agentId: 'agent-1',
    subagentType: 'general-purpose',
    provider: PROVIDER,
    status: 'failed',
    text: 'oops',
  })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Only step', description: 'd' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // The agent is not a task: the count is of tasks alone.
  expect(await barText(ui, /^\s*Thread/)).toBe('Thread 100% · 1/1')
  expect((await ui.find({ type: 'Text', text: /Helper/ }))?.text).toMatch(/✗ Helper \(failed\)/)
  await ui.unmount()
})

test('an agent nests under the task set in progress last', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'TaskCreate', subject: 'First', description: 'd' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Second', description: 'd' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '2', status: 'in_progress' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  await $.agent.spawn(SPAWN)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // First holds the agent now, so it is a bar with a figure.
  expect(await barText(ui, /First/)).toBe('First 0%')
  await ui.unmount()
})

test('tasks that name each other as parent still show', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Alpha', description: 'd' })
  await $.tool.call({
    tool: 'TaskCreate',
    subject: 'Beta',
    description: 'd',
    metadata: { parent: '1' },
  })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', metadata: { parent: '2' } })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // The loop is cut at the older task: Alpha stands as the root, Beta beneath it.
  expect(await barText(ui, /Alpha/)).toBe('Alpha 0/1')
  expect((await ui.find({ type: 'Text', text: /Beta/ }))?.text).toMatch(/○ Beta/)
  await ui.unmount()
})

test('an agent first seen at its report stops spinning', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({
    tool: 'TaskCreate',
    subject: 'Early work',
    description: 'd',
    agentId: 'ghost-123456789',
  })
  await $.agent.report({
    agentId: 'ghost-123456789',
    subagentType: 'Explore',
    provider: PROVIDER,
    status: 'completed',
    text: 'done',
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /agent ghost-12/ }))?.text).toMatch(/✓ agent ghost-12/)
  expect(await ui.find({ type: 'Text', text: /agent running/ })).toBeUndefined()
  await ui.unmount()
})

test('an agent spawned during a TodoWrite step nests under it', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({
    tool: 'TodoWrite',
    todos: [
      { content: 'Write docs', status: 'in_progress', activeForm: 'Writing docs' },
      { content: 'Publish', status: 'pending', activeForm: 'Publishing' },
    ],
  })
  await $.agent.spawn(SPAWN)
  // Rewriting the list keeps the step, and the agent under it.
  await $.tool.call({
    tool: 'TodoWrite',
    todos: [
      { content: 'Write docs', status: 'in_progress', activeForm: 'Writing docs' },
      { content: 'Review', status: 'pending', activeForm: 'Reviewing' },
      { content: 'Publish', status: 'pending', activeForm: 'Publishing' },
    ],
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await barText(ui, /Writing docs/)).toBe('Writing docs 0%')
  await ui.unmount()
})

test('Clear asks once more before it forgets the tree', async ($, on) => {
  engine(on)
  await plan($)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'clear' })
  expect(await ui.find({ type: 'Text', text: /No tasks yet/ })).toBeUndefined()
  await ui.press({ key: 'clear' })
  expect(await ui.find({ type: 'Text', text: /No tasks yet/ })).toBeDefined()
  await ui.unmount()
})
