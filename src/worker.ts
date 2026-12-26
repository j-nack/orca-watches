// The worker: reads the watches with the watch tool's own list command (any agent's watches; the
// tool is agent-agnostic), adds what Orca knows (the workspace and the agent session), keeps every
// open panel and the status bar item current, and runs the actions the panel asks for.
// Nothing here changes a watch except Stop and Save card, which call the watch tool itself.
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { promises as fsp, watch as fsWatch, realpathSync, readdirSync, mkdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type {
  AlertAndEngineConfig, BackupModelId, Board, DaemonStatus, ModelOption, Outcome, SessionTarget, StatusBarFormat, StatusBarToneMode, SummaryModelId, ToolSubItem, WatcherState, WatchRow, WatchSettingsState, WatchToolItem,
} from './protocol'
import {
  abbreviate, watchTitle, groundedWaiting, settleSummary, writeUpBody, classifyAndSortModels, clip, display, isAggregatorName, sourceName, matchBuiltinForMcp, parseComposioInboxes, parseSetupStatus,
  renameGuide, type AgentModelsInput, type RenameExample, cardProblems, counts, firstLine, hashText, ID, matchWorkspace,
  parseAbbreviations, parseSummary, repoOf, revisePrompt, summaryPrompt, SUMMARY_VERSION, toRow, waitingText,
  type Summary, type Workspace,
  needsSessionAssignment, alertLevel, botHomeOf, parseBotFolders,
} from './logic'

export interface RunOptions { input?: string; env?: Record<string, string>; cwd?: string }

export interface Deps {
  run(argv: string[], timeoutMs: number, opts?: RunOptions): Promise<{ code: number; stdout: string; stderr: string }>
  listDir(path: string): string[]
  exists(path: string): boolean
  readText(path: string): Promise<string | null>
  writeText(path: string, text: string): Promise<void>
  remove(path: string): Promise<void>
  append(path: string, text: string): Promise<void>
  watchDir(path: string, onChange: () => void): () => void
  home: string
  tmp: string
}

const realDeps: Deps = {
  run: (argv, timeoutMs, opts = {}) =>
    new Promise(resolve => {
      const child = execFile(argv[0], argv.slice(1), { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: opts.env, cwd: opts.cwd }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0
        resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (err ? String(err.message) : '') })
      }) as { stdin?: { end(data?: string): void } | null }
      // Always close stdin: a CLI waiting for input would otherwise sit until the time limit.
      child.stdin?.end(opts.input ?? '')
    }),
  listDir: p => {
    try { return readdirSync(p) } catch { return [] }
  },
  exists: p => {
    try { realpathSync(p); return true } catch { return false }
  },
  readText: async p => {
    try { return await fsp.readFile(p, 'utf8') } catch { return null }
  },
  writeText: (p, t) => fsp.writeFile(p, t, { mode: 0o600 }),
  remove: async p => { await fsp.rm(p, { force: true }) },
  append: (p, t) => fsp.appendFile(p, t, { mode: 0o600 }),
  watchDir: (p, onChange) => {
    try {
      const w = fsWatch(p, { persistent: false }, () => onChange())
      w.on('error', () => undefined)
      return () => w.close()
    } catch {
      return () => undefined
    }
  },
  home: homedir(),
  tmp: tmpdir(),
}

let deps: Deps = realDeps
/** Tests swap the machine out so nothing real is read or changed. */
export function useDeps(d: Partial<Deps>): void {
  deps = { ...realDeps, ...d }
  toolsFound = false
  watcherSeen = null
}

// /usr/bin/python3 is only a placeholder until Apple's command line tools are there, and running it makes macOS offer to
// install them. xcode-select -p just reports, so it is asked before Python is ever started.
const NEEDS_TOOLS = 'Your Mac needs a free Apple add-on first: the Command Line Tools, which include Python.'
let toolsFound = false
async function hasTools(): Promise<boolean> {
  toolsFound ||= (await deps.run(['/usr/bin/xcode-select', '-p'], 5_000).catch(() => ({ code: -1 }))).code === 0
  return toolsFound
}
async function python(args: string[], timeoutMs: number, opts?: RunOptions): Promise<{ code: number; stdout: string; stderr: string }> {
  if (!(await hasTools())) return { code: -1, stdout: '', stderr: NEEDS_TOOLS }
  return deps.run(['/usr/bin/python3', ...args], timeoutMs, opts)
}

const REFRESH_MS = 60_000
const RUN_MS = 20_000
const FIXTURE = '__fixture'

const watchHome = () => {
  if (process.env.WATCH_HOME) return process.env.WATCH_HOME
  const neutral = join(deps.home, '.watch')
  const legacy = join(deps.home, '.claude', 'watch')
  if (deps.exists(neutral)) return neutral
  if (deps.exists(legacy)) return legacy
  return deps.home === homedir() ? neutral : legacy
}
const script = () => join(watchHome(), 'bin', 'watch.py')
const bundledScript = () => {
  try {
    const dir = dirname(fileURLToPath(import.meta.url))
    return join(dir, '..', 'engine', 'watch.py')
  } catch {
    return script()
  }
}
const setupScript = () => (deps.exists(bundledScript()) ? bundledScript() : script())

/** A path is read only when it sits inside the watch tool's own folder. */
function inside(path: string): boolean {
  if (!path) return false
  let real = path
  try { real = realpathSync(path) } catch { /* a test path; checked as given */ }
  const root = watchHome() + '/'
  return real.startsWith(root) && !real.includes('/../')
}

const emptyBoard = (): Board => ({
  rows: [], repos: [], botFolders: [], iconOverrides: {}, enabledTools: [], readAt: 0, error: '',
  watcher: { state: 'on', outdated: false }, needsTools: false, connected: '', guide: '', summariesOff: false,
})
let last: Board = emptyBoard()
let lastJson = ''
let cards = new Map<string, { card: string; pickup: string }>()
let iconOverrides: Record<string, string> = {}
interface ToolConfig { enabledTools: string[]; enabledSubItems: Record<string, string[]>; hiddenTools?: string[] }
let toolConfig: ToolConfig = { enabledTools: [], enabledSubItems: {} }
interface CustomTool { id: string; name: string; keyName: string; url?: string; header?: string; prefix?: string }
let customApiTools: CustomTool[] = []
let seenChangedAt = 0

async function readRecord(id: string): Promise<Record<string, unknown> | null> {
  if (!ID.test(id)) return null
  const text = await deps.readText(join(watchHome(), 'watches', `${id}.json`))
  if (!text) return null
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

async function workspaces(orca: OrcaWorkerApi): Promise<Workspace[]> {
  try {
    const r = await orca.host.call('workspace.list', {})
    return r.workspaces.map(w => ({ id: w.id, name: w.name, path: w.path, hostId: w.hostId, project: w.project ?? null }))
  } catch (err) {
    orca.log(`could not list workspaces: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`)
    return []
  }
}

async function listed(orca: OrcaWorkerApi): Promise<Record<string, unknown>[]> {
  const fixture = await orca.storage.get(FIXTURE)
  if (Array.isArray(fixture)) return fixture as Record<string, unknown>[]
  if (!deps.exists(script())) return [] // nothing is installed yet, so there is nothing to read
  const r = await python([script(), 'list', '--json'], RUN_MS)
  if (r.code !== 0) throw new Error(firstLine(r.stderr || r.stdout) || `the list stopped with code ${r.code}`)
  const data: unknown = JSON.parse(r.stdout)
  if (!Array.isArray(data)) throw new Error('the watch list was not a list')
  return data.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
}

/** The background job's name in launchd (macOS Login Items), and the names it had before 0.13. */
const JOB_LABEL = 'com.j-nack.orca-watches'
const OLD_JOB_LABELS = ['com.orca.watches', 'com.vaulta.watch']

async function jobState(): Promise<{ running: boolean; old: boolean; job: boolean }> {
  const loaded = async (label: string) =>
    (await deps.run(['/bin/launchctl', 'list', label], 5_000).catch(() => ({ code: -1 }))).code === 0
  if (await loaded(JOB_LABEL)) return { running: true, old: false, job: true }
  const old = (await Promise.all(OLD_JOB_LABELS.map(loaded))).includes(true)
  return { running: old, old, job: old || deps.exists(join(deps.home, 'Library', 'LaunchAgents', `${JOB_LABEL}.plist`)) }
}

// What Install copies (see STABLE_FILES in engine/watch.py). pickup_tools.json is left out: a person may have edited it.
const ENGINE_FILES = ['watch.py', 'sources.py', 'mailboxes.py', 'mcp_source.py', 'setup_keys.py', 'imessage.applescript', 'gemini-no-tools.toml', 'INSTRUCTIONS.md']
/** Updating the plugin does not update the copy the background job runs, so the two are compared. */
async function engineOutdated(): Promise<boolean> {
  const from = dirname(bundledScript())
  const to = dirname(script())
  if (from === to) return false
  const same = await Promise.all(ENGINE_FILES.map(async f => {
    const ours = await deps.readText(f === 'INSTRUCTIONS.md' ? join(from, '..', f) : join(from, f))
    return ours === null || ours === await deps.readText(join(to, f))
  }))
  return same.includes(false)
}

const WATCHER_MS = 30_000
let watcherSeen: { at: number; value: WatcherState } | null = null
async function watcherState(fresh: boolean): Promise<WatcherState> {
  if (!deps.exists(script())) return { state: 'none', outdated: false }
  if (!fresh && watcherSeen && Date.now() - watcherSeen.at < WATCHER_MS) return watcherSeen.value
  const [job, stale] = await Promise.all([jobState(), engineOutdated()])
  const value: WatcherState = { state: job.running ? 'on' : 'off', outdated: job.running && (job.old || stale) }
  watcherSeen = { at: Date.now(), value }
  return value
}

/** One thing agents may watch, by name, for the set-up steps. */
function connectedName(): string {
  const inbox = Object.values(toolConfig.enabledSubItems).flat().find(x => x.startsWith('inbox:'))
  if (inbox && toolConfig.enabledTools.includes('gmail')) return inbox.slice('inbox:'.length)
  const id = toolConfig.enabledTools[0] ?? ''
  return customApiTools.find(t => t.id === id)?.name ?? (id.startsWith('mcp:') ? id.slice(4) : id && sourceName(id))
}

// Orca has no plugin call for the person's bot folders, so this reads that one field, and nothing else, from the
// state Orca saves on this Mac. Read-only; when it is not there, bots are listed without folders.
const FOLDERS_SQL = "select json_extract(payload, '$.botSidebarFolders') from profile_state_documents where domain = 'ui'"
const FOLDERS_MS = 30_000
let folders: { at: number; value: ReturnType<typeof parseBotFolders> } = { at: 0, value: parseBotFolders('') }

async function botFolders(fresh: boolean): Promise<ReturnType<typeof parseBotFolders>> {
  if (!fresh && Date.now() - folders.at < FOLDERS_MS) return folders.value
  try {
    const base = join(deps.home, 'Library', 'Application Support', 'orca')
    const index = JSON.parse((await deps.readText(join(base, 'orca-profile-index.json'))) ?? '{}') as { activeProfileId?: unknown }
    const profile = typeof index.activeProfileId === 'string' && /^[\w-]+$/.test(index.activeProfileId) ? index.activeProfileId : 'local-default'
    const db = join(base, 'profiles', profile, 'profile-state.db')
    if (!deps.exists(db)) { folders = { at: Date.now(), value: parseBotFolders('') }; return folders.value }
    const r = await deps.run(['/usr/bin/sqlite3', '-readonly', '-cmd', '.timeout 1000', db, FOLDERS_SQL], 5_000)
    // A busy moment keeps the folders it had; only a good answer replaces them.
    folders = { at: Date.now(), value: r.code === 0 ? parseBotFolders(r.stdout) : folders.value }
  } catch { folders = { at: Date.now(), value: folders.value } }
  return folders.value
}

const botIds: Record<string, string> = {}
/** The id Orca files a bot under; its folder name when the bot has no readable record. */
async function botId(home: string): Promise<string> {
  if (botIds[home]) return botIds[home]
  try {
    const id = (JSON.parse((await deps.readText(join(home, 'bot.json'))) ?? '{}') as { id?: unknown }).id
    if (typeof id === 'string' && id) return (botIds[home] = id)
  } catch { /* being written: ask again next time */ }
  return home.split('/').pop() ?? ''
}

async function build(orca: OrcaWorkerApi, fresh = false): Promise<Board> {
  try {
    // The watcher lives outside the plugin and may still send routine texts after an upgrade.
    const practice = Array.isArray(await orca.storage.get(FIXTURE))
    const [items, wss, engine, watcher, ps] = await Promise.all([
      listed(orca), workspaces(orca), deps.readText(script()),
      practice ? { state: 'on' as const, outdated: false } : watcherState(fresh), panelSettings(orca),
    ])
    const next = new Map<string, { card: string; pickup: string }>()
    const rows: WatchRow[] = []
    for (const item of items) {
      const rec = await readRecord(String(item.id ?? ''))
      const row = toRow(item, rec)
      if (!row) continue
      row.waitingText = waitingText(row.waitingFor, await ownerName())
      const orcaWorktree = typeof (rec?.orca as { worktree?: unknown } | undefined)?.worktree === 'string'
        ? (rec!.orca as { worktree: string }).worktree : ''
      const ws = (orcaWorktree && wss.find(w => w.id === orcaWorktree)) || matchWorkspace(row.cwd, wss)
      if (ws) {
        row.workspaceId = ws.id
        row.workspaceName = ws.project && ws.project !== ws.name ? `${ws.project}/${ws.name}` : ws.name
      }
      row.repo = repoOf(row.cwd, ws)
      const home = botHomeOf(ws?.path ?? '', deps.home) || botHomeOf(row.cwd, deps.home)
      if (home) row.bot = await botId(home)
      const pickup = String(rec?.pickup_file ?? '')
      next.set(row.id, { card: String(item.card ?? ''), pickup })
      const s = sums[row.id]
      // An older summary is better than none while the new one is made.
      row.fallbackTitle = abbreviate(watchTitle(row), pairs)
      row.summary = s?.s ? shorten(row, s.s) : null
      if (!s?.s && s?.err) row.summaryError = s.err
      row.name = names[row.id] ?? ''
      rows.push(row)
    }
    cards = next
    const filed = rows.some(r => r.bot) ? await botFolders(fresh) : parseBotFolders('')
    for (const r of rows) r.botFolder = filed.folderOf[r.bot] ?? ''
    return {
      rows,
      needsAlertUpdate: !!engine && !engine.includes('def custom_is_phone('),
      repos: allRepos(wss, rows),
      botFolders: filed.folders,
      iconOverrides: { ...iconOverrides },
      enabledTools: [...toolConfig.enabledTools],
      readAt: Date.now(),
      error: '',
      watcher,
      needsTools: watcher.state === 'none' && !(await hasTools()),
      connected: connectedName(),
      guide: join(dirname(script()), 'INSTRUCTIONS.md'),
      summariesOff: ps.summarizer === 'off',
    }
  } catch (err) {
    orca.log?.(`could not read the watches: ${String(err instanceof Error ? err.message : err).slice(0, 300)}`)
    // Keep the last good rows: a slow or half-written read never blanks the panel.
    return { ...last, error: last.readAt ? 'Could not read the watches just now. Showing the last good list.' : 'Could not read your watches.' }
  }
}

async function statusBar(orca: OrcaWorkerApi, b: Board): Promise<void> {
  const hidden = await hiddenIds(orca)
  const c = counts(b.rows, hidden)
  const broken = b.rows.filter(r => r.status === 'open' && r.fails >= 6 && !hidden.includes(r.id)).length
  const cutoff = Math.max(Date.now() - 86_400_000, seenChangedAt)
  const recent = b.rows.filter(r => r.bucket === 'changed' && (r.fired ?? 0) * 1000 > cutoff && !hidden.includes(r.id)).length
  const ps = await panelSettings(orca)
  const format = String(ps.statusBarFormat ?? 'full') as StatusBarFormat

  let text = c.waiting === 0 ? 'No watches' : `${c.waiting} waiting`
  if (format === 'compact') {
    text = recent ? `${c.waiting} · ${recent} new` : `${c.waiting}`
  } else if (format === 'count') {
    text = `${c.waiting}`
  } else if (recent) {
    text = `${text} · ${recent} new`
  }
  // Watches stays monochrome like Orca's own chrome; counts and tooltip carry the state.
  const tone = 'neutral' as const

  const tooltip = [`${c.waiting} waiting`, recent ? `${recent} unread change${recent === 1 ? '' : 's'}` : '', broken ? `${broken} can’t be checked` : '',
    c.waiting && b.watcher.state !== 'on' ? 'the background watcher is off' : '']
    .filter(Boolean).join(' · ')
  try {
    await orca.host.call('statusBar.update', {
      id: 'watches',
      visible: format !== 'hidden',
      text,
      tone,
      tooltip: tooltip + ' — open the Watches panel',
    })
  } catch { /* not the desktop app, or the item is off */ }
}

async function hiddenIds(orca: OrcaWorkerApi): Promise<string[]> {
  const v = await orca.storage.get('hidden')
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

async function refresh(orca: OrcaWorkerApi, force = false, fresh = false): Promise<Board> {
  const gen = generation
  await ready
  if (gen !== generation) return last
  const b = await build(orca, fresh)
  if (gen !== generation) return last
  if (!b.error) last = b
  const json = JSON.stringify({ ...b, readAt: 0 })
  if (force || json !== lastJson) {
    lastJson = json
    orca.panels.post('watches.changed', b)
  }
  await statusBar(orca, b)
  if (!b.error && gen === generation) void summarizeMissing(orca)
  return b
}

// ------------------------------------------------------------------------------- summaries
// A short, glanceable version of each watch, written once by a small model (Haiku by default, or any
// command in Settings, such as a local model) and kept in storage until the watch's text changes.

type Stored = Record<string, { h: string; s?: Summary; failedAt?: number; err?: string }>
let sums: Stored = {}
let pairs: [string, string][] = []
let summarizing = false
let generation = 0
let names: Record<string, string> = {}
let renames: (RenameExample & { at: string; id: string })[] = []
/** Summaries and abbreviations are loaded before anything is hashed or shown. */
let ready: Promise<void> = Promise.resolve()
const RETRY_MS = 60 * 60 * 1000
const SUMMARY_MS = 90_000

async function safe<T>(f: () => Promise<T>, fallback: T, orca?: OrcaWorkerApi): Promise<T> {
  try { return await f() } catch (err) { orca?.log(`read failed: ${String(err).slice(0, 160)}`); return fallback }
}

// The panel is the one canonical settings surface. Values live in plugin storage; the first
// read after upgrading copies any value left in Orca's legacy declared-settings store once.
let settingsMutation: Promise<unknown> = Promise.resolve()
function withSettingsMutation<T>(work: () => Promise<T>): Promise<T> {
  const next = settingsMutation.then(work, work)
  settingsMutation = next.then(() => undefined, () => undefined)
  return next
}

async function readPanelSettingsUnlocked(orca: OrcaWorkerApi): Promise<Record<string, string>> {
  let raw: unknown = null
  try {
    raw = await orca.storage.get('panelSettings')
  } catch (err) {
    orca.log(`could not read panel settings: ${String(err).slice(0, 160)}`)
    return {}
  }
  const out: Record<string, string> = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const k of SETTING_KEYS) {
      const v = (raw as Record<string, unknown>)[k]
      if (typeof v === 'string') out[k] = v
    }
  }
  const migrated = await safe(() => orca.storage.get('legacySettingsMigrated'), false, orca) === true
  if (migrated) return out
  let legacyOk = true
  let changed = false
  for (const k of SETTING_KEYS) {
    if (typeof out[k] === 'string') continue
    try {
      const legacy = await orca.settings.get(k)
      if (typeof legacy === 'string') {
        out[k] = legacy
        changed = true
      }
    } catch {
      legacyOk = false
    }
  }
  if (changed) {
    try {
      await orca.storage.set('panelSettings', out as never)
    } catch (err) {
      legacyOk = false
      orca.log(`could not migrate legacy settings: ${String(err).slice(0, 160)}`)
    }
  }
  if (legacyOk) await safe(() => orca.storage.set('legacySettingsMigrated', true as never), undefined, orca)
  return out
}

function panelSettings(orca: OrcaWorkerApi): Promise<Record<string, string>> {
  return withSettingsMutation(() => readPanelSettingsUnlocked(orca))
}

async function setting(orca: OrcaWorkerApi, key: string): Promise<unknown> {
  return (await panelSettings(orca))[key]
}

// ------------------------------------------------------------------------------- backup
// Orca keeps a plugin's choices in its own folder. A copy goes to the watch folder, so a
// reinstall (or a copy installed from another place) starts where the last one left off.

const BACKUP_STORAGE = ['toolConfig', 'customApiTools', 'names', 'renameLog', 'iconOverrides', 'hidden', 'listDisplay', 'groupBy', 'sort', 'pinned'] as const
const SETTING_KEYS = ['summarizer', 'summarizerCommand', 'summarizerBackup', 'summarizerBackupCommand', 'abbreviations', 'reviseAgent', 'statusBarTone', 'statusBarFormat'] as const
const SETTING_DEFAULTS: Record<string, string> = {
  summarizer: '',
  summarizerCommand: '',
  summarizerBackup: 'none',
  summarizerBackupCommand: '',
  abbreviations: '',
  reviseAgent: 'claude',
  statusBarTone: 'neutral-alerts',
  statusBarFormat: 'full',
}
const backupPath = () => join(watchHome(), 'panel-settings.json')

let backingUp: Promise<void> = Promise.resolve()
/** One write at a time, so an older copy never lands after a newer one. */
function backup(orca: OrcaWorkerApi): Promise<void> {
  backingUp = backingUp.then(() => writeBackup(orca))
  return backingUp
}

async function writeBackup(orca: OrcaWorkerApi): Promise<void> {
  try {
    const storage: Record<string, unknown> = {}
    for (const k of BACKUP_STORAGE) {
      const v = await orca.storage.get(k)
      if (v !== undefined && v !== null) storage[k] = v
    }
    const settings: Record<string, string> = {}
    const ps = await panelSettings(orca)
    for (const k of SETTING_KEYS) {
      const v = ps[k]
      if (typeof v === 'string' && v) settings[k] = v
    }
    if (!Object.keys(storage).length && !Object.keys(settings).length) return
    try { mkdirSync(watchHome(), { recursive: true }) } catch { /* ignore */ }
    await deps.writeText(backupPath(), JSON.stringify({ version: 1, storage, settings }, null, 2) + '\n')
  } catch (err) {
    orca.log(`could not back up the settings: ${String(err).slice(0, 160)}`)
  }
}

/** Only into an install that has made no choice of its own yet. */
async function restoreBackup(orca: OrcaWorkerApi): Promise<void> {
  try {
    for (const k of BACKUP_STORAGE) {
      const v = await orca.storage.get(k)
      if (v !== undefined && v !== null) return
    }
    const raw = await deps.readText(backupPath())
    if (!raw) return
    const saved = JSON.parse(raw) as { storage?: Record<string, unknown>; settings?: Record<string, unknown> }
    for (const k of BACKUP_STORAGE) {
      const v = saved.storage?.[k]
      if (v !== undefined && v !== null) await orca.storage.set(k, v as never)
    }
    const restoredSettings: Record<string, string> = {}
    for (const k of SETTING_KEYS) {
      const v = saved.settings?.[k]
      if (typeof v === 'string' && v) restoredSettings[k] = v
    }
    if (Object.keys(restoredSettings).length) await orca.storage.set('panelSettings', restoredSettings as never)
    orca.log('settings restored from the backup in the watch folder')
  } catch (err) {
    orca.log(`could not restore the settings backup: ${String(err).slice(0, 160)}`)
  }
}

/** Starting (or updating) the plug-in gives every watch that never got a summary one more try, instead of waiting out the hour.
 *  In memory only: a watch that already has a summary keeps its retry delay, and saving settings does not come through here. */
function retryFailedSummaries(): void {
  for (const e of Object.values(sums)) if (!e.s) delete e.failedAt
}

async function loadSummaryState(orca: OrcaWorkerApi): Promise<void> {
  const v = await safe(() => orca.storage.get('summaries'), null, orca)
  sums = v && typeof v === 'object' && !Array.isArray(v) ? (v as unknown as Stored) : {}
  const n = await safe(() => orca.storage.get('names'), null, orca)
  names = n && typeof n === 'object' && !Array.isArray(n) ? (n as Record<string, string>) : {}
  const l = await safe(() => orca.storage.get('renameLog'), null, orca)
  renames = Array.isArray(l) ? (l as unknown as typeof renames) : []
  const ic = await safe(() => orca.storage.get('iconOverrides'), null, orca)
  iconOverrides = ic && typeof ic === 'object' && !Array.isArray(ic) ? (ic as Record<string, string>) : {}
  const tc = await safe(() => orca.storage.get('toolConfig'), null, orca)
  if (tc && typeof tc === 'object' && !Array.isArray(tc)) {
    const raw = tc as { enabledTools?: unknown; enabledSubItems?: unknown; hiddenTools?: unknown }
    toolConfig = {
      hiddenTools: Array.isArray(raw.hiddenTools) ? raw.hiddenTools.filter((x): x is string => typeof x === 'string') : [],
      enabledTools: Array.isArray(raw.enabledTools) ? raw.enabledTools.filter((x): x is string => typeof x === 'string') : [],
      enabledSubItems: raw.enabledSubItems && typeof raw.enabledSubItems === 'object' && !Array.isArray(raw.enabledSubItems)
        ? (raw.enabledSubItems as Record<string, string[]>)
        : {},
    }
  } else {
    toolConfig = { enabledTools: [], enabledSubItems: {} }
  }
  const cat = await safe(() => orca.storage.get('customApiTools'), null, orca)
  customApiTools = Array.isArray(cat)
    ? (cat as unknown[]).filter((x): x is CustomTool =>
        !!x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string' && typeof (x as { name?: unknown }).name === 'string' && typeof (x as { keyName?: unknown }).keyName === 'string')
    : []
  const seen = await safe(() => orca.storage.get('seenChangedAt'), 0, orca)
  seenChangedAt = typeof seen === 'number' && Number.isFinite(seen) ? seen : 0
  const a = await setting(orca, 'abbreviations')
  pairs = parseAbbreviations(typeof a === 'string' ? a : '')
}

async function pickupText(path: string): Promise<string> {
  return path && inside(path) ? ((await deps.readText(path)) ?? '') : ''
}

/** What the checker recorded when the watch fired; without it a watch answered inside a chat has no change to summarize. */
async function recordedChanges(id: string): Promise<string[]> {
  const rec = await readRecord(id)
  const pending = rec?.pending && typeof rec.pending === 'object' ? (rec.pending as { changes?: unknown }).changes : undefined
  const list = Array.isArray(rec?.changes) ? rec.changes : pending
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string').slice(0, 8) : []
}

/** The email subject on the record: what tells two watches on the same person apart. */
async function recordedSubject(id: string): Promise<string> {
  const target = (await readRecord(id))?.target
  const subject = target && typeof target === 'object' ? (target as { subject?: unknown }).subject : ''
  return typeof subject === 'string' ? subject : ''
}

/** The person's name from their Mac account, so summaries can say "you". Never leaves the prompt; '' when there is none. */
let ownerCached: Promise<string> | null = null
function ownerName(): Promise<string> {
  ownerCached ??= deps.run(['/usr/bin/id', '-F'], 5_000).then(o => (o.code === 0 ? firstLine(o.stdout).trim().slice(0, 80) : ''), () => '')
  return ownerCached
}

async function sourceHash(r: WatchRow, pickupPath: string): Promise<string> {
  const fired = r.bucket === 'changed'
  const pickup = fired ? writeUpBody(await pickupText(pickupPath)).slice(0, 2500) : ''
  const changes = fired ? (await recordedChanges(r.id)).join('\n') : ''
  return hashText([SUMMARY_VERSION, fired ? 'fired' : '', r.label, r.waitingFor, r.onFire, pickup, changes, '[]', await ownerName(), await recordedSubject(r.id)].join('\u0001'))
}

function shorten(row: WatchRow, s: Summary): Summary {
  const a = (t: string) => abbreviate(t, pairs)
  return { title: a(watchTitle(row, s)), waiting: a(groundedWaiting(s.waiting, row.waitingFor, row.waitingText || row.waitingFor)), onFire: s.onFire.map(a), changed: a(s.changed), ...(s.by ? { by: s.by } : {}) }
}

function allRepos(wss: Workspace[], rows: WatchRow[]): string[] {
  const set = new Set(rows.map(r => r.repo).filter(Boolean))
  // Every watch on disk, closed ones too, so a repo stays in the filter once it has had a watch.
  for (const f of deps.listDir(join(watchHome(), 'watches'))) {
    const id = f.replace(/\.json$/, '')
    if (ID.test(id) && repoCache[id]) set.add(repoCache[id])
  }
  void fillRepoCache(wss)
  return [...set].sort((a, b) => a.localeCompare(b))
}

const repoCache: Record<string, string> = {}
let filling = false
async function fillRepoCache(wss: Workspace[]): Promise<void> {
  if (filling) return
  filling = true
  try {
    for (const f of deps.listDir(join(watchHome(), 'watches'))) {
      const id = f.replace(/\.json$/, '')
      if (!ID.test(id) || repoCache[id] !== undefined) continue
      const rec = await readRecord(id)
      const cwd = typeof rec?.cwd === 'string' ? rec.cwd : ''
      repoCache[id] = cwd ? repoOf(cwd, matchWorkspace(cwd, wss)) : ''
    }
  } finally {
    filling = false
  }
}

function findBin(name: string): string {
  const mine = ['.local', '.opencode', '.grok', '.bun', '.npm-global'].map(d => join(deps.home, d, 'bin', name))
  for (const p of [mine[0], `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, ...mine.slice(1)]) {
    if (deps.exists(p)) return p
  }
  return ''
}

// The text a model gets comes from outside, so an agent runs with its tools blocked by its own documented option, never
// with one that skips permission prompts. The same blocks as TEXT_AGENTS in engine/watch.py, where write-ups are made.
const AGY_BLOCKED = JSON.stringify({ permissions: { deny: ['command', 'write_file', 'read_file', 'read_url', 'execute_url', 'download_url', 'mcp'].map(k => `${k}(*)`) } })
const geminiBlocked = () => join(dirname(bundledScript()), 'gemini-no-tools.toml')
/** An agent of our own with nothing allowed: the person's settings for their agents would win over a general rule. */
const OPENCODE_AGENT = 'watches-writer'
function opencodeBlocked(): string {
  const v1 = { permission: { '*': 'deny' } }
  const v2 = { permissions: [{ action: '*', resource: '*', effect: 'deny' }] }
  return JSON.stringify(opencodeMajor === 1 ? { ...v1, agent: { [OPENCODE_AGENT]: { ...v1, mode: 'primary' } } } : { ...v2, agents: { [OPENCODE_AGENT]: { ...v2, mode: 'primary' } } })
}
const GROK_BLOCKED = ['Bash', 'Edit', 'Read', 'Grep', 'MCPTool', 'WebFetch', 'WebSearch'].flatMap(t => ['--deny', t])

/** OpenCode 1 and 2 name their settings differently, and only 2 has a shared server to stay out of. An older Pi has no connectors. */
let opencodeMajor = 0
let piMcp: boolean | null = null
async function learnAgent(id: string): Promise<void> {
  const said = async (...argv: string[]) => { const o = await deps.run(argv, 20_000).catch(() => null); return o ? o.stdout + o.stderr : null }
  if (id.startsWith('opencode:') && findBin('opencode')) opencodeMajor = Number(/(\d+)\.\d+/.exec((await said(findBin('opencode'), '--version')) ?? '')?.[1] ?? 2)
  if (id.startsWith('pi:') && findBin('pi') && piMcp === null) piMcp = (await said(findBin('pi'), '--help'))?.includes('--no-mcp') ?? null
}

/** What writes summaries when nothing was chosen: Claude when it is here, else the first agent found, with its own usual model. */
function agentHere(): string {
  if (findBin('claude')) return 'haiku'
  // The same order as AUTOMATIC in engine/watch.py. Gemini is last: only running it shows whether it is signed in.
  const a = ['codex', 'antigravity', 'opencode', 'grok', 'pi', 'gemini'].find(x => findBin(AGENT_BINS[x]))
  return a ? `${a}:` : ''
}

function modelArgv(model: string, customRaw: unknown, prompt: string): { argv: string[]; input?: string; env?: Record<string, string> } | null {
  if (!model || model === 'off' || model === 'none') return null
  if (model === 'custom') {
    try {
      const argv = JSON.parse(String(customRaw || '[]'))
      if (Array.isArray(argv) && argv.length && argv.every(x => typeof x === 'string')) return { argv, input: prompt }
    } catch { /* fall through */ }
    return null
  }
  // Legacy preset aliases
  if (model === 'haiku') return modelArgv('claude:haiku', customRaw, prompt)
  if (model === 'codex-luna') return modelArgv('codex:gpt-6-luna', customRaw, prompt)
  if (model === 'gemini-flash') return modelArgv('gemini:gemini-3.5-flash-lite', customRaw, prompt)

  // Dynamic Orca model spec: "<agent>:<modelId>"
  const sep = model.indexOf(':')
  const agent = sep > 0 ? model.slice(0, sep) : 'claude'
  const modelId = sep > 0 ? model.slice(sep + 1) : model
  // Without a model name an agent uses its own usual one.
  if (!modelId && (agent === 'claude' || agent === 'local')) return null
  const pick = (flag: string) => (modelId ? [flag, modelId] : [])

  if (agent === 'codex') {
    const exe = findBin('codex')
    if (!exe) return null
    return { argv: [exe, 'exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--ignore-user-config', '--ignore-rules', '--disable', 'apps', '--disable', 'plugins', ...pick('-m'), '-'], input: prompt }
  }
  if (agent === 'gemini') {
    const exe = findBin('gemini')
    if (!exe) return null
    // The Gemini CLI does not load ~/.gemini/.env (where its key lives) from a folder it does not trust; the summary folder is our own empty one.
    return { argv: [exe, '-p', prompt, ...pick('-m'), '--approval-mode', 'plan', '--policy', geminiBlocked(), '--allowed-mcp-server-names', 'none', '-e', 'none'], env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' } }
  }
  if (agent === 'opencode') {
    const exe = findBin('opencode')
    if (!exe) return null
    return { argv: [exe, 'run', ...(opencodeMajor === 1 ? [] : ['--standalone']), '--agent', OPENCODE_AGENT, ...pick('-m'), prompt], env: { OPENCODE_CONFIG_CONTENT: opencodeBlocked() } }
  }
  if (agent === 'grok') {
    const exe = findBin('grok')
    if (!exe) return null
    return { argv: [exe, '-p', prompt, ...pick('-m'), '--permission-mode', 'dontAsk', ...GROK_BLOCKED, '--disable-web-search', '--no-subagents', '--sandbox', 'read-only'] }
  }
  if (agent === 'pi') {
    const exe = findBin('pi')
    if (!exe) return null
    return { argv: [exe, '-p', '--no-session', '--no-tools', ...(piMcp ? ['--no-mcp'] : []), '--no-extensions', '--no-skills', '--no-context-files', ...pick('--model'), prompt] }
  }
  if (agent === 'local') {
    // A model server on this Mac that speaks the OpenAI API (Ollama, LM Studio, llama.cpp). Only ever 127.0.0.1.
    const m = /^(\d{2,5})\/(.+)$/.exec(modelId)
    if (!m || Number(m[1]) < 1 || Number(m[1]) > 65535) return null
    const body = { model: m[2], stream: false, temperature: 0.2, chat_template_kwargs: { enable_thinking: false }, messages: [{ role: 'user', content: prompt }] }
    return { argv: ['/usr/bin/curl', '-q', '-sS', '--fail-with-body', '--noproxy', '*', '-m', '85', '-H', 'Content-Type: application/json', '--data-binary', '@-', `http://127.0.0.1:${m[1]}/v1/chat/completions`], input: JSON.stringify(body) }
  }
  if (agent === 'antigravity') {
    // agy takes --model (it has no -m). The Gemini CLI does not know Antigravity model ids, so there is no fallback to it.
    const exe = findBin('agy')
    if (!exe) return null
    return { argv: [exe, '-p', prompt, ...pick('--model'), '--sandbox', '--settings', AGY_BLOCKED] }
  }
  const exe = findBin('claude')
  if (!exe) return null
  return {
    argv: [exe, '-p', prompt, '--model', modelId, '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--output-format', 'json'],
  }
}

/** Returns [primary, backup?] commands to try in order. */
async function summarizerChain(orca: OrcaWorkerApi, prompt: string): Promise<{ id: string; argv: string[]; input?: string; env?: Record<string, string> }[]> {
  const ps = await panelSettings(orca)
  // An older version saved "haiku" for everyone, chosen or not.
  const chosen = String(ps.summarizer ?? '')
  const primaryId = !chosen || (chosen === 'haiku' && !findBin('claude')) ? agentHere() : chosen
  if (primaryId === 'off') return []
  const primaryCustom = ps.summarizerCommand
  const backupId = String(ps.summarizerBackup ?? 'none')
  const backupCustom = ps.summarizerBackupCommand
  await learnAgent(primaryId)
  await learnAgent(backupId)

  const chain: { id: string; argv: string[]; input?: string; env?: Record<string, string> }[] = []
  const p = modelArgv(primaryId, primaryCustom, prompt)
  if (p) chain.push({ id: primaryId, ...p })
  if (backupId && backupId !== 'none' && (backupId !== primaryId || backupId === 'custom')) {
    const b = modelArgv(backupId, backupCustom, prompt)
    if (b) chain.push({ id: backupId, ...b })
  }
  return chain
}

// Local models this batch of summaries woke up: a llama.cpp server said they were not in memory until we asked.
// They are unloaded when the batch ends, so choosing a local model doesn't hold gigabytes between summaries.
const borrowed = new Map<string, { port: string; model: string } | null>()
const LOCAL_CURL = ['/usr/bin/curl', '-q', '-sS', '--fail', '--noproxy', '*', '-m', '10']

async function noteLocal(id: string): Promise<void> {
  const m = /^local:(\d{2,5})\/(.+)$/.exec(id)
  if (!m || borrowed.has(id)) return
  borrowed.set(id, null)
  const res = await deps.run([...LOCAL_CURL, `http://127.0.0.1:${m[1]}/v1/models`], 12_000).catch(() => null)
  if (res?.code !== 0) return
  try {
    const found = (JSON.parse(res.stdout).data as { id?: string; status?: { value?: string } }[]).find(x => x.id === m[2])
    // Already loaded or loading means something else is using it. No status at all means the server can't unload (Ollama, LM Studio).
    if (found?.status?.value === 'unloaded' || found?.status?.value === 'sleeping') borrowed.set(id, { port: m[1], model: m[2] })
  } catch { /* not a model list */ }
}

async function giveBackLocal(orca: OrcaWorkerApi): Promise<void> {
  const mine = [...borrowed.values()]
  borrowed.clear()
  for (const b of mine) {
    if (!b) continue
    const base = `http://127.0.0.1:${b.port}`
    const slots = await deps.run([...LOCAL_CURL, `${base}/slots?model=${encodeURIComponent(b.model)}`], 12_000).catch(() => null)
    try {
      // Something else is mid-request, or we can't tell: leave it loaded.
      if (slots?.code !== 0 || (JSON.parse(slots.stdout) as { is_processing?: boolean }[]).some(s => s.is_processing !== false)) continue
    } catch { continue }
    const out = await deps.run([...LOCAL_CURL, '-H', 'Content-Type: application/json', '--data-binary', '@-', `${base}/models/unload`], 12_000, { input: JSON.stringify({ model: b.model }) }).catch(() => null)
    orca.log(out?.code === 0 ? `unloaded local model ${b.model} after summaries` : `could not unload local model ${b.model}: ${firstLine(out?.stderr || out?.stdout || 'no answer')}`)
  }
}

async function summarizeOne(orca: OrcaWorkerApi, r: WatchRow, h: string, pickupPath: string, gen: number): Promise<boolean> {
  const fired = r.bucket === 'changed'
  const prompt = summaryPrompt({ ...r, subject: await recordedSubject(r.id) }, fired ? await pickupText(pickupPath) : '', [], renameGuide(renames), fired ? await recordedChanges(r.id) : [], await ownerName())
  const chain = await summarizerChain(orca, prompt)
  if (!chain.length || gen !== generation) return false
  const room = join(deps.tmp, 'orca-watches-summary')
  try { mkdirSync(room, { recursive: true }) } catch { /* the run reports it */ }
  const env = { HOME: deps.home, PATH: `${join(deps.home, '.local', 'bin')}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: 'en_US.UTF-8', USER: deps.home.split('/').pop() ?? '' }

  const errs: string[] = []
  for (let i = 0; i < chain.length; i++) {
    if (gen !== generation) return false
    const step = chain[i]
    await noteLocal(step.id)
    const out = await deps.run(step.argv, SUMMARY_MS, { input: step.input, env: { ...env, ...step.env }, cwd: room })
    if (gen !== generation) return false
    const parsed = out.code === 0 ? parseSummary(out.stdout) : null
    const s = parsed && settleSummary(parsed, r.bucket)
    if (s) {
      if (i > 0) orca.log(`summary for ${r.id} written by backup (${step.id}) after primary (${chain[0].id}) failed`)
      sums[r.id] = { h, s: { ...s, by: step.id } }
      await orca.storage.set('summaries', sums as never)
      return true
    }
    const why = `${step.id}: ${firstLine(out.stderr || out.stdout).slice(0, 110)}`
    errs.push(why)
    orca.log(`summary attempt failed for ${r.id} (${why})`)
  }
  if (gen !== generation) return false
  const prev = sums[r.id]
  // The reason is kept only for a watch with no summary at all; one that has an older summary keeps showing it.
  sums[r.id] = prev?.s ? { h: prev.h, s: prev.s, failedAt: Date.now() } : { h: prev?.h ?? '', failedAt: Date.now(), err: errs.join(' | ').slice(0, 240) }
  await orca.storage.set('summaries', sums as never)
  return false
}

/** One at a time, newest first, waiting watches before closed ones; posts after each so rows sharpen as they land. */
async function summarizeMissing(orca: OrcaWorkerApi): Promise<void> {
  if (summarizing) return
  summarizing = true
  const gen = generation
  try {
    if (Array.isArray(await safe(() => orca.storage.get(FIXTURE), null))) return // check scenarios never call a model
    if (gen !== generation) return
    // No model command at all (binary missing, bad custom command): say so on each row instead of "on its way". "Off" is the person's choice, not a failure.
    if (String((await panelSettings(orca)).summarizer ?? '') !== 'off' && (await summarizerChain(orca, '')).length === 0) {
      const why = 'no agent or model was found on this computer'
      let marked = false
      for (const r of last.rows) {
        const s = sums[r.id]
        if (s?.s || s?.err === why) continue
        sums[r.id] = { h: s?.h ?? '', failedAt: Date.now(), err: why }
        r.summaryError = why
        marked = true
      }
      if (marked && gen === generation) {
        await orca.storage.set('summaries', sums as never)
        orca.panels.post('watches.changed', last)
      }
      return
    }
    const order = [...last.rows].sort((a, b) => Number(b.bucket === 'waiting') - Number(a.bucket === 'waiting') || (b.started ?? 0) - (a.started ?? 0))
    let changed = false
    for (const r of order) {
      if (gen !== generation) break
      const p = cards.get(r.id)?.pickup ?? ''
      const h = await sourceHash(r, p)
      if (gen !== generation) break
      const s = sums[r.id]
      if (s?.h === h && s.s) continue
      if (s?.failedAt && Date.now() - s.failedAt < RETRY_MS) continue
      if (await summarizeOne(orca, r, h, p, gen)) {
        if (gen !== generation) break
        changed = true
        const row = last.rows.find(x => x.id === r.id)
        const s = sums[r.id].s
        if (row && s) { row.summary = shorten(row, s); delete row.summaryError }
        orca.panels.post('watches.changed', last)
      } else if (gen !== generation || (await summarizerChain(orca, '')).length === 0) break // off, stopped, or no command
      else {
        // It failed: show the reason on the row now, not at the next refresh.
        const row = last.rows.find(x => x.id === r.id)
        const e = sums[r.id]
        if (row && !e?.s) { if (e?.err) row.summaryError = e.err; else delete row.summaryError; orca.panels.post('watches.changed', last) }
      }
    }
    if (changed && gen === generation) await statusBar(orca, last)
  } finally {
    await giveBackLocal(orca)
    summarizing = false
  }
}

/** Settings "Summaries": write them again (after changing abbreviations, say). */
async function resetSummaries(orca: OrcaWorkerApi): Promise<void> {
  sums = {}
  await orca.storage.set('summaries', {} as never)
}

function row(id: string): WatchRow | undefined {
  return last.rows.find(r => r.id === id)
}

// ------------------------------------------------------------------------------- actions

async function stop(id: string): Promise<Outcome> {
  const r = row(id)
  if (!r || !ID.test(id)) return { ok: false, message: 'That watch is no longer in the list.' }
  if (r.status !== 'open') return { ok: false, message: 'Only a watch that is still waiting can be stopped.' }
  const out = await python([script(), 'stop', id], RUN_MS)
  return out.code === 0
    ? { ok: true, message: 'Stopped. It no longer checks for changes.' }
    : { ok: false, message: `Could not stop it: ${firstLine(out.stderr || out.stdout)}` }
}

/** How loudly one watch tells the person; 'default' goes back to the usual level from Settings. */
async function setAlert(id: string, level: unknown): Promise<Outcome> {
  const r = row(id)
  if (!r || !ID.test(id)) return { ok: false, message: 'That watch is no longer in the list.' }
  if (level !== 'default' && !alertLevel(level)) return { ok: false, message: 'That is not an alert level.' }
  const out = await python([script(), 'alert', id, String(level)], RUN_MS)
  if (out.code === 0) return { ok: true, message: 'Saved.' }
  return { ok: false, message: /invalid choice/.test(out.stderr)
    ? 'The background watcher is an older version. Install it again from Settings.'
    : `Could not change it: ${firstLine(out.stderr || out.stdout)}` }
}

/** Bring up the session that started the watch, in Orca:
 *  1. its own terminal, when Orca still runs it;
 *  2. the agent session from Orca's history: focus it if it runs, else resume it in the workspace;
 *  3. else the workspace itself. */
async function open(orca: OrcaWorkerApi, id: string): Promise<Outcome> {
  const r = row(id)
  if (!r) return { ok: false, message: 'That watch is no longer in the list.' }
  if (r.status === 'picking_up') return { ok: false, message: 'The watch is waking that session right now. Try again in a minute.' }
  const rec = await readRecord(id)
  if (rec && needsSessionAssignment(rec)) {
    return { ok: false, message: 'This older watch has no verified conversation. Use Switch session to select it.' }
  }
  const storedOwner = typeof rec?.session_id === 'string' ? rec.session_id : ''
  const storedProvider = (rec?.orca as { provider?: { id?: string } } | undefined)?.provider?.id
  const overwrittenRoute = storedOwner && storedProvider && storedOwner !== storedProvider
  if (!r.workspaceId && !overwrittenRoute) return { ok: false, message: 'Its folder is not an Orca workspace, so there is nothing to open here.' }

  let why = 'the watch did not record its session'
  // A watch started in Orca's chat pane belongs to that chat. Resuming its conversation here would start a
  // second copy of it in a terminal, so only the workspace is shown; the chat is open there.
  const chat = (rec?.orca as { chat?: unknown } | undefined)?.chat
  if (typeof chat === 'string' && chat) {
    try {
      await orca.host.call('workspace.open', { workspaceId: r.workspaceId })
      return { ok: true, message: 'Opened its workspace; the watch belongs to an Orca chat there.' }
    } catch {
      return { ok: false, message: 'Could not open its workspace.' }
    }
  }
  if (r.sessionIds.length) {
    const focusRunning = async (wantIds: readonly string[]): Promise<boolean> => {
      try {
        const agents = (await orca.host.call('agents.list', overwrittenRoute ? {} : { workspaceId: r.workspaceId })).agents
        const a = agents.find(x => x.sessionId && wantIds.includes(x.sessionId) && x.terminalId)
        if (a?.terminalId) return (await orca.host.call('terminal.focus', { terminalId: a.terminalId })).focused
      } catch { /* fall through */ }
      return false
    }
    if (await focusRunning(r.sessionIds)) return { ok: true, message: 'Showed the session that started it.' }

    let sessions: { sessionId: string; agent: string; running: boolean; workspaceId?: string | null }[] = []
    try {
      if (!overwrittenRoute) sessions = (await orca.host.call('agent.listSessions', { workspaceId: r.workspaceId, limit: 200 })).sessions
    } catch { /* no history access: fall back to the workspace */ }
    let s = sessions.find(x => r.sessionIds.includes(x.sessionId))
    if (!s) {
      try {
        const all = (await orca.host.call('agent.listSessions', { limit: 200 })).sessions
        s = all.find(x => r.sessionIds.includes(x.sessionId))
      } catch { /* ignore */ }
    }
    if (s && (!overwrittenRoute || s.workspaceId)) {
      if (s.running && (await focusRunning([s.sessionId]))) return { ok: true, message: 'Showed the session that started it.' }
      try {
        const res = await orca.host.call('agent.resume', { workspaceId: overwrittenRoute ? s.workspaceId! : r.workspaceId, agent: s.agent as never, sessionId: s.sessionId })
        if (!res.started && (await focusRunning([s.sessionId]))) return { ok: true, message: 'Showed the session that started it.' }
        await orca.host.call('terminal.focus', { terminalId: res.terminalId }).catch(() => undefined)
        return { ok: true, message: 'Reopened the session that started it.' }
      } catch (err) {
        orca.log?.(`resume failed for ${id}: ${String(err).slice(0, 200)}`)
        why = 'Orca could not reopen that session'
      }
    } else why = 'that session is not in Orca’s history'
  }
  if (overwrittenRoute) return { ok: false, message: 'Orca could not find the original watch conversation.' }
  try {
    await orca.host.call('workspace.open', { workspaceId: r.workspaceId })
    return { ok: true, message: `Opened its workspace; ${why}.` }
  } catch {
    return { ok: false, message: 'Could not open its workspace.' }
  }
}

async function detail(id: string): Promise<{ card: string; pickup: string }> {
  const p = cards.get(id)
  const card = p && inside(p.card) ? (await deps.readText(p.card)) ?? '' : ''
  const pickup = p && inside(p.pickup) ? (await deps.readText(p.pickup)) ?? '' : ''
  const cap = (s: string) => (s.length > 60_000 ? s.slice(0, 60_000) + '\n\n…(cut; the full text is in the file)' : s)
  return { card: cap(card), pickup: cap(pickup) }
}

async function saveCard(id: string, text: string): Promise<Outcome & { problems: string[] }> {
  const r = row(id)
  if (!r || !ID.test(id)) return { ok: false, message: 'That watch is no longer in the list.', problems: [] }
  if (!text.trim()) return { ok: false, message: 'The card is empty; nothing was saved.', problems: [] }
  const tmp = join(deps.tmp, `watch-card-${id}-${Date.now()}.md`)
  try {
    await deps.writeText(tmp, text.endsWith('\n') ? text : text + '\n')
    const out = await python([script(), 'edit-card', id, '--file', tmp], RUN_MS)
    const problems = cardProblems(out.stdout + '\n' + out.stderr)
    if (out.code !== 0) return { ok: false, message: `Not saved: ${firstLine(out.stderr || out.stdout)}`, problems }
    return { ok: true, message: problems.length ? 'Saved, with problems to fix:' : 'Saved. The old card is kept beside it.', problems }
  } finally {
    await deps.remove(tmp).catch(() => undefined)
  }
}

/** The person's own name for a watch. Every rename (and reset) is kept in storage and appended to
 *  ~/.claude/watch/panel-renames.jsonl, so later work on the summaries can learn from it; the latest
 *  renames also guide new summary titles right away. */
async function rename(orca: OrcaWorkerApi, id: string, title: string): Promise<Outcome> {
  const r = row(id)
  if (!r || !ID.test(id)) return { ok: false, message: 'That watch is no longer in the list.' }
  const to = clip(title, 60)
  const from = display(r).title
  if (to === (names[id] ?? '')) return { ok: true, message: 'No change.' }
  if (to) names[id] = to
  else delete names[id]
  await orca.storage.set('names', names as never)
  const entry = {
    at: new Date().toISOString(), id, from, to,
    summaryTitle: r.summary?.title ?? '', label: r.label, source: r.source, waitingFor: clip(r.waitingFor, 300),
  }
  if (to) renames = [...renames.filter(x => x.id !== id), { at: entry.at, id, from: r.summary?.title || from, to }].slice(-200)
  // Undoing a rename within 10 minutes is a slip, not a preference: it leaves the style guide.
  else renames = renames.filter(x => !(x.id === id && Date.now() - Date.parse(x.at) < 10 * 60_000))
  await orca.storage.set('renameLog', renames as never)
  await deps.append(join(watchHome(), 'panel-renames.jsonl'), JSON.stringify(entry) + '\n').catch(err =>
    orca.log(`could not log the rename: ${String(err).slice(0, 160)}`))
  r.name = to
  orca.panels.post('watches.changed', last)
  return { ok: true, message: to ? 'Renamed.' : 'Back to the summary title.' }
}

async function revise(orca: OrcaWorkerApi, id: string): Promise<Outcome> {
  const r = row(id)
  const p = cards.get(id)
  if (!r || !p?.card) return { ok: false, message: 'That watch has no card to revise.' }
  if (!r.workspaceId) return { ok: false, message: 'Its folder is not an Orca workspace, so no agent can start there.' }
  const chosen = await setting(orca, 'reviseAgent')
  const agent = r.agent || (typeof chosen === 'string' && chosen ? chosen : 'claude')
  try {
    const res = await orca.host.call('agent.launch', { workspaceId: r.workspaceId, agent, prompt: revisePrompt(r, p.card, script()) })
    await orca.host.call('terminal.focus', { terminalId: res.terminalId }).catch(() => undefined)
    return { ok: true, message: `Started ${agent} in ${r.workspaceName} to go over the card with you.` }
  } catch (err) {
    return { ok: false, message: `Could not start ${agent}: ${String(err instanceof Error ? err.message : err).slice(0, 160)}` }
  }
}

// ------------------------------------------------------------------------------- settings, MCP & tool discovery

interface BuiltinToolSpec {
  id: string
  name: string
  keyName?: string
  /** Ready through a saved Google sign-in that serves this. */
  needsGoogle?: 'gmail' | 'drive' | 'chat'
  /** Ready through an existing GitHub CLI (gh) login on this computer. */
  needsGh?: boolean
  description: string
  setupHint: string
}

interface GitHubCliStatus { installed: boolean; login: string }

/** Read the existing GitHub CLI login without copying its token; only the login name is returned. */
async function detectGitHubCli(): Promise<GitHubCliStatus> {
  const gh = findBin('gh')
  if (!gh) return { installed: false, login: '' }
  const user = await deps.run([gh, 'api', 'user', '--jq', '.login'], 7000).catch(() => ({ code: -1, stdout: '', stderr: '' }))
  if (user.code === 0) {
    const login = String(user.stdout || '').trim().split(/\s+/)[0] || ''
    if (/^[A-Za-z0-9-]{1,39}$/.test(login)) return { installed: true, login }
  }
  // Offline fallback: read the active account recorded by gh locally.
  const st = await deps.run([gh, 'auth', 'status', '--json', 'hosts'], 4000).catch(() => ({ code: -1, stdout: '', stderr: '' }))
  if (st.code === 0) {
    try {
      const data = JSON.parse(st.stdout) as { hosts?: Record<string, { state?: string; active?: boolean; login?: string }[]> }
      const entries = Object.values(data.hosts || {}).flat()
      const pick = entries.find(x => x.active && x.state === 'success') || entries.find(x => x.state === 'success')
      const login = String(pick?.login || '')
      if (/^[A-Za-z0-9-]{1,39}$/.test(login)) return { installed: true, login }
    } catch { /* not logged in or older gh output */ }
  }
  return { installed: true, login: '' }
}

const BUILTIN_TOOLS: BuiltinToolSpec[] = [
  {
    id: 'gmail',
    name: 'Email',
    needsGoogle: 'gmail',
    description: 'Watches email for a reply in a thread, or any new mail from a person, without spending model tokens.',
    setupHint: 'Add an inbox below with an app password or through Apple Mail. A saved Google sign-in or Gmail connected in Composio also works.',
  },
  {
    id: 'clickup',
    name: 'ClickUp',
    keyName: 'CLICKUP_API_TOKEN',
    description: 'Watches ClickUp tasks for new comments, status moves, assignee changes, or description edits via direct API polling.',
    setupHint: 'Direct API key in Keychain (faster and more reliable than an MCP connector). Create at ClickUp → avatar → Settings → Apps → API Token.',
  },
  {
    id: 'github',
    name: 'GitHub',
    needsGh: true,
    description: 'Watches GitHub issues and pull requests for new comments, reviews, review comments, state/label/assignee changes, and CI check results through the GitHub CLI login on this computer.',
    setupHint: 'Uses your existing GitHub CLI login — no key is copied. If it is not signed in, run `gh auth login` in Terminal. Agents pass `--source github --repo OWNER/NAME --issue NUMBER` (issue or pull request; optionally `--rule any|status|comment|review|checks`).',
  },
  {
    id: 'quo',
    name: 'Quo',
    keyName: 'QUO_API_KEY',
    description: 'Watches Quo (OpenPhone) conversations for incoming texts, missed calls, or new contacts.',
    setupHint: 'Direct API key in Keychain. Create at Quo → Settings → Integrations → API (admin access required).',
  },
  {
    id: 'slack',
    name: 'Slack',
    keyName: 'WATCH_SLACK_READ_TOKEN',
    description: 'Watches private Slack channels and threads for teammate replies (ignoring your own and bot messages by default).',
    setupHint: 'Uses a Slack bot or user read token saved in Keychain. Invite the bot to any private channel you want to watch.',
  },
  {
    id: 'cubby',
    name: 'Cubby',
    keyName: 'CUBBY_READONLY_API_KEY',
    description: 'Watches Cubby leases, customers, leads, or tasks for field changes and new notes.',
    setupHint: 'Save a read-only API key from Cubby → Settings → API keys. Set the API address provided by Cubby before testing.',
  },
  {
    id: 'sheets',
    name: 'Google Sheets',
    needsGoogle: 'drive',
    description: 'Watches a Google Sheet (or cell range) for edits made by teammates.',
    setupHint: 'Uses a Google sign-in already saved on this computer, such as the one from a Google Workspace MCP server.',
  },
  {
    id: 'drive',
    name: 'Google Drive',
    needsGoogle: 'drive',
    description: 'Watches a Google Drive folder for newly uploaded files or a single file for revisions.',
    setupHint: 'Uses a Google sign-in already saved on this computer, such as the one from a Google Workspace MCP server.',
  },
  {
    id: 'gchat',
    name: 'Google Chat',
    needsGoogle: 'chat',
    description: 'Watches a Google Chat space, direct message or thread for replies (ignoring your own and bot messages by default).',
    setupHint: 'Uses a Google sign-in with Chat access already saved on this computer, such as the one from a Google Workspace MCP server.',
  },
  {
    id: 'command',
    name: 'CLI / Script',
    description: 'Optional source: lets agents watch the output of a read-only local shell command or script (such as a build check, git branch, or custom CLI). Turning this off does not affect Email, Slack, ClickUp, or other watches.',
    setupHint: 'Built in — no API key or connector needed. Agents pass `--source command --cmd \'["/path/to/script", "--flag"]\'`.',
  },
]

const ALLOWED_SETUP_KEYS = new Set([
  'CLICKUP_API_TOKEN',
  'QUO_API_KEY',
  'CUBBY_READONLY_API_KEY',
  'COMPOSIO_CONSUMER_KEY',
  'ALERT_BOT_TOKEN',
  'WATCH_SLACK_READ_TOKEN',
])

interface OrcaMcpServer {
  id?: string
  name?: string
  transport?: string
}

async function readWatchConfig(): Promise<Record<string, unknown> | null> {
  const raw = await deps.readText(join(watchHome(), 'config.json'))
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const STATUS_RANK: Record<WatchToolItem['status'], number> = { ready: 0, 'local-mcp': 0, 'online-only': 1, 'needs-setup': 2 }

/** Local MCP servers the background watcher can start: the ones Claude Code has on this Mac (see engine/mcp_source.py). */
async function claudeServers(): Promise<Set<string>> {
  const cfg = await readJson(join(deps.home, '.claude.json')) as { mcpServers?: object; projects?: Record<string, { mcpServers?: object } | null> } | null
  return new Set([cfg?.mcpServers, ...Object.values(cfg?.projects ?? {}).map(p => p?.mcpServers)].flatMap(s => Object.keys(s ?? {})))
}

const hostOf = (url: string): string => {
  try { return new URL(url).host } catch { return url }
}

async function scanTools(): Promise<{ tools: WatchToolItem[]; error: string }> {
  let lastScanError = ''
  const ghPromise = detectGitHubCli()
  const [setupRes, connRes, inboxesRes, mcpRes, gh] = await Promise.all([
    python([setupScript(), 'setup', 'status'], RUN_MS).catch(() => ({ code: -1, stdout: '', stderr: '' })),
    python([setupScript(), 'setup', 'connections', '--json'], RUN_MS).catch(() => ({ code: -1, stdout: '', stderr: '' })),
    python([setupScript(), 'setup', 'inboxes'], RUN_MS).catch(() => ({ code: -1, stdout: '', stderr: '' })),
    deps.run([ORCA_CLI[0], 'mcp', 'list', '--json'], RUN_MS).catch(() => ({ code: -1, stdout: '', stderr: '' })),
    ghPromise,
  ])

  const parsedSetup = setupRes.code === 0 ? parseSetupStatus(setupRes.stdout) : { savedKeys: new Set<string>(), googleAccounts: [] }
  const composioInboxes = inboxesRes.code === 0 ? parseComposioInboxes(inboxesRes.stdout) : []
  let composioConnections: { id: string; toolkit: string; name: string; account: string; display?: string }[] = []
  if (connRes.code === 0 && connRes.stdout.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(connRes.stdout)
      if (Array.isArray(parsed)) {
        composioConnections = parsed.filter(
          (x): x is { id: string; toolkit: string; name: string; account: string; display?: string } =>
            !!x && typeof x === 'object' && typeof x.toolkit === 'string' && typeof x.name === 'string' && typeof x.account === 'string',
        )
      }
    } catch { /* fall back to inboxes */ }
  }

  let mcpServers: OrcaMcpServer[] = []
  if (mcpRes.code === 0) {
    try {
      const data = JSON.parse(mcpRes.stdout) as { result?: { servers?: OrcaMcpServer[] }; servers?: OrcaMcpServer[] }
      const raw = data?.result?.servers ?? data?.servers ?? []
      if (Array.isArray(raw)) mcpServers = raw.filter(s => s && typeof s === 'object' && (s.name || s.id))
    } catch {
      lastScanError = 'Could not parse Orca MCP server list.'
    }
  } else if (mcpRes.stderr) {
    lastScanError = `Could not scan Orca MCP servers: ${firstLine(mcpRes.stderr).slice(0, 120)}`
  }

  const enabledSet = new Set(toolConfig.enabledTools)
  const isEnabled = (id: string) => enabledSet.has(id)
  // An inbox shows under Email and under Composio; a tick saved on either counts for both.
  const savedInboxes = new Set(Object.values(toolConfig.enabledSubItems).flat().filter(x => x.startsWith('inbox:')))

  // Cubby is one company's tool: listed only where it is already set up.
  const showCubby = parsedSetup.savedKeys.has('CUBBY_READONLY_API_KEY') || !!(await readWatchConfig())?.cubby_api_base
  // Quo too: only for someone with a key or a Quo connection. Anyone can still add its key under "Add key".
  const showQuo = parsedSetup.savedKeys.has('QUO_API_KEY')
    || composioConnections.some(c => c.toolkit === 'openphone' || c.toolkit === 'quo')
    || mcpServers.some(s => matchBuiltinForMcp(String(s.name || s.id || '')) === 'quo')
  // Google sign-ins by what they were granted: a Drive-only one must not show as an inbox.
  const google = parsedSetup.googleServices
    ?? { gmail: parsedSetup.googleAccounts, drive: parsedSetup.googleAccounts, chat: [] as string[] }
  // Google's own sources only for someone with a sign-in that can read them, or a watch that already does.
  const builtins = BUILTIN_TOOLS.filter(t => (t.id !== 'cubby' || showCubby) && (t.id !== 'quo' || showQuo)
    && (!t.needsGoogle || t.id === 'gmail' || google[t.needsGoogle].length > 0
      || last.rows.some(r => r.source === t.id && r.status === 'open')))

  const directInboxes = google.gmail.map(e => e.toLowerCase())
  const composioGmail = [...new Set([
    ...composioConnections.filter(c => c.toolkit === 'gmail').map(c => c.account.toLowerCase()),
    ...composioInboxes,
  ])]
  const added = mailAccounts(await readWatchConfig())
  const inboxes: ToolSubItem[] = [...new Set([...Object.keys(added), ...directInboxes, ...composioGmail])].sort().map(email => ({
    id: `inbox:${email}`,
    label: email,
    detail: added[email] ? (added[email].via === 'apple-mail' ? 'Apple Mail' : 'App password')
      : directInboxes.includes(email) ? 'Google sign-in' : 'Composio',
    enabled: savedInboxes.has(`inbox:${email}`),
    ...(added[email] ? { removable: true } : {}),
  }))

  // Map Orca MCP servers that correspond to built-in pollers so we annotate instead of duplicating.
  const matchedOrcaByBuiltin = new Map<string, OrcaMcpServer>()
  const extraMcps: OrcaMcpServer[] = []
  for (const s of mcpServers) {
    const name = String(s.name || s.id || '')
    const isAgg = isAggregatorName(name)
    const matched = isAgg ? '' : matchBuiltinForMcp(name)
    const builtinId = builtins.some(t => t.id === matched) ? matched : ''
    if (builtinId && s.transport === 'http' && !matchedOrcaByBuiltin.has(builtinId)) {
      matchedOrcaByBuiltin.set(builtinId, s)
    } else {
      extraMcps.push(s)
    }
  }

  const tools: WatchToolItem[] = []
  const startable = extraMcps.some(s => s.transport === 'command') ? await claudeServers() : new Set<string>()

  for (const bt of builtins) {
    const orcaMatch = matchedOrcaByBuiltin.get(bt.id)
    let ready = true
    let note = 'Ready'
    if (bt.keyName) {
      ready = parsedSetup.savedKeys.has(bt.keyName) || (bt.id === 'slack' && parsedSetup.savedKeys.has('ALERT_BOT_TOKEN'))
      note = ready
        ? (orcaMatch ? 'Key saved · connected in Orca' : 'Key saved')
        : (orcaMatch ? 'Connected in Orca · needs watch key' : 'Needs API key')
    } else if (bt.needsGh) {
      ready = !!gh.login
      note = ready ? `GitHub CLI · @${gh.login}` : (gh.installed ? 'GitHub CLI not signed in' : 'GitHub CLI not installed')
    } else if (bt.needsGoogle) {
      const signIns = google[bt.needsGoogle].length
      const hasGoogle = signIns > 0
      const viaComposio = bt.id === 'gmail' ? composioGmail.filter(e => !directInboxes.includes(e) && !added[e]).length : 0
      const own = bt.id === 'gmail' ? Object.keys(added).length : 0
      ready = hasGoogle || viaComposio > 0 || own > 0
      const parts = [
        own ? `${own} added inbox${own === 1 ? '' : 'es'}` : '',
        hasGoogle ? `${signIns} Google sign-in${signIns === 1 ? '' : 's'}` : '',
        viaComposio ? `${viaComposio} Composio inbox${viaComposio === 1 ? '' : 'es'}` : '',
      ].filter(Boolean)
      note = ready ? parts.join(' · ') : (bt.id === 'gmail' ? 'Add an inbox' : 'Needs Google sign-in')
    } else if (bt.id === 'command') {
      note = 'Local shell commands'
    }
    tools.push({
      id: bt.id,
      name: bt.name,
      kind: 'builtin',
      status: ready ? 'ready' : 'needs-setup',
      statusNote: note,
      enabled: isEnabled(bt.id),
      description: bt.description,
      setupHint: bt.setupHint,
      ...(bt.keyName ? { keyName: bt.keyName, hasKey: parsedSetup.savedKeys.has(bt.keyName) } : {}),
      ...(bt.id === 'gmail' && inboxes.length ? { children: inboxes } : {}),
    })
  }

  for (const s of extraMcps) {
    const name = String(s.name || s.id || '')
    const id = `mcp:${name}`
    const transport = s.transport === 'command' ? 'command' : 'http'
    const isAgg = isAggregatorName(name)
    let children: ToolSubItem[] | undefined
    let status: WatchToolItem['status'] = transport === 'command' ? 'local-mcp' : 'online-only'
    let statusNote = transport === 'command' ? 'Local MCP · ready to watch' : 'Agent sessions only — not background-watched'
    let description = transport === 'command'
      ? 'Local MCP server on this computer. Each poll starts the server, calls one read-only tool, and stops it. (Note: background MCP polling currently reads ~/.claude.json / .mcp.json.)'
      : 'Online HTTP connector. Background watch scripts cannot wake directly from online-only connectors; use a direct API key or local MCP server instead.'
    let setupHint = transport === 'command'
      ? 'Ready to watch via `--source mcp`. If a direct API key option exists above, prefer saving the API key for faster, lighter polling.'
      : 'Use this connector inside agent sessions when a watch fires, or save a direct API key / add a local MCP server to poll it.'
    let keyName: string | undefined
    let hasKey: boolean | undefined
    if (transport === 'command' && !startable.has(name)) {
      status = 'online-only'
      statusNote = 'Not available to the background watcher. Add it to Claude Code to watch it.'
      description = 'A connector on this computer that only Orca knows about. The background watcher starts connectors from Claude Code’s own list.'
      setupHint = 'Add the same server to Claude Code (its user settings, ~/.claude.json), then press ⟳ at the top.'
    }

    if (isAgg && /composio/i.test(name)) {
      keyName = 'COMPOSIO_CONSUMER_KEY'
      hasKey = parsedSetup.savedKeys.has('COMPOSIO_CONSUMER_KEY')
      description = 'Multi-app connector platform (email, messaging, tasks, and other connected apps) using your saved Composio consumer key.'
      setupHint = 'Save your Composio consumer key in Keychain (Composio dashboard → Connect → consumer key).'
      const savedSubs = toolConfig.enabledSubItems[id]
      const hasSubChoice = Array.isArray(savedSubs)
      const subSet = new Set(savedSubs ?? [])
      if (composioConnections.length > 0) {
        const appCount = new Set(composioConnections.map(c => c.toolkit)).size
        status = 'ready'
        statusNote = `${composioConnections.length} connected account${composioConnections.length === 1 ? '' : 's'} across ${appCount} app${appCount === 1 ? '' : 's'}`
        children = composioConnections.map(c => {
          const subId = c.toolkit === 'gmail' ? `inbox:${c.account.toLowerCase()}` : `${c.toolkit}:${c.account}`
          return {
            id: subId,
            label: c.display || c.account,
            detail: c.name,
            enabled: subId.startsWith('inbox:') ? savedInboxes.has(subId) : hasSubChoice && subSet.has(subId),
          }
        })
      } else if (composioInboxes.length > 0) {
        status = 'ready'
        statusNote = `${composioInboxes.length} connected inbox${composioInboxes.length === 1 ? '' : 'es'}`
        children = composioInboxes.map(email => ({
          id: `inbox:${email}`,
          label: email,
          detail: 'Gmail',
          enabled: savedInboxes.has(`inbox:${email}`),
        }))
      } else if (hasKey) {
        status = 'ready'
        statusNote = 'Key saved · no active connections found'
      } else {
        status = 'needs-setup'
        statusNote = 'Aggregator · needs Composio key'
      }
    }

    tools.push({
      id,
      name: /composio/i.test(name) ? 'Composio' : name,
      kind: 'mcp',
      transport,
      status,
      statusNote,
      enabled: isEnabled(id),
      isAggregator: isAgg,
      description,
      setupHint,
      ...(keyName ? { keyName, hasKey } : {}),
      ...(children ? { children } : {}),
    })
  }

  for (const ct of customApiTools) {
    const slug = ct.id.replace(/^custom:/, '')
    tools.push({
      id: ct.id,
      name: ct.name,
      kind: 'builtin',
      custom: true,
      status: 'ready',
      statusNote: ct.url ? `${hostOf(ct.url)} · ${ct.keyName ? 'key saved' : 'no key'}` : `Keychain · ${ct.keyName}`,
      enabled: isEnabled(ct.id),
      description: ct.url
        ? `Your API connector. Watches ${ct.url} and fires when the answer changes. Agents use: --source api --connector ${slug}`
        : `Custom API key (${ct.keyName}) saved in Keychain under orca-watches for agents and custom script watches.`,
      setupHint: ct.keyName
        ? `Stored in Keychain as ${ct.keyName} (service orca-watches). Click Update API key to replace it.`
        : 'No key needed.',
      ...(ct.keyName ? { keyName: ct.keyName, hasKey: true } : {}),
    })
  }

  const hidden = new Set(toolConfig.hiddenTools ?? [])
  for (const t of tools) t.hidden = hidden.has(t.id)

  // Email first, since it is what most people start with, and scripts last; between them, set-up tools come first.
  const rank = (t: WatchToolItem) => (t.id === 'gmail' ? -1 : t.id === 'command' ? 9 : STATUS_RANK[t.status])
  tools.sort((a, b) => rank(a) - rank(b))

  return { tools, error: lastScanError }
}

const GEMINI_CLI_FALLBACK_MODELS: { id: string; label: string }[] = [
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash Preview' },
]

/** The command each agent's models are run with; an agent not listed here cannot write summaries. */
const AGENT_BINS: Record<string, string> = { claude: 'claude', codex: 'codex', gemini: 'gemini', opencode: 'opencode', grok: 'grok', antigravity: 'agy', pi: 'pi' }

async function readJson(path: string): Promise<any> {
  try { return JSON.parse((await deps.readText(path)) ?? '') } catch { return null }
}

/** The Gemini CLI has no model listing, so its models are offered only when it has some way to sign in. */
async function geminiSignedIn(): Promise<boolean> {
  const dir = join(deps.home, '.gemini')
  if (/^[ \t]*(?:export[ \t]+)?GEMINI_API_KEY[ \t]*=[ \t]*["']?[^\s"'#]/m.test((await deps.readText(join(dir, '.env'))) ?? '')) return true
  const cfg = await readJson(join(dir, 'settings.json'))
  const type = cfg?.security?.auth?.selectedType ?? cfg?.selectedAuthType
  if (type === 'vertex-ai') return true
  return type === 'oauth-personal' && (await deps.readText(join(dir, 'oauth_creds.json'))) !== null
}

/** OpenRouter models set up in OpenCode's config. OpenCode lists all of OpenRouter whatever the key allows. */
async function openrouterAllowList(): Promise<string[] | null> {
  const cfg = await readJson(join(deps.home, '.config', 'opencode', 'opencode.json'))
  const models = (cfg?.providers ?? cfg?.provider)?.openrouter?.models
  const ids = models && typeof models === 'object' ? Object.keys(models) : []
  return ids.length ? ids : null
}

/** Models offered by servers listening on this Mac: the usual Ollama, LM Studio and llama.cpp ports, plus any Pi is set up to use. */
async function localModels(): Promise<{ id: string; label: string }[]> {
  const ports = new Set(['11434', '1234', '8080'])
  const pi = await readJson(join(deps.home, '.pi', 'agent', 'models.json'))
  for (const p of Object.values(pi?.providers ?? {}) as { baseUrl?: unknown }[]) {
    const m = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d{2,5})(?:\/|$)/.exec(String(p?.baseUrl ?? ''))
    if (m) ports.add(m[1])
  }
  const found = await Promise.all([...ports].map(async port => {
    const res = await deps.run(['/usr/bin/curl', '-q', '-sS', '--fail', '--noproxy', '*', '-m', '2', `http://127.0.0.1:${port}/v1/models`], 4_000).catch(() => null)
    if (!res || res.code !== 0) return []
    try {
      const data = (JSON.parse(res.stdout) as { data?: unknown }).data
      if (!Array.isArray(data)) return []
      return data
        .map(x => String((x as { id?: unknown })?.id ?? ''))
        .filter(id => id && !/embed/i.test(id))
        .slice(0, 40)
        .map(id => ({ id: `${port}/${id}`, label: id }))
    } catch { return [] }
  }))
  return found.flat()
}

/** The models that can write summaries on this Mac: connected agents whose command is installed, plus local model servers. */
async function scanModels(): Promise<ModelOption[]> {
  const inst = await deps.run([ORCA_CLI[0], 'agent', 'installed', '--json'], RUN_MS).catch(() => ({ code: -1, stdout: '', stderr: '' }))
  let agents: { id: string; name: string }[] = []
  if (inst.code === 0) {
    try {
      const data = JSON.parse(inst.stdout) as { result?: { agents?: { id?: string; name?: string }[] } }
      const raw = data?.result?.agents ?? []
      agents = raw
        .filter((a): a is { id: string; name?: string } => !!a && typeof a.id === 'string' && a.id in AGENT_BINS && !!findBin(AGENT_BINS[a.id]))
        .map(a => ({ id: a.id, name: a.name || a.id }))
    } catch { /* fall through */ }
  }

  const geminiOk = !!findBin('gemini') && (await geminiSignedIn())
  const groups: AgentModelsInput[] = []
  const [local, openrouterAllow] = await Promise.all([
    localModels(),
    openrouterAllowList(),
    Promise.all(
      agents.map(async a => {
        const res = await deps.run([ORCA_CLI[0], 'agent', 'models', '--agent', a.id, '--json'], RUN_MS).catch(() => ({ code: -1, stdout: '', stderr: '' }))
        if (res.code === 0) {
          try {
            const parsed = JSON.parse(res.stdout) as { ok?: boolean; result?: { models?: AgentModelsInput['models'] } }
            const ms = parsed?.result?.models ?? []
            if (Array.isArray(ms) && ms.length) {
              if (a.id !== 'gemini' || geminiOk) groups.push({ agent: a.id, agentName: a.name, models: ms })
              return
            }
          } catch { /* fall through */ }
        }
        if (a.id === 'gemini' && geminiOk) groups.push({ agent: 'gemini', agentName: 'Gemini', models: GEMINI_CLI_FALLBACK_MODELS })
      }),
    ),
  ])

  if (!groups.length) {
    if (findBin('claude')) groups.push({ agent: 'claude', agentName: 'Claude', models: [{ id: 'haiku', label: 'Haiku' }, { id: 'sonnet', label: 'Sonnet' }] })
    if (findBin('codex')) groups.push({ agent: 'codex', agentName: 'Codex', models: [{ id: 'gpt-6-luna', label: 'GPT-6-Luna' }] })
    if (geminiOk) groups.push({ agent: 'gemini', agentName: 'Gemini', models: GEMINI_CLI_FALLBACK_MODELS })
  }
  if (local.length) groups.push({ agent: 'local', agentName: 'On this computer', models: local })

  return classifyAndSortModels(groups, { openrouterAllow })
}

async function readDaemonAndEngineConfig(savedKeys: Set<string>): Promise<{ daemon: DaemonStatus; engineConfig: AlertAndEngineConfig }> {
  const homeDir = watchHome()
  const installed = deps.exists(script())
  const { running, old, job } = installed ? await jobState() : { running: false, old: false, job: false }
  const summary = old ? 'Background watcher running from an older version. Reinstall it to update'
    : running ? 'Background watcher running (checks every 5 min)'
      : 'The background watcher is not running. Nothing is checking your watches.'

  let cfg: Record<string, unknown> = {}
  const raw = await deps.readText(join(homeDir, 'config.json'))
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) cfg = parsed as Record<string, unknown>
    } catch { /* ignore */ }
  }
  const ownEmailsArr = Array.isArray(cfg.own_emails) ? cfg.own_emails.filter((x): x is string => typeof x === 'string') : []
  const asCmd = (v: unknown) => (Array.isArray(v) ? JSON.stringify(v) : typeof v === 'string' ? v : '')

  const engineConfig: AlertAndEngineConfig = {
    alertDefault: cfg.alert_default === 'always' ? 'message' : alertLevel(cfg.alert_default) ?? 'needed',
    macosNotify: cfg.macos_notify !== false,
    slackBotSaved: savedKeys.has('ALERT_BOT_TOKEN'),
    slackReadSaved: savedKeys.has('WATCH_SLACK_READ_TOKEN'),
    slackDmUser: typeof cfg.slack_dm_user === 'string' ? cfg.slack_dm_user : '',
    alertsChannel: typeof cfg.alerts_channel === 'string' ? cfg.alerts_channel : '',
    phoneCmd: asCmd(cfg.phone_cmd),
    notifyCmd: asCmd(cfg.notify_cmd),
    healthPingUrl: typeof cfg.health_ping_url === 'string' ? cfg.health_ping_url : '',
    ownEmails: ownEmailsArr.join(', '),
    defaultGoogle: typeof cfg.default_google === 'string' ? cfg.default_google : '',
    orcaWake: cfg.orca_wake !== false,
    // Older versions saved "sonnet" for everyone, chosen or not, and offered "custom" with nowhere to say which command.
    pickupModel: typeof cfg.pickup_model !== 'string' || cfg.pickup_model === 'sonnet' || (cfg.pickup_model === 'custom' && !asCmd(cfg.pickup_command)) ? ''
      : cfg.pickup_model === 'none' ? 'off' : cfg.pickup_model,
    pickupCommand: asCmd(cfg.pickup_command),
    pickupBackupModel: typeof cfg.pickup_backup_model === 'string' && cfg.pickup_backup_model && cfg.pickup_backup_model !== 'off'
      && (cfg.pickup_backup_model !== 'custom' || asCmd(cfg.pickup_backup_command)) ? cfg.pickup_backup_model : 'none',
    pickupBackupCommand: asCmd(cfg.pickup_backup_command),
  }

  return { daemon: { installed, running, job, homeDir, summary }, engineConfig }
}

async function getSettings(orca: OrcaWorkerApi): Promise<WatchSettingsState> {
  await ready
  const ps = await panelSettings(orca)
  const { summarizer, summarizerCommand, summarizerBackup, summarizerBackupCommand, abbreviations, reviseAgent, statusBarTone, statusBarFormat } = ps
  const [scanned, availableModels, setupRes] = await Promise.all([
    scanTools(),
    scanModels(),
    python([setupScript(), 'setup', 'status'], RUN_MS).catch(() => ({ code: -1, stdout: '', stderr: '' })),
  ])
  const parsedSetup = setupRes.code === 0 ? parseSetupStatus(setupRes.stdout) : { savedKeys: new Set<string>(), googleAccounts: [] }
  const { daemon, engineConfig } = await readDaemonAndEngineConfig(parsedSetup.savedKeys)
  return {
    summarizer: (typeof summarizer === 'string' && summarizer ? summarizer : '') as SummaryModelId,
    summarizerCommand: typeof summarizerCommand === 'string' ? summarizerCommand : '',
    summarizerBackup: (typeof summarizerBackup === 'string' && summarizerBackup ? summarizerBackup : 'none') as BackupModelId,
    summarizerBackupCommand: typeof summarizerBackupCommand === 'string' ? summarizerBackupCommand : '',
    abbreviations: typeof abbreviations === 'string' ? abbreviations : '',
    reviseAgent: typeof reviseAgent === 'string' && reviseAgent ? reviseAgent : 'claude',
    statusBarTone: (typeof statusBarTone === 'string' && statusBarTone ? statusBarTone : 'neutral-alerts') as StatusBarToneMode,
    statusBarFormat: (typeof statusBarFormat === 'string' && statusBarFormat ? statusBarFormat : 'full') as StatusBarFormat,
    iconOverrides: { ...iconOverrides },
    tools: scanned.tools,
    availableModels,
    googleAccounts: [...new Set([...(parsedSetup.googleServices?.drive ?? parsedSetup.googleAccounts), ...(parsedSetup.googleServices?.chat ?? [])])],
    detectedClis: { claude: !!findBin('claude'), codex: !!findBin('codex'), gemini: !!findBin('gemini') },
    daemon,
    engineConfig,
    lastScanError: scanned.error,
    damagedConfig: (await readWatchConfig()) ? '' : configPath(),
  }
}

async function saveSettings(
  orca: OrcaWorkerApi,
  patch: Partial<{
    summarizer: SummaryModelId
    summarizerCommand: string
    summarizerBackup: BackupModelId
    summarizerBackupCommand: string
    abbreviations: string
    reviseAgent: string
    statusBarTone: StatusBarToneMode
    statusBarFormat: StatusBarFormat
  }>,
): Promise<Outcome> {
  const keys = ['summarizer', 'summarizerCommand', 'summarizerBackup', 'summarizerBackupCommand', 'abbreviations', 'reviseAgent', 'statusBarTone', 'statusBarFormat'] as const
  let resetNeeded = false
  let changed = false
  await withSettingsMutation(async () => {
    const current = await readPanelSettingsUnlocked(orca)
    for (const k of keys) {
      const before = current[k] ?? SETTING_DEFAULTS[k] ?? ''
      if (patch[k] !== undefined && patch[k] !== before) {
        current[k] = patch[k] as string
        changed = true
        // Every rewrite costs a model run per watch: only a different main model earns one, never "Off" or coming back from it.
        if (k === 'summarizer' && patch[k] !== 'off' && before !== 'off') resetNeeded = true
        if (k === 'summarizerCommand' && (patch.summarizer ?? current.summarizer) === 'custom') resetNeeded = true
      } else if (current[k] === undefined) {
        current[k] = before
      }
    }
    if (changed) await orca.storage.set('panelSettings', current as never)
  })
  if (!changed) return { ok: true, message: 'Settings saved.' }
  ready = loadSummaryState(orca)
  await ready
  if (resetNeeded) await resetSummaries(orca)
  await refresh(orca, true)
  return { ok: true, message: 'Settings saved.' }
}

async function markSeen(orca: OrcaWorkerApi): Promise<Outcome> {
  seenChangedAt = Date.now()
  await orca.storage.set('seenChangedAt', seenChangedAt)
  await statusBar(orca, last)
  return { ok: true, message: 'Marked changes as seen.' }
}

async function saveTools(
  orca: OrcaWorkerApi,
  input: { enabledTools: string[]; enabledSubItems: Record<string, string[]> },
): Promise<Outcome> {
  const next = {
    enabledTools: [...new Set(input.enabledTools.filter(Boolean))],
    enabledSubItems: input.enabledSubItems ?? {},
    hiddenTools: toolConfig.hiddenTools ?? [],
  }
  return (await setAllowed(orca, next)) ? { ok: true, message: 'Sources saved.' } : notSaved('Could not save your sources. Nothing was changed.')
}

/** Store what agents may use, in config.json first: that is the copy they read, so it decides whether the change happened. */
async function setAllowed(orca: OrcaWorkerApi, next: ToolConfig): Promise<boolean> {
  const written = await updateWatchConfig(cfg => {
    cfg.watch_allowed_tools = next.enabledTools
    cfg.watch_allowed_sub_items = next.enabledSubItems
  })
  if (!written) return false
  toolConfig = next
  await orca.storage.set('toolConfig', toolConfig as never)
  last = { ...last, enabledTools: [...toolConfig.enabledTools], connected: connectedName() }
  orca.panels.post('watches.changed', last)
  return true
}

/** Tick something the person just connected. Connecting it is the consent. */
function allow(orca: OrcaWorkerApi, tool: string, sub = ''): Promise<boolean> {
  const add = (list: string[] = [], id: string) => [...new Set([...list, id])]
  return setAllowed(orca, {
    ...toolConfig,
    enabledTools: add(toolConfig.enabledTools, tool),
    enabledSubItems: sub ? { ...toolConfig.enabledSubItems, [tool]: add(toolConfig.enabledSubItems[tool], sub) } : toolConfig.enabledSubItems,
  })
}
const CAN_WATCH = 'Agents can now watch it.'
const TICK_IT = 'Tick it under Sources to let agents watch it.'

async function setIcon(
  orca: OrcaWorkerApi,
  input: { toolKey: string; iconId: string },
): Promise<Outcome & { iconOverrides: Record<string, string> }> {
  const key = String(input.toolKey || '').trim().toLowerCase()
  const iconId = String(input.iconId || '').trim()
  if (!key) return { ok: false, message: 'Missing tool key.', iconOverrides: { ...iconOverrides } }
  if (iconId) iconOverrides[key] = iconId
  else delete iconOverrides[key]
  await orca.storage.set('iconOverrides', iconOverrides as never)
  last = { ...last, iconOverrides: { ...iconOverrides } }
  orca.panels.post('watches.changed', last)
  return { ok: true, message: iconId ? 'Icon updated.' : 'Reset to default icon.', iconOverrides: { ...iconOverrides } }
}

async function saveKeyToKeychain(keyName: string, rawSecret: string, label?: string): Promise<Outcome> {
  const secret = String(rawSecret || '').trim()
  if (!secret) return { ok: false, message: 'Nothing was pasted.' }
  if (/[\n\r"]/.test(secret)) return { ok: false, message: 'The pasted key contained a line break or quote.' }

  const escapedSecret = secret.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  const secLine = `add-generic-password -U -s orca-watches -a ${keyName} -w "${escapedSecret}"\n`
  const saveRes = await deps.run(['/usr/bin/security', '-i'], 30_000, { input: secLine })
  if (saveRes.code !== 0) return { ok: false, message: 'Keychain refused to save the key.' }
  if (deps.exists(join(deps.home, '.claude', 'watch'))) {
    // Keep legacy vaulta-watch Keychain service in sync for users who still have an older ~/.claude/watch daemon.
    const legacyLine = `add-generic-password -U -s vaulta-watch -a ${keyName} -w "${escapedSecret}"\n`
    await deps.run(['/usr/bin/security', '-i'], 15_000, { input: legacyLine }).catch(() => undefined)
  }
  const display = label && label !== keyName ? `${label} (${keyName}, ${secret.length} chars)` : `${keyName} (${secret.length} chars)`
  return { ok: true, message: `Saved ${display} to Keychain.` }
}

async function savedKeyNames(): Promise<Set<string>> {
  const out = await python([setupScript(), 'setup', 'status'], RUN_MS)
  return out.code === 0 ? parseSetupStatus(out.stdout).savedKeys : new Set()
}

async function setupKey(orca: OrcaWorkerApi, input: { keyName: string; secret?: string }): Promise<Outcome> {
  const keyName = String(input.keyName || '').trim()
  if (ALLOWED_SETUP_KEYS.has(keyName)) {
    // Replacing a key leaves the tick as the person set it.
    const source = BUILTIN_TOOLS.find(t => t.keyName === keyName)
    const first = !!source && !(await savedKeyNames()).has(keyName)
    let saved: Outcome
    if (typeof input.secret === 'string') {
      saved = await saveKeyToKeychain(keyName, input.secret)
    } else {
      const out = await python([setupScript(), 'setup', 'ask', keyName], 320_000)
      const msg = firstLine(out.stdout || out.stderr)
      saved = out.code !== 0 ? { ok: false, message: msg || 'Key was not saved.' } : { ok: true, message: msg || `Saved ${keyName} to Keychain.` }
    }
    if (!saved.ok || !first) return saved
    return { ok: true, message: `${saved.message} ${(await allow(orca, source.id)) ? CAN_WATCH : TICK_IT}` }
  }
  const existing = customApiTools.find(t => t.keyName === keyName)
  if (existing) return setupCustomKeyInternal(null, existing.name, existing.keyName, input.secret)
  return { ok: false, message: `Unsupported key: ${keyName || '(empty)'}.` }
}

const CUSTOM_KEY_RE = /^[A-Z][A-Z0-9_]{2,63}$/
const RESERVED_KEY_NAMES = new Set(['HEALTHCHECKS_IO_API_KEY'])

async function setupCustomKeyInternal(
  orca: OrcaWorkerApi | null,
  rawName: string,
  rawKey: string,
  rawSecret?: string,
): Promise<Outcome> {
  const toolName = clip(String(rawName || '').trim(), 48)
  const keyName = String(rawKey || '').trim().toUpperCase()
  if (!toolName) return { ok: false, message: 'Enter a tool or service name.' }
  if (!CUSTOM_KEY_RE.test(keyName)) {
    return { ok: false, message: 'Key name must be uppercase letters, numbers, and underscores (e.g. LINEAR_API_KEY).' }
  }
  if (ALLOWED_SETUP_KEYS.has(keyName) && orca) {
    return setupKey(orca, { keyName, secret: rawSecret })
  }
  if (orca) {
    const held = customApiTools.find(t => t.url && (t.keyName === keyName || t.id === `custom:${slugOf(toolName)}`))
    if (held) return { ok: false, message: `${held.name} is a connector with an API address. Remove it first, or fill in the address.` }
  }

  let secret = ''
  if (typeof rawSecret === 'string') {
    secret = rawSecret
  } else {
    const prompt = `Copy your ${toolName} API key (${keyName}) to the clipboard and click Use Clipboard, or type it below and click Save. It is saved in Keychain on this computer only; agents never see it.`
    const escaped = prompt.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    const askRes = await deps.run([
      '/usr/bin/osascript',
      '-e', `set r to display dialog "${escaped}" default answer "" with hidden answer buttons {"Cancel", "Use Clipboard", "Save"} default button "Save" giving up after 300`,
      '-e', 'if gave up of r then error number -128',
      '-e', 'if button returned of r is "Use Clipboard" then',
      '-e', 'try',
      '-e', 'return (the clipboard as text)',
      '-e', 'on error',
      '-e', 'return ""',
      '-e', 'end try',
      '-e', 'end if',
      '-e', 'return text returned of r',
    ], 315_000)
    if (askRes.code !== 0) return { ok: false, message: 'Key prompt was closed without saving.' }
    secret = askRes.stdout
  }

  const saved = await saveKeyToKeychain(keyName, secret, toolName)
  if (!saved.ok) return saved

  if (orca) {
    const slug = toolName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || keyName.toLowerCase()
    const id = `custom:${slug}`
    customApiTools = [...customApiTools.filter(x => x.id !== id && x.keyName !== keyName), { id, name: toolName, keyName }]
    await orca.storage.set('customApiTools', customApiTools as never)
  }
  return saved
}

/** Put a tool away, or bring it back. Visibility is separate from enablement: hiding keeps every choice. */
async function setHidden(orca: OrcaWorkerApi, input: { id: string; hidden: boolean }): Promise<Outcome> {
  const id = String(input.id || '')
  if (!id) return { ok: false, message: 'Missing tool.' }
  const rest = (toolConfig.hiddenTools ?? []).filter(x => x !== id)
  toolConfig = { ...toolConfig, hiddenTools: input.hidden ? [...rest, id] : rest }
  await orca.storage.set('toolConfig', toolConfig as never)
  last = { ...last, enabledTools: [...toolConfig.enabledTools] }
  return {
    ok: true,
    message: input.hidden
      ? 'Hidden. Its watch settings were kept; show it under Hidden anytime.'
      : 'Shown again with its previous watch settings.',
  }
}

// ------------------------------------------------------------------------------- inboxes

interface MailAccount { via: 'imap' | 'apple-mail'; host?: string; port?: number }

function mailAccounts(cfg: Record<string, unknown> | null): Record<string, MailAccount> {
  const found = cfg?.mail_accounts
  return found && typeof found === 'object' && !Array.isArray(found) ? (found as Record<string, MailAccount>) : {}
}

// No quotes, spaces or shell characters: the address is part of a Keychain item name.
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/
const IMAP_HOSTS: Record<string, string> = {
  'gmail.com': 'imap.gmail.com', 'googlemail.com': 'imap.gmail.com',
  'icloud.com': 'imap.mail.me.com', 'me.com': 'imap.mail.me.com', 'mac.com': 'imap.mail.me.com',
  'yahoo.com': 'imap.mail.yahoo.com', 'fastmail.com': 'imap.fastmail.com', 'zoho.com': 'imap.zoho.com', 'aol.com': 'imap.aol.com',
}
const NO_APP_PASSWORD = /(^|\.)(outlook\.com|hotmail\.com|live\.com|msn\.com|office365\.com|outlook\.office\.com)$/
const passwordName = (address: string, host: string) => `mail:${address}:${host}`

async function forgetPassword(address: string, host: string): Promise<void> {
  for (const service of ['orca-watches', 'vaulta-watch']) {
    await deps.run(['/usr/bin/security', 'delete-generic-password', '-s', service, '-a', passwordName(address, host)], 15_000).catch(() => undefined)
  }
}

const MAIL_NAMES: Record<string, string> = {
  'imap.gmail.com': 'Gmail', 'imap.mail.me.com': 'iCloud', 'imap.mail.yahoo.com': 'Yahoo', 'imap.fastmail.com': 'Fastmail', 'imap.zoho.com': 'Zoho', 'imap.aol.com': 'AOL',
}

async function addMailbox(orca: OrcaWorkerApi, input: { address: string; via: string; host?: string; secret?: string }): Promise<Outcome> {
  const address = String(input.address || '').trim().toLowerCase()
  if (!EMAIL_RE.test(address)) return { ok: false, message: 'Enter a full email address.' }
  if (!(await readWatchConfig())) return notSaved('')

  let entry: MailAccount = { via: 'apple-mail' }
  let secret = ''
  if (input.via === 'imap') {
    const domain = address.split('@')[1]
    const server = String(input.host || '').trim().toLowerCase() || IMAP_HOSTS[domain] || ''
    if (NO_APP_PASSWORD.test(domain) || NO_APP_PASSWORD.test(server)) {
      return { ok: false, message: 'Microsoft no longer takes app passwords for this. Add the inbox through Apple Mail instead.' }
    }
    if (!server) return { ok: false, message: `Enter the mail server for ${domain}, such as imap.gmail.com for a Google work account.` }
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(server)) return { ok: false, message: 'That mail server name is not valid.' }
    secret = String(input.secret || '').trim()
    // Google shows its app passwords in groups of four.
    if (server === 'imap.gmail.com') secret = secret.replace(/\s+/g, '')
    if (!secret) return { ok: false, message: 'Paste the app password.' }
    entry = { via: 'imap', host: server, port: 993 }
  }

  // Try it before saving anything, so a typo cannot break an inbox that works. The password goes on stdin.
  const how = entry.host ? ['--host', entry.host] : ['--apple-mail']
  const test = await python([setupScript(), 'setup', 'mail-test', address, ...how], 150_000, entry.host ? { input: secret } : undefined)
  if (test.code !== 0 && entry.host && /refused the sign-in/.test(test.stdout)) {
    return { ok: false, message: `${MAIL_NAMES[entry.host] ?? entry.host} did not accept that password. Use an app password, not your normal one. Nothing was saved.` }
  }
  if (test.code !== 0) {
    return { ok: false, message: firstLine(test.stdout || test.stderr).replace(/^FAIL\s+/, '') || 'Could not sign in to that inbox.' }
  }

  const before = mailAccounts(await readWatchConfig())[address]
  if (entry.host) {
    const saved = await saveKeyToKeychain(passwordName(address, entry.host), secret, `App password for ${address}`)
    if (!saved.ok) return saved
  }
  const written = await updateWatchConfig(cfg => {
    cfg.mail_accounts = { ...mailAccounts(cfg), [address]: entry }
  })
  if (!written) return notSaved('Could not save the inbox. Nothing was changed.')
  if (before?.host && before.host !== entry.host) await forgetPassword(address, before.host)
  if (before) return { ok: true, message: `Connected ${address}.` }
  const ticked = await allow(orca, 'gmail', `inbox:${address}`)
  const on = (await watcherState(true)).state === 'on'
  return { ok: true, message: `Connected ${address}. ${ticked ? CAN_WATCH : TICK_IT}${on ? '' : ' Turn on the background watcher to start.'}` }
}

async function removeMailbox(orca: OrcaWorkerApi, input: { address: string }): Promise<Outcome> {
  const address = String(input.address || '').trim().toLowerCase()
  const was = mailAccounts(await readWatchConfig())[address]
  if (!was) return { ok: false, message: 'That inbox is not there.' }
  const done = await updateWatchConfig(cfg => {
    const all = { ...mailAccounts(cfg) }
    delete all[address]
    cfg.mail_accounts = all
  })
  if (!done) return notSaved('Could not remove the inbox. Nothing was changed.')
  if (was.host) await forgetPassword(address, was.host)
  await setAllowed(orca, { ...toolConfig, enabledSubItems: Object.fromEntries(Object.entries(toolConfig.enabledSubItems).map(([k, v]) => [k, v.filter(x => x !== `inbox:${address}`)])) })
  return { ok: true, message: `Removed ${address}.` }
}

async function listMailAccounts(): Promise<Outcome & { addresses: string[] }> {
  const out = await python([setupScript(), 'setup', 'mail-accounts'], 150_000)
  if (out.code !== 0) return { ok: false, message: firstLine(out.stdout || out.stderr).replace(/^FAIL\s+/, ''), addresses: [] }
  const addresses = out.stdout.split('\n').map(s => s.trim().toLowerCase()).filter(s => EMAIL_RE.test(s))
  return { ok: true, message: addresses.length ? 'Read the accounts from Mail.' : 'Mail has no accounts.', addresses }
}

const configPath = () => join(watchHome(), 'config.json')

/** Why a change to config.json did not happen. A damaged file is never overwritten: it may hold inboxes and connectors. */
async function notSaved(otherwise: string): Promise<Outcome> {
  return { ok: false, message: (await readWatchConfig()) ? otherwise : `Your settings file is damaged, so nothing can be saved. Ask an agent to repair ${configPath()}.` }
}

/** Change config.json without losing what else is in it. False when it cannot be read as JSON or written. */
async function updateWatchConfig(change: (cfg: Record<string, unknown>) => void): Promise<boolean> {
  const cfg = await readWatchConfig()
  if (!cfg) return false
  change(cfg)
  try { mkdirSync(watchHome(), { recursive: true }) } catch { /* ignore */ }
  try { await deps.writeText(configPath(), JSON.stringify(cfg, null, 2) + '\n') } catch { return false }
  return true
}

const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

interface ConnectorInput { toolName: string; url?: string; keyName?: string; secret?: string; auth?: string; header?: string }

async function saveConnector(orca: OrcaWorkerApi, input: ConnectorInput): Promise<Outcome> {
  const url = String(input.url || '').trim()
  const secret = String(input.secret || '').trim()
  const keyName = String(input.keyName || '').trim().toUpperCase()
  if (!url) return setupCustomKeyInternal(orca, input.toolName, keyName, secret)

  const toolName = clip(String(input.toolName || '').trim(), 48)
  const slug = slugOf(toolName)
  if (!slug) return { ok: false, message: 'Enter a name using letters or numbers.' }
  let parsed: URL
  try { parsed = new URL(url) } catch { return { ok: false, message: 'That API address is not a full URL.' } }
  const local = parsed.hostname === '127.0.0.1' // plain http only for a server on this Mac
  if (!(parsed.protocol === 'https:' || (parsed.protocol === 'http:' && local))) {
    return { ok: false, message: 'The API address must start with https://' }
  }
  if (parsed.username || parsed.password) return { ok: false, message: 'Put the key in the API key box, not in the address.' }

  let header = 'Authorization'
  let prefix = 'Bearer '
  if (input.auth === 'raw') prefix = ''
  if (input.auth === 'header') {
    header = String(input.header || '').trim()
    prefix = ''
    if (!/^[A-Za-z0-9-]{1,64}$/.test(header)) return { ok: false, message: 'Enter the header name, e.g. X-API-Key.' }
  }

  const id = `custom:${slug}`
  if (secret) {
    if (!CUSTOM_KEY_RE.test(keyName)) return { ok: false, message: 'Key name must be uppercase letters, numbers, and underscores (e.g. LINEAR_API_KEY).' }
    if (ALLOWED_SETUP_KEYS.has(keyName) || RESERVED_KEY_NAMES.has(keyName)) {
      return { ok: false, message: `${keyName} belongs to a built-in tool. Choose another key name.` }
    }
    const other = customApiTools.find(t => t.keyName === keyName && t.id !== id)
    if (other) return { ok: false, message: `${other.name} already uses ${keyName}. Choose another key name.` }
  }
  if (!(await readWatchConfig())) return notSaved('')
  if (secret) {
    const saved = await saveKeyToKeychain(keyName, secret, toolName)
    if (!saved.ok) return saved
  }

  // Saved again without retyping the key: keep the one it has.
  const was = customApiTools.find(t => t.id === id)
  const kept = was?.keyName ?? ''
  const entry: CustomTool = { id, name: toolName, keyName: secret ? keyName : kept, url, header, prefix }
  const written = await updateWatchConfig(cfg => {
    cfg.custom_apis = {
      ...(cfg.custom_apis as Record<string, unknown> | undefined),
      [slug]: { name: toolName, url, key_name: entry.keyName, header, prefix },
    }
  })
  if (!written) return notSaved('Could not save the connector.')
  customApiTools = [...customApiTools.filter(x => x.id !== id), entry]
  await orca.storage.set('customApiTools', customApiTools as never)
  if (was) return { ok: true, message: `Saved ${toolName}.` }
  return { ok: true, message: `Saved ${toolName}. ${(await allow(orca, id)) ? CAN_WATCH : TICK_IT}` }
}

async function removeConnector(orca: OrcaWorkerApi, input: { id: string }): Promise<Outcome> {
  const tool = customApiTools.find(t => t.id === input.id)
  if (!tool) return { ok: false, message: 'That connector is not there.' }
  const enabledTools = toolConfig.enabledTools.filter(x => x !== tool.id)
  const done = await updateWatchConfig(cfg => {
    if (tool.url) {
      const apis = { ...(cfg.custom_apis as Record<string, unknown> | undefined) }
      delete apis[tool.id.replace(/^custom:/, '')]
      cfg.custom_apis = apis
    }
    cfg.watch_allowed_tools = enabledTools
  })
  if (!done) return notSaved('Could not remove the connector. Nothing was changed.')
  toolConfig = { ...toolConfig, enabledTools }
  await orca.storage.set('toolConfig', toolConfig as never)
  last = { ...last, enabledTools: [...toolConfig.enabledTools] }
  customApiTools = customApiTools.filter(t => t.id !== tool.id)
  await orca.storage.set('customApiTools', customApiTools as never)
  orca.panels.post('watches.changed', last)
  return { ok: true, message: `Removed ${tool.name}.${tool.keyName ? ` Its key stays in Keychain as ${tool.keyName}.` : ''}` }
}

async function setupWithAgent(
  orca: OrcaWorkerApi,
  input: { toolId: string; toolName: string },
): Promise<Outcome> {
  const wss = await workspaces(orca)
  let wsId = ''
  try {
    const ctx = await orca.host.call('workspace.readContext', {})
    if (ctx?.workspaceId) wsId = ctx.workspaceId
  } catch { /* fall back to first local workspace */ }
  if (!wsId) {
    const local = wss.find(w => !w.hostId || w.hostId === 'local')
    wsId = local?.id ?? ''
  }
  if (!wsId) return { ok: false, message: 'Open a local Orca workspace first so an agent can walk you through setup.' }
  const chosen = await setting(orca, 'reviseAgent')
  const agent = typeof chosen === 'string' && chosen ? chosen : 'claude'
  const toolLabel = input.toolName || input.toolId || 'watch sources'
  const src = setupScript() // the plugin's own copy: the installed one is not there before the first install
  const prompt = input.toolId === 'add-new'
    ? `Help me set up a new watchable tool or API key for the watch plugin (${src}). Run \`/usr/bin/python3 "${src}" check-sources\` and \`/usr/bin/python3 "${src}" setup status\` first, explain which tools are ready vs missing, and walk me through adding the source I want (direct Keychain API key preferred over MCP connector when available).`
    : `Help me set up "${toolLabel}" (${input.toolId}) for the watch plugin (${src}). Check its current status with \`/usr/bin/python3 "${src}" check-sources\`, explain what is needed, and walk me through getting it working (saving a direct API key in Keychain when supported, or connecting it cleanly).`
  try {
    const res = await orca.host.call('agent.launch', { workspaceId: wsId, agent, prompt })
    await orca.host.call('terminal.focus', { terminalId: res.terminalId }).catch(() => undefined)
    return { ok: true, message: `Started ${agent} to guide setup for ${toolLabel}.` }
  } catch (err) {
    return { ok: false, message: `Could not start ${agent}: ${String(err instanceof Error ? err.message : err).slice(0, 160)}` }
  }
}

async function installDaemon(orca: OrcaWorkerApi): Promise<Outcome> {
  const src = setupScript()
  if (!deps.exists(src)) return { ok: false, message: 'Bundled watch engine not found.' }
  if (!(await hasTools())) return { ok: false, message: NEEDS_TOOLS }
  const out = await python([src, 'install'], 30_000)
  if (out.code !== 0) {
    return { ok: false, message: `Install failed: ${firstLine(out.stderr || out.stdout)}` }
  }
  listen(orca) // the watches folder may not have been there when the plugin started
  await refresh(orca, true, true)
  return { ok: true, message: 'The background watcher is on. It checks every 5 minutes.' }
}

/** Apple's own window asks before it downloads anything. */
async function getAppleTools(): Promise<Outcome> {
  const out = await deps.run(['/usr/bin/xcode-select', '--install'], 15_000)
  return out.code === 0
    ? { ok: true, message: 'Follow Apple’s window, then press Check again. The download can take a while.' }
    : { ok: false, message: `Apple’s installer did not open: ${firstLine(out.stderr || out.stdout)}` }
}

/** Stops the background job and removes it from macOS. Watches, cards and settings stay. */
async function uninstallDaemon(orca: OrcaWorkerApi): Promise<Outcome> {
  const out = await python([setupScript(), 'uninstall'], 30_000)
  await refresh(orca, true, true)
  const said = firstLine(out.stdout || out.stderr)
  return out.code === 0
    ? { ok: true, message: said || 'Background watcher stopped and removed.' }
    : { ok: false, message: said || 'Could not remove the background watcher.' }
}

async function checkSources(): Promise<Outcome & { report: string }> {
  const src = deps.exists(script()) ? script() : bundledScript()
  const out = await python([src, 'check-sources'], 45_000)
  const report = (out.stdout || out.stderr || '').trim()
  return { ok: out.code === 0, message: out.code === 0 ? 'Every source you set up can be read.' : 'Some sources could not be read. See the report.', report }
}

async function saveEngineConfig(patch: Partial<AlertAndEngineConfig>): Promise<Outcome> {
  const cfg = await readWatchConfig()
  if (!cfg) return notSaved('')

  if (alertLevel(patch.alertDefault)) cfg.alert_default = patch.alertDefault === 'always' ? 'message' : patch.alertDefault
  if (typeof patch.macosNotify === 'boolean') cfg.macos_notify = patch.macosNotify
  if (typeof patch.orcaWake === 'boolean') cfg.orca_wake = patch.orcaWake
  if (typeof patch.slackDmUser === 'string') {
    const v = patch.slackDmUser.trim()
    if (v) cfg.slack_dm_user = v; else delete cfg.slack_dm_user
  }
  if (typeof patch.alertsChannel === 'string') {
    const v = patch.alertsChannel.trim()
    if (v) cfg.alerts_channel = v; else delete cfg.alerts_channel
  }
  if (typeof patch.defaultGoogle === 'string') {
    const v = patch.defaultGoogle.trim().toLowerCase()
    if (v) cfg.default_google = v; else delete cfg.default_google
  }
  if (typeof patch.ownEmails === 'string') {
    const list = patch.ownEmails.split(/[,\n]+/).map(s => s.trim().toLowerCase()).filter(Boolean)
    cfg.own_emails = [...new Set(list)]
  }
  if (typeof patch.healthPingUrl === 'string') {
    const v = patch.healthPingUrl.trim()
    if (v) cfg.health_ping_url = v; else delete cfg.health_ping_url
  }
  if (typeof patch.pickupModel === 'string') {
    const v = patch.pickupModel.trim()
    if (v) cfg.pickup_model = v; else delete cfg.pickup_model
  }
  if (typeof patch.pickupBackupModel === 'string') {
    const v = patch.pickupBackupModel.trim()
    if (v && v !== 'none') cfg.pickup_backup_model = v; else delete cfg.pickup_backup_model
  }
  const parseCmdField = (rawStr: string, field: string): string | null => {
    const t = rawStr.trim()
    if (!t) { delete cfg[field]; return null }
    try {
      const arr = JSON.parse(t)
      if (Array.isArray(arr) && arr.length && arr.every(x => typeof x === 'string')) {
        cfg[field] = arr
        return null
      }
      return `${field} must be a JSON array of strings (e.g. ["/path/to/script", "arg"])`
    } catch {
      return `${field} must be a valid JSON array of strings`
    }
  }
  for (const [raw, field] of [[patch.phoneCmd, 'phone_cmd'], [patch.notifyCmd, 'notify_cmd'],
    [patch.pickupCommand, 'pickup_command'], [patch.pickupBackupCommand, 'pickup_backup_command']] as const) {
    const err = typeof raw === 'string' ? parseCmdField(raw, field) : null
    if (err) return { ok: false, message: err }
  }

  if (!(await updateWatchConfig(now => { for (const k of Object.keys(now)) delete now[k]; Object.assign(now, cfg) }))) return notSaved('Could not save your settings. Nothing was changed.')
  return { ok: true, message: 'Settings saved.' }
}

async function testAlert(channel: 'macos' | 'slack' | 'phone' | 'notify', draft?: Partial<AlertAndEngineConfig>): Promise<Outcome> {
  const msg = 'Watches test alert — your notification channel is connected.'
  if (channel === 'macos') {
    const out = await deps.run(['/usr/bin/osascript', '-e', `display notification "${msg}" with title "Watches"`], 10_000)
    return out.code === 0
      ? { ok: true, message: 'Sent a macOS desktop notification.' }
      : { ok: false, message: `macOS notification failed: ${firstLine(out.stderr || out.stdout)}` }
  }
  if (channel === 'slack') {
    const src = deps.exists(script()) ? script() : bundledScript()
    const draftDest = draft
      ? (String(draft.slackDmUser || '').trim() || String(draft.alertsChannel || '').trim())
      : ''
    if (draft && !draftDest) return { ok: false, message: 'Enter a Slack User ID or Alerts Channel ID before testing Slack.' }
    let env: Record<string, string> | undefined
    let tmpHome = ''
    let out: { code: number; stdout: string; stderr: string }
    try {
      if (draft) {
        const saved = await deps.readText(join(watchHome(), 'config.json'))
        let cfg: Record<string, unknown> = {}
        if (saved) { try { cfg = JSON.parse(saved) } catch { /* ignore */ } }
        const setOrDelete = (field: string, value: unknown) => {
          const v = typeof value === 'string' ? value.trim() : ''
          if (v) cfg[field] = v; else delete cfg[field]
        }
        setOrDelete('slack_dm_user', draft.slackDmUser)
        setOrDelete('alerts_channel', draft.alertsChannel)
        tmpHome = join(deps.tmp, 'watches-alert-test')
        try { mkdirSync(tmpHome, { recursive: true }) } catch { /* ignore */ }
        await deps.writeText(join(tmpHome, 'config.json'), JSON.stringify(cfg, null, 2) + '\n')
        env = { ...process.env, WATCH_HOME: tmpHome }
      }
      const code = [
        'import importlib.util, sys',
        'spec = importlib.util.spec_from_file_location("watch", sys.argv[1])',
        'm = importlib.util.module_from_spec(spec)',
        'spec.loader.exec_module(m)',
        'dest = sys.argv[3] or m.config().get("slack_dm_user") or m.config().get("alerts_channel") or None',
        'm.slack_dm(sys.argv[2], channel=dest, owner_routes=False)',
      ].join('\n')
      out = await python(['-c', code, src, msg, draftDest], 25_000, env ? { env } : undefined)
    } catch (err) {
      return { ok: false, message: `Slack alert failed: ${String(err instanceof Error ? err.message : err).slice(0, 160)}` }
    } finally {
      if (tmpHome) await deps.remove(join(tmpHome, 'config.json')).catch(() => undefined)
    }
    return out.code === 0
      ? { ok: true, message: 'Sent a test alert to Slack.' }
      : { ok: false, message: `Slack alert failed: ${firstLine(out.stderr || out.stdout)}` }
  }
  const field = channel === 'phone' ? 'phone_cmd' : 'notify_cmd'
  let argv: string[] = []
  if (draft) {
    const key = channel === 'phone' ? 'phoneCmd' : 'notifyCmd'
    const rawDraft = typeof draft[key] === 'string' ? String(draft[key]).trim() : ''
    if (!rawDraft) return { ok: false, message: `Enter a ${field} command before testing.` }
    try {
      const arr = JSON.parse(rawDraft)
      if (!Array.isArray(arr) || !arr.length || !arr.every(x => typeof x === 'string')) {
        return { ok: false, message: `${field} must be a JSON array of strings (e.g. ["/path/to/script", "arg"])` }
      }
      argv = arr
    } catch {
      return { ok: false, message: `${field} must be a valid JSON array of strings` }
    }
  } else {
    const raw = await deps.readText(join(watchHome(), 'config.json'))
    let cfg: Record<string, unknown> = {}
    if (raw) { try { cfg = JSON.parse(raw) } catch { /* ignore */ } }
    argv = Array.isArray(cfg[field]) ? (cfg[field] as string[]) : []
    if (!argv.length) return { ok: false, message: `Save a ${field} command first before testing.` }
  }
  const out = await deps.run([...argv, msg], 25_000)
  return out.code === 0
    ? { ok: true, message: `Sent test alert via ${field}.` }
    : { ok: false, message: `Test failed: ${firstLine(out.stderr || out.stdout)}` }
}

async function listTargets(orca: OrcaWorkerApi): Promise<{ targets: SessionTarget[] }> {
  const [wss, ctx, openAgents, recentSessions, cliAgentRes] = await Promise.all([
    workspaces(orca),
    orca.host.call('workspace.readContext', {}).catch(() => null),
    orca.host.call('agents.list', {}).then(r => r.agents).catch(() => []),
    orca.host.call('agent.listSessions', { limit: 25 }).then(r => r.sessions).catch(() => []),
    deps.run([ORCA_CLI[0], 'agent', 'list', '--json'], RUN_MS).catch(() => ({ code: -1, stdout: '', stderr: '' })),
  ])

  const wsById = new Map(wss.map(w => [w.id, w]))
  const wsNameOf = (wsId: string) => {
    const w = wsById.get(wsId)
    if (!w) return ''
    return w.project && w.project !== w.name ? `${w.project}/${w.name}` : w.name
  }
  const isBotWs = (w: Workspace | undefined) => !!w && (w.path.includes('/.orca/bots/') || (w.id.startsWith('folder:') && /\bbot\b/i.test(w.name)))

  // Map Orca tabId (from paneKey "<tabId>:<paneId>") by worktreeId+agent and by orcaSessionId
  const tabByKey = new Map<string, string>()
  const tabByOrcaSession = new Map<string, string>()
  // Orca does not say which chat holds a conversation, so a chat is matched by workspace, agent and title,
  // and only when nothing else there shares them: a watch must never wake the wrong chat.
  const byTitle = new Map<string, { chat: string; count: number }>()
  if (cliAgentRes.code === 0) {
    try {
      const parsed = JSON.parse(cliAgentRes.stdout) as { result?: { agents?: { orcaSessionId?: string; worktreeId?: string; agent?: string; paneKey?: string; kind?: string; title?: string }[] } }
      for (const item of parsed?.result?.agents ?? []) {
        if (item.title) {
          const key = JSON.stringify([item.worktreeId, item.agent, item.title])
          const chat = item.kind === 'chat' ? item.orcaSessionId ?? '' : ''
          byTitle.set(key, { chat, count: (byTitle.get(key)?.count ?? 0) + 1 })
        }
        const tabId = typeof item.paneKey === 'string' ? item.paneKey.split(':')[0] : ''
        if (!tabId) continue
        if (item.orcaSessionId) tabByOrcaSession.set(item.orcaSessionId, tabId)
        if (item.worktreeId) tabByKey.set(`${item.worktreeId}|${item.agent ?? ''}`, tabId)
      }
    } catch { /* ignore */ }
  }
  const tabIdFor = (wsId: string, terminalId: string, agent: string) =>
    (terminalId && tabByOrcaSession.get(terminalId)) || tabByKey.get(`${wsId}|${agent}`) || tabByKey.get(`${wsId}|`) || ''

  const chatFor = (wsId: string, agent: string, title: string | null | undefined): { chat?: string } => {
    const hit = title ? byTitle.get(JSON.stringify([wsId, agent, title])) : undefined
    return hit?.count === 1 && hit.chat ? { chat: hit.chat } : {}
  }

  const targets: SessionTarget[] = []
  const seen = new Set<string>()
  const addTarget = (t: SessionTarget) => {
    const key = t.sessionId ? `s:${t.sessionId}` : t.terminalId ? `t:${t.terminalId}` : `w:${t.workspaceId}`
    if (seen.has(key)) return
    seen.add(key)
    targets.push(t)
  }

  // 1. Currently active Orca workspace / session first
  const activeWsId = ctx?.workspaceId ?? ''
  const activeWs = activeWsId ? wsById.get(activeWsId) : undefined
  if (activeWs) {
    const activeTermIds = new Set((ctx?.terminals ?? []).map(t => t.id))
    const activeAgent = openAgents.find(a => a.terminalId && activeTermIds.has(a.terminalId))
      ?? (await orca.host.call('agents.list', { workspaceId: activeWs.id }).then(r => r.agents[0]).catch(() => undefined))
    const label = activeAgent?.title || wsNameOf(activeWs.id) || activeWs.name
    const agent = activeAgent?.agent || ''
    const termId = activeAgent?.terminalId ?? ''
    const tabId = tabIdFor(activeWs.id, termId, agent)
    addTarget({
      id: `current:${activeWs.id}`,
      label: clip(label, 52),
      detail: ['Current session', wsNameOf(activeWs.id), agent].filter(Boolean).join(' · '),
      workspaceId: activeWs.id,
      cwd: activeWs.path,
      terminalId: termId,
      sessionId: activeAgent?.sessionId ?? '',
      ...(tabId ? { tabId } : {}),
      ...chatFor(activeWs.id, agent, activeAgent?.title),
      agent,
      isCurrent: true,
      ...(isBotWs(activeWs) ? { isBot: true } : {}),
    })
  }

  // 2. Other open agent sessions across local workspaces (bots prioritized right after Current)
  const localWss = wss.filter(w => !w.hostId || w.hostId === 'local').sort((a, b) => Number(isBotWs(b)) - Number(isBotWs(a)))
  for (const ws of localWss) {
    const wsAgents = await orca.host.call('agents.list', { workspaceId: ws.id }).then(r => r.agents).catch(() => [])
    for (const a of wsAgents) {
      if (!a.sessionId && !a.terminalId) continue
      const name = wsNameOf(ws.id)
      const bot = isBotWs(ws)
      const termId = a.terminalId ?? ''
      const ag = a.agent ?? ''
      const tabId = tabIdFor(ws.id, termId, ag)
      addTarget({
        id: `open:${termId || a.sessionId}`,
        label: clip(a.title || name || ws.name, 52),
        detail: [bot ? 'Bot' : 'Open', name, ag].filter(Boolean).join(' · '),
        workspaceId: ws.id,
        cwd: ws.path,
        terminalId: termId,
        sessionId: a.sessionId ?? '',
        ...(tabId ? { tabId } : {}),
        ...chatFor(ws.id, ag, a.title),
        agent: ag,
        isCurrent: false,
        ...(bot ? { isBot: true } : {}),
      })
    }
  }

  // 3. Recent sessions from Orca history
  for (const s of recentSessions) {
    const ws = s.workspaceId ? wsById.get(s.workspaceId) : undefined
    if (!ws || (ws.hostId && ws.hostId !== 'local')) continue
    const name = wsNameOf(ws.id)
    const bot = isBotWs(ws)
    const ag = s.agent || ''
    const tabId = tabIdFor(ws.id, '', ag)
    addTarget({
      id: `hist:${s.sessionId}`,
      label: clip(s.title || name || ws.name, 52),
      detail: [bot ? 'Bot' : (s.running ? 'Open' : 'Recent'), name, ag].filter(Boolean).join(' · '),
      workspaceId: ws.id,
      cwd: ws.path,
      terminalId: '',
      sessionId: s.sessionId,
      ...(tabId ? { tabId } : {}),
      agent: ag,
      isCurrent: false,
      ...(bot ? { isBot: true } : {}),
    })
  }

  return { targets }
}

async function reassignWatch(
  orca: OrcaWorkerApi,
  input: { id: string; workspaceId: string; cwd: string; terminalId: string; sessionId: string; agent: string; chat?: string },
): Promise<Outcome> {
  const r = row(input.id)
  if (!r || !ID.test(input.id)) return { ok: false, message: 'That watch is no longer in the list.' }
  const args = [
    deps.exists(script()) ? script() : bundledScript(),
    'reassign',
    input.id,
    '--cwd', input.cwd || '',
    '--worktree', input.workspaceId || '',
    '--terminal', input.chat ? '' : input.terminalId || '',
    '--agent', input.agent || '',
    '--session-id', input.sessionId || '',
    ...(input.chat ? ['--chat', input.chat] : []),
  ]
  let out = await python(args, RUN_MS)
  // If installed watch.py is older and lacks `reassign`, fall back to bundled engine/watch.py
  if (out.code !== 0 && /invalid choice: 'reassign'/i.test(out.stderr) && deps.exists(bundledScript())) {
    args[0] = bundledScript()
    out = await python(args, RUN_MS)
  }
  if (out.code !== 0) {
    return { ok: false, message: `Could not switch session: ${firstLine(out.stderr || out.stdout)}` }
  }
  await refresh(orca, true)
  return { ok: true, message: /^NOT WOKEN/m.test(out.stdout)
    ? 'Switched. That session will not be woken when the watch changes; you get a write-up instead. To have a chat woken, ask it to take over this watch.'
    : 'Switched watch to the selected session.' }
}

/** The status bar press: show this plugin's panel (not just toggle the sidebar). The worker API has
 *  no "open my panel" call, so this asks Orca's own CLI, which does exactly that. */
const ORCA_CLI = ['/Applications/Orca.app/Contents/Resources/bin/orca']
async function showPanel(): Promise<{ shown: boolean }> {
  for (const cli of ORCA_CLI) {
    const list = await deps.run([cli, 'plugin', 'list', '--json'], RUN_MS)
    if (list.code !== 0) continue
    let key = ''
    try {
      const plugins = (JSON.parse(list.stdout)?.result?.plugins ?? []) as { pluginKey?: string }[]
      key = plugins.map(p => p.pluginKey ?? '').find(k => /^[A-Za-z0-9_.-]+\.watches$/.test(k)) ?? ''
    } catch { /* fall through */ }
    if (!key) continue
    const r = await deps.run([cli, 'plugin', 'open', key, '--panel', 'watches', '--json'], RUN_MS)
    return { shown: r.code === 0 }
  }
  return { shown: false }
}

// ------------------------------------------------------------------------------- wiring

let timer: ReturnType<typeof setInterval> | null = null
let unwatch: (() => void) | null = null
let debounce: ReturnType<typeof setTimeout> | null = null

export default function activate(orca: OrcaWorkerApi): void {
  generation++
  orca.panels.handle('watches.list', async input => (input?.fresh || !last.readAt ? refresh(orca, true, !!input?.fresh) : last))
  orca.panels.handle('watches.detail', async ({ id }) => detail(id))
  /** Do it, then copy the choices to the backup. */
  const kept = async <T>(work: () => Promise<T>): Promise<T> => {
    await ready
    const out = await work()
    await backup(orca)
    return out
  }
  orca.panels.handle('watches.stop', async ({ id }) => {
    const o = await stop(id)
    await refresh(orca, true)
    return o
  })
  orca.panels.handle('watches.setAlert', async ({ id, level }) => {
    const o = await setAlert(id, level)
    await refresh(orca, true)
    return o
  })
  orca.panels.handle('watches.open', async ({ id }) => open(orca, id))
  orca.panels.handle('watches.saveCard', async ({ id, text }) => saveCard(id, text))
  orca.panels.handle('watches.revise', async ({ id }) => revise(orca, id))
  orca.panels.handle('watches.rename', async ({ id, title }) => kept(() => rename(orca, id, title)))
  orca.panels.handle('watches.getSettings', async () => getSettings(orca))
  orca.panels.handle('watches.saveSettings', async patch => kept(() => saveSettings(orca, patch)))
  orca.panels.handle('watches.saveTools', async input => kept(() => saveTools(orca, input)))
  orca.panels.handle('watches.setHidden', async input => kept(() => setHidden(orca, input)))
  orca.panels.handle('watches.addMailbox', async input => kept(() => addMailbox(orca, input)))
  orca.panels.handle('watches.removeMailbox', async input => kept(() => removeMailbox(orca, input)))
  orca.panels.handle('watches.listMailAccounts', async () => listMailAccounts())
  orca.panels.handle('watches.setIcon', async input => kept(() => setIcon(orca, input)))
  orca.panels.handle('watches.setupKey', async input => kept(() => setupKey(orca, input)))
  orca.panels.handle('watches.setupCustomKey', async input => kept(() => setupCustomKeyInternal(orca, input.toolName, input.keyName, input.secret)))
  orca.panels.handle('watches.saveConnector', async input => kept(() => saveConnector(orca, input)))
  orca.panels.handle('watches.removeConnector', async input => kept(() => removeConnector(orca, input)))
  orca.panels.handle('watches.setupWithAgent', async input => setupWithAgent(orca, input))
  orca.panels.handle('watches.installDaemon', async () => installDaemon(orca))
  orca.panels.handle('watches.uninstallDaemon', async () => uninstallDaemon(orca))
  orca.panels.handle('watches.checkSources', async () => checkSources())
  orca.panels.handle('watches.saveEngineConfig', async patch => saveEngineConfig(patch))
  orca.panels.handle('watches.testAlert', async ({ channel, draft }) => testAlert(channel, draft))
  orca.panels.handle('watches.listTargets', async () => listTargets(orca))
  orca.panels.handle('watches.reassign', async input => reassignWatch(orca, input))
  orca.panels.handle('watches.markSeen', async () => markSeen(orca))
  orca.panels.handle('watches.getAppleTools', async () => getAppleTools())

  orca.commands.register('watches.show', async () => showPanel())

  // The hidden list lives in storage; the status bar count leaves hidden watches out.
  orca.storage.onDidChange?.(({ key }) => {
    if (key === 'hidden') {
      void statusBar(orca, last)
      void ready.then(() => backup(orca))
    } else if (key === 'listDisplay' || key === 'groupBy' || key === 'sort' || key === 'pinned') {
      void ready.then(() => backup(orca))
    }
  })

  ready = restoreBackup(orca).then(() => loadSummaryState(orca)).then(retryFailedSummaries)
  // An install with choices but no backup yet gets one now.
  void ready.then(async () => { if (!(await deps.readText(backupPath()))) await backup(orca) })
  void refresh(orca, true)
  // Posts every tick, changed or not, so the panel's "checked 5m ago" times stay current.
  timer = setInterval(() => void refresh(orca, true), REFRESH_MS)
  // Never keep a process alive just for the refresh (tests, a stopping worker).
  ;(timer as { unref?: () => void }).unref?.()
  listen(orca)
}

/** Refresh when a watch file changes. Set again after an install, which is when the folder first appears. */
function listen(orca: OrcaWorkerApi): void {
  unwatch?.()
  unwatch = deps.watchDir(join(watchHome(), 'watches'), () => {
    if (debounce) clearTimeout(debounce)
    debounce = setTimeout(() => void refresh(orca), 1500)
  })
}

export function deactivate(): void {
  generation++
  summarizing = false
  if (timer) clearInterval(timer)
  if (debounce) clearTimeout(debounce)
  unwatch?.()
  timer = null
  debounce = null
  unwatch = null
  last = emptyBoard()
  watcherSeen = null
  lastJson = ''
}
