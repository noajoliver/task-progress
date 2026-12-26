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

const CHECKLIST = 'mcp__hearthbot__update_progress_checklist'
const LEGACY = 'mcp__claude-code-remote__send_message'

// A checklist update as a project thread's session sends it.
// The blank braille cells the mod indents a sub-step or agent line with, per level.
const I = '\u2800\u2800'

const card = (text: string) => ({ tool: CHECKLIST, text }) as const

// The same update as older threads sent it, through send_message.
const legacyCard = (message: string) =>
  ({
    tool: LEGACY,
    session_id: '@parent',
    visibility: 'posted_to_shared_channel',
    live_status: 'update',
    message,
  }) as const

const COMPOSE = {
  model: 'm',
  promptModel: 'm',
  surfaces: [],
  outputStyle: null,
  traits: [],
} as const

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
const engine = (
  on: On,
  sent: string[] = [],
  calls: Record<string, unknown>[] = [],
  refuseChecklist = false,
  clock?: () => number,
  opened: string[] = [],
) => {
  let n = 0
  let t = 1_700_000_000_000
  on('clock.now', () => ({ value: clock === undefined ? t++ : clock() }))
  on('command.register', () => ({ value: { command: 'task-progress' } }))
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', (_, e) => {
    if (e.tool === 'TaskCreate') return { result: { task: { id: String(++n), subject: e.subject } } }
    if (e.tool === 'TaskUpdate')
      return { result: { success: true, taskId: e.taskId, updatedFields: ['status'] } }
    // The unfiltered event's type lists the built-in tools, none with these fields.
    const call = e as Record<string, unknown>
    if (String(call.tool).endsWith('__update_progress_checklist') && typeof call.text === 'string') {
      if (refuseChecklist) return { isError: true as const, result: 'refused' }
      sent.push(call.text)
    }
    if (call.tool === LEGACY && typeof call.message === 'string') sent.push(call.message)
    calls.push(call)
    return { result: {} }
  })
  on('agent.spawn', () => ({ model: 'm', agentId: 'agent-1' }))
  on('agent.report', (_, e) => ({ text: e.text }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
}

// A project thread's wake, as its first prompt carries it.
const wake = (project: string, name?: string) =>
  `<wake reason="mention"><project id="${project}"${name === undefined ? '' : ` name="${name}"`} type="project"><thread ts="cmsg_1"><message>go</message></thread></project></wake>`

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

test('the card gets in its row text what it drops: depth, bold kept, and how an agent ended', { options: { subtaskProgress: false } }, async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ Build\n  ✱ Part\n    ○ Piece\n**✓ Done**'))
  expect(sent[0]).toBe(
    `Job · 1/2 · 50%\n\n✱ Job · 1/2 · 50% 🟩🟩🟩⬜⬜\n✱ ${I}› Build\n  ✱ ${I}${I}›› Part\n    ○ ${I}${I}${I}››› Piece\n**✓ ${I}› Done**`,
  )
  await $.agent.spawn(SPAWN)
  await $.agent.report({
    agentId: 'agent-1',
    subagentType: 'general-purpose',
    provider: PROVIDER,
    status: 'stopped',
    text: 'x',
  })
  // The card read back as the mod wrote it gives the same card.
  await $.tool.call(card(sent[0]!))
  expect(sent[1]).toBe(
    `Job · 1/2 · 75%\n\n✱ Job · 1/2 · 75% 🟩🟩🟩🟩⬜\n✱ ${I}› Build\n  ✱ ${I}${I}›› Part\n    ○ ${I}${I}${I}››› Piece\n    ✓ ${I}${I}${I}⤷ Helper (stopped)\n**✓ ${I}› Done**`,
  )
  expect(sent[1]).not.toContain('›› ››')
})

test('the card keeps the writer’s inline bold, reads depth from › when flat, and never cuts how an agent ended', { options: { subtaskProgress: false } }, async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  // Flat, as the card shows it: the › marks carry the depth.
  await $.tool.call(card('Job\n\n✱ Write **the** tokenizer\n✓ › Numbers\n✱ › Strings'))
  expect(sent[0]).toBe(
    `Job · 1/2 · 50%\n\n✱ Job · 1/2 · 50% 🟩🟩🟩⬜⬜\n✱ ${I}› Write **the** tokenizer\n✓ ${I}${I}›› Numbers\n✱ ${I}${I}›› Strings`,
  )
  await $.agent.spawn({ ...SPAWN, description: 'A helper with a description long enough to be cut on the card' })
  await $.agent.report({
    agentId: 'agent-1',
    subagentType: 'general-purpose',
    provider: PROVIDER,
    status: 'failed',
    text: 'x',
  })
  await $.tool.call(card(sent[0]!))
  const agentLine = sent[1]!.split('\n').find(l => l.includes('⤷'))!
  expect(agentLine.endsWith(' (failed)')).toBe(true)
  expect(agentLine.length).toBeLessThanOrEqual(60)
})

test('a checklist update gets its summary and the agents under their steps', async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Build the parser\n\n✓ Read the spec\n✱ Write the tokenizer\n○ Ship it'))
  expect(sent[0]).toBe(
    `Build the parser · 1/3 · 33%\n\n✱ Build the parser · 1/3 · 33% 🟩🟩⬜⬜⬜\n✓ ${I}› Read the spec\n✱ ${I}› Write the tokenizer\n○ ${I}› Ship it`,
  )

  // An agent spawned now nests under the step in progress, after its sub-steps.
  await $.agent.spawn(SPAWN)
  await $.tool.call(
    card('Build the parser\n\n✓ Read the spec\n✱ Write the tokenizer\n  ✓ Numbers\n  ✱ Strings\n○ Ship it'),
  )
  expect(sent[1]).toBe(
    [
      'Build the parser · 2/4 · 44%',
      '',
      '✱ Build the parser · 2/4 · 44% 🟩🟩⬜⬜⬜',
      `✓ ${I}› Read the spec`,
      `✱ ${I}› Write the tokenizer · 1/3 · 33%`,
      `  ✓ ${I}${I}›› Numbers`,
      `  ✱ ${I}${I}›› Strings`,
      `  ✱ ${I}${I}⤷ Helper`,
      `○ ${I}› Ship it`,
    ].join('\n'),
  )

  // Once it reports, the next update shows it done. What the mod wrote earlier
  // (the summary, the agent's line) is read as the mod's, not as steps.
  await $.agent.report({
    agentId: 'agent-1',
    subagentType: 'general-purpose',
    provider: PROVIDER,
    status: 'failed',
    text: 'x',
  })
  await $.tool.call(card(sent[1]!))
  expect(sent[2]).toBe(
    sent[1]!
      .replaceAll('2/4 · 44%', '2/4 · 56%')
      .replace('🟩🟩⬜⬜⬜', '🟩🟩🟩⬜⬜')
      .replace('Write the tokenizer · 1/3 · 33%', 'Write the tokenizer · 2/3 · 67%')
      .replace(`  ✱ ${I}${I}⤷ Helper`, `  ✓ ${I}${I}⤷ Helper (failed)`),
  )

  // A card an older version wrote, with the ▰▱ bar, still reads as the mod's.
  await $.tool.call(card(sent[2]!.replace('🟩🟩🟩⬜⬜', '▰▰▰▱▱')))
  expect(sent[3]).toBe(sent[2])

  // The pane draws the same steps.
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await barText(ui, /Write the tokenizer/)).toBe('Write the tokenizer 1/2')
  expect((await ui.find({ type: 'Text', text: /Ship it/ }))?.text).toMatch(/○ Ship it/)
  await ui.unmount()
})

test('the title row is done once every step is and no agent runs; with no header the first step carries the summary', async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✓ One\n✓ Two'))
  // Once all is done the title row goes last, where the folded card shows it.
  expect(sent[0]).toBe(`Job · 2/2 · 100%\n\n✓ ${I}› One\n✓ ${I}› Two\n✓ Job · 2/2 · 100% 🟩🟩🟩🟩🟩`)
  await $.tool.call(card('Job\n\n○ One\n○ Two'))
  expect(sent[1]).toBe(`Job · 0/2 · 0%\n\n○ Job · 0/2 · 0% ⬜⬜⬜⬜⬜\n○ ${I}› One\n○ ${I}› Two`)
  // The card read back as the mod wrote it gives the same card.
  await $.tool.call(card(sent[0]!))
  expect(sent[2]).toBe(sent[0])
  await $.tool.call({ ...card('✓ One\n✱ Two'), start_new: true })
  expect(sent[3]).toBe('✓ One · 1/2 · 50%\n✱ Two')
})

test(
  'with subtaskProgress, an open step with parts gets their count, three levels deep, and loses it once done',
  { options: { subtaskProgress: true } },
  async ($, on) => {
    const sent: string[] = []
    engine(on, sent)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    const list = 'Job\n\n✱ Build\n  ✓ Part A\n  ✱ Part B\n    ✓ Piece 1\n    ○ Piece 2\n○ Ship'
    await $.tool.call(card(list))
    expect(sent[0]).toBe(
      [
        'Job · 2/4 · 38%',
        '',
        '✱ Job · 2/4 · 38% 🟩🟩⬜⬜⬜',
        `✱ ${I}› Build · 2/3 · 75%`,
        `  ✓ ${I}${I}›› Part A`,
        `  ✱ ${I}${I}›› Part B · 1/2 · 50%`,
        `    ✓ ${I}${I}${I}››› Piece 1`,
        `    ○ ${I}${I}${I}››› Piece 2`,
        `○ ${I}› Ship`,
      ].join('\n'),
    )

    // An agent counts as a part of the step it was spawned under, and of every
    // step above it. The card read back as the mod wrote it is read as written.
    await $.agent.spawn(SPAWN)
    await $.tool.call(card(sent[0]!))
    expect(sent[1]).toBe(
      [
        'Job · 2/4 · 33%',
        '',
        '✱ Job · 2/4 · 33% 🟩🟩⬜⬜⬜',
        `✱ ${I}› Build · 2/4 · 67%`,
        `  ✓ ${I}${I}›› Part A`,
        `  ✱ ${I}${I}›› Part B · 1/3 · 33%`,
        `    ✓ ${I}${I}${I}››› Piece 1`,
        `    ○ ${I}${I}${I}››› Piece 2`,
        `    ✱ ${I}${I}${I}⤷ Helper`,
        `○ ${I}› Ship`,
      ].join('\n'),
    )
    await $.tool.call(card(sent[1]!))
    expect(sent[2]).toBe(sent[1])

    // A finished step goes without numbers; it closes what lies beneath it.
    await $.agent.report({
      agentId: 'agent-1',
      subagentType: 'general-purpose',
      provider: PROVIDER,
      status: 'completed',
      text: 'x',
    })
    await $.tool.call(card(sent[1]!.replace('  ✱ ', '  ✓ ')))
    expect(sent[3]).toContain(`✱ ${I}› Build · 4/4 · 100%\n`)
    expect(sent[3]).toContain(`  ✓ ${I}${I}›› Part B\n`)
    await $.tool.call(card(list.replace(/[✱○]/g, '✓')))
    expect(sent[4]).not.toMatch(/›+ \w[\w ]* · \d/)
  },
)

test(
  'with subtaskProgress, a sub-step with an agent under it still counts as a part (Codex)',
  { options: { subtaskProgress: true } },
  async ($, on) => {
    const sent: string[] = []
    engine(on, sent)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.tool.call(card('Job\n\n✱ Build\n  ✓ Part A\n  ✱ Part B\n  ○ Part C'))
    await $.agent.spawn(SPAWN)
    await $.tool.call(card('Job\n\n✱ Build\n  ✓ Part A\n  ✱ Part B\n  ○ Part C'))
    // Build's parts: Part A, Part B, its agent and Part C. Part B's: its agent.
    expect(sent[1]).toContain(`✱ ${I}› Build · 1/4 · `)
    expect(sent[1]).toContain(`  ✱ ${I}${I}›› Part B · 0/1 · 0%\n`)
    await $.agent.report({
      agentId: 'agent-1',
      subagentType: 'general-purpose',
      provider: PROVIDER,
      status: 'completed',
      text: 'x',
    })
    await $.tool.call(card('Job\n\n✱ Build\n  ✓ Part A\n  ✓ Part B\n  ○ Part C'))
    expect(sent[2]).toContain(`✱ ${I}› Build · 3/4 · `)
  },
)

test(
  'with subtaskProgress and no header, the first step carries only the summary, and the nudge names the counts',
  { options: { subtaskProgress: true } },
  async ($, on) => {
    const sent: string[] = []
    engine(on, sent)
    on('prompt.compose', () => ({ sections: [] }))
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.tool.call(card('✱ Build\n  ✓ Part A\n  ✱ Part B\n    ○ Piece\n○ Ship'))
    expect(sent[0]).toBe(
      `✱ Build · 1/3 · 25%\n  ✓ ${I}› Part A\n  ✱ ${I}› Part B · 0/1 · 0%\n    ○ ${I}${I}›› Piece\n○ Ship`,
    )
    await $.tool.call(card(sent[0]!))
    expect(sent[1]).toBe(sent[0])
    const { sections } = await $.prompt.compose({ ...COMPOSE, tools: [CHECKLIST] })
    expect(sections.find(s => s.id === 'task-progress:nudge')?.text).toContain('count after a step')
  },
)

test(
  'without subtaskProgress, a step gets no count and keeps one the writer wrote',
  { options: { subtaskProgress: false } },
  async ($, on) => {
    const sent: string[] = []
    engine(on, sent)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.tool.call(card('Job\n\n✱ Build\n  ✓ Part A\n  ○ Copy rows · 3/10 · 30%'))
    expect(sent[0]).toContain(`✱ ${I}› Build\n`)
    expect(sent[0]).toContain(`○ ${I}${I}›› Copy rows · 3/10 · 30%`)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect((await ui.find({ type: 'Text', text: /Copy rows/ }))?.text).toMatch(/Copy rows · 3\/10 · 30%/)
    await ui.unmount()
  },
)

test('a checklist with a new header starts a new list', async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('First job\n\n✓ One\n✱ Two'))
  await $.agent.spawn(SPAWN)
  await $.agent.report({
    agentId: 'agent-1',
    subagentType: 'general-purpose',
    provider: PROVIDER,
    status: 'completed',
    text: 'x',
  })
  await $.tool.call(card('Second job\n\n✱ Two'))
  expect(sent[1]).toBe(`Second job · 0/1 · 0%\n\n✱ Second job · 0/1 · 0% ⬜⬜⬜⬜⬜\n✱ ${I}› Two`)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /One/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Helper/ })).toBeUndefined()
  await ui.unmount()
})

test('a message that is not a checklist update goes as it was written', async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ ...legacyCard('Done\n\n✓ All of it'), live_status: undefined })
  await $.tool.call(card('No steps here'))
  expect(sent).toEqual(['Done\n\n✓ All of it', 'No steps here'])
})

test('a checklist sent the older way, through send_message, still gets its summary', { options: { subtaskProgress: false } }, async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(legacyCard('Job\n\n✓ One\n✱ Two'))
  await $.agent.spawn(SPAWN)
  await $.tool.call(legacyCard('Job\n\n✓ One\n✱ Two'))
  expect(sent).toEqual([
    `Job · 1/2 · 50%\n\n✱ Job · 1/2 · 50% 🟩🟩🟩⬜⬜\n✓ ${I}› One\n✱ ${I}› Two`,
    `Job · 1/2 · 50%\n\n✱ Job · 1/2 · 50% 🟩🟩🟩⬜⬜\n✓ ${I}› One\n✱ ${I}› Two\n  ✱ ${I}${I}⤷ Helper`,
  ])
})

test("a worker keeps pointing at its step when the mod adds agent lines above it", { options: { subtaskProgress: false } }, async ($, on) => {
  const calls: Record<string, unknown>[] = []
  engine(on, [], calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ A\n○ B'))
  await $.agent.spawn(SPAWN)
  await $.tool.call({
    ...card('Job\n\n✱ A\n○ B'),
    workers: [
      { step: 1, names: ['first'] },
      { step: 2, names: ['second'] },
      { step: 9, names: ['nowhere'] },
    ],
  })
  const last = calls.at(-1)!
  expect(last.text).toBe(`Job · 0/2 · 0%\n\n✱ Job · 0/2 · 0% ⬜⬜⬜⬜⬜\n✱ ${I}› A\n  ✱ ${I}${I}⤷ Helper\n○ ${I}› B`)
  // The title row and the agent line both move the steps down.
  expect(last.workers).toEqual([
    { step: 2, names: ['first'] },
    { step: 4, names: ['second'] },
    { step: 11, names: ['nowhere'] },
  ])

  // One past the end stays past it, for the server to report; one that named
  // the mod's own line goes, since it would land on another line.
  await $.tool.call({ ...card(String(last.text)), workers: [{ step: 3, names: ['agent line'] }] })
  expect(calls.at(-1)!.workers).toEqual([])
  // Nor one that named the title row.
  await $.tool.call({ ...card(String(last.text)), workers: [{ step: 1, names: ['title'] }] })
  expect(calls.at(-1)!.workers).toEqual([])
})

test('start_new starts a new list even when the header is the same', async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Progress\n\n✱ Tests'))
  await $.agent.spawn(SPAWN)
  await $.agent.report({
    agentId: 'agent-1',
    subagentType: 'general-purpose',
    provider: PROVIDER,
    status: 'completed',
    text: 'x',
  })
  await $.tool.call({ ...card('Progress\n\n○ Tests'), start_new: true })
  expect(sent.at(-1)).toBe(`Progress · 0/1 · 0%\n\n○ Progress · 0/1 · 0% ⬜⬜⬜⬜⬜\n○ ${I}› Tests`)
})

test('start_new with no steps yet still ends the old list', async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Progress\n\n✱ Tests'))
  await $.agent.spawn(SPAWN)
  await $.agent.report({
    agentId: 'agent-1',
    subagentType: 'general-purpose',
    provider: PROVIDER,
    status: 'completed',
    text: 'x',
  })
  await $.tool.call({ ...card('Progress'), start_new: true })
  expect(sent.at(-1)).toBe('Progress')
  await $.tool.call(card('Progress\n\n○ Tests'))
  expect(sent.at(-1)).toBe(`Progress · 0/1 · 0%\n\n○ Progress · 0/1 · 0% ⬜⬜⬜⬜⬜\n○ ${I}› Tests`)
})

test("the checklist tool is known by its name's end, whatever the server's prefix", async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'mcp__other__update_progress_checklist', text: 'Job\n\n✓ One\n○ Two' })
  expect(sent).toEqual([`Job · 1/2 · 50%\n\n✱ Job · 1/2 · 50% 🟩🟩🟩⬜⬜\n✓ ${I}› One\n○ ${I}› Two`])
})

test('with the checklist option off, updates go as written', { options: { checklist: false } }, async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✓ One\n○ Two'))
  expect(sent).toEqual(['Job\n\n✓ One\n○ Two'])
})

test('a session with the checklist and no task list is coached to use the checklist', async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'hi', scope: 'shared' }] }))
  const thread = await $.prompt.compose({ ...COMPOSE, tools: ['Agent', CHECKLIST] })
  expect(thread.sections[1]?.text).toMatch(/^# Task progress in the checklist/)
  expect(thread.sections[1]?.text).not.toMatch(/TaskCreate/)
  expect(thread.sections[1]?.text).toContain(`card (${CHECKLIST})`)

  // With both, the nudge names the thread server's checklist tool, not send_message.
  const mixed = await $.prompt.compose({ ...COMPOSE, tools: [LEGACY, CHECKLIST] })
  expect(mixed.sections[1]?.text).toContain(`card (${CHECKLIST})`)
  const older = await $.prompt.compose({ ...COMPOSE, tools: [LEGACY] })
  expect(older.sections[1]?.text).toContain(`${LEGACY} with live_status "update"`)

  // A project thread with a task list too (a cloud thread) is still coached to
  // the checklist; send_message alone with a task list is not a project thread.
  const cloud = await $.prompt.compose({ ...COMPOSE, tools: ['TaskCreate', CHECKLIST] })
  expect(cloud.sections[1]?.text).toMatch(/^# Task progress in the checklist/)
  const plain = await $.prompt.compose({ ...COMPOSE, tools: ['TaskCreate', LEGACY] })
  expect(plain.sections[1]?.text).toMatch(/TaskCreate/)
  const other = await $.prompt.compose({ ...COMPOSE, tools: ['TaskCreate', 'mcp__mine__update_progress_checklist'] })
  expect(other.sections[1]?.text).toMatch(/TaskCreate/)
})

test('in a thread with both, an agent goes under the checklist step, not a task-list task', { options: { subtaskProgress: false } }, async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ Build'))
  await $.tool.call({ tool: 'TaskCreate', subject: 'Side task', description: 'd' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  await $.agent.spawn(SPAWN)
  await $.tool.call(card('Job\n\n✱ Build'))
  expect(sent.at(-1)).toBe(`Job · 0/1 · 0%\n\n✱ Job · 0/1 · 0% ⬜⬜⬜⬜⬜\n✱ ${I}› Build\n  ✱ ${I}${I}⤷ Helper`)
})

test(
  'with the checklist option off, a project thread gets no nudge',
  { options: { checklist: false } },
  async ($, on) => {
    on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'hi', scope: 'shared' }] }))
    const { sections } = await $.prompt.compose({ ...COMPOSE, tools: [CHECKLIST] })
    expect(sections.map(s => s.id)).toEqual(['intro'])
  },
)

test('a step that left the list does not hand its agents to a new step', async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✓ A\n✱ B'))
  await $.agent.spawn(SPAWN)
  await $.tool.call(card('Job\n\n✓ A'))
  await $.tool.call(card('Job\n\n✓ A\n✱ C'))
  expect(sent[2]).toBe(`Job · 1/2 · 50%\n\n✱ Job · 1/2 · 50% 🟩🟩🟩⬜⬜\n✓ ${I}› A\n✱ ${I}› C`)
})

test('a step keeps its agents when only its bold or spacing changes', async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ Write  the tokenizer'))
  await $.agent.spawn(SPAWN)
  await $.tool.call(card('**Job**\n\n✓ **Write the tokenizer**'))
  await $.tool.call(card('Job\n\n✓ Write the tokenizer'))
  // The title row stays in progress while an agent runs.
  expect(sent[2]).toBe(`Job · 1/1 · 100%\n\n✱ Job · 1/1 · 100% 🟩🟩🟩🟩🟩\n✓ ${I}› Write the tokenizer\n  ✱ ${I}${I}⤷ Helper`)
  // Once it ends, the done title row goes last, below the last step's agents,
  // and the card read back as the mod wrote it gives the same card.
  await $.agent.report({ agentId: 'agent-1', subagentType: 'general-purpose', provider: PROVIDER, status: 'completed', text: 'x' })
  await $.tool.call(card('Job\n\n✓ Write the tokenizer'))
  expect(sent[3]).toBe(`Job · 1/1 · 100%\n\n✓ ${I}› Write the tokenizer\n  ✓ ${I}${I}⤷ Helper\n✓ Job · 1/1 · 100% 🟩🟩🟩🟩🟩`)
  await $.tool.call(card(sent[3]!))
  expect(sent[4]).toBe(sent[3])
})

test("a subagent's checklist leaves the main conversation's alone", { options: { subtaskProgress: false } }, async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ Step'))
  await $.agent.spawn(SPAWN)
  await $.tool.call({ ...card('Side job\n\n✱ Look'), agentId: 'agent-1' })
  await $.tool.call(card('Job\n\n✱ Step'))
  expect(sent[2]).toBe(`Job · 0/1 · 0%\n\n✱ Job · 0/1 · 0% ⬜⬜⬜⬜⬜\n✱ ${I}› Step\n  ✱ ${I}${I}⤷ Helper`)
})

test('a deferred task list keeps the task-list nudge beside send_message alone', async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'hi', scope: 'shared' }] }))
  on('tool.list', () => ({
    value: [
      { name: LEGACY, description: 'd', mcp: true },
      { name: 'TaskCreate', description: 'd', mcp: false },
    ],
  }))
  const { sections } = await $.prompt.compose({ ...COMPOSE, tools: [LEGACY] })
  expect(sections[1]?.text).toMatch(/TaskCreate/)
})

test("an agent's own tasks count on the card, and go with it when the list changes", { options: { subtaskProgress: false } }, async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('First job\n\n✱ Step'))
  await $.agent.spawn(SPAWN)
  await $.tool.call({ tool: 'TaskCreate', subject: 'Agent work', description: 'd', agentId: 'agent-1' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed', agentId: 'agent-1' })
  await $.tool.call(card('First job\n\n✱ Step'))
  // The step is as far as its agent, whose one task is done.
  expect(sent[1]).toBe(`First job · 0/1 · 100%\n\n✱ First job · 0/1 · 100% 🟩🟩🟩🟩🟩\n✱ ${I}› Step\n  ✱ ${I}${I}⤷ Helper`)

  await $.agent.report({
    agentId: 'agent-1',
    subagentType: 'general-purpose',
    provider: PROVIDER,
    status: 'completed',
    text: 'x',
  })
  await $.tool.call(card('Second job\n\n○ Next'))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Agent work/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /agent/ })).toBeUndefined()
  expect(await barText(ui, /^\s*Thread/)).toBe('Thread 0% · 0/1')
  await ui.unmount()
})

// ---- the live page ----------------------------------------------------------

const PAGE = 'https://claude.ai/artifact/AbC123'
const PAGE_ID = '22092edc-679e-4734-bbaf-a7c998ff87c1'
const DB_WRITE = 'mcp__claude-artifacts__db_write'

type McpCall = { server: string; tool: string; args: Record<string, unknown> }

// The page writes run behind the checklist call: let them finish.
const settle = async () => {
  for (let i = 0; i < 2000; i++) await Promise.resolve()
}

// The artifacts server beneath the page writer: get_artifact gives the page's
// id, db_write answers with the next version or refuses one whose ifVersion
// isn't the stored one, and db_get, which takes the id only, reads it.
const artifacts = (
  on: On,
  calls: McpCall[],
  opts: { stored?: number; tools?: string[]; shared?: string; connects?: boolean } = {},
) => {
  let stored = opts.stored
  on('session.id', () => ({ value: 'sess/1' }))
  on('tool.list', () => ({
    value: (opts.tools ?? ['mcp__other__db_write', DB_WRITE, CHECKLIST]).map(name => ({ name, description: '', mcp: true })),
  }))
  on('mcp.connect', (_, e) =>
    opts.connects
      ? { value: { isConnected: true as const, server: String(e.server) } }
      : { value: { isConnected: false as const, reason: 'unlisted' as const, message: 'no such server' } },
  )
  on('mcp.call', (_, e) => {
    calls.push({ server: e.server, tool: e.tool, args: e.args })
    const text = (t: string, isError = false) => ({ value: { content: [{ type: 'text', text: t }], isError } })
    if (e.tool === 'get_artifact') return text(`{"slug":"${PAGE_ID}","version":"v1"}`)
    if (e.args.slug !== PAGE_ID) return text('Refused: not an artifact id', true)
    if (e.tool === 'db_get')
      return text(stored === undefined ? '{"exists":false}' : `{"exists":true,"version":${stored}}`)
    if (e.args.shared_live !== opts.shared)
      return text(opts.shared === undefined ? 'Refused: shared_live given for a private page' : `Refused: set shared_live to '${opts.shared}'`, true)
    const op = (e.args.ops as { op?: string; ifVersion?: number }[])[0]!
    // An update needs the document there: a cleared one is not made again.
    if (op.op === 'update' && stored === undefined) return text('Refused: no such document', true)
    if (op.ifVersion !== stored) return text('Refused: the document has changed', true)
    stored = (stored ?? 0) + 1
    return text(`{"results":[{"version":${stored}}]}`)
  })
  // The page's Clear: the document is deleted.
  return { clear: () => void (stored = undefined) }
}

const writes = (calls: McpCall[]) =>
  calls.filter(c => c.tool === 'db_write').map(c => (c.args.ops as Record<string, unknown>[])[0]!)

test('with a live page set, each checklist update is written to its document', { options: { livePage: `${PAGE}?x=1` } }, async ($, on) => {
  const sent: string[] = []
  const calls: McpCall[] = []
  engine(on, sent)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✓ One\n✱ Two\n  ○ Part'))
  await $.agent.spawn(SPAWN)
  await $.tool.call(card('Job\n\n✓ One\n✓ Two\n  ○ Part'))
  await settle()

  // The card still goes out, rewritten as before.
  expect(sent).toHaveLength(2)
  // The artifacts server, not another one with a db_write. The link, without
  // its query, is looked up once; the writes name the page's id.
  expect(calls.every(c => c.server === 'claude-artifacts')).toBe(true)
  expect(calls.map(c => c.tool)).toEqual(['get_artifact', 'db_write', 'db_write'])
  expect(calls[0]!.args.slug).toBe(PAGE)
  const [first, second] = writes(calls)
  expect(first).toMatchObject({ op: 'set', path: 'progress/sess_1' })
  expect(first!.ifVersion).toBeUndefined()
  expect(first!.data).toMatchObject({
    title: 'Job',
    done: 1,
    total: 2,
    pct: 50,
    steps: [
      { label: 'One', state: 'done', depth: 0 },
      { label: 'Two', state: 'active', depth: 0 },
      { label: 'Part', state: 'todo', depth: 1 },
    ],
  })
  // The second write names the version the first made. The agent sits under the
  // step it was spawned for, after that step's own sub-steps, and a sub-step of
  // a finished step is done, as the count has it.
  expect(second!.ifVersion).toBe(1)
  const rows = (second!.data as { steps: { label: string; state: string; agent?: boolean; depth: number }[] }).steps
  expect(rows.map(r => r.label)).toEqual(['One', 'Two', 'Part', SPAWN.description])
  expect(rows[2]!.state).toBe('done')
  expect(rows[3]).toMatchObject({ agent: true, depth: 1, state: 'active' })
  expect(second!.data).toMatchObject({ done: 2, total: 2, pct: 100 })
})

test('each page write names the version of the mod the thread runs, from its plugin.json', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  const read: string[] = []
  engine(on, [])
  artifacts(on, calls)
  on('fs.read', (_, e) => {
    read.push(e.path)
    return e.path.endsWith('/.claude-plugin/plugin.json') ? { value: '{"name":"task-progress","version":"9.8.7"}' } : { deny: `ENOENT: ${e.path}` }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✓ One\n✱ Two'))
  await $.tool.call(card('Job\n\n✓ One\n✓ Two'))
  await settle()
  const w = writes(calls)
  expect(w).toHaveLength(2)
  expect(w.map(x => (x.data as { modVersion?: unknown }).modVersion)).toEqual(['9.8.7', '9.8.7'])
  // Read once: a process loads one version.
  expect(read.filter(p => p.endsWith('/.claude-plugin/plugin.json'))).toHaveLength(1)
})

test('a plugin.json that is unreadable or names no plain version leaves the version out', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  let answer: { value: string } | { deny: string } = { deny: 'ENOENT' }
  engine(on, [])
  artifacts(on, calls)
  on('fs.read', (_, e) => (e.path.endsWith('/.claude-plugin/plugin.json') ? answer : { deny: `ENOENT: ${e.path}` }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  answer = { value: '{"version":"1.3.0-beta<b>"}' }
  await $.tool.call(card('Job\n\n✱ One\n○ Two'))
  await settle()
  answer = { value: '{"version":"1.3.0"}' }
  await $.tool.call(card('Job\n\n✓ One\n✱ Two'))
  await settle()
  // A failed read is tried again at the next write, and a version found then is used.
  expect(writes(calls).map(x => (x.data as { modVersion?: unknown }).modVersion)).toEqual([undefined, undefined, '1.3.0'])
})

test("a document this session doesn't know the version of is read, then written once more", { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls, { stored: 7 })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  // An id needs no lookup.
  expect(calls.map(c => c.tool)).toEqual(['db_write', 'db_get', 'db_write'])
  expect(writes(calls)[1]!.ifVersion).toBe(7)
  // Then the version it made is kept for the next update.
  await $.tool.call(card('Job\n\n✓ One'))
  await settle()
  expect(calls.map(c => c.tool).slice(3)).toEqual(['db_write'])
  expect(writes(calls)[2]!.ifVersion).toBe(8)
})

test('a shared page is written with the shared_live its refusal names', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls, { shared: 'org' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await $.tool.call(card('Job\n\n✓ One'))
  await settle()
  expect(calls.map(c => c.args.shared_live)).toEqual([undefined, 'org', 'org'])
  expect(writes(calls).map(w => w.ifVersion)).toEqual([undefined, undefined, 1])
})

test('with no live page set, or no artifacts server, nothing is written', async ($, on) => {
  const sent: string[] = []
  const calls: McpCall[] = []
  engine(on, sent)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const first = await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(sent).toHaveLength(1)
  expect(calls).toEqual([])
  expect(first.context ?? []).toEqual([])
})

test("another server's db_write never gets the steps", { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls, { tools: ['mcp__notes_db__db_write', 'mcp__my-artifacts-sync__db_write'] })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(calls).toEqual([])
})

test('TASK_PROGRESS_PAGE sets the live page when the option is empty', async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  on('env.get', (_, e) => ({ value: e.name === 'TASK_PROGRESS_PAGE' ? 'link-from-env' : undefined }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(calls[0]?.args.slug).toBe('link-from-env')
  expect(writes(calls)).toHaveLength(1)
})

test('a page write that fails leaves the card as it went', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const sent: string[] = []
  engine(on, sent)
  on('session.id', () => ({ value: 's' }))
  on('tool.list', () => ({ value: [{ name: DB_WRITE, description: '', mcp: true }] }))
  on('mcp.call', () => {
    throw new Error('server down')
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call(card('Job\n\n✓ One\n○ Two'))
  await settle()
  expect(ran.isError).not.toBe(true)
  expect(sent).toEqual([`Job · 1/2 · 50%\n\n✱ Job · 1/2 · 50% 🟩🟩🟩⬜⬜\n✓ ${I}› One\n○ ${I}› Two`])
})

test('a start_new with no steps yet empties the live page too', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✓ One\n✱ Two'))
  await $.tool.call({ ...card('Next job'), start_new: true })
  await settle()
  const last = writes(calls).at(-1)!
  expect(last.ifVersion).toBe(1)
  expect(last.data).toMatchObject({ title: 'Next job', steps: [], done: 0, total: 0, pct: 0 })
})

test('a page write that failed is said on the checklist result, once for each reason', { options: { livePage: PAGE_ID } }, async ($, on) => {
  engine(on)
  on('session.id', () => ({ value: 's' }))
  on('tool.list', () => ({ value: [{ name: DB_WRITE, description: '', mcp: true }] }))
  // A hook that throws is skipped, not a failed call: the server answers an error.
  on('mcp.call', () => ({ value: { content: [{ type: 'text', text: 'server down' }], isError: true } }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const first = await $.tool.call(card('Job\n\n✱ One'))
  expect(first.context).toEqual(['task-progress live page: failed: db_write on claude-artifacts refused: server down'])
  // The same reason again goes unsaid.
  const second = await $.tool.call(card('Job\n\n✓ One'))
  expect(second.context ?? []).toEqual([])
})

test('with no artifacts server in the list, the page writer asks for it by name', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls, { tools: [CHECKLIST], connects: true })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(calls.map(c => `${c.server} ${c.tool}`)).toEqual(['claude-artifacts db_write'])
})

test('a checklist update the thread server refuses never reaches the page', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on, [], [], true)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(calls).toEqual([])
})

const PER_PROJECT = `chan_Other=other-link;\nchan_A1=${PAGE_ID}`

test('each project writes to its own page, named by the wake', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  // A later message naming another project doesn't move the thread.
  await $.prompt.submit({ text: wake('chan_Other'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(calls.map(c => c.args.slug)).toEqual([PAGE_ID])
  expect(writes(calls)).toHaveLength(1)
})

test('another project looks up its own page', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_Other'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(calls[0]?.tool).toBe('get_artifact')
  expect(calls[0]?.args.slug).toBe('other-link')
})

test('a thread no entry names writes nowhere', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_Elsewhere'), wait: true, origin: { kind: 'projects-relay' } })
  const first = await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(calls).toEqual([])
  expect(first.context ?? []).toEqual([])
})

test('beside project entries a bare link is ignored, so no other project reaches a page', { options: { livePage: `chan_Other=other-link, ${PAGE_ID}` } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_Elsewhere'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(calls).toEqual([])
})

test('a thread whose project is not known yet writes nowhere when the setting names projects', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(calls).toEqual([])
})

test('each page document names its project, the name learned from a later wake', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  // Another project's name never lands on this thread's project.
  await $.prompt.submit({ text: wake('chan_Other', 'Elsewhere'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One\n○ Two'))
  await $.prompt.submit({ text: wake('chan_A1', 'Forms &amp; &#39;Things&#39;'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✓ One\n✱ Two'))
  await settle()
  expect(writes(calls).map(w => (w.data as { project?: unknown }).project)).toEqual([
    { id: 'chan_A1' },
    { id: 'chan_A1' },
    { id: 'chan_A1', name: "Forms & 'Things'" },
  ])
})

// The first wake, as the coordinator's relay carries it: its tags escaped.
const relayedWake = (project: string, name: string) =>
  `<coordinator-relay>&lt;wake reason="spawn"&gt;&lt;project id="${project}" name="${name}" type="project"&gt;&lt;thread ts="cmsg_1"&gt;&lt;/thread&gt;&lt;/project&gt;&lt;/wake&gt;<note>go</note></coordinator-relay>`

test('a thread learns its project name from the escaped first wake in the relay', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: relayedWake('chan_A1', 'Forms &amp;amp; Things'), wait: true, origin: { kind: 'projects-relay' } })
  // A later wake names the id alone and keeps the name learned.
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(writes(calls).map(w => (w.data as { project?: unknown }).project)).toEqual([
    { id: 'chan_A1', name: 'Forms & Things' },
  ])
})

test('an escaped first wake with escaped quotes still names its project', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const quoted = relayedWake('chan_A1', 'Forms &amp;amp; Things').replace(/"/g, '&quot;')
  await $.prompt.submit({ text: quoted, wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(writes(calls).map(w => (w.data as { project?: unknown }).project)).toEqual([
    { id: 'chan_A1', name: 'Forms & Things' },
  ])
})

// The transcript as the engine reads it back: the session context, then the
// wakes, each a user row.
const transcript = (on: On, rows: { role: 'user' | 'assistant'; text: string }[], reads: number[] = []) =>
  on('session.messages', () => {
    reads.push(1)
    return { value: rows.map(r => ({ ...r, toolUses: [] })) }
  })
const whereYouAre = (project: string, name: string) =>
  `<session-context>\n## Where you are\n\nProject: "${name}" (id: \`${project}\`)\nVisibility: private.\n</session-context>`

test('a thread whose first wake came before the mod loaded reads its project name from the transcript', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  const reads: number[] = []
  engine(on)
  artifacts(on, calls)
  transcript(on, [
    { role: 'user', text: wake('chan_A1', 'Forms &amp; Things') },
    { role: 'user', text: wake('chan_A1') },
  ], reads)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  // The mod sees only the later wake, which names the id alone.
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await $.tool.call(card('Job\n\n✓ One'))
  await settle()
  expect(writes(calls).map(w => (w.data as { project?: unknown }).project)).toEqual([
    { id: 'chan_A1', name: 'Forms & Things' },
    { id: 'chan_A1', name: 'Forms & Things' },
  ])
  // Read once, and the name kept for later updates.
  expect(reads).toHaveLength(1)
})

test('a thread that saw no wake finds its project and name in the session context', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  transcript(on, [
    { role: 'user', text: whereYouAre('chan_A1', 'Task "Progress" & co') },
    // What Claude or a tool writes never names the project.
    { role: 'assistant', text: whereYouAre('chan_Other', 'Elsewhere') },
  ])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(calls.filter(c => c.tool === 'db_write').map(c => c.args.slug)).toEqual([PAGE_ID])
  expect(writes(calls).map(w => (w.data as { project?: unknown }).project)).toEqual([
    { id: 'chan_A1', name: 'Task "Progress" & co' },
  ])
})

test('the transcript never names another project than the one the thread knows', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  transcript(on, [{ role: 'user', text: wake('chan_Other', 'Elsewhere') }])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(writes(calls).map(w => (w.data as { project?: unknown }).project)).toEqual([{ id: 'chan_A1' }])
})

test('a tag or project line quoted inside other text in the transcript counts for nothing', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  transcript(on, [
    { role: 'user', text: `<system-reminder>An example: ${wake('chan_X', 'Demo')}</system-reminder>` },
    { role: 'user', text: `Base directory for this skill\n${whereYouAre('chan_X', 'Demo')}` },
  ])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(writes(calls)[0]!.data).not.toHaveProperty('project')
})

test('a transcript that could not be read is read again at the next update', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  let tries = 0
  engine(on)
  artifacts(on, calls)
  on('session.messages', () => {
    if (++tries === 1) throw new Error('busy')
    return { value: [{ role: 'user' as const, text: wake('chan_A1', 'Named'), toolUses: [] }] }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  await $.tool.call(card('Job\n\n✓ One'))
  await settle()
  expect(writes(calls).map(w => (w.data as { project?: unknown }).project)).toEqual([
    { id: 'chan_A1' },
    { id: 'chan_A1', name: 'Named' },
  ])
})

test('a project the person or the sender quotes in a relay names nothing; the wake it carries does', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  const quoting = `<coordinator-relay><relay from="coordinator"><cited author="user">see ${wake('chan_Other', 'Elsewhere')}</cited><note>like ${wake('chan_Other', 'Elsewhere')}</note></relay></coordinator-relay>${wake('chan_A1', 'Mine')}`
  transcript(on, [{ role: 'user', text: quoting }])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  // The same holds for a relay the mod sees as it comes in.
  await $.prompt.submit({ text: quoting.replace(wake('chan_A1', 'Mine'), ''), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✓ One'))
  await settle()
  expect(calls.filter(c => c.tool === 'db_write').map(c => c.args.slug)).toEqual([PAGE_ID, PAGE_ID])
  expect(writes(calls).map(w => (w.data as { project?: unknown }).project)).toEqual([
    { id: 'chan_A1', name: 'Mine' },
    { id: 'chan_A1', name: 'Mine' },
  ])
})

test('with no page the transcript is not read', async ($, on) => {
  const reads: number[] = []
  engine(on)
  transcript(on, [{ role: 'user', text: wake('chan_A1', 'Named') }], reads)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(reads).toEqual([])
})

test('a thread outside any project writes its page document with no project', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(writes(calls)).toHaveLength(1)
  expect(writes(calls)[0]!.data).not.toHaveProperty('project')
})

// ---- waiting on the person ---------------------------------------------------

const DECIDE = 'mcp__hearthbot__request_decision'
const POST = 'mcp__hearthbot__post_message'

// Wakes as a project thread gets them: the person's message, a decision they
// picked, the coordinator passing on their words, and one that only reports.
const personWake = `<wake reason="mention"><project id="chan_A1" type="project"><thread ts="cmsg_T1"><message trigger="true" from="human" trust="principal" author="Dana" id="cmsg_9">yes, go</message></thread></project></wake>`
const decisionWake = `<wake reason="decision-answered"><project id="chan_A1" type="project"><thread ts="cmsg_T1"></thread></project></wake>`
const citedWake = `<coordinator-relay><relay from="coordinator"><cited id="cmsg_8" author="user" name="Dana">the second one</cited><note>Dana picked.</note></relay></coordinator-relay><wake reason="relay"><project id="chan_A1" type="project"><thread ts="cmsg_T1"></thread></project></wake>`
const statusWake = `<wake reason="thread-computer-status"><project id="chan_A1" type="project"><thread ts="cmsg_T1"></thread></project><system-note>status=linked</system-note></wake>`

const waits = (calls: McpCall[]) =>
  writes(calls).map(w => (w.op === 'update' ? (w.data as { waiting?: unknown }).waiting : (w.data as { waiting?: unknown }).waiting ?? 'none'))

test('a decision card is a wait until the person answers, and the page shows it', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: personWake, wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  await $.tool.call({ tool: DECIDE, question: 'Which   layout\nshould it use?', options: [], recommended: 0 } as never)
  await settle()
  // A wake that only reports leaves the wait; the checklist carries it, and the thread.
  await $.prompt.submit({ text: statusWake, wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✓ One\n✱ Two'))
  await settle()
  await $.prompt.submit({ text: personWake, wait: true, origin: { kind: 'projects-relay' } })
  await settle()
  const w = writes(calls)
  expect(w.map(x => x.op)).toEqual(['set', 'update', 'set', 'update'])
  expect(w[0]!.data).not.toHaveProperty('waiting')
  expect(w[0]!.data).toMatchObject({ thread: 'cmsg_T1' })
  expect(w[1]!.data).toMatchObject({ waiting: { kind: 'decision', text: 'Which layout should it use?' } })
  expect(typeof (w[1]!.data as { updatedAt?: unknown }).updatedAt).toBe('string')
  expect(w[2]!.data).toMatchObject({ thread: 'cmsg_T1', waiting: { kind: 'decision' } })
  expect(w[3]!.data).toMatchObject({ waiting: { __delete__: true } })
  // Each write names the version the one before it made.
  expect(w.map(x => x.ifVersion)).toEqual([undefined, 1, 2, 3])
})

test('a picked decision, the person’s words passed on, or taking the card back ends the wait', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  for (const end of [decisionWake, citedWake, 'close']) {
    await $.tool.call({ tool: DECIDE, question: 'Ship it?', options: [], recommended: 0 } as never)
    if (end === 'close') await $.tool.call({ tool: 'mcp__hearthbot__close_decision', message_id: 'cmsg_5' } as never)
    else await $.prompt.submit({ text: end, wait: true, origin: { kind: 'projects-relay' } })
  }
  await settle()
  expect(waits(calls)).toEqual([
    'none',
    { kind: 'decision', text: 'Ship it?', since: expect.any(String) },
    { __delete__: true },
    { kind: 'decision', text: 'Ship it?', since: expect.any(String) },
    { __delete__: true },
    { kind: 'decision', text: 'Ship it?', since: expect.any(String) },
    { __delete__: true },
  ])
})

test('a reply that opens with a question is a wait; a question further down, in code or in a link is not', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await $.tool.call({ tool: POST, text: 'Done: the [PR](https://x.test/?a=1) is open, with `a?b`.\n\nWant me to add tests too?' } as never)
  await settle()
  expect(waits(calls)).toEqual(['none'])
  await $.tool.call({ tool: POST, text: '## What went wrong?\n\n**Why did CI fail?** A flaky test.\n\n> Can it run?' } as never)
  await settle()
  expect(waits(calls)).toEqual(['none'])
  await $.tool.call({ tool: POST, text: '## Status\nI need one thing. Should the page keep **finished** threads? Then I can go on.\n\nDetails below.' } as never)
  await settle()
  expect(waits(calls)[1]).toEqual({ kind: 'question', text: 'Should the page keep finished threads?', since: expect.any(String) })
  // The same question again changes nothing on the page.
  await $.tool.call({ tool: POST, text: 'Should the page keep finished threads?' } as never)
  await settle()
  expect(writes(calls)).toHaveLength(2)
})

test('a permission prompt is a wait while it is open, and the ask beneath it shows again after', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  on('session.state', (_, e) => ({ status: e.status }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await $.tool.call({ tool: POST, text: 'Can I merge it?' } as never)
  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await $.session.state({ status: 'busy' })
  await settle()
  expect(waits(calls)).toEqual([
    'none',
    { kind: 'question', text: 'Can I merge it?', since: expect.any(String) },
    { kind: 'permission', text: 'A permission prompt is open', since: expect.any(String) },
    { kind: 'question', text: 'Can I merge it?', since: expect.any(String) },
  ])
})

test('a wait before the first checklist update writes nothing until that update carries it', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: DECIDE, question: 'Start?', options: [], recommended: 0 } as never)
  await settle()
  expect(writes(calls)).toEqual([])
  await $.tool.call(card('Job\n\n○ One'))
  await settle()
  expect(waits(calls)).toEqual([{ kind: 'decision', text: 'Start?', since: expect.any(String) }])
})

test('with no live page set, a wait writes nothing', async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await $.tool.call({ tool: DECIDE, question: 'Start?', options: [], recommended: 0 } as never)
  await settle()
  expect(calls).toEqual([])
})

test('a wait never brings back a document cleared from the page', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  const page = artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  page.clear()
  await $.tool.call({ tool: DECIDE, question: 'Start?', options: [], recommended: 0 } as never)
  await settle()
  // The update is refused, read again and refused again: nothing is made.
  expect(calls.map(c => c.tool)).toEqual(['db_write', 'db_write', 'db_get', 'db_write'])
  expect(writes(calls).slice(1).every(w => w.op === 'update')).toBe(true)
  // The next checklist update writes the whole card again, with the wait.
  await $.tool.call(card('Job\n\n✓ One'))
  await settle()
  expect(writes(calls).at(-1)).toMatchObject({ op: 'set', data: { waiting: { kind: 'decision' } } })
})

test('a background notification, a schedule or another session never ends a wait; a typed prompt does', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await $.tool.call({ tool: POST, text: 'Should I also update the README?' } as never)
  for (const kind of ['task-notification', 'scheduled-trigger', 'peer', 'peer-send-message'] as const)
    await $.prompt.submit({ text: 'Agent "x" finished.', wait: true, origin: { kind } })
  await settle()
  expect(waits(calls)).toEqual(['none', { kind: 'question', text: 'Should I also update the README?', since: expect.any(String) }])
  await $.prompt.submit({ text: 'yes please', wait: true, origin: { kind: 'composer' } })
  await settle()
  expect(waits(calls).at(-1)).toEqual({ __delete__: true })
})

test("another server's post_message is no ask; one beside its own checklist tool is", { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls, { tools: [DB_WRITE, 'mcp__slack__post_message', 'mcp__threads__update_progress_checklist', 'mcp__threads__post_message'] })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await $.tool.call({ tool: 'mcp__slack__post_message', text: 'Can someone review PR 12?' } as never)
  await settle()
  expect(waits(calls)).toEqual(['none'])
  await $.tool.call({ tool: 'mcp__threads__post_message', text: 'Can I merge it?' } as never)
  await settle()
  expect(waits(calls)[1]).toMatchObject({ kind: 'question', text: 'Can I merge it?' })
})

test('a session waiting only for its next input is no wait', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  on('session.state', (_, e) => ({ status: e.status }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
  await $.session.state({ status: 'idle' })
  await settle()
  expect(waits(calls)).toEqual(['none'])
})

test("a wake that shows the person's earlier message beside its own report leaves the wait", { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await $.tool.call({ tool: DECIDE, question: 'Merge?', options: [], recommended: 0 } as never)
  const context = `<wake reason="project-activity"><project id="chan_A1" type="project"><thread ts="cmsg_T1"><message from="human" trust="principal" id="cmsg_2">earlier words</message><message trigger="true" from="agent" trust="relay" id="cmsg_3">another thread finished</message></thread></project></wake>`
  await $.prompt.submit({ text: context, wait: true, origin: { kind: 'projects-relay' } })
  await $.prompt.submit({ text: '<wake reason="decision-expired"><project id="chan_A1" type="project"></project></wake>', wait: true, origin: { kind: 'projects-relay' } })
  await settle()
  expect(waits(calls)).toEqual(['none', { kind: 'decision', text: 'Merge?', since: expect.any(String) }])
})

test('a wait that changes while a checklist update is on its way is written as it stands', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  on('session.state', (_, e) => ({ status: e.status }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  // The prompt is answered while the first checklist write waits its turn.
  const going = $.tool.call(card('Job\n\n✱ One'))
  await $.session.state({ status: 'busy' })
  await going
  await settle()
  expect(waits(calls).at(-1)).toEqual('none')
})

// A thread's process can end while it waits and start again for the next wake,
// which reaches it before the mod has loaded: the wait comes back from the
// transcript's kept values, and the answer is read from the transcript. Here
// the wait is made in the run, and the next turn's wake goes unheard.
const askRow = (tool: string, input: Record<string, unknown>, outcome: { text?: string; isError?: boolean } = { text: 'posted' }) => ({ role: 'assistant' as const, text: '', toolUses: [{ tool_use_id: 'tu', tool, input, ...outcome }] })
const rows = (on: On, list: unknown[], reads: number[] = []) =>
  on('session.messages', () => {
    reads.push(1)
    return { value: list as never }
  })

test("a wait kept from before a restart ends at the thread's next call when the transcript shows the person's answer", { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  rows(on, [
    askRow(DECIDE, { question: 'Ship it?' }),
    { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'tu', text: 'posted' }] },
    // The answer's wake, which no hook heard.
    { role: 'user', text: personWake, toolUses: [] },
  ])
  on('turn.start', () => ({ turnId: 't' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✓ One'))
  await $.tool.call({ tool: DECIDE, question: 'Ship it?', options: [], recommended: 0 } as never)
  await $.turn.start({} as never)
  await $.tool.call({ tool: POST, text: 'Merged.' } as never)
  await settle()
  expect(waits(calls)).toEqual(['none', { kind: 'decision', text: 'Ship it?', since: expect.any(String) }, { __delete__: true }])
})

test('a kept wait stands while the newest ask comes after the person last spoke, or a wake only reports', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  rows(on, [
    { role: 'user', text: personWake, toolUses: [] },
    askRow(POST, { text: 'Which layout should it use?' }),
    { role: 'user', text: statusWake, toolUses: [] },
    // The person's words quoted in a tool's result are not theirs to this turn.
    { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'x', text: personWake }] },
  ])
  on('turn.start', () => ({ turnId: 't' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✓ One'))
  await $.tool.call({ tool: POST, text: 'Which layout should it use?' } as never)
  await $.turn.start({} as never)
  await $.tool.call(card('Job\n\n✓ One\n✓ Two'))
  await settle()
  expect(waits(calls).at(-1)).toMatchObject({ kind: 'question', text: 'Which layout should it use?' })
})

test("while a wait stands the transcript is read at a turn's first call and at its replies, not after the turn asks", { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  const reads: number[] = []
  engine(on)
  artifacts(on, calls)
  on('turn.start', () => ({ turnId: 't' }))
  rows(on, [askRow(DECIDE, { question: 'Ship it?' })], reads)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  // No wait: nothing read.
  await $.tool.call(card('Job\n\n✱ One'))
  await $.tool.call({ tool: DECIDE, question: 'Ship it?', options: [], recommended: 0 } as never)
  await $.tool.call({ tool: POST, text: 'Over to you.' } as never)
  await settle()
  // The project's name was looked up once; no wait was checked.
  expect(reads).toHaveLength(1)
  // A new turn whose wake no hook heard: read once, the wait standing.
  await $.turn.start({} as never)
  await $.tool.call(card('Job\n\n✓ One'))
  await settle()
  expect(reads).toHaveLength(2)
  // Other calls read nothing more; a reply reads again, as an answer may have joined the turn.
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  await $.tool.call({ tool: POST, text: 'Still here.' } as never)
  await settle()
  expect(reads).toHaveLength(3)
  expect(waits(calls).at(-1)).toMatchObject({ kind: 'decision', text: 'Ship it?' })
})

test('an ask refused, still in flight, or on a server not listed yet is read as the transcript holds it; a quoted wake answers nothing', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  let list: unknown[] = []
  engine(on)
  artifacts(on, calls)
  on('turn.start', () => ({ turnId: 't' }))
  on('session.messages', () => ({ value: list as never }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✓ One'))
  await $.tool.call({ tool: DECIDE, question: 'Ship it?', options: [], recommended: 0 } as never)
  // An ask on a server the tool list doesn't name yet still stands in front of an older answer.
  list = [{ role: 'user', text: personWake, toolUses: [] }, askRow('mcp__threads__post_message', { text: 'Ship it?' })]
  await $.turn.start({} as never)
  await $.tool.call({ tool: POST, text: 'Waiting.' } as never)
  // A reminder quoting a wake, a wake inside a line, and a summary quoting one on its own line answer nothing.
  list = [
    askRow(DECIDE, { question: 'Ship it?' }),
    { role: 'user', text: `<system-reminder>\n${personWake}\n</system-reminder>\nsee ${personWake}`, toolUses: [] },
    { role: 'user', text: `This session is being continued from an earlier conversation.\n${personWake}`, toolUses: [] },
  ]
  await $.turn.start({} as never)
  await $.tool.call({ tool: POST, text: 'Waiting.' } as never)
  await settle()
  expect(waits(calls).at(-1)).toMatchObject({ kind: 'decision' })
  // The answer beside a tool's result, behind an ask that was refused and one in flight, ends it.
  list = [
    askRow(DECIDE, { question: 'Ship it?' }),
    { role: 'user', text: personWake, toolUses: [], toolResults: [{ tool_use_id: 'tu', text: 'posted' }] },
    askRow(DECIDE, { question: 'Again?' }, { text: 'denied', isError: true }),
    askRow(POST, { text: 'And now?' }, {}),
  ]
  await $.turn.start({} as never)
  await $.tool.call({ tool: POST, text: 'Thanks.' } as never)
  await settle()
  expect(waits(calls).at(-1)).toEqual({ __delete__: true })
})

test("an answer far back in a long turn still ends the wait; a chat connector's question after it doesn't hide it", { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls, { tools: [DB_WRITE, CHECKLIST, POST, DECIDE, 'mcp__slack__post_message'] })
  on('turn.start', () => ({ turnId: 't' }))
  rows(on, [
    askRow(DECIDE, { question: 'Ship it?' }),
    { role: 'user', text: personWake, toolUses: [] },
    askRow('mcp__slack__post_message', { text: 'Can someone review PR 12?' }),
    ...Array.from({ length: 60 }, () => askRow('Bash', { command: 'ls' }, { text: 'ok' })),
  ])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✓ One'))
  await $.tool.call({ tool: DECIDE, question: 'Ship it?', options: [], recommended: 0 } as never)
  await $.turn.start({} as never)
  await $.tool.call({ tool: POST, text: 'Merged.' } as never)
  await settle()
  expect(waits(calls).at(-1)).toEqual({ __delete__: true })
})

test('resolving the thread ends any wait; reopening it starts none', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✓ One'))
  await $.tool.call({ tool: POST, text: 'Did it show up on the page?' } as never)
  await $.tool.call({ tool: 'mcp__hearthbot__set_thread_resolved', resolved: false } as never)
  // Another thread's resolve is not this one's.
  await $.tool.call({ tool: 'mcp__hearthbot__set_thread_resolved', resolved: true, thread_id: 'cmsg_other' } as never)
  await $.tool.call({ tool: 'mcp__hearthbot__set_thread_resolved', resolved: true } as never)
  await settle()
  expect(waits(calls)).toEqual([
    'none',
    { kind: 'question', text: 'Did it show up on the page?', since: expect.any(String) },
    { __delete__: true },
  ])
})

test("a thread's wait, page, thread and project are kept with the conversation", { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  const kept = new Map<string, unknown>()
  engine(on)
  artifacts(on, calls)
  on('state.set', (_, e, next) => {
    const w = e as { key: string; lasts?: string }
    kept.set(w.key, w.lasts)
    return next(e)
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1', 'Forms'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await $.tool.call({ tool: DECIDE, question: 'Ship it?', options: [], recommended: 0 } as never)
  await settle()
  for (const key of ['waiting', 'pageSent', 'thread', 'project']) expect([key, kept.get(key)]).toEqual([key, 'transcript'])
})

// ---- a project's own logo and color ------------------------------------------

const LOGO_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#e39a52"/></svg>'
const b64 = (text: string) => btoa(text)

// A thread's folder holding one repo, shop, as a cloud thread clones it
// beside the others: the file system the hooks see, served by the test.
const repoFolder = (on: On, files: Record<string, string>, opts: { links?: Record<string, string>; unreadable?: string[]; outside?: Record<string, string>; repoAbove?: boolean; homeAbove?: boolean } = {}) => {
  const all = new Map<string, string>([['shop/.git/HEAD', 'ref: refs/heads/main\n'], ...Object.entries(files).map(([p, t]) => [`shop/${p}`, t] as [string, string]), ...Object.entries(opts.outside ?? {})])
  // The thread's folder is where the first listing looks; paths come absolute.
  let root: string | undefined
  const norm = (p: string) => {
    const at = root !== undefined && (p === root || p.startsWith(root + '/')) ? p.slice(root.length + 1) : p
    return at.replace(/^\.\/?/, '').replace(/\/$/, '')
  }
  const isDir = (p: string) => p === '' || [...all.keys()].some(k => k.startsWith(p + '/'))
  const enc = (t: string) => btoa(unescape(encodeURIComponent(t)))
  on('fs.read', (_, e) => {
    if (opts.unreadable?.includes(norm(e.path))) return { deny: `EACCES: ${e.path}` }
    const t = all.get(norm(e.path))
    if (t === undefined) return { deny: `ENOENT: ${e.path}` }
    return { value: e.as === 'bytes' ? { base64: enc(t) } : t }
  })
  // The user's home folder as the thread folder's parent, where asked.
  if (opts.homeAbove === true)
    on('env.get', (_, e) => ({ value: e.name === 'HOME' && root !== undefined ? root.slice(0, root.lastIndexOf('/')) : undefined }))
  // A repo above the thread's folder: a .git outside it, where asked.
  on('fs.exists', (_, e) => ({ value: (opts.repoAbove === true && root !== undefined && e.path.endsWith('/.git') && !e.path.startsWith(root + '/')) || all.has(norm(e.path)) || isDir(norm(e.path)) }))
  on('fs.stat', (_, e) => {
    root ??= e.path.replace(/\/$/, '')
    const p = norm(e.path)
    const t = all.get(p)
    if (t === undefined && !isDir(p)) return { deny: `ENOENT: ${e.path}` }
    // A link listed in links lands where it says, outside the folder.
    const link = opts.links?.[p]
    const realPath = link ?? (p === '' ? root : `${root}/${p}`)
    return { value: { kind: t === undefined ? 'dir' : 'file', size: t === undefined ? 0 : new TextEncoder().encode(t).length, mtimeMs: 0, isLink: false, version: 1, ...(e.resolve ? { realPath } : {}) } as never }
  })
  on('fs.list', (_, e) => {
    const p = norm(e.path)
    if (!isDir(p)) return { deny: `ENOENT: ${e.path}` }
    const names = new Map<string, boolean>()
    for (const k of all.keys()) {
      if (p !== '' && !k.startsWith(p + '/')) continue
      const rest = p === '' ? k : k.slice(p.length + 1)
      const [name, ...more] = rest.split('/')
      names.set(name!, more.length > 0 || names.get(name!) === true)
    }
    return { value: [...names].map(([name, dir]) => ({ name, kind: dir ? 'dir' : 'file', size: 0, mtimeMs: 0, isLink: false }) as const) }
  })
}

// Finding a brand reads many files: let every read answer.
const settleBrand = async () => {
  for (let i = 0; i < 60; i++) await settle()
}

const brandWrites = (calls: McpCall[]) => writes(calls).filter(w => String(w.path).startsWith('brands/'))

test("a thread sends its repo's logo and brand color to the page, once", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'web/public/favicon.svg': LOGO_SVG,
    'web/public/manifest.webmanifest': JSON.stringify({ theme_color: '#16130f' }),
    'web/src/app.css': ':root{--ground:#16130f;--accent: #E39A52;}\n:root[data-look="light"]{--accent:#a8561a}',
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  const sent = brandWrites(calls)
  expect(sent.length).toBeGreaterThan(0)
  // A later update sends it no more.
  await $.tool.call(card('Job\n\n✓ One\n✱ Two'))
  await settleBrand()
  expect(brandWrites(calls)).toHaveLength(sent.length)
  expect(new Set(sent.map(w => w.path))).toEqual(new Set(['brands/chan_A1']))
  const data = sent.at(-1)!.data as Record<string, unknown>
  // The stylesheet's accent wins over the manifest's toolbar color.
  expect(data.color).toBe('#e39a52')
  expect(data.logo).toBe(`data:image/svg+xml;base64,${b64(LOGO_SVG)}`)
  expect(data.from).toBe('shop')
})

test("an app with its icon in icons/ and its colors in index.html's own style sends both", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'icons/icon.svg': LOGO_SVG,
    'manifest.webmanifest': JSON.stringify({ theme_color: '#F4F6F5' }),
    'index.html': '<!doctype html><!-- <style>:root{--accent:#ff0000}</style> --><style>\n:root{\n  --bg:#F4F6F5; --accent:#0F7B62; --accent-ink:#0A5D4A;\n}\n@media (prefers-color-scheme: dark){:root{--accent:#46c49f}}\n</style><body></body>',
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  const data = brandWrites(calls).at(-1)!.data as Record<string, unknown>
  // The page's default theme accent, not the commented-out one, the dark
  // theme's or the manifest's near-white toolbar.
  expect(data.color).toBe('#0f7b62')
  expect(data.logo).toBe(`data:image/svg+xml;base64,${b64(LOGO_SVG)}`)
})

test('an icon the app\'s page links to is its logo; a URL or a path that climbs out is not', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'web/index.html': '<link rel="icon" href="https://x.test/a.svg"><link rel="shortcut icon" href="../secret.svg"><link rel="stylesheet" href="brand/mark.svg"><link rel="icon" type="image/svg+xml" href="./brand/mark.svg?v=2">',
    'web/brand/mark.svg': LOGO_SVG,
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  const data = brandWrites(calls).at(-1)!.data as Record<string, unknown>
  expect(data.logo).toBe(`data:image/svg+xml;base64,${b64(LOGO_SVG)}`)
  expect(data.from).toBe('shop')
})

test("a manifest.webmanifest in the repo's top folder gives its theme color where nothing else does", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, { 'manifest.webmanifest': JSON.stringify({ theme_color: '#5C6BC7' }) })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect((brandWrites(calls).at(-1)!.data as Record<string, unknown>).color).toBe('#5c6bc7')
})

test('a logo and color kept anywhere in the repo are found; built output, dependencies and tests are not searched', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'node_modules/pkg/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>',
    'dist/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>',
    'tests/fixtures/brand.css': ':root{--brand:#123456}',
    'node_modules/pkg/styles.css': ':root{--brand:#654321}',
    'packages/site/assets/img/company-logo.svg': LOGO_SVG,
    'packages/site/assets/img/app-icon.png': 'not a png',
    'packages/site/theme/_colors.scss': ':root { --brand: #7A4FE0; }',
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({
    color: '#7a4fe0',
    logo: `data:image/svg+xml;base64,${b64(LOGO_SVG)}`,
    from: 'shop',
  }))
})

test("a page's style block for the dark theme or for print is no default", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'index.html': '<style media="all">:root{--accent:#0F7B62}</style><style media="(prefers-color-scheme: dark)">:root{--accent:#46c49f}</style><style media=print>:root{--accent:#000000}</style>',
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({ color: '#0f7b62' }))
})

test('a file that cannot be read is passed over and the search goes on', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'index.html': '<style>:root{--brand:#c9348a}</style>',
    'manifest.webmanifest': JSON.stringify({ theme_color: '#2f6fe4' }),
    // The page is listed and passes its size check, but its read fails.
  }, { unreadable: ['shop/index.html'] })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({ color: '#2f6fe4' }))
})

test("a UI icon, another company's logo or a submodule's is never the logo; the app's favicon is", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  const OTHER = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>'
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'src/components/icons/logout.svg': OTHER,
    'src/components/icons/icon-close.svg': OTHER,
    'src/components/icons/question-mark.svg': OTHER,
    'src/auth/google-logo.svg': OTHER,
    'libs/ui-kit/.git': 'gitdir: ../../.git/modules/ui-kit',
    'libs/ui-kit/logo.svg': OTHER,
    'public/favicon.svg': LOGO_SVG,
    'src/styles/theme-dark.css': ':root{--primary:#93c5fd}',
    'src/styles/theme.css': ':root{--primary:#1d4ed8}',
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({
    logo: `data:image/svg+xml;base64,${b64(LOGO_SVG)}`,
    // The default theme's stylesheet, not the dark one that sorts first.
    color: '#1d4ed8',
  }))
})

test("of repos side by side the one with the strongest find gives the brand; files outside a repo are never read", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  // shop is the web app; api (first by name) has only a docs favicon. A file
  // beside them, outside any repo, is nobody's brand.
  repoFolder(on, { 'public/Logo.SVG': LOGO_SVG, 'src/globals.css': ':root{--brand:#c9348a}' }, {
    outside: {
      'api/.git/HEAD': 'ref: refs/heads/main\n',
      'api/docs/swagger/favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1"/></svg>',
      'client-logo.svg': LOGO_SVG,
    },
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({
    from: 'shop',
    color: '#c9348a',
    logo: `data:image/svg+xml;base64,${b64(LOGO_SVG)}`,
  }))
})

test("a plain logo beats its variants, an integration's logo and a docs site's theme count for nothing, and a commented-out SCSS line is no color", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  const WHITE = '<svg xmlns="http://www.w3.org/2000/svg"><path fill="#fff" d="M0 0"/></svg>'
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'src/integrations/jira-logo.svg': WHITE,
    'public/logo-white.svg': WHITE,
    'public/logo.svg': LOGO_SVG,
    'docs/custom.css': ':root{--primary:#3eaf7c}',
    'src/styles/globals.scss': ':root {\n  --primary: #1d4ed8;\n  // --primary: #ff0000;  (old red)\n  background: url(http://x.test/a.png);\n}',
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({
    logo: `data:image/svg+xml;base64,${b64(LOGO_SVG)}`,
    color: '#1d4ed8',
  }))
})

test("a thread started in a folder inside a repo searches that folder", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  // The thread's folder is an app inside a monorepo: no .git of its own.
  repoFolder(on, {}, { outside: { 'public/logo.svg': LOGO_SVG }, repoAbove: true })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  const data = brandWrites(calls).at(-1)?.data as Record<string, unknown>
  expect(data).toEqual(expect.objectContaining({ logo: `data:image/svg+xml;base64,${b64(LOGO_SVG)}` }))
  // Named from the repo's folder down, so threads at its top agree with it.
  expect(String(data.from).split('/')).toHaveLength(2)
})

test("logo variants at the top come after the app's plain logo, and a // inside an SCSS block comment cuts nothing", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  const WHITE = '<svg xmlns="http://www.w3.org/2000/svg"><path fill="#fff" d="M0 0"/></svg>'
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'logo-dark.svg': WHITE,
    'logo-light.svg': WHITE,
    'public/logo.svg': LOGO_SVG,
    'src/styles/_colors.scss': '/* Brand colors // keep in sync */\n:root { --brand: #7A4FE0; }',
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({ logo: `data:image/svg+xml;base64,${b64(LOGO_SVG)}`, color: '#7a4fe0' }))
})

test('an apple-touch-icon counts as an app icon', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  // An SVG under that name stands in for the PNG, which the test folder can't hold.
  repoFolder(on, { 'public/apple-touch-icon.svg': LOGO_SVG })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({ logo: `data:image/svg+xml;base64,${b64(LOGO_SVG)}` }))
})

test("a .git in the user's home folder makes no folder below it a repo", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {}, { outside: { 'acme-logo.svg': LOGO_SVG }, repoAbove: true, homeAbove: true })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls)).toEqual([])
})

test('a repo with no logo or color sends nothing, and a file that is not what its name says is skipped', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'logo.svg': '<html><script>alert(1)</script></html>',
    'logo.png': 'not a png',
    'README.md': '# Shop',
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls)).toEqual([])
})

test('a manifest color stands in where no stylesheet names one, and a large logo is left out', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'public/logo.svg': `<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(30 * 1024)}</svg>`,
    'public/manifest.json': JSON.stringify({ theme_color: '#0A7' }),
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({ color: '#00aa77', from: 'shop' }))
  expect(brandWrites(calls).at(-1)!.data).not.toHaveProperty('logo')
})

test('a thread outside any project sends no logo or color', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, { 'logo.svg': LOGO_SVG })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls)).toEqual([])
})

test('with no page for the project, the repo is not read', { options: { livePage: 'chan_Other=other-link' } }, async ($, on) => {
  const calls: McpCall[] = []
  const reads: string[] = []
  engine(on)
  artifacts(on, calls)
  on('fs.list', (_, e) => {
    reads.push(e.path)
    return { value: [] }
  })
  on('fs.stat', (_, e) => {
    reads.push(e.path)
    return { deny: 'ENOENT' }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(reads).toEqual([])
  expect(brandWrites(calls)).toEqual([])
})

// The artifacts server for the brand's own tests: one version per document,
// a stored brand document from another folder, and writes refused on demand.
const brandServer = (on: On, calls: McpCall[], opts: { otherFrom?: string; otherScore?: number; fields?: string; refuse?: () => boolean } = {}) => {
  const versions = new Map<string, number>()
  if (opts.otherFrom !== undefined || opts.otherScore !== undefined) versions.set('brands/chan_A1', 1)
  on('session.id', () => ({ value: 'sess/1' }))
  on('tool.list', () => ({ value: [DB_WRITE, CHECKLIST].map(name => ({ name, description: '', mcp: true })) }))
  on('mcp.call', (_, e) => {
    calls.push({ server: e.server, tool: e.tool, args: e.args })
    const text = (t: string, isError = false) => ({ value: { content: [{ type: 'text', text: t }], isError } })
    const path = String(e.args.path ?? (e.args.ops as { path?: string }[] | undefined)?.[0]?.path)
    if (e.tool === 'db_get') {
      const v = versions.get(path)
      if (v === undefined) return text('{"exists":false}')
      const from = path.startsWith('brands/') ? opts.otherFrom : ''
      const score = path.startsWith('brands/') && opts.otherScore !== undefined ? `,"score":${opts.otherScore}` : ''
      const fields = path.startsWith('brands/') && opts.fields !== undefined ? `,${opts.fields}` : ''
      return text(`{"exists":true,"version":${v}}<doc>\n{${from === undefined ? '"logo":"x"' : `"from":${JSON.stringify(from)}`}${score}${fields}}\n</doc>`)
    }
    const op = (e.args.ops as { ifVersion?: number }[])[0]!
    if (path.startsWith('brands/') && opts.refuse?.()) return text('Refused: try later', true)
    if (op.ifVersion !== versions.get(path)) return text('Refused: the document has changed', true)
    const next = (versions.get(path) ?? 0) + 1
    versions.set(path, next)
    return text(`{"results":[{"version":${next}}]}`)
  })
}

test("another repo's find as strong or stronger stays on the page: a thread in a second repo keeps it", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  // A logo-named SVG alone scores 3: the stored find is as strong.
  brandServer(on, calls, { otherFrom: 'admin', otherScore: 3 })
  repoFolder(on, { 'logo.svg': LOGO_SVG })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  // The first try, with no version, is refused; nothing is written over it after.
  expect(brandWrites(calls)).toHaveLength(1)
  await $.tool.call(card('Job\n\n✓ One\n✱ Two'))
  await settleBrand()
  expect(brandWrites(calls)).toHaveLength(1)
})

// A thread in shop finds a logo-named SVG (3) and a stylesheet's color (2): 5,
// over a stored find from backpack.
const strongerFind = async ($: Engine, on: On, otherScore?: number, fields?: string) => {
  const calls: McpCall[] = []
  engine(on)
  brandServer(on, calls, { otherFrom: 'backpack', ...(otherScore === undefined ? {} : { otherScore }), ...(fields === undefined ? {} : { fields }) })
  repoFolder(on, { 'logo.svg': LOGO_SVG, 'src/globals.css': ':root{--brand:#c9348a}' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  return calls
}

test("a stronger find from another repo replaces a weaker one, with its score", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls = await strongerFind($, on, 2.5)
  // Refused once without a version, then written over the stored one.
  expect(brandWrites(calls)).toHaveLength(2)
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({ from: 'shop', color: '#c9348a', score: 5 }))
})

test("another repo's find from before scores were kept counts as the least its fields score", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  // A stored logo and color with no score count as 2: 5 replaces them.
  const calls = await strongerFind($, on, undefined, '"logo":"data:x","color":"#2b3fd4"')
  expect(brandWrites(calls)).toHaveLength(2)
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({ from: 'shop', score: 5 }))
})

test("a weak find doesn't replace another repo's logo and color from before scores were kept", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  brandServer(on, calls, { otherFrom: 'shop-web', fields: '"logo":"data:x","color":"#2b3fd4"' })
  // A manifest's color alone scores 1.
  repoFolder(on, { 'manifest.json': '{"theme_color":"#00aa77"}' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls)).toHaveLength(1)
})

// The test thread's own folder is '.'; its find (a logo-named SVG) scores 3.
const ownFolderFind = async ($: Engine, on: On, otherScore?: number) => {
  const calls: McpCall[] = []
  engine(on)
  brandServer(on, calls, { otherFrom: '.', ...(otherScore === undefined ? {} : { otherScore }) })
  repoFolder(on, { 'logo.svg': LOGO_SVG })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  return calls
}

test("a stronger scored find named like the thread's own folder stays", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  expect(brandWrites(await ownFolderFind($, on, 5))).toHaveLength(1)
})

test("an unscored find an earlier build made in the thread's own folder is replaced", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  expect(brandWrites(await ownFolderFind($, on))).toHaveLength(2)
})

test('a brand document that names no repo was set by hand and no find replaces it', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  brandServer(on, calls, { otherFrom: undefined, otherScore: 0 })
  repoFolder(on, { 'logo.svg': LOGO_SVG, 'src/globals.css': ':root{--brand:#c9348a}' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls)).toHaveLength(1)
})

test("a find from an earlier build names the repo's app folder, and the same repo's new find replaces it", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  brandServer(on, calls, { otherFrom: 'shop/web' })
  repoFolder(on, { 'logo.svg': LOGO_SVG })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  // Refused once without a version, then written over the stored one.
  expect(brandWrites(calls)).toHaveLength(2)
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({ from: 'shop' }))
})

test('a brand write that failed is tried again at the next update', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  let refuse = true
  engine(on)
  brandServer(on, calls, { refuse: () => refuse })
  repoFolder(on, { 'logo.svg': LOGO_SVG })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  const failed = brandWrites(calls).length
  expect(failed).toBeGreaterThan(0)
  refuse = false
  await $.tool.call(card('Job\n\n✓ One\n✱ Two'))
  await settleBrand()
  expect(brandWrites(calls).length).toBeGreaterThan(failed)
  await $.tool.call(card('Job\n\n✓ One\n✓ Two'))
  await settleBrand()
  const after = brandWrites(calls).length
  await $.tool.call(card('Job\n\n✓ One\n✓ Two\n✱ Three'))
  await settleBrand()
  expect(brandWrites(calls)).toHaveLength(after)
})

test('a logo that lands outside the folder is not read', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, { 'public/logo.svg': LOGO_SVG }, { links: { 'shop/public/logo.svg': '/home/someone/secret.svg' } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls)).toEqual([])
})

test("only the default theme's color counts, and a faint one lets the search go on", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    // The top folder: a white primary, a commented brand and a dark theme's.
    'styles.css': ':root{--primary:#ffffff}\n/* :root{--brand:#123456} */\n.dark{--brand:#f8fafc}',
    // shadcn-style: the default theme's primary is no hex, so it is unset.
    'web/src/app/globals.css': ':root{--primary: 222.2 47.4% 11.2%;}\n.dark{--primary:#2f6fe4}\n@theme { --color-brand: #c9348a; }',
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({ color: '#c9348a', from: 'shop' }))
})

test("a theme inside a media query or under another selector is not the default", { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'styles.css': '@media (prefers-color-scheme: dark) { :root { --brand: #c9348a; } }\n.dark body { --brand: #7a4fe0; }\n:root, html { --primary: #2b9a48; }',
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({ color: '#2b9a48' }))
})

test('the last declaration of a default theme color wins, a non-hex one unsetting it', { options: { livePage: PER_PROJECT } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  artifacts(on, calls)
  repoFolder(on, {
    'styles.css': ':root { --brand: #c9348a; --primary: #7a4fe0 } :root { --brand: #2f6fe4 } html { --primary: 222 47% 11% }',
    'web/styles.css': ':root { --brand: #c9348a } :root { --brand: hsl(0 0% 0%) } :root { --accent: #2b9a48 }',
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settleBrand()
  expect(brandWrites(calls).at(-1)?.data).toEqual(expect.objectContaining({ color: '#2f6fe4', from: 'shop' }))
})

// ---- the team page ----------------------------------------------------------

const TEAM_ID = '7a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'

// Two pages beneath the writer, the thread's own and the team's, each a store
// of documents: db_get answers as the artifacts server does (a summary, then
// the document inside an untrusted-document tag), db_whoami names the member,
// and db_write keeps versions, refusing a write whose ifVersion is off.
const twoPages = (on: On, calls: McpCall[], own: Record<string, Record<string, unknown>> = {}) => {
  const docs = new Map<string, { version: number; data?: Record<string, unknown> }>()
  for (const [path, data] of Object.entries(own)) docs.set(`${PAGE_ID} ${path}`, { version: 1, data })
  on('session.id', () => ({ value: 'sess/1' }))
  on('tool.list', () => ({ value: [DB_WRITE, CHECKLIST].map(name => ({ name, description: '', mcp: true })) }))
  on('mcp.call', (_, e) => {
    calls.push({ server: e.server, tool: e.tool, args: e.args })
    const text = (t: string, isError = false) => ({ value: { content: [{ type: 'text', text: t }], isError } })
    const slug = String(e.args.slug)
    if (slug !== PAGE_ID && slug !== TEAM_ID) return text('Refused: not an artifact id', true)
    if (e.tool === 'db_whoami') return text(slug === PAGE_ID ? '{"id":"u_me","role":"owner"}' : '{"id":"u_me","role":"interact"}')
    if (e.tool === 'db_get') {
      const d = docs.get(`${slug} ${String(e.args.path)}`)
      return d === undefined
        ? text('{"exists":false}')
        : text(`{"notice":"…","exists":true,"version":${d.version}}\n<untrusted-document-ab12>\n${JSON.stringify(d.data ?? {})}\n</untrusted-document-ab12>`)
    }
    // Several ops commit all or none.
    const ops = e.args.ops as { op: string; path: string; ifVersion?: number; data?: Record<string, unknown> }[]
    for (const op of ops) {
      const d = docs.get(`${slug} ${op.path}`)
      if (op.op === 'update' && d === undefined) return text('Refused: no such document', true)
      if (op.ifVersion !== d?.version) return text('Refused: the document has changed', true)
    }
    const results = ops.map(op => {
      const key = `${slug} ${op.path}`
      if (op.op === 'delete') {
        docs.delete(key)
        return {}
      }
      const version = (docs.get(key)?.version ?? 0) + 1
      docs.set(key, { version, data: op.data })
      return { version }
    })
    return text(JSON.stringify({ results }))
  })
  return docs
}

const teamWrites = (calls: McpCall[]) =>
  calls.filter(c => c.tool === 'db_write' && c.args.slug === TEAM_ID).map(c => (c.args.ops as Record<string, unknown>[])[0]!)

test(
  "a project switched on writes the thread's updates to the team page under the member's own id",
  { options: { livePage: PAGE_ID, teamPage: TEAM_ID } },
  async ($, on) => {
    const calls: McpCall[] = []
    engine(on)
    twoPages(on, calls, { 'projects/chan_A1': { team: true, color: 'red' } })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: wake('chan_A1', 'Shop'), wait: true, origin: { kind: 'projects-relay' } })
    await $.tool.call(card('Job\n\n✱ One'))
    await settle()
    await $.tool.call(card('Job\n\n✓ One'))
    await settle()
    // The thread's own page gets every update as before.
    expect(calls.filter(c => c.tool === 'db_write' && c.args.slug === PAGE_ID && (c.args.ops as { path: string }[])[0]!.path === 'progress/sess_1')).toHaveLength(2)
    // The team page: the member's document once a run, then the thread's,
    // under people/<id>, the second update naming the version the first made.
    const team = teamWrites(calls)
    expect(team.map(w => `${w.op} ${w.path}`)).toEqual([
      'set people/u_me',
      'set people/u_me/progress/sess_1',
      'set people/u_me/projects/chan_A1',
      'set people/u_me/progress/sess_1',
    ])
    expect(team[1]!.data).toMatchObject({ title: 'Job', project: { id: 'chan_A1', name: 'Shop' } })
    // The project's picks go with it, once while they stay the same.
    expect(team[2]!.data).toEqual({ team: true, color: 'red' })
    expect(team[3]!.ifVersion).toBe(1)
    // The member's id is asked once, and the switch is read from the own page.
    expect(calls.filter(c => c.tool === 'db_whoami').map(c => c.args.slug)).toEqual([TEAM_ID])
    expect(calls.filter(c => c.tool === 'db_get' && c.args.path === 'projects/chan_A1').map(c => c.args.slug)).toEqual([PAGE_ID])
  },
)

test(
  'a project not switched on never reaches the team page',
  { options: { livePage: PAGE_ID, teamPage: TEAM_ID } },
  async ($, on) => {
    const calls: McpCall[] = []
    engine(on)
    twoPages(on, calls, { 'projects/chan_A1': { team: false, color: 'red' } })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
    await $.tool.call(card('Job\n\n✱ One'))
    await settle()
    // Its picks say it may once have been on, so the team page is checked
    // once for its look, and nothing is written there.
    expect(teamWrites(calls)).toEqual([])
    expect(calls.filter(c => c.tool === 'db_get' && c.args.slug === TEAM_ID).map(c => c.args.path)).toEqual([
      'people/u_me/projects/chan_A1',
      'people/u_me/brands/chan_A1',
    ])
    await $.tool.call(card('Job\n\n✓ One'))
    await settle()
    expect(calls.filter(c => c.args.slug === TEAM_ID)).toHaveLength(3)
  },
)

test(
  'with no own page, or a thread outside a project, nothing reaches the team page',
  { options: { teamPage: TEAM_ID } },
  async ($, on) => {
    const calls: McpCall[] = []
    engine(on)
    twoPages(on, calls)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.tool.call(card('Job\n\n✱ One'))
    await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
    await $.tool.call(card('Job\n\n✓ One'))
    await settle()
    // The team page is asked for a page of the person's own, and nothing is
    // written anywhere.
    expect(calls.filter(c => c.tool === 'db_write')).toEqual([])
    expect(calls.filter(c => c.tool === 'db_get').map(c => c.args.path)).toEqual(['people/u_me/own/page'])
  },
)

test('TASK_PROGRESS_TEAM_PAGE sets the team page when the option is empty', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  twoPages(on, calls, { 'projects/chan_A1': { team: true } })
  on('env.get', (_, e) => ({ value: e.name === 'TASK_PROGRESS_TEAM_PAGE' ? TEAM_ID : undefined }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(teamWrites(calls).map(w => w.path)).toEqual(['people/u_me', 'people/u_me/progress/sess_1', 'people/u_me/projects/chan_A1'])
})

test(
  "a project switched off takes back the document this run wrote on the team page",
  { options: { livePage: PAGE_ID, teamPage: TEAM_ID } },
  async ($, on) => {
    const calls: McpCall[] = []
    let t = 1_800_000_000_000
    engine(on, [], [], false, () => t)
    const docs = twoPages(on, calls, { 'projects/chan_A1': { team: true } })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
    await $.tool.call(card('Job\n\n✱ One'))
    await settle()
    // Switched off on the own page; read again once a minute has passed.
    docs.set(`${PAGE_ID} projects/chan_A1`, { version: 2, data: { team: false } })
    t += 30 * 1000
    await $.tool.call(card('Job\n\n✱ One\n○ Two'))
    await settle()
    expect(teamWrites(calls).map(w => `${w.op} ${w.path}`)).toEqual(['set people/u_me', 'set people/u_me/progress/sess_1', 'set people/u_me/projects/chan_A1', 'set people/u_me/progress/sess_1'])
    t += 60 * 1000
    await $.tool.call(card('Job\n\n✓ One\n○ Two'))
    await settle()
    const team = teamWrites(calls)
    // The project's picks go too.
    expect(team.map(w => `${w.op} ${w.path}`).slice(4)).toEqual(['delete people/u_me/progress/sess_1', 'delete people/u_me/projects/chan_A1'])
    expect(team[4]!.ifVersion).toBe(2)
    expect(docs.has(`${TEAM_ID} people/u_me/projects/chan_A1`)).toBe(false)
    expect(docs.has(`${TEAM_ID} people/u_me/progress/sess_1`)).toBe(false)
    // Off, later updates leave the team page alone.
    t += 60 * 1000
    await $.tool.call(card('Job\n\n✓ One\n✓ Two'))
    await settle()
    expect(teamWrites(calls)).toHaveLength(6)
  },
)

test(
  'a team page write that fails is said on the next checklist result, once',
  { options: { livePage: PAGE_ID, teamPage: 'https://claude.ai/artifact/Gone' } },
  async ($, on) => {
    const calls: McpCall[] = []
    engine(on)
    twoPages(on, calls, { 'projects/chan_A1': { team: true } })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
    const first = await $.tool.call(card('Job\n\n✱ One'))
    await settle()
    const second = await $.tool.call(card('Job\n\n✓ One'))
    await settle()
    const third = await $.tool.call(card('Job\n\n✓ One\n○ Two'))
    expect(first.context ?? []).toEqual([])
    expect(second.context).toEqual([expect.stringMatching(/^task-progress team page: failed: get_artifact/)])
    expect(third.context ?? []).toEqual([])
  },
)

test('a wait reaches the team page too, once its thread has written there', { options: { livePage: PAGE_ID, teamPage: TEAM_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  twoPages(on, calls, { 'projects/chan_A1': { team: true } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: personWake, wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  await $.tool.call({ tool: DECIDE, question: 'Which layout?', options: [], recommended: 0 } as never)
  await settle()
  const team = teamWrites(calls)
  expect(team.map(w => `${w.op} ${w.path}`)).toEqual([
    'set people/u_me',
    'set people/u_me/progress/sess_1',
    'set people/u_me/projects/chan_A1',
    'update people/u_me/progress/sess_1',
  ])
  expect(team[3]!.data).toMatchObject({ waiting: { kind: 'decision', text: 'Which layout?' } })
  expect(team[3]!.ifVersion).toBe(1)
})

test(
  'a wait on a card cleared from the team page is no failure and never brings the card back',
  { options: { livePage: PAGE_ID, teamPage: TEAM_ID } },
  async ($, on) => {
    const calls: McpCall[] = []
    engine(on)
    const docs = twoPages(on, calls, { 'projects/chan_A1': { team: true } })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: personWake, wait: true, origin: { kind: 'projects-relay' } })
    await $.tool.call(card('Job\n\n✱ One'))
    await settle()
    // The owner clears the card on the team page.
    docs.delete(`${TEAM_ID} people/u_me/progress/sess_1`)
    await $.tool.call({ tool: DECIDE, question: 'Which layout?', options: [], recommended: 0 } as never)
    await settle()
    expect(docs.has(`${TEAM_ID} people/u_me/progress/sess_1`)).toBe(false)
    const next = await $.tool.call(card('Job\n\n✓ One'))
    expect((next.context ?? []).filter(c => c.includes('team page'))).toEqual([])
  },
)

test(
  'a wait reaches a team page document an earlier run of the thread wrote',
  { options: { livePage: PAGE_ID, teamPage: TEAM_ID } },
  async ($, on) => {
    const calls: McpCall[] = []
    engine(on)
    const docs = twoPages(on, calls, { 'projects/chan_A1': { team: true } })
    docs.set(`${TEAM_ID} people/u_me/progress/sess_1`, { version: 4, data: { title: 'Job' } })
    on('mcp.call', { tool: 'db_whoami' }, () => ({
      value: { content: [{ type: 'text', text: 'Who you are here:\n{"asLevel":"interact","id":"u_me","role":"contributor"}' }], isError: false },
    }))
    // A new process: the transcript says the thread's document was sent.
    on('state.get', (_, e, next) =>
      (e as { key: string }).key === 'pageSent' ? { value: { value: { 'sess/1': true }, version: 1 } } : next(e),
    )
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: personWake, wait: true, origin: { kind: 'projects-relay' } })
    await $.tool.call({ tool: DECIDE, question: 'Which layout?', options: [], recommended: 0 } as never)
    await settle()
    const team = teamWrites(calls).filter(w => w.path === 'people/u_me/progress/sess_1')
    expect(team.at(-1)).toMatchObject({ op: 'update', data: { waiting: { kind: 'decision' } } })
    expect(docs.get(`${TEAM_ID} people/u_me/progress/sess_1`)?.version).toBe(5)
  },
)

test(
  "a project's picks and repo logo and color reach the team page, again when they change",
  { options: { livePage: PAGE_ID, teamPage: TEAM_ID } },
  async ($, on) => {
    const calls: McpCall[] = []
    let t = 1_800_000_000_000
    engine(on, [], [], false, () => t)
    const docs = twoPages(on, calls, {
      'projects/chan_A1': { team: true, icon: '🛒' },
      'brands/chan_A1': { logo: 'data:image/png;base64,AAAA', color: '#2f6fe4', from: 'shop', score: 3, updatedAt: '2026-12-16T00:00:00.000Z' },
    })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
    await $.tool.call(card('Job\n\n✱ One'))
    await settle()
    const looks = () => teamWrites(calls).filter(w => /\/(projects|brands)\//.test(String(w.path)))
    // The brand goes without the repo it came from or its strength.
    expect(looks().map(w => [w.path, w.data])).toEqual([
      ['people/u_me/projects/chan_A1', { team: true, icon: '🛒' }],
      ['people/u_me/brands/chan_A1', { logo: 'data:image/png;base64,AAAA', color: '#2f6fe4', updatedAt: '2026-12-16T00:00:00.000Z' }],
    ])
    // Within the minute the look isn't written again.
    await $.tool.call(card('Job\n\n✱ One\n○ Two'))
    await settle()
    expect(looks()).toHaveLength(2)
    // A new pick on the own page reaches the team page once a minute has
    // passed; the look is written again then, in case it was taken back.
    docs.set(`${PAGE_ID} projects/chan_A1`, { version: 2, data: { team: true, icon: '📦' } })
    t += 61 * 1000
    await $.tool.call(card('Job\n\n✓ One'))
    await settle()
    expect(looks().map(w => w.path).slice(2)).toEqual(['people/u_me/projects/chan_A1', 'people/u_me/brands/chan_A1'])
    expect(looks()[2]!.data).toEqual({ team: true, icon: '📦' })
    expect(looks()[2]!.ifVersion).toBe(1)
    // A repo brand turned off on the own page is taken back.
    docs.set(`${PAGE_ID} projects/chan_A1`, { version: 3, data: { team: true, icon: '📦', repo: 'off' } })
    t += 61 * 1000
    await $.tool.call(card('Job\n\n✓ One\n○ Two'))
    await settle()
    expect(docs.has(`${TEAM_ID} people/u_me/brands/chan_A1`)).toBe(false)
  },
)

test(
  "a project's logo removed from the own page is taken back from the team page",
  { options: { livePage: PAGE_ID, teamPage: TEAM_ID } },
  async ($, on) => {
    const calls: McpCall[] = []
    let t = 1_800_000_000_000
    engine(on, [], [], false, () => t)
    const docs = twoPages(on, calls, {
      'projects/chan_A1': { team: true },
      'brands/chan_A1': { color: '#2f6fe4', updatedAt: '2026-12-16T00:00:00.000Z' },
    })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
    await $.tool.call(card('Job\n\n✱ One'))
    await settle()
    expect(docs.has(`${TEAM_ID} people/u_me/brands/chan_A1`)).toBe(true)
    docs.delete(`${PAGE_ID} brands/chan_A1`)
    t += 61 * 1000
    await $.tool.call(card('Job\n\n✓ One'))
    await settle()
    expect(docs.has(`${TEAM_ID} people/u_me/brands/chan_A1`)).toBe(false)
    expect(docs.has(`${TEAM_ID} people/u_me/projects/chan_A1`)).toBe(true)
  },
)

test(
  "a project never switched on, with picks of its own, leaves the team page alone",
  { options: { livePage: PAGE_ID, teamPage: TEAM_ID } },
  async ($, on) => {
    const calls: McpCall[] = []
    engine(on)
    twoPages(on, calls, { 'projects/chan_A1': { icon: '🛒' } })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
    await $.tool.call(card('Job\n\n✱ One'))
    await settle()
    expect(calls.filter(c => c.args.slug === TEAM_ID)).toEqual([])
  },
)

test(
  "a repo logo an earlier run copied is taken back when the own page has none",
  { options: { livePage: PAGE_ID, teamPage: TEAM_ID } },
  async ($, on) => {
    const calls: McpCall[] = []
    engine(on)
    const docs = twoPages(on, calls, { 'projects/chan_A1': { team: true, repo: 'off' } })
    docs.set(`${TEAM_ID} people/u_me/brands/chan_A1`, { version: 1, data: { color: '#2f6fe4' } })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
    await $.tool.call(card('Job\n\n✱ One'))
    await settle()
    expect(docs.has(`${TEAM_ID} people/u_me/brands/chan_A1`)).toBe(false)
    // The own page's brand isn't read while it stays home.
    expect(calls.filter(c => c.tool === 'db_get' && c.args.slug === PAGE_ID).map(c => c.args.path)).not.toContain('brands/chan_A1')
    // Checked once a run.
    const checks = () => calls.filter(c => c.args.slug === TEAM_ID && c.args.path === 'people/u_me/brands/chan_A1').length
    const before = checks()
    await $.tool.call(card('Job\n\n✓ One'))
    await settle()
    expect(checks()).toBe(before)
  },
)

test(
  "a failed read of the own page's logo leaves the team page's copy as it is",
  { options: { livePage: PAGE_ID, teamPage: TEAM_ID } },
  async ($, on) => {
    const calls: McpCall[] = []
    engine(on)
    on('mcp.call', { tool: 'db_get' }, (_, e, next) =>
      e.args.path === 'brands/chan_A1'
        ? { value: { content: [{ type: 'text', text: 'Server error' }], isError: true } }
        : next(e),
    )
    const docs = twoPages(on, calls, { 'projects/chan_A1': { team: true } })
    docs.set(`${TEAM_ID} people/u_me/brands/chan_A1`, { version: 1, data: { color: '#2f6fe4' } })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
    await $.tool.call(card('Job\n\n✱ One'))
    await settle()
    expect([...docs.keys()].filter(k => k.startsWith(TEAM_ID)).map(k => k.slice(TEAM_ID.length + 1)).sort()).toEqual([
      'people/u_me',
      'people/u_me/brands/chan_A1',
      'people/u_me/progress/sess_1',
      'people/u_me/projects/chan_A1',
    ])
  },
)

test(
  'a pick changed while a thread waits reaches the team page with the wait',
  { options: { livePage: PAGE_ID, teamPage: TEAM_ID } },
  async ($, on) => {
    const calls: McpCall[] = []
    let t = 1_800_000_000_000
    engine(on, [], [], false, () => t)
    const docs = twoPages(on, calls, { 'projects/chan_A1': { team: true, icon: '🛒' } })
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: personWake, wait: true, origin: { kind: 'projects-relay' } })
    await $.tool.call(card('Job\n\n✱ One'))
    await settle()
    docs.set(`${PAGE_ID} projects/chan_A1`, { version: 2, data: { team: true, icon: '📦' } })
    t += 61 * 1000
    await $.tool.call({ tool: DECIDE, question: 'Which layout?', options: [], recommended: 0 } as never)
    await settle()
    expect(docs.get(`${TEAM_ID} people/u_me/projects/chan_A1`)?.data).toEqual({ team: true, icon: '📦' })
  },
)

// ---- when the pane opens -----------------------------------------------------

test('the pane opens at the first task, not when the session starts', async ($, on) => {
  const opened: string[] = []
  engine(on, [], [], false, undefined, opened)
  on('session.surfaces', () => ({ value: ['desktop'] }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'hello', wait: true, origin: { kind: 'composer' } })
  await settle()
  expect(opened).toEqual([])
  await $.tool.call({ tool: 'TaskCreate', subject: 'One', description: '' } as never)
  expect(opened).toHaveLength(1)
  await $.tool.call({ tool: 'TaskCreate', subject: 'Two', description: '' } as never)
  expect(opened).toHaveLength(1)
})

test('in the terminal alone the pane opens at the start, as before', async ($, on) => {
  const opened: string[] = []
  engine(on, [], [], false, undefined, opened)
  on('session.surfaces', () => ({ value: ['terminal'] }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await settle()
  expect(opened).toHaveLength(1)
  await $.tool.call({ tool: 'TaskCreate', subject: 'One', description: '' } as never)
  expect(opened).toHaveLength(1)
})

test('the pane opens at the first checklist step too', async ($, on) => {
  const opened: string[] = []
  engine(on, [], [], false, undefined, opened)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  expect(opened).toEqual([])
  await $.tool.call(card('Job\n\n✱ One'))
  expect(opened).toHaveLength(1)
})

test('with autoOpen off the pane waits for the command', { options: { autoOpen: false } }, async ($, on) => {
  const opened: string[] = []
  engine(on, [], [], false, undefined, opened)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'TaskCreate', subject: 'One', description: '' } as never)
  expect(opened).toEqual([])
})

test('the pane opens for a row a TaskUpdate makes, once a run, and a closed pane stays closed', async ($, on) => {
  const opened: string[] = []
  engine(on, [], [], false, undefined, opened)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '3', status: 'in_progress' } as never)
  expect(opened).toHaveLength(1)
  await $.command.run({ command: 'task-progress', args: 'close' } as never)
  await $.tool.call({ tool: 'TaskCreate', subject: 'One', description: '' } as never)
  expect(opened).toHaveLength(1)
})

test('a pane the person closed before the first task stays closed', async ($, on) => {
  const opened: string[] = []
  engine(on, [], [], false, undefined, opened)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'task-progress', args: 'open' } as never)
  await $.command.run({ command: 'task-progress', args: 'close' } as never)
  await $.tool.call({ tool: 'TaskCreate', subject: 'One', description: '' } as never)
  expect(opened).toHaveLength(1)
})

test('a switched-off project is cleaned from each team page the run is pointed at', { options: { livePage: PAGE_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  const OTHER = '8b2d3c4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e'
  let teamPage = TEAM_ID
  let t = 1_800_000_000_000
  engine(on, [], [], false, () => t)
  on('mcp.call', { tool: 'db_whoami' }, (_, e, next) =>
    e.args.slug === OTHER ? { value: { content: [{ type: 'text', text: '{"id":"u_me"}' }], isError: false } } : next(e),
  )
  on('mcp.call', { tool: 'db_get' }, (_, e, next) => {
    if (e.args.slug !== OTHER) return next(e)
    calls.push({ server: e.server, tool: e.tool, args: e.args })
    return { value: { content: [{ type: 'text', text: '{"exists":false}' }], isError: false } }
  })
  twoPages(on, calls, { 'projects/chan_A1': { team: false } })
  on('env.get', (_, e) => ({ value: e.name === 'TASK_PROGRESS_TEAM_PAGE' ? teamPage : undefined }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  teamPage = OTHER
  t += 61 * 1000
  await $.tool.call(card('Job\n\n✓ One'))
  await settle()
  expect(calls.filter(c => c.tool === 'db_get' && c.args.slug === OTHER).map(c => c.args.path)).toEqual([
    'people/u_me/projects/chan_A1',
    'people/u_me/brands/chan_A1',
  ])
})


// ---- a person's own page, found through the team page --------------------------

test("a thread finds its person's own page through the team page and writes there", { options: { teamPage: TEAM_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  const docs = twoPages(on, calls, { 'projects/chan_A1': { team: true } })
  docs.set(`${TEAM_ID} people/u_me/own/page`, { version: 1, data: { page: PAGE_ID } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(docs.has(`${PAGE_ID} progress/sess_1`)).toBe(true)
  expect(docs.has(`${TEAM_ID} people/u_me/progress/sess_1`)).toBe(true)
  // The link's page was checked to be the person's own.
  expect(calls.some(c => c.tool === 'db_whoami' && c.args.slug === PAGE_ID)).toBe(true)
})

test("a link on the team page to a page that isn't the person's own is not used", { options: { teamPage: TEAM_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  const OTHERS = '9c3e4d5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f'
  engine(on)
  on('mcp.call', { tool: 'db_whoami' }, (_, e, next) =>
    e.args.slug === OTHERS ? { value: { content: [{ type: 'text', text: '{"id":"u_me","role":"interact"}' }], isError: false } } : next(e),
  )
  on('mcp.call', { tool: 'db_write' }, (_, e, next) => {
    if (e.args.slug === OTHERS) calls.push({ server: e.server, tool: e.tool, args: e.args })
    return e.args.slug === OTHERS ? { value: { content: [{ type: 'text', text: '{}' }], isError: false } } : next(e)
  })
  const docs = twoPages(on, calls)
  docs.set(`${TEAM_ID} people/u_me/own/page`, { version: 1, data: { page: OTHERS } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Job\n\n✱ One'))
  await settle()
  expect(calls.filter(c => c.tool === 'db_write')).toEqual([])
})

test("a project thread with a team page and no page of its person's own offers to make one", { options: { teamPage: TEAM_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  on('prompt.compose', () => ({ sections: [] }))
  engine(on)
  twoPages(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  // The first request starts the lookup; the offer rides on the next.
  expect((await $.prompt.compose({ ...COMPOSE, tools: [CHECKLIST] })).sections.map(x => x.id)).not.toContain('task-progress:own-page')
  await settle()
  const sections = await $.prompt.compose({ ...COMPOSE, tools: [CHECKLIST] })
  const offer = sections.sections.find(x => x.id === 'task-progress:own-page')
  expect(offer?.text).toContain('Make your own progress page?')
  expect(offer?.text).toContain(`db_write on slug ${TEAM_ID}`)
  expect(offer?.text).toContain('people/u_me/own/page')
  expect(offer?.text).toContain('mcp__hearthbot__request_decision')
})

test('no offer once the person said not to ask, or has a page, or has no team page', { options: { teamPage: TEAM_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  let t = 1_800_000_000_000
  on('prompt.compose', () => ({ sections: [] }))
  engine(on, [], [], false, () => t)
  const docs = twoPages(on, calls)
  docs.set(`${TEAM_ID} people/u_me/own/page`, { version: 1, data: { noPage: true } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ids = async () =>
    (await $.prompt.compose({ ...COMPOSE, tools: [CHECKLIST] })).sections.map(x => x.id)
  expect(await ids()).not.toContain('task-progress:own-page')
  // Asked again after a minute: a page recorded since is used, with no offer.
  docs.set(`${TEAM_ID} people/u_me/own/page`, { version: 2, data: { page: PAGE_ID } })
  t += 61 * 1000
  expect(await ids()).not.toContain('task-progress:own-page')
})

test('a wait that ends before any checklist update reaches the page found through the team page', { options: { teamPage: TEAM_ID } }, async ($, on) => {
  const calls: McpCall[] = []
  engine(on)
  const docs = twoPages(on, calls, { 'progress/sess_1': { title: 'Job' } })
  docs.set(`${TEAM_ID} people/u_me/own/page`, { version: 1, data: { page: PAGE_ID } })
  // A new process: the transcript says the thread's document was sent.
  on('state.get', (_, e, next) =>
    (e as { key: string }).key === 'pageSent' ? { value: { value: { 'sess/1': true }, version: 1 } } : next(e),
  )
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: personWake, wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call({ tool: DECIDE, question: 'Which layout?', options: [], recommended: 0 } as never)
  await settle()
  expect(calls.some(c => c.tool === 'db_write' && c.args.slug === PAGE_ID)).toBe(true)
})

test('a failed team page lookup is not asked again within the minute', { options: { teamPage: 'https://claude.ai/artifact/Gone' } }, async ($, on) => {
  const calls: McpCall[] = []
  on('prompt.compose', () => ({ sections: [] }))
  engine(on)
  twoPages(on, calls)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.compose({ ...COMPOSE, tools: [CHECKLIST] })
  await $.prompt.compose({ ...COMPOSE, tools: [CHECKLIST] })
  expect(calls.filter(c => c.tool === 'get_artifact')).toHaveLength(1)
})

// ---- finished checklists ---------------------------------------------------

type Written = { title: string; done: number; total: number; updatedAt: string; finishedAt?: string; waiting?: unknown }
const progressDocs = (docs: ReturnType<typeof twoPages>, slug = PAGE_ID): [string, Written][] =>
  [...docs].filter(([k]) => k.startsWith(`${slug} `) && /(^| |\/)progress\//.test(k)).map(([k, d]) => [k.slice(slug.length + 1), d.data as Written])
const T0 = 1_800_000_000_000
const isoAt = (t: number): string => new Date(t).toISOString()
const pastPath = (t: number): string => `progress/sess_1_past_${isoAt(t).replace(/[^0-9]/g, '')}`

test('a finished checklist keeps a document of its own, dated when it finished, once another takes its place', { options: { livePage: PAGE_ID } }, async ($, on) => {
  let t = T0
  engine(on, [], [], false, () => t)
  const docs = twoPages(on, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('First\n\n✓ One\n✓ Two'))
  await settle()
  const finished = isoAt(t)
  // The same work sent again later, and retitled, finished when it first did.
  t += 60_000
  await $.tool.call(card('First (merged)\n\n✓ One\n✓ Two'))
  await settle()
  expect(progressDocs(docs)).toHaveLength(1)
  expect(progressDocs(docs)[0]![1]).toMatchObject({ title: 'First (merged)', finishedAt: finished })
  t += 60_000
  await $.tool.call(card('Second\n\n✱ Three\n○ Four'))
  await settle()
  const all = new Map(progressDocs(docs))
  expect([...all.keys()].sort()).toEqual(['progress/sess_1', pastPath(T0)])
  expect(all.get(pastPath(T0))).toMatchObject({ title: 'First (merged)', done: 2, total: 2, updatedAt: finished, finishedAt: finished })
  expect(all.get('progress/sess_1')).toMatchObject({ title: 'Second', done: 0 })
  expect(all.get('progress/sess_1')!.finishedAt).toBeUndefined()
})

test('start_new keeps a finished checklist even where the next has the same steps', { options: { livePage: PAGE_ID } }, async ($, on) => {
  let t = T0
  engine(on, [], [], false, () => t)
  const docs = twoPages(on, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Weekly check\n\n✓ Look\n✓ Report'))
  await settle()
  t += 60_000
  await $.tool.call({ ...card('Weekly check\n\n✱ Look\n○ Report'), start_new: true } as never)
  await settle()
  expect(progressDocs(docs).map(([p]) => p).sort()).toEqual(['progress/sess_1', pastPath(T0)])
})

test('an unfinished checklist, or a finished one given more steps, leaves nothing behind', { options: { livePage: PAGE_ID } }, async ($, on) => {
  engine(on)
  const docs = twoPages(on, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Job\n\n✓ One\n✱ Two'))
  await $.tool.call(card('Other\n\n✓ Three\n✓ Four'))
  await $.tool.call(card('Other, longer\n\n✓ Three\n✓ Four\n✱ Five'))
  await settle()
  expect(progressDocs(docs).map(([p]) => p)).toEqual(['progress/sess_1'])
  expect(progressDocs(docs)[0]![1].finishedAt).toBeUndefined()
})

test('after a restart, the finished checklist the page still holds is kept before the next one', { options: { livePage: PAGE_ID } }, async ($, on) => {
  engine(on, [], [], false, () => T0 + 60_000)
  // From a build that named no finish time, with a wait left open.
  const docs = twoPages(on, [], {
    'progress/sess_1': { title: 'Before', done: 1, total: 1, pct: 100, updatedAt: isoAt(T0), waiting: { kind: 'question' }, steps: [{ label: 'Old', state: 'done', depth: 0 }] },
  })
  on('state.get', (_, e, next) =>
    (e as { key: string }).key === 'pageSent' ? { value: { value: { 'sess/1': true }, version: 1 } } : next(e),
  )
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('After\n\n✱ New'))
  await settle()
  const kept = new Map(progressDocs(docs)).get(pastPath(T0))
  expect(kept).toMatchObject({ title: 'Before', finishedAt: isoAt(T0) })
  expect(kept!.waiting).toBeUndefined()
})

test('a finished checklist whose write fails is said, and kept at the next update', { options: { livePage: PAGE_ID } }, async ($, on) => {
  engine(on, [], [], false, () => T0)
  let down = true
  on('mcp.call', { tool: 'db_write' }, (_, e, next) =>
    down && /_past_/.test(JSON.stringify(e.args.ops))
      ? { value: { content: [{ type: 'text', text: 'server down' }], isError: true } }
      : next(e),
  )
  const docs = twoPages(on, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('First\n\n✓ One'))
  await settle()
  const ran = await $.tool.call(card('Second\n\n✱ Two'))
  await settle()
  expect(ran.context?.join()).toContain('server down')
  // The page still holds it, so a run that ends here loses nothing.
  expect(progressDocs(docs).map(([, d]) => d.title)).toEqual(['First'])
  down = false
  await $.tool.call(card('Second\n\n✓ Two'))
  await settle()
  expect(new Map(progressDocs(docs)).get(pastPath(T0))).toMatchObject({ title: 'First' })
  expect(new Map(progressDocs(docs)).get('progress/sess_1')).toMatchObject({ title: 'Second', done: 1 })
})

test('after a restart, a page that cannot be read is not written over', { options: { livePage: PAGE_ID } }, async ($, on) => {
  engine(on, [], [], false, () => T0 + 60_000)
  let down = true
  on('mcp.call', { tool: 'db_get' }, (_, e, next) =>
    down ? { value: { content: [{ type: 'text', text: 'busy' }], isError: true } } : next(e),
  )
  const docs = twoPages(on, [], {
    'progress/sess_1': { title: 'Before', done: 1, total: 1, pct: 100, updatedAt: isoAt(T0), steps: [{ label: 'Old', state: 'done', depth: 0 }] },
  })
  on('state.get', (_, e, next) =>
    (e as { key: string }).key === 'pageSent' ? { value: { value: { 'sess/1': true }, version: 1 } } : next(e),
  )
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ran = await $.tool.call(card('After\n\n✱ New'))
  await settle()
  expect(ran.context?.join()).toContain('busy')
  expect(progressDocs(docs).map(([, d]) => d.title)).toEqual(['Before'])
  // One finished meanwhile is kept too.
  await $.tool.call(card('Between\n\n✓ Quick'))
  await settle()
  down = false
  await $.tool.call(card('After\n\n✱ New'))
  await settle()
  expect(progressDocs(docs).map(([, d]) => d.title).sort()).toEqual(['After', 'Before', 'Between'])
})

test('a new title that shares only some steps is another checklist', { options: { livePage: PAGE_ID } }, async ($, on) => {
  engine(on, [], [], false, () => T0)
  const docs = twoPages(on, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Fix login\n\n✓ Build\n✓ Test'))
  await settle()
  // One step still done is not the same work.
  await $.tool.call(card('Add export\n\n✓ Build\n✱ Write docs'))
  await settle()
  expect(new Map(progressDocs(docs)).get(pastPath(T0))).toMatchObject({ title: 'Fix login' })
})

test('a finished checklist reworded, or retitled with a repeated step added, is still the same one', { options: { livePage: PAGE_ID } }, async ($, on) => {
  engine(on)
  const docs = twoPages(on, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('Phases\n\n✓ Open PR'))
  await $.tool.call(card('Phases\n\n✓ Open PR 12 (merged)\n✱ Test'))
  // No header: the title stays.
  await $.tool.call(card('✓ Open PR 12 (merged)\n✓ Test'))
  await $.tool.call(card('✓ Open PR 12 (merged)\n✱ Test'))
  await settle()
  expect(progressDocs(docs).map(([, d]) => d.title)).toEqual(['Phases'])
  await $.tool.call(card('Phases\n\n✓ Open PR 12 (merged)\n✓ Test'))
  await $.tool.call(card('Phases 1-2\n\n✓ Open PR 12 (merged)\n✓ Test\n✱ Phase 2\n  ○ Test'))
  await settle()
  expect(progressDocs(docs).map(([, d]) => d.title)).toEqual(['Phases 1-2'])
})

test('a kept checklist whose write went through unheard does not hold up the next one', { options: { livePage: PAGE_ID } }, async ($, on) => {
  engine(on, [], [], false, () => T0)
  let lost = true
  on('mcp.call', { tool: 'db_write' }, async (_, e, next) => {
    const ran = await next(e)
    if (!lost || !/_past_/.test(JSON.stringify(e.args.ops))) return ran
    lost = false
    throw new Error('connection dropped')
  })
  const docs = twoPages(on, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('First\n\n✓ One'))
  await settle()
  await $.tool.call(card('Second\n\n✱ Two'))
  await settle()
  await $.tool.call(card('Second\n\n✓ Two'))
  await settle()
  expect(progressDocs(docs).map(([, d]) => `${d.title} ${d.done}`).sort()).toEqual(['First 1', 'Second 1'])
})

for (const how of ['refuses', 'throws on'] as const)
  test(`a page that ${how} new documents still gets the current checklist`, { options: { livePage: PAGE_ID } }, async ($, on) => {
  engine(on)
  on('mcp.call', { tool: 'db_write' }, (_, e, next) => {
    if (!/_past_/.test(JSON.stringify(e.args.ops))) return next(e)
    if (how === 'throws on') throw new Error('timed out')
    return { value: { content: [{ type: 'text', text: 'full' }], isError: true } }
  })
  const docs = twoPages(on, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('First\n\n✓ One'))
  for (const step of ['✱ Two', '✱ Two\n○ Three']) await $.tool.call(card(`Second\n\n${step}`))
  await settle()
  expect(progressDocs(docs).map(([, d]) => d.title)).toEqual(['First'])
  await $.tool.call(card('Second\n\n✓ Two\n✱ Three'))
  await settle()
  expect(progressDocs(docs).map(([, d]) => d.title)).toEqual(['Second'])
})

test('an agent still running when its finished checklist is kept reads as ended there', { options: { livePage: PAGE_ID } }, async ($, on) => {
  engine(on, [], [], false, () => T0)
  const docs = twoPages(on, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('First\n\n✱ One'))
  await $.agent.spawn(SPAWN)
  await $.tool.call(card('First\n\n✓ One'))
  await $.tool.call(card('Second\n\n✱ Two'))
  await settle()
  const steps = (new Map(progressDocs(docs)).get(pastPath(T0)) as unknown as { steps: { agent?: boolean; state: string }[] }).steps
  expect(steps.filter(s => s.agent)).toHaveLength(1)
  expect(steps.map(s => s.state)).not.toContain('active')
})

// Whatever failed before the clear, and wherever the finished list came from,
// a list the page held when it was cleared is not brought back.
for (const [name, before, restarted] of [
  ['with nothing failed', [], false],
  ['after a later update of it failed', ['First\n\n✓ One (merged)'], false],
  ['after the write that would keep it failed', ['Second\n\n✱ Two'], false],
  ['after both failed', ['First\n\n✓ One (merged)', 'Second\n\n✱ Two'], false],
  ['after a restart and a failed write that would keep it', ['Second\n\n✱ Two'], true],
  ['after a restart that went on with it, and both failed', ['First\n\n✓ One', 'Second\n\n✱ Two'], true],
] as const)
  test(`a finished checklist cleared from the page does not come back: ${name}`, { options: { livePage: PAGE_ID } }, async ($, on) => {
    engine(on)
    let down = false
    on('mcp.call', { tool: 'db_write' }, (_, e, next) =>
      down ? { value: { content: [{ type: 'text', text: 'busy' }], isError: true } } : next(e),
    )
    const first = { title: 'First', done: 1, total: 1, pct: 100, updatedAt: isoAt(T0), steps: [{ label: 'One', state: 'done', depth: 0 }] }
    const docs = twoPages(on, [], restarted ? { 'progress/sess_1': first } : {})
    if (restarted)
      on('state.get', (_, e, next) =>
        (e as { key: string }).key === 'pageSent' ? { value: { value: { 'sess/1': true }, version: 1 } } : next(e),
      )
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    if (!restarted) await $.tool.call(card('First\n\n✓ One'))
    await settle()
    down = true
    for (const text of before) await $.tool.call(card(text))
    await settle()
    down = false
    expect(docs.delete(`${PAGE_ID} progress/sess_1`)).toBe(true)
    await $.tool.call(card('Second\n\n✱ Two\n○ Three'))
    await settle()
    expect(progressDocs(docs).map(([, d]) => d.title)).toEqual(['Second'])
  })

for (const isRestarted of [false, true])
  for (const next of ['✱ Write docs\n○ Publish', '✓ Read the spec\n✱ Write export'])
    test(`other work sent with no header is a checklist of its own${isRestarted ? ' after a restart' : ''}: ${next.split('\n')[0]}`, { options: { livePage: PAGE_ID } }, async ($, on) => {
      engine(on)
      const first = { title: 'Fix login', done: 1, total: 1, pct: 100, updatedAt: isoAt(T0), steps: [{ label: 'Build', state: 'done', depth: 0 }] }
      const docs = twoPages(on, [], isRestarted ? { 'progress/sess_1': first } : {})
      if (isRestarted)
        on('state.get', (_, e, pass) =>
          (e as { key: string }).key === 'pageSent' ? { value: { value: { 'sess/1': true }, version: 1 } } : pass(e),
        )
      await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
      if (!isRestarted) await $.tool.call(card('Fix login\n\n✓ Build'))
      await $.tool.call(card(next))
      await settle()
      const own = next.split('\n')[0]!.slice(2)
      expect(progressDocs(docs).map(([, d]) => d.title).sort()).toEqual(['Fix login', own])
    })

test('after a restart, an update with no header goes on under the title the page holds', { options: { livePage: PAGE_ID } }, async ($, on) => {
  engine(on, [], [], false, () => T0 + 60_000)
  const docs = twoPages(on, [], {
    'progress/sess_1': { title: 'Phases', done: 1, total: 1, pct: 100, updatedAt: isoAt(T0), steps: [{ label: 'Open PR', state: 'done', depth: 0 }] },
  })
  on('state.get', (_, e, next) =>
    (e as { key: string }).key === 'pageSent' ? { value: { value: { 'sess/1': true }, version: 1 } } : next(e),
  )
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('✓ Open PR 12 (merged)'))
  await settle()
  expect(progressDocs(docs)).toHaveLength(1)
  expect(progressDocs(docs)[0]![1]).toMatchObject({ title: 'Phases', finishedAt: isoAt(T0) })
})

test('a kept checklist takes the project and thread the session learned after it', { options: { livePage: PAGE_ID } }, async ($, on) => {
  engine(on, [], [], false, () => T0)
  const docs = twoPages(on, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call(card('First\n\n✓ One'))
  await settle()
  await $.prompt.submit({ text: personWake, wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('Second\n\n✱ Two'))
  await settle()
  const all = new Map(progressDocs(docs)) as Map<string, Written & { project?: unknown; thread?: unknown }>
  const now = all.get('progress/sess_1')!
  expect(now.project).toBeDefined()
  expect(now.thread).toBeDefined()
  expect(all.get(pastPath(T0))).toMatchObject({ title: 'First', project: now.project, thread: now.thread })
})

test('a team page gets the current checklist only', { options: { livePage: PAGE_ID, teamPage: TEAM_ID } }, async ($, on) => {
  engine(on, [], [], false, () => T0)
  const docs = twoPages(on, [], { 'projects/chan_A1': { team: true } })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: wake('chan_A1'), wait: true, origin: { kind: 'projects-relay' } })
  await $.tool.call(card('First\n\n✓ One'))
  await settle()
  await $.tool.call(card('Second\n\n✓ Two'))
  await settle()
  expect(progressDocs(docs)).toHaveLength(2)
  expect(progressDocs(docs, TEAM_ID).map(([p]) => p)).toEqual(['people/u_me/progress/sess_1'])
  expect(progressDocs(docs, TEAM_ID)[0]![1]).toMatchObject({ title: 'Second', finishedAt: isoAt(T0) })
})
