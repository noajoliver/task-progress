export type TaskStatus = 'pending' | 'in_progress' | 'completed'

/** One task of the session's task list, as the mod saw it created or updated. */
export type TaskNode = {
  id: string
  subject: string
  activeForm?: string
  status: TaskStatus
  /** The loop that created it: a subagent's id; absent for the main conversation. */
  agentId?: string
  /** The task it nests under, from the call's metadata (parent, parentId or parentTaskId). */
  parentTask?: string
  /** Relative size among its siblings, from metadata.weight; 1 when absent. */
  weight?: number
  createdAt: number
  /** When it was last set to in_progress: the newest is the loop's current task. */
  startedAt?: number
  completedAt?: number
}

/** One subagent, from its spawn to its report. */
export type AgentNode = {
  id: string
  description: string
  subagentType: string
  /** The loop that spawned it; absent when the main conversation did. */
  parentAgentId?: string
  /** The task in progress in the spawning loop when it started. */
  parentTask?: string
  status: 'running' | 'completed' | 'failed' | 'stopped'
  startedAt: number
  endedAt?: number
}

/** The latest tool call of one loop. */
export type Activity = { tool: string; calls: number; at: number }

export type Model = {
  tasks: TaskNode[]
  agents: AgentNode[]
  /** By loop: 'main' or an agent id. */
  activity: Record<string, Activity>
}

/** The project-thread checklist a loop sent last ('main' or an agent id keys it). */
export type ChecklistState = {
  /** Its header line, without the summary the mod adds. */
  header: string
  /** Grows with each new list (a new header), so its steps get fresh ids. */
  list: number
}

declare module 'claude-code' {
  interface PluginState {
    'task-progress': {
      model: Shaped<Model>
      hideDone: boolean
      confirmClear: boolean
      checklist: Shaped<Record<string, ChecklistState>>
      pageVersion: Record<string, number>
      project: Record<string, { id: string; name?: string }>
    }
  }
}
