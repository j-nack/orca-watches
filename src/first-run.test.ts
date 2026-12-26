// First run, watcher state, honest rows and refused saves. The machine is swapped out: nothing real is read or changed.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { FIXTURE_ROWS, WORKSPACES } from './fixtures'

const HOME = '/home/test/.claude/watch'
const ENGINE = `${HOME}/bin/watch.py`
const CONFIG = `${HOME}/config.json`
const LABEL = 'com.j-nack.orca-watches'
const PLIST = `/home/test/Library/LaunchAgents/${LABEL}.plist`

interface Opts {
  engine?: boolean; job?: string; plist?: boolean; tools?: boolean; bundle?: Record<string, string>
  files?: Record<string, string>; rows?: unknown[]; mailTest?: string; savedKeys?: string[]; mcp?: unknown[]; writeFails?: boolean
}

/** A Mac in one state: which engine is there, which job runs, what Apple's tools say. */
function mac(o: Opts = {}) {
  const runs: string[][] = []
  const files: Record<string, string> = { ...(o.engine === false ? {} : { [ENGINE]: 'def custom_is_phone(cfg): pass' }), ...o.files }
  const watched: string[] = []
  const state = { ...o }
  main.useDeps({
    home: '/home/test', tmp: '/tmp/test',
    exists: p => p in files || (p === PLIST && !!state.plist) || (p.endsWith('/engine/watch.py') && !p.startsWith('/home/test')),
    readText: async p => files[p] ?? (p.startsWith('/home/test') ? null : state.bundle?.[p.split('/').pop()!] ?? null),
    writeText: async (p, t) => { if (state.writeFails) throw new Error('disk full'); files[p] = t },
    remove: async p => { delete files[p] },
    append: async () => undefined,
    listDir: () => [],
    watchDir: p => { watched.push(p); return () => undefined },
    run: async argv => {
      runs.push(argv)
      const out = (stdout = '', code = 0, stderr = '') => ({ code, stdout, stderr })
      if (argv[0] === '/usr/bin/xcode-select' && argv[1] === '-p') return state.tools === false ? out('', 2, 'xcode-select: error: unable to get active developer directory') : out('/Library/Developer/CommandLineTools')
      if (argv[0] === '/bin/launchctl') return argv[2] === state.job ? out() : out('', 113)
      if (argv[0] === '/usr/bin/security' && argv[1] === 'find-generic-password') return out('', state.savedKeys?.includes(argv.at(-1)!) ? 0 : 44)
      if (argv[1] === 'mcp') return out(JSON.stringify({ result: { servers: state.mcp ?? [] } }))
      if (argv[2] === 'list') return ENGINE in files ? out(JSON.stringify(state.rows ?? FIXTURE_ROWS)) : out('', 2, "can't open file")
      if (argv[2] === 'install') { files[ENGINE] = state.bundle?.['watch.py'] ?? 'def custom_is_phone(cfg): pass'; state.job = LABEL; state.plist = true; return out('INSTALLED\n') }
      if (argv[2] === 'uninstall') { state.job = ''; state.plist = false; return out('Background watcher stopped and removed.\n') }
      if (argv[3] === 'mail-test') return state.mailTest ? out(state.mailTest, 1) : out('PASS')
      if (argv[3] === 'status') return out((state.savedKeys ?? []).map(k => `SAVED  key (${k}), 9 characters`).join('\n'))
      return out()
    },
  })
  return { runs, files, watched, state, config: () => JSON.parse(files[CONFIG] ?? '{}') }
}

const host = (storage: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => mockHost({
  results: { 'workspace.list': { workspaces: WORKSPACES, truncated: false }, 'statusBar.update': { ok: true }, ...extra }, storage,
} as never)

const barText = (w: { host: { callsOf(m: string): unknown[] } }) => (w.host.callsOf('statusBar.update').at(-1) as { text: string }).text

test('before the watcher is installed the list is empty with no error, and Python is never started', async () => {
  const m = mac({ engine: false })
  const w = await mountWorker(main, { host: host() })
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.error, '')
  assert.deepEqual(b.rows, [])
  assert.equal(b.watcher.state, 'none')
  assert.equal(b.needsTools, false)
  assert.equal(b.guide, `${HOME}/bin/INSTRUCTIONS.md`)
  assert.equal(m.runs.filter(r => r[0] === '/usr/bin/python3').length, 0)
  await w.deactivate()
})

test('the board says whether the watcher runs, is off, or runs an older copy than this plugin has', async () => {
  const at = async (o: Opts) => {
    mac(o)
    const w = await mountWorker(main, { host: host() })
    const b = await w.request('watches.list', { fresh: true })
    await w.deactivate()
    return [b.watcher.state, b.watcher.outdated]
  }
  assert.deepEqual(await at({ job: LABEL }), ['on', false])
  assert.deepEqual(await at({}), ['off', false])
  assert.deepEqual(await at({ job: 'com.vaulta.watch' }), ['on', true])
  assert.deepEqual(await at({ job: LABEL, bundle: { 'watch.py': 'newer' } }), ['on', true])
  assert.deepEqual(await at({ job: LABEL, bundle: { 'watch.py': 'def custom_is_phone(cfg): pass' } }), ['on', false])
  assert.deepEqual(await at({ job: LABEL, bundle: { 'watch.py': 'def custom_is_phone(cfg): pass', 'INSTRUCTIONS.md': 'new guide' } }), ['on', true])
  // A connector list the person may have edited is not a reason to nag.
  assert.deepEqual(await at({ job: LABEL, bundle: { 'watch.py': 'def custom_is_phone(cfg): pass', 'pickup_tools.json': '{}' } }), ['on', false])
})

test('installing turns the board on, clears the update notice and listens to the new watch folder', async () => {
  const m = mac({ engine: false, bundle: { 'watch.py': 'v2' } })
  const w = await mountWorker(main, { host: host() })
  await w.request('watches.list', { fresh: true })
  const before = m.watched.length
  assert.equal((await w.request('watches.installDaemon', {})).ok, true)
  assert.ok(m.watched.length > before)
  const b = await w.request('watches.list', {})
  assert.deepEqual([b.watcher.state, b.watcher.outdated], ['on', false])
  await w.deactivate()
})

test('a Mac without the Apple command line tools is told so before anything starts Python', async () => {
  const m = mac({ engine: false, tools: false })
  const w = await mountWorker(main, { host: host() })
  assert.equal((await w.request('watches.list', { fresh: true })).needsTools, true)
  await w.request('watches.getSettings', {})
  const o = await w.request('watches.installDaemon', {})
  assert.equal(o.ok, false)
  assert.match(o.message, /free Apple add-on/)
  assert.equal((await w.request('watches.addMailbox', { address: 'me@gmail.com', via: 'imap', secret: 'x' })).ok, false)
  assert.equal(m.runs.filter(r => r[0] === '/usr/bin/python3').length, 0)
  assert.equal((await w.request('watches.getAppleTools', {})).ok, true)
  assert.deepEqual(m.runs.filter(r => r[1] === '--install'), [['/usr/bin/xcode-select', '--install']])
  await w.deactivate()
})

test('a new inbox is ticked for agents; adding it again respects an untick', async () => {
  const m = mac({ engine: false })
  const w = await mountWorker(main, { host: host() })
  const add = () => w.request('watches.addMailbox', { address: 'Me@Gmail.com', via: 'imap', secret: 'abcd efgh' })
  const o = await add()
  assert.equal(o.message, 'Connected me@gmail.com. Agents can now watch it. Turn on the background watcher to start.')
  assert.deepEqual(m.config().watch_allowed_tools, ['gmail'])
  assert.deepEqual(m.config().watch_allowed_sub_items, { gmail: ['inbox:me@gmail.com'] })
  const b = await w.request('watches.list', { fresh: true })
  assert.deepEqual(b.enabledTools, ['gmail'])
  assert.equal(b.connected, 'me@gmail.com')

  await w.request('watches.saveTools', { enabledTools: [], enabledSubItems: { gmail: [] } })
  assert.equal((await add()).ok, true)
  assert.deepEqual(m.config().watch_allowed_tools, [])

  await w.request('watches.saveTools', { enabledTools: ['gmail'], enabledSubItems: { gmail: ['inbox:me@gmail.com'] } })
  await w.request('watches.removeMailbox', { address: 'me@gmail.com' })
  assert.deepEqual(m.config().watch_allowed_sub_items, { gmail: [] })
  await w.deactivate()
})

test('a first key or connector is ticked for agents; replacing one is not', async () => {
  const m = mac({ job: LABEL })
  const w = await mountWorker(main, { host: host() })
  assert.equal((await w.request('watches.setupKey', { keyName: 'CLICKUP_API_TOKEN', secret: 'k1' })).ok, true)
  assert.equal((await w.request('watches.setupKey', { keyName: 'WATCH_SLACK_READ_TOKEN', secret: 'k2' })).ok, true)
  assert.equal((await w.request('watches.setupKey', { keyName: 'ALERT_BOT_TOKEN', secret: 'k3' })).ok, true)
  assert.deepEqual(m.config().watch_allowed_tools, ['clickup', 'slack'])
  const c = await w.request('watches.saveConnector', { toolName: 'Status page', url: 'https://status.example.com/api' })
  assert.equal(c.message, 'Saved Status page. Agents can now watch it.')
  assert.deepEqual(m.config().watch_allowed_tools, ['clickup', 'slack', 'custom:status-page'])

  m.state.savedKeys = ['CLICKUP_API_TOKEN']
  await w.request('watches.saveTools', { enabledTools: [], enabledSubItems: {} })
  await w.request('watches.setupKey', { keyName: 'CLICKUP_API_TOKEN', secret: 'k4' })
  await w.request('watches.saveConnector', { toolName: 'Status page', url: 'https://status.example.com/v2' })
  assert.deepEqual(m.config().watch_allowed_tools, [])
  await w.deactivate()
})

test('a refused app password is explained in plain words', async () => {
  mac({ job: LABEL, mailTest: "FAIL  imap.gmail.com refused the sign-in for me@gmail.com; check the app password (b'[AUTHENTICATIONFAILED] Invalid credentials')" })
  const w = await mountWorker(main, { host: host() })
  const o = await w.request('watches.addMailbox', { address: 'me@gmail.com', via: 'imap', secret: 'wrong' })
  assert.equal(o.message, 'Gmail did not accept that password. Use an app password, not your normal one. Nothing was saved.')
  await w.deactivate()
})

test('ticks that cannot be written are refused and nothing changes', async () => {
  const m = mac({ job: LABEL })
  const w = await mountWorker(main, { host: host() })
  await w.request('watches.saveTools', { enabledTools: ['command'], enabledSubItems: {} })
  m.state.writeFails = true
  const o = await w.request('watches.saveTools', { enabledTools: ['command', 'gmail'], enabledSubItems: {} })
  assert.equal(o.ok, false)
  assert.equal(o.message, 'Could not save your sources. Nothing was changed.')
  assert.deepEqual((await w.request('watches.list', { fresh: true })).enabledTools, ['command'])
  await w.deactivate()
})

test('a damaged settings file is never overwritten, and Settings says where it is', async () => {
  const damaged = '{"mail_accounts": {"me@x.com": {}},, }'
  const m = mac({ job: LABEL, files: { [CONFIG]: damaged } })
  const w = await mountWorker(main, { host: host() })
  assert.equal((await w.request('watches.getSettings', {})).damagedConfig, CONFIG)
  for (const o of [
    await w.request('watches.saveEngineConfig', { macosNotify: false }),
    await w.request('watches.saveTools', { enabledTools: ['gmail'], enabledSubItems: {} }),
    await w.request('watches.addMailbox', { address: 'me@gmail.com', via: 'imap', secret: 'x' }),
  ]) {
    assert.equal(o.ok, false)
    assert.equal(o.message, `Your settings file is damaged, so nothing can be saved. Ask an agent to repair ${CONFIG}.`)
  }
  assert.equal(m.files[CONFIG], damaged)
  await w.deactivate()
  mac({ job: LABEL })
  const ok = await mountWorker(main, { host: host() })
  assert.equal((await ok.request('watches.getSettings', {})).damagedConfig, '')
  await ok.deactivate()
})

const needing = (over: Record<string, unknown> = {}) => FIXTURE_ROWS.map(r => (r.id === 'd4e5f6a7'
  ? { ...r, needs: 'Approve the reply to Pat', report_at: 1000, outcome: 'needs', last_ok: 900, wake_failed: '', ...over } : r))

test('rows carry what became of the watch, and Done lasts until the chat asks again', async () => {
  const m = mac({ job: LABEL, rows: needing() })
  const w = await mountWorker(main, { host: host() })
  const row = async () => (await w.request('watches.list', { fresh: true })).rows.find(r => r.id === 'd4e5f6a7')!
  const r = await row()
  assert.deepEqual([r.outcome, r.reportAt, r.lastOk, r.done], ['needs', 1000, 900, false])
  assert.equal(barText(w), '1 needs you · 3 waiting')

  assert.equal((await w.request('watches.markDone', { id: 'd4e5f6a7' })).ok, true)
  assert.equal((await row()).done, true)
  assert.match(barText(w), /^3 waiting/)

  m.state.rows = needing({ report_at: 2000 })
  assert.equal((await row()).done, false)
  assert.equal((await w.request('watches.markDone', { id: 'a1b2c3d4' })).ok, false) // nothing to finish there
  await w.deactivate()
})

test('hidden watches do not count as needing the person, and compact stays short', async () => {
  mac({ job: LABEL, rows: needing() })
  let w = await mountWorker(main, { host: host({ panelSettings: { statusBarFormat: 'compact' } }) })
  await w.request('watches.list', { fresh: true })
  assert.equal(barText(w), '1 needs you · 3')
  await w.deactivate()
  mac({ job: LABEL, rows: needing() })
  w = await mountWorker(main, { host: host({ hidden: ['d4e5f6a7'] }) })
  await w.request('watches.list', { fresh: true })
  assert.match(barText(w), /^3 waiting/)
  await w.deactivate()
})

test('write-up menus never load a saved choice that cannot write', async () => {
  mac({ job: LABEL, files: { [CONFIG]: JSON.stringify({ pickup_model: 'custom', pickup_backup_model: 'off' }) } })
  const w = await mountWorker(main, { host: host() })
  const e = (await w.request('watches.getSettings', {})).engineConfig
  assert.deepEqual([e.pickupModel, e.pickupBackupModel], ['sonnet', 'none'])
  await w.deactivate()
})

test('after an uninstall Settings says off and has nothing left to uninstall', async () => {
  mac({ job: LABEL, plist: true })
  const w = await mountWorker(main, { host: host() })
  assert.equal((await w.request('watches.getSettings', {})).daemon.job, true)
  await w.request('watches.uninstallDaemon', {})
  const d = (await w.request('watches.getSettings', {})).daemon
  assert.deepEqual([d.running, d.job, d.installed], [false, false, true])
  assert.match(d.summary, /Nothing is checking your watches/)
  await w.deactivate()
})

test('guided setup points the agent at a script that exists before the install', async () => {
  mac({ engine: false })
  const w = await mountWorker(main, { host: host({}, { 'workspace.readContext': { workspaceId: 'ws-ops' }, 'agent.launch': { terminalId: 't' }, 'terminal.focus': { focused: true } }) })
  await w.request('watches.setupWithAgent', { toolId: 'slack', toolName: 'Slack' })
  const { prompt } = w.host.callsOf('agent.launch')[0] as { prompt: string }
  assert.ok(!prompt.includes(ENGINE))
  assert.match(prompt, /engine\/watch\.py/)
  await w.deactivate()
})

test('sources: email is first, scripts are last, and Slack has its own key button', async () => {
  mac({ job: LABEL })
  const w = await mountWorker(main, { host: host() })
  const tools = (await w.request('watches.getSettings', {})).tools.filter(t => t.kind === 'builtin')
  assert.equal(tools[0].id, 'gmail')
  assert.equal(tools.at(-1)!.id, 'command')
  const slack = tools.find(t => t.id === 'slack')!
  assert.deepEqual([slack.keyName, slack.hasKey], ['WATCH_SLACK_READ_TOKEN', false])
  await w.deactivate()
})

test('a local connector only Orca knows is not offered for background watching', async () => {
  const mcp = [{ name: 'notes', transport: 'command' }, { name: 'files', transport: 'command' }]
  mac({ job: LABEL, mcp, files: { '/home/test/.claude.json': JSON.stringify({ mcpServers: { files: { command: 'x' } } }) } })
  const w = await mountWorker(main, { host: host() })
  const tools = (await w.request('watches.getSettings', {})).tools
  assert.equal(tools.find(t => t.id === 'mcp:files')!.status, 'local-mcp')
  assert.equal(tools.find(t => t.id === 'mcp:notes')!.status, 'online-only')
  assert.match(tools.find(t => t.id === 'mcp:notes')!.statusNote, /Add it to Claude Code/)
  await w.deactivate()
})

test('the health-check key can be saved, but not as a watched address', async () => {
  mac({ job: LABEL })
  const w = await mountWorker(main, { host: host() })
  assert.equal((await w.request('watches.saveConnector', { toolName: 'Healthchecks', keyName: 'HEALTHCHECKS_IO_API_KEY', secret: 'k' })).ok, true)
  assert.equal((await w.request('watches.saveConnector', { toolName: 'Other', url: 'https://x.example.com', keyName: 'HEALTHCHECKS_IO_API_KEY', secret: 'k' })).ok, false)
  await w.deactivate()
})

test('a backup model, an abbreviation, or switching off and on again rewrites no summary', async () => {
  let written = 0
  mac({ job: LABEL, rows: [FIXTURE_ROWS[0]] })
  const files: Record<string, string> = { [ENGINE]: 'def custom_is_phone(cfg): pass' }
  main.useDeps({
    home: '/home/test', tmp: '/tmp/test', listDir: () => [], watchDir: () => () => undefined,
    exists: p => p === ENGINE || p === '/home/test/.local/bin/claude' || p === '/home/test/.local/bin/codex',
    readText: async p => files[p] ?? null, writeText: async (p, t) => { files[p] = t }, remove: async () => undefined, append: async () => undefined,
    run: async argv => {
      if (argv[2] === 'list') return { code: 0, stdout: JSON.stringify([FIXTURE_ROWS[0]]), stderr: '' }
      if (/\/(claude|codex)$/.test(argv[0]) && argv.some(a => /JSON/.test(a))) { written++; return { code: 0, stdout: JSON.stringify({ title: 'Gate quote from Acme Supply', waiting: 'Reply from Sam', onFire: [], changed: '' }), stderr: '' } }
      return { code: 0, stdout: '', stderr: '' }
    },
  })
  const w = await mountWorker(main, { host: host({ panelSettings: { summarizer: 'haiku' }, legacySettingsMigrated: true }) })
  const title = async () => (await w.request('watches.list', { fresh: true })).rows[0].summary?.title
  const settle = async () => { for (let i = 0; i < 60; i++) { await w.request('watches.list', { fresh: true }); await new Promise(r => setTimeout(r, 5)) } }
  await settle()
  const first = written
  assert.ok(first > 0, 'the summary was written once')
  await w.request('watches.saveSettings', { summarizerBackup: 'codex-luna' }); await settle()
  await w.request('watches.saveSettings', { abbreviations: 'Acme Supply=Acme' }); await settle()
  assert.equal(await title(), 'Gate quote from Acme')
  await w.request('watches.saveSettings', { summarizer: 'off' }); await settle()
  assert.equal((await w.request('watches.list', { fresh: true })).summariesOff, true)
  await w.request('watches.saveSettings', { summarizer: 'haiku' }); await settle()
  assert.equal(written, first)
  await w.deactivate()
})

test("a connector's key can be replaced without removing the connector", async () => {
  const tool = { id: 'custom:linear', name: 'Linear', keyName: 'LINEAR_API_KEY', url: 'https://api.example.com/issues', header: 'Authorization', prefix: 'Bearer ', icon: '' }
  mac({ job: LABEL })
  const w = await mountWorker(main, { host: host({ customApiTools: [tool] }) })
  const o = await w.request('watches.setupKey', { keyName: 'LINEAR_API_KEY', secret: 'example-new-value' })
  assert.equal(o.ok, true, o.message)
  await w.deactivate()
})

test('with an older watcher, Done still ends only the request it was clicked on', async () => {
  const record = (at: number) => JSON.stringify({ report: { at, needs: 'x' } })
  const file = `${HOME}/watches/d4e5f6a7.json`
  const m = mac({ job: LABEL, rows: needing({ report_at: undefined }), files: { [file]: record(1000) } })
  const w = await mountWorker(main, { host: host() })
  const done = async () => (await w.request('watches.list', { fresh: true })).rows.find(r => r.id === 'd4e5f6a7')!.done
  await done()
  await w.request('watches.markDone', { id: 'd4e5f6a7' })
  assert.equal(await done(), true)
  m.state.rows = needing({ report_at: 1000 })       // the watcher is updated: still the same request
  assert.equal(await done(), true)
  m.state.rows = needing({ report_at: undefined }); m.files[file] = record(2000)
  assert.equal(await done(), false)
  await w.deactivate()
})
