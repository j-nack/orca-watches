// The panel <-> worker contract, declared once: the frame panel and src/worker.ts both use it.
export type Bucket = 'waiting' | 'changed' | 'ended'

export type ToolStatus = 'ready' | 'needs-setup' | 'local-mcp' | 'online-only'

export interface ToolSubItem {
  /** An inbox added here: it can be removed. */
  removable?: boolean
  id: string
  label: string
  enabled: boolean
  detail?: string
}

export interface WatchToolItem {
  id: string
  name: string
  kind: 'builtin' | 'mcp'
  transport?: 'command' | 'http'
  status: ToolStatus
  statusNote: string
  enabled: boolean
  isAggregator?: boolean
  children?: ToolSubItem[]
  /** A connector the user added; it can be removed. */
  custom?: boolean
  /** Put away by the user: listed under "Hidden". */
  hidden?: boolean
  /** Plain-English description of what this tool watches (shown when expanded). */
  description?: string
  /** How to configure or obtain credentials for this tool. */
  setupHint?: string
  /** Keychain key name if `watch.py setup ask <keyName>` can save it directly. */
  keyName?: string
  /** Whether a saved API key is already present for this tool. */
  hasKey?: boolean
}

export interface ModelOption {
  value: string
  label: string
  agent: string
  modelId: string
  /** The provider heading the option appears under. */
  group: string
  /** Other saved values that mean this same model, such as "sonnet". */
  aliases?: string[]
}

export type SummaryModelId = string
export type BackupModelId = string
export type StatusBarToneMode = 'neutral-alerts' | 'neutral' | 'full'
export type StatusBarFormat = 'full' | 'compact' | 'count' | 'hidden'

export interface DaemonStatus {
  /** The engine is in the watch folder. It stays there after an uninstall. */
  installed: boolean
  running: boolean
  /** macOS still has the background job, running or not: there is something to uninstall. */
  job: boolean
  homeDir: string
  summary: string
}

/** How a watch tells the person: only when a chat did not take it or needs them; every time; a message but
 *  never the phone; or nothing outside this panel. */
export const ALERT_LEVELS = ['needed', 'always', 'message', 'quiet'] as const
export type AlertLevel = typeof ALERT_LEVELS[number]

export interface AlertAndEngineConfig {
  /** The usual level, for a watch that has none of its own. */
  alertDefault: AlertLevel
  macosNotify: boolean
  slackBotSaved: boolean
  slackReadSaved: boolean
  slackDmUser: string
  alertsChannel: string
  phoneCmd: string
  notifyCmd: string
  healthPingUrl: string
  ownEmails: string
  defaultGoogle: string
  orcaWake: boolean
  /** '' uses Claude, or another agent when Claude is not here. 'off' and 'custom' as for summaries. */
  pickupModel: string
  pickupCommand: string
  pickupBackupModel: string
  pickupBackupCommand: string
}

export interface WatchSettingsState {
  summarizer: SummaryModelId
  summarizerCommand: string
  summarizerBackup: BackupModelId
  summarizerBackupCommand: string
  abbreviations: string
  reviseAgent: string
  statusBarTone: StatusBarToneMode
  statusBarFormat: StatusBarFormat
  iconOverrides: Record<string, string>
  tools: WatchToolItem[]
  availableModels: ModelOption[]
  /** Saved Google sign-ins that open Sheets, Drive or Chat. */
  googleAccounts: string[]
  detectedClis: { claude: boolean; codex: boolean; gemini: boolean }
  daemon: DaemonStatus
  engineConfig: AlertAndEngineConfig
  lastScanError: string
  /** The path of config.json when it cannot be read, so nothing can be saved; '' when it is fine. */
  damagedConfig: string
}

/** One watch as the panel sees it. Never carries the watch's baseline (it can hold message text). */
export interface WatchRow {
  id: string
  label: string
  status: string
  bucket: Bucket
  source: string
  what: string
  waitingFor: string
  /** The same, tidied for reading: said to the person, without ids and link addresses. */
  waitingText: string
  nextStep: string
  onFire: string
  started: number | null
  expires: number | null
  lastChecked: number | null
  fired: number | null
  closed: number | null
  nudgeDue: number | null
  cwd: string
  lastError: string
  fails: number
  /** The Orca workspace the watch's folder belongs to, when there is one. */
  workspaceId: string
  workspaceName: string
  /** The repo or project the watch was started in, for the repo filter. */
  repo: string
  /** The Orca bot the watch belongs to (its id); '' for a workspace. */
  bot: string
  /** The sidebar folder that bot is in (a BotFolder id); '' when it is in none. */
  botFolder: string
  /** The person's own name for the watch; '' when they have not renamed it. */
  name: string
  /** Context from the card, also available when summaries are off. */
  fallbackTitle?: string
  /** A short, model-written version for glancing; null until one is made. */
  summary: { title: string; waiting: string; onFire: string[]; changed: string; by?: string } | null
  /** Why the summary model could not write one, when it tried and failed. Absent while one is pending or exists. */
  summaryError?: string
  /** Agent session ids the watch recorded (its own conversation id first). */
  sessionIds: string[]
  agent: string
  hasCard: boolean
  hasPickup: boolean
  /** The level this watch uses now; null when the installed watcher is too old to have levels. */
  alert: AlertLevel | null
  /** True when the level was set on this watch, false when it follows the usual one. */
  alertOwn: boolean
  /** An agent's own watch: it never messages the person, whatever the level. */
  silent: boolean
  /** What the woken session said the person must do; '' when nothing. */
  needs: string
  /** What became of the watch, in the engine's word; '' while it waits, or from an older engine. */
  outcome: string
  /** When the chat reported, so "Done" covers that request and not a later one. */
  reportAt: number | null
  /** The last check that could read the source. */
  lastOk: number | null
  /** Why the chat could not be woken; '' when it was, or nobody tried. */
  wakeFailed: string
  /** A live agent session is checking this watch itself, whatever the background watcher does. */
  waiter: boolean
}

/** A folder of bots in Orca's sidebar. */
export interface BotFolder {
  id: string
  name: string
}

/** The background watcher: never installed, installed but not running, or running. */
export interface WatcherState {
  state: 'none' | 'off' | 'on'
  /** It runs an older copy than this version of the plugin carries. */
  outdated: boolean
}

export interface Board {
  needsAlertUpdate?: boolean
  watcher: WatcherState
  /** This Mac has no Apple command line tools, so Python cannot run. Only looked at before the first install. */
  needsTools: boolean
  /** What agents may watch, named for the set-up steps: an inbox or a source; '' when nothing is ticked. */
  connected: string
  /** Where the instructions for agents are once the watcher is installed. */
  guide: string
  /** The person switched summaries off, so none is on its way. */
  summariesOff: boolean
  rows: WatchRow[]
  /** Every repo that has or had a watch, for the filter. */
  repos: string[]
  /** The person's bot folders, in sidebar order. */
  botFolders: BotFolder[]
  /** Custom icon overrides (tool key -> icon id from public icon pool). */
  iconOverrides: Record<string, string>
  /** Enabled tool ids for watching (empty means no filter configured yet -> all allowed). */
  enabledTools: string[]
  /** ms; 0 until the first read. */
  readAt: number
  error: string
}

export interface SessionTarget {
  id: string
  label: string
  detail: string
  workspaceId: string
  cwd: string
  terminalId: string
  sessionId: string
  tabId?: string
  /** The Orca chat to wake, when it could be told apart from every other session there. */
  chat?: string
  agent: string
  isCurrent: boolean
  isBot?: boolean
}

export interface Outcome {
  ok: boolean
  message: string
}

declare module 'orca' {
  interface PluginRequests {
    'watches.list': { input: { fresh?: boolean }; output: Board }
    'watches.detail': { input: { id: string }; output: { card: string; pickup: string } }
    'watches.stop': { input: { id: string }; output: Outcome }
    'watches.setAlert': { input: { id: string; level: AlertLevel | 'default' }; output: Outcome }
    'watches.open': { input: { id: string }; output: Outcome }
    'watches.saveCard': { input: { id: string; text: string }; output: Outcome & { problems: string[] } }
    'watches.revise': { input: { id: string }; output: Outcome }
    /** Rename a watch for this panel; an empty title goes back to the summary's. Every rename is logged. */
    'watches.rename': { input: { id: string; title: string }; output: Outcome }
    'watches.getSettings': { input: { refreshTools?: boolean }; output: WatchSettingsState }
    'watches.saveSettings': {
      input: Partial<{
        summarizer: SummaryModelId
        summarizerCommand: string
        summarizerBackup: BackupModelId
        summarizerBackupCommand: string
        abbreviations: string
        reviseAgent: string
        statusBarTone: StatusBarToneMode
        statusBarFormat: StatusBarFormat
      }>
      output: Outcome
    }
    /** The person dealt with what a chat asked for; a later request shows again. */
    /** Open Apple's own installer for the command line tools. */
    'watches.getAppleTools': { input: Record<string, never>; output: Outcome }
    'watches.markSeen': { input: Record<string, never>; output: Outcome }
    'watches.saveTools': {
      input: { enabledTools: string[]; enabledSubItems: Record<string, string[]> }
      output: Outcome
    }
    'watches.setIcon': {
      input: { toolKey: string; iconId: string }
      output: Outcome & { iconOverrides: Record<string, string> }
    }
    'watches.setupKey': {
      input: { keyName: string; secret?: string }
      output: Outcome
    }
    'watches.setupCustomKey': {
      input: { toolName: string; keyName: string; secret?: string }
      output: Outcome
    }
    'watches.saveConnector': {
      input: { toolName: string; url?: string; keyName?: string; secret?: string; auth?: string; header?: string }
      output: Outcome
    }
    'watches.removeConnector': {
      input: { id: string }
      output: Outcome
    }
    'watches.addMailbox': {
      input: { address: string; via: 'imap' | 'apple-mail'; host?: string; secret?: string }
      output: Outcome
    }
    'watches.removeMailbox': {
      input: { address: string }
      output: Outcome
    }
    'watches.listMailAccounts': {
      input: Record<string, never>
      output: Outcome & { addresses: string[] }
    }
    'watches.setHidden': {
      input: { id: string; hidden: boolean }
      output: Outcome
    }
    'watches.setupWithAgent': {
      input: { toolId: string; toolName: string }
      output: Outcome
    }
    'watches.installDaemon': {
      input: Record<string, never>
      output: Outcome
    }
    'watches.uninstallDaemon': {
      input: Record<string, never>
      output: Outcome
    }
    'watches.checkSources': {
      input: Record<string, never>
      output: Outcome & { report: string }
    }
    'watches.saveEngineConfig': {
      input: Partial<AlertAndEngineConfig>
      output: Outcome
    }
    'watches.testAlert': {
      input: { channel: 'macos' | 'slack' | 'phone' | 'notify'; draft?: Partial<AlertAndEngineConfig> }
      output: Outcome
    }
    'watches.listTargets': {
      input: Record<string, never>
      output: { targets: SessionTarget[] }
    }
    'watches.reassign': {
      input: { id: string; workspaceId: string; cwd: string; terminalId: string; sessionId: string; agent: string; chat?: string }
      output: Outcome
    }
  }
  interface PluginPanelEvents {
    'watches.changed': Board
  }
}
