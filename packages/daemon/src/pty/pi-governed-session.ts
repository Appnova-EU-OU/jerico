// The model process of a governed Pi panel: one SDK session, one turn at a time.
// Texts arrive as control frames with an id. This module alone starts turns, and
// an id is inserted once for the life of the process, so a repeated text can
// never start a second turn.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import {
  PI_LIMITS, PI_PROFILE_ACCESS, piToolsForProfile,
  type PiControlBody, type PiControlFrame, type PiDeliveryReason,
} from '@jerico/shared'
import { piGovernedTools, type PiGovernedSelection } from './pi-governed-paths.js'
import { terminalText } from './pi-governed-text.js'

type StartFrame = Extract<PiControlFrame<'supervisorToModel'>, { t: 'start' }>
type SubmitFrame = Extract<PiControlFrame<'supervisorToModel'>, { t: 'submit' }>
type ResultFrame = Extract<PiControlFrame<'supervisorToModel'>, { t: 'result' }>
type ToolArgs = Record<string, unknown>
interface ToolOutput { content: unknown[]; details: object }
interface PiTool {
  name: string
  label: string
  description: string
  parameters: unknown
  execute(id: string, args: ToolArgs, signal?: AbortSignal): Promise<ToolOutput>
}

/** The parts of the Pi 1.7.0 SDK that this adapter uses. */
export interface PiSdkSession {
  model?: { provider: string; id: string }
  thinkingLevel: string
  /** The complete prompt of the next request. */
  readonly systemPrompt: string
  getAvailableThinkingLevels(): string[]
  getActiveToolNames(): string[]
  setActiveToolsByName(names: string[]): void
  bindExtensions(bindings: object): Promise<void>
  subscribe(listener: (event: PiSdkEvent) => void): () => void
  prompt(text: string, options: { expandPromptTemplates: false }): Promise<void>
  abort(): Promise<void>
  dispose(): void
}
export interface PiSdkEvent {
  type: string
  assistantMessageEvent?: { type: string; delta?: string }
  message?: { role: string; stopReason?: string; errorMessage?: string }
  toolName?: string
  attempt?: number
}
export interface PiSdk {
  ModelRuntime: { create(options: object): Promise<{
    getAvailable(provider: string): Promise<readonly { provider: string; id: string }[]>
    getError(): string | undefined
    settleCredentialWrites(): Promise<void>
  }> }
  SettingsManager: { inMemory(settings: object): unknown }
  SessionManager: { inMemory(cwd: string): unknown }
  createExtensionRuntime(): unknown
  createBashToolDefinition(cwd: string, options: object): PiTool
  createAgentSession(options: object): Promise<{ session: PiSdkSession }>
}

/** The Bridge MCP child, already connected. */
export interface PiBridgeClient {
  listTools(): Promise<{ tools: { name: string; description?: string; inputSchema: unknown }[] }>
  callTool(name: string, args: ToolArgs, signal?: AbortSignal): Promise<{ isError?: boolean; content: unknown[] }>
}

export interface PiGovernedSessionDeps {
  sdk: PiSdk
  bridge: PiBridgeClient
  selection: PiGovernedSelection
  /** Environment of the shell tool. Required for a profile with a shell. */
  shellEnv?: Record<string, string>
  send(body: PiControlBody<'modelToSupervisor'>): void
  write(text: string): void
}

export const SEAL_REMINDER = [
  'Your last turn ended, but the task of the brief is not sealed.',
  'If you finished the task or cannot finish it, call bridge_complete_free_task now with the receiptId from the brief:',
  'outcome "complete", or outcome "failed" with a failureCode. Do not repeat the work.',
].join('\n')
const sealTool = 'bridge_complete_free_task'

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

/** An error for the person at the terminal, without anything that looks like a key. */
const shortError = (error: unknown): string =>
  terminalText(String(error ?? 'unknown')).replace(/[A-Za-z0-9+/=_.-]{24,}/g, '[…]').replace(/\s+/g, ' ').slice(0, 300)

const textOf = (content: readonly unknown[]): string => content
  .map(item => typeof item === 'object' && item !== null && 'text' in item && typeof item.text === 'string' ? item.text : '')
  .filter(Boolean).join('\n')

function isSealed(text: string): boolean {
  try { return JSON.parse(text)?.ok === true } catch { return false }
}

interface Waiting { dispatchId: string; kind: SubmitFrame['kind']; text: string }

export class PiGovernedSession {
  private session?: PiSdkSession
  private runtime?: Awaited<ReturnType<PiSdk['ModelRuntime']['create']>>
  private readonly accepted = new Map<string, string>()
  private readonly waiting: Waiting[] = []
  private running = false
  private sealed = false
  private canSeal = false
  private prompt = ''
  private rulesText = ''
  private nextRules: { digest: string; text: string } | undefined
  private stop: { reason?: string; error?: string } = {}
  private nextRequest = 1
  private readonly requests = new Map<number, (result: ResultFrame) => void>()
  private readonly slots: Array<() => void> = []
  private openRequests = 0

  constructor(private readonly deps: PiGovernedSessionDeps) {}

  async start(frame: StartFrame): Promise<void> {
    const { sdk, bridge, selection } = this.deps
    const access = PI_PROFILE_ACCESS[frame.profile]
    if (!frame.systemPrompt.includes(frame.rulesText)) throw new Error('rules_missing')
    this.prompt = frame.systemPrompt
    this.rulesText = frame.rulesText

    const runtime = this.runtime = await sdk.ModelRuntime.create({
      authPath: join(selection.enrollment, 'auth.json'),
      modelsPath: join(selection.enrollment, 'models.json'),
      modelsStorePath: join(selection.scratch, 'models-store.json'),
      allowModelNetwork: false,
    })
    const model = (await runtime.getAvailable(frame.provider)).find(item => item.provider === frame.provider && item.id === frame.modelId)
    if (!model || runtime.getError()) throw new Error('model_unavailable')

    const expected = piToolsForProfile(frame.profile)
    const { tools } = await bridge.listTools()
    if (tools.length !== expected.length || expected.some(name => !tools.some(tool => tool.name === name))) throw new Error('bridge_tools_differ')
    this.canSeal = expected.includes(sealTool)

    const customTools = [
      ...tools.map(tool => this.bridgeTool(tool)),
      ...(access.files === 'read' ? this.projectTools() : []),
    ]
    if (access.shell) {
      const env = this.deps.shellEnv
      if (!env) throw new Error('shell_environment_missing')
      // Only the shell gets the user's environment. A tool with this name replaces Pi's own one.
      customTools.push(sdk.createBashToolDefinition(selection.cwd, {
        exposeSessionEnvironment: false,
        spawnHook: (context: { command: string; cwd: string }) => ({ ...context, env: { ...env } }),
      }))
    }
    const toolNames = piGovernedTools(frame.profile)
    // Files of the project and of the profile never take part in prompt or tool discovery.
    const extensions = { extensions: [], errors: [], runtime: sdk.createExtensionRuntime() }
    const { session } = await sdk.createAgentSession({
      cwd: selection.cwd, agentDir: selection.scratch, modelRuntime: runtime, model, thinkingLevel: frame.effort,
      settingsManager: sdk.SettingsManager.inMemory({
        compaction: { enabled: true }, retry: { enabled: true },
        // No request that the user or a brief did not cause.
        cacheWarming: 'off',
      }),
      sessionManager: sdk.SessionManager.inMemory(selection.cwd),
      resourceLoader: {
        getExtensions: () => extensions, getSkills: () => ({ skills: [], diagnostics: [] }),
        getPrompts: () => ({ prompts: [], diagnostics: [] }), getThemes: () => ({ themes: [], diagnostics: [] }),
        getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () => this.prompt, getSystemPromptSource: () => undefined,
        getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [],
        extendResources() { throw new Error('resources_fixed') }, async reload() { /* nothing to load */ },
      },
      customTools, tools: toolNames,
    })
    this.session = session
    await session.bindExtensions({})
    if (session.model?.id !== frame.modelId || session.model.provider !== frame.provider
      || (frame.effort !== undefined && (session.thinkingLevel !== frame.effort || !session.getAvailableThinkingLevels().includes(frame.effort)))) {
      throw new Error('selection_changed')
    }
    session.subscribe(event => this.onEvent(event))
    const { promptSha256, rulesTextDigest } = this.promptInUse()
    this.deps.send({
      t: 'ready', provider: session.model.provider, modelId: session.model.id,
      effort: frame.effort === undefined ? null : session.thinkingLevel,
      promptSha256, rulesTextDigest, tools: session.getActiveToolNames(),
    })
    this.deps.write(`Pi ${frame.profile} ready: ${frame.provider}/${frame.modelId}, thinking ${session.thinkingLevel}\n`)
    if (access.shell) this.deps.write('This worker has a shell and write access, with the same reach as your own user account.\n')
  }

  submit(frame: SubmitFrame): void {
    const refuse = (reason: PiDeliveryReason): void => this.deps.send({ t: 'refused', dispatchId: frame.dispatchId, reason })
    // A repeat gets the same answer and no turn, whatever its text is.
    if (this.accepted.has(frame.dispatchId)) return this.deps.send({ t: 'accepted', dispatchId: frame.dispatchId })
    if (!this.session) return refuse('pi_not_ready')
    const digest = sha256(frame.text)
    if (!frame.text.trim() || digest !== frame.sha256) return refuse('pi_dispatch_invalid')
    if (Buffer.byteLength(frame.text) > PI_LIMITS.submitTextBytes) return refuse('pi_text_too_large')
    if (this.accepted.size >= PI_LIMITS.dispatchIds) return refuse('pi_ledger_full')
    if (this.waiting.length >= PI_LIMITS.waitingTexts) return refuse('pi_queue_full')
    this.accepted.set(frame.dispatchId, digest)
    this.waiting.push({ dispatchId: frame.dispatchId, kind: frame.kind, text: frame.text })
    this.deps.send({ t: 'accepted', dispatchId: frame.dispatchId })
    void this.run()
  }

  /** The same text is already in the prompt, so it is confirmed now. Another text waits for the end of the turn. */
  rules(frame: { digest: string; text: string }): void {
    this.nextRules = { digest: frame.digest, text: frame.text }
    if (this.session && (!this.running || frame.text === this.rulesText)) this.applyRules()
  }

  result(frame: ResultFrame): void {
    const settle = this.requests.get(frame.id)
    this.requests.delete(frame.id)
    settle?.(frame)
  }

  /** Ctrl-C. Waiting texts stay. */
  async interrupt(): Promise<void> {
    if (this.running) await this.session?.abort()
  }

  async dispose(): Promise<void> {
    this.waiting.length = 0
    this.canSeal = false
    await this.interrupt().catch(() => {})
    this.session?.dispose()
    await this.runtime?.settleCredentialWrites()
  }

  private async run(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (let item = this.waiting.shift(); item; item = this.waiting.shift()) {
        this.sealed = false
        this.deps.write(`\n› ${terminalText(item.text)}\n\n`)
        await this.turn(item.dispatchId, item.text)
        if (item.kind === 'brief' && this.canSeal && !this.sealed) {
          this.deps.write('\n[jerico] The task is not sealed. Reminding once.\n')
          await this.turn(item.dispatchId, SEAL_REMINDER)
        }
      }
    } finally {
      this.running = false
      this.applyRules()
    }
  }

  private async turn(dispatchId: string, text: string): Promise<void> {
    this.applyRules()
    this.stop = {}
    this.deps.send({ t: 'turn', state: 'started', dispatchId })
    let failure: unknown
    try {
      await this.session!.prompt(text, { expandPromptTemplates: false })
      // The SDK reports a provider error in the last answer, not as an exception.
      if (this.stop.reason === undefined || this.stop.reason === 'error') failure = this.stop.error ?? 'no answer'
      else if (this.stop.reason === 'aborted') failure = 'stopped'
    } catch (error) {
      failure = error instanceof Error ? error.message : error
    }
    if (failure !== undefined) this.deps.write(`\n[jerico] The turn did not finish: ${shortError(failure)}\n`)
    else this.deps.write('\n')
    this.deps.send({ t: 'turn', state: failure === undefined ? 'ended' : 'failed', dispatchId })
  }

  private applyRules(): void {
    const next = this.nextRules
    if (!next || !this.session) return
    this.nextRules = undefined
    if (next.text !== this.rulesText) {
      const at = this.prompt.lastIndexOf(this.rulesText)
      const prompt = this.prompt.slice(0, at) + next.text + this.prompt.slice(at + this.rulesText.length)
      if (!next.text || Buffer.byteLength(prompt) > PI_LIMITS.systemPromptBytes) {
        this.deps.write('\n[jerico] New rules do not fit into the prompt. The old rules stay.\n')
        return
      }
      this.prompt = prompt
      this.rulesText = next.text
      // The SDK builds its prompt from the resource loader when the tool set is applied.
      this.session.setActiveToolsByName(this.session.getActiveToolNames())
    }
    this.deps.send({ t: 'rules_applied', digest: next.digest, textDigest: this.promptInUse().rulesTextDigest })
  }

  /** Digests of what the SDK will send, not of what this module asked for. */
  private promptInUse(): { promptSha256: string; rulesTextDigest: string } {
    const used = this.session!.systemPrompt
    const at = used.lastIndexOf(this.rulesText, this.prompt.length)
    if (!used.startsWith(this.prompt) || at < 0) throw new Error('prompt_changed')
    return {
      promptSha256: sha256(used.slice(0, this.prompt.length)),
      rulesTextDigest: sha256(used.slice(at, at + this.rulesText.length)),
    }
  }

  private onEvent(event: PiSdkEvent): void {
    if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') {
      this.deps.write(terminalText(event.assistantMessageEvent.delta ?? ''))
    } else if (event.type === 'message_end' && event.message?.role === 'assistant') {
      this.stop = { reason: event.message.stopReason, error: event.message.errorMessage }
    } else if (event.type === 'tool_execution_start') {
      this.deps.write(`\n[tool] ${terminalText(event.toolName ?? '')}\n`)
    } else if (event.type === 'auto_retry_start') {
      this.deps.write(`\n[jerico] The provider failed. Retry ${event.attempt ?? ''}\n`)
    } else if (event.type === 'compaction_start') {
      this.deps.write('\n[jerico] Compacting the conversation.\n')
    }
  }

  private bridgeTool(tool: { name: string; description?: string; inputSchema: unknown }): PiTool {
    return {
      name: tool.name, label: tool.name, description: tool.description ?? '', parameters: tool.inputSchema,
      execute: async (_id, args, signal) => {
        const result = await this.deps.bridge.callTool(tool.name, args, signal)
        const text = textOf(result.content)
        // The body of a refusal tells the model what to do: the rules, a retry, the next step.
        if (result.isError) throw new Error(text || 'the Bridge refused this call')
        if (tool.name === sealTool && isSealed(text)) this.sealed = true
        return { content: result.content, details: {} }
      },
    }
  }

  private async request(kind: 'file' | 'git', op: string, args: ToolArgs, signal?: AbortSignal): Promise<ToolOutput> {
    if (this.openRequests >= PI_LIMITS.fileRequests) await new Promise<void>(resolve => this.slots.push(resolve))
    else this.openRequests++
    try {
      signal?.throwIfAborted()
      const id = this.nextRequest++
      const answer = new Promise<ResultFrame>(resolve => this.requests.set(id, resolve))
      this.deps.send({ t: kind, id, op, args } as PiControlBody<'modelToSupervisor'>)
      const { ok, text, truncated } = await answer
      if (!ok) throw new Error(text)
      return { content: [{ type: 'text', text: truncated ? `${text}\n[truncated]` : text }], details: {} }
    } finally {
      const next = this.slots.shift()
      if (next) next()
      else this.openRequests--
    }
  }

  private projectTools(): PiTool[] {
    const path = { type: 'string', description: 'Path relative to the project folder. Absolute paths and ".." are refused.' }
    const tool = (name: string, description: string, properties: object, required: string[], run: PiTool['execute']): PiTool =>
      ({ name, label: name, description, parameters: { type: 'object', properties, required, additionalProperties: false }, execute: run })
    return [
      tool('project_read', 'Read a text file of the project, at most 2000 lines per call.', {
        path, offset: { type: 'integer', minimum: 1, description: 'First line, from 1' }, limit: { type: 'integer', minimum: 1, maximum: 2000 },
      }, ['path'], (_id, args, signal) => this.request('file', 'read', args, signal)),
      tool('project_list', 'List a folder of the project. Folders end with "/", links with "@".', {
        path, recursive: { type: 'boolean', description: 'Also list subfolders, except .git and node_modules' },
      }, [], (_id, args, signal) => this.request('file', 'list', args, signal)),
      tool('project_search', 'Find a literal text in the files of the project. Answers with path:line:text.', {
        query: { type: 'string', description: 'One line of literal text, not a pattern' }, path, ignoreCase: { type: 'boolean' },
      }, ['query'], (_id, args, signal) => this.request('file', 'search', args, signal)),
      tool('project_git', 'Read the Git history and changes of the project folder. Nothing is changed.', {
        op: { type: 'string', enum: ['status', 'diff', 'log', 'show'] }, path,
        from: { type: 'string', description: 'diff: revision or range' }, to: { type: 'string', description: 'diff: second revision' },
        mergeBase: { type: 'boolean', description: 'diff: compare with the merge base' }, staged: { type: 'boolean', description: 'diff: staged changes' },
        stat: { type: 'boolean', description: 'diff, show: only the summary' }, rev: { type: 'string', description: 'log, show: revision, default HEAD' },
        file: { type: 'boolean', description: 'show: print the file at path as it was in rev' }, limit: { type: 'integer', minimum: 1, maximum: 500, description: 'log: number of commits' },
      }, ['op'], (_id, { op, ...args }, signal) => this.request('git', String(op), args, signal)),
    ]
  }
}

