// Runs src/worker.ts over a mock host with the machine swapped out: nothing real is read or changed.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { FIXTURE_ROWS, WORKSPACES } from './fixtures'

function fakeMachine(files: Record<string, string> = {}) {
  const runs: string[][] = []
  const runInputs: Array<{ argv: string[]; input?: string }> = []
  const written: Record<string, string> = {}
  main.useDeps({
    home: '/home/test',
    tmp: '/tmp/test',
    run: async (argv, _timeout, opts) => {
      runs.push(argv)
      runInputs.push({ argv, input: opts?.input })
      if (argv[1] === 'plugin' && argv[2] === 'list') return { code: 0, stdout: JSON.stringify({ ok: true, result: { plugins: [{ pluginKey: 'other.thing' }, { pluginKey: 'local.watches' }] } }), stderr: '' }
      if (argv[2] === 'list') return { code: 0, stdout: JSON.stringify(FIXTURE_ROWS), stderr: '' }
      if (argv[2] === 'edit-card') return { code: 0, stdout: 'saved\nCARD PROBLEM: the reply has a link\n', stderr: '' }
      return { code: 0, stdout: '', stderr: '' }
    },
    readText: async p => files[p] ?? written[p] ?? null,
    writeText: async (p, t) => { written[p] = t },
    remove: async p => { delete written[p] },
    append: async (p, t) => { written[p] = (written[p] ?? '') + t },
    watchDir: () => () => undefined,
    listDir: () => [],
    exists: () => false, // no claude on the fake machine: summaries are skipped
  })
  return { runs, runInputs, written }
}

const host = (extra: Record<string, unknown> = {}) =>
  mockHost({
    results: {
      'workspace.list': { workspaces: WORKSPACES, truncated: false },
      'statusBar.update': { ok: true },
      ...extra,
    },
  })

test('lists the watches with their workspace and buckets, and keeps the baseline out', async () => {
  fakeMachine({ '/home/test/.claude/watch/watches/a1b2c3d4.json': JSON.stringify({ baseline: { secret: 'tenant text' }, session_id: 'sess-1234-abcd', orca: { agent: 'codex' } }) })
  const w = await mountWorker(main, { host: host() })
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows.length, FIXTURE_ROWS.length)
  const a = b.rows.find(r => r.id === 'a1b2c3d4')!
  assert.equal(a.bucket, 'waiting')
  assert.equal(a.workspaceId, 'ws-ops')
  assert.equal(a.workspaceName, 'ops/main')
  assert.deepEqual(a.sessionIds, ['sess-1234-abcd'])
  assert.equal(a.agent, 'codex')
  assert.ok(!JSON.stringify(b).includes('tenant text'))
  assert.equal(b.rows.find(r => r.id === 'c3d4e5f6')!.workspaceId, '')
  assert.equal(b.rows.find(r => r.id === 'd4e5f6a7')!.bucket, 'changed')
  assert.equal(b.rows.find(r => r.id === 'a7b8c9d0')!.bucket, 'ended')
  const bar = w.host.callsOf('statusBar.update').at(-1) as { text: string; tone: string }
  assert.match(bar.text, /^3 waiting/)
  assert.equal(bar.tone, 'danger') // one watch cannot read its tool
  await w.deactivate()
})

test('hidden watches leave the status bar count', async () => {
  fakeMachine()
  const h = host()
  const w = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': { workspaces: WORKSPACES, truncated: false }, 'statusBar.update': { ok: true } }, storage: { hidden: ['a1b2c3d4'] } }) })
  await w.request('watches.list', { fresh: true })
  const bar = w.host.callsOf('statusBar.update').at(-1) as { text: string }
  assert.match(bar.text, /^2 waiting/)
  void h
  await w.deactivate()
})

test('stop runs the watch tool only for a waiting watch', async () => {
  const m = fakeMachine()
  const w = await mountWorker(main, { host: host() })
  await w.request('watches.list', { fresh: true })
  const refused = await w.request('watches.stop', { id: 'd4e5f6a7' })
  assert.equal(refused.ok, false)
  const ok = await w.request('watches.stop', { id: 'a1b2c3d4' })
  assert.equal(ok.ok, true)
  assert.deepEqual(m.runs.filter(r => r[2] === 'stop'), [['/usr/bin/python3', '/home/test/.claude/watch/bin/watch.py', 'stop', 'a1b2c3d4']])
  await w.deactivate()
})

test('open session resumes the agent from Orca history, then falls back to the workspace', async () => {
  fakeMachine({ '/home/test/.claude/watch/watches/a1b2c3d4.json': JSON.stringify({ session_id: 'sess-1234-abcd' }) })
  const w = await mountWorker(main, {
    host: host({
      'agent.listSessions': { sessions: [{ sessionId: 'sess-1234-abcd', agent: 'claude', title: 't', workspaceId: 'ws-ops', hostId: 'local', branch: null, createdAt: null, updatedAt: 1, messageCount: 1, totalTokens: 1, running: false }], truncated: false },
      'agent.resume': { terminalId: 'term-new', started: true },
      'terminal.focus': { focused: true },
      'workspace.open': { opened: true },
    }),
  })
  await w.request('watches.list', { fresh: true })
  const o = await w.request('watches.open', { id: 'a1b2c3d4' })
  assert.equal(o.ok, true)
  assert.deepEqual(w.host.callsOf('agent.resume')[0], { workspaceId: 'ws-ops', agent: 'claude', sessionId: 'sess-1234-abcd' })
  assert.deepEqual(w.host.callsOf('terminal.focus').at(-1), { terminalId: 'term-new' })

  const o2 = await w.request('watches.open', { id: 'd4e5f6a7' }) // no session recorded
  assert.equal(o2.ok, true)
  assert.match(o2.message, /workspace/)
  assert.deepEqual(w.host.callsOf('workspace.open').at(-1), { workspaceId: 'ws-ops' })

  const o3 = await w.request('watches.open', { id: 'c3d4e5f6' }) // not an Orca workspace
  assert.equal(o3.ok, false)
  await w.deactivate()
})

test('open session pins to rec.orca.worktree when multiple workspaces share a folder and recovers after terminal handle changes', async () => {
  const sharedWorkspaces = [
    ...WORKSPACES,
    { id: 'ws-ops-cubby', kind: 'worktree', name: 'cubby-calls', project: 'ops', path: '/Users/test/ops', branch: null, hostId: 'local' },
  ]
  fakeMachine({
    '/home/test/.claude/watch/watches/a1b2c3d4.json': JSON.stringify({
      session_id: 'sess-cubby-1',
      orca: { terminal: 'term_stale_handle', worktree: 'ws-ops-cubby', agent: 'claude' },
    }),
  })
  const w = await mountWorker(main, {
    host: mockHost({
      results: {
        'workspace.list': { workspaces: sharedWorkspaces, truncated: false },
        'statusBar.update': { ok: true },
        'terminal.focus': (p: { terminalId: string }) => ({ focused: p.terminalId === 'term_live_cubby' }),
        'agents.list': (p: { workspaceId?: string }) => ({
          agents: p.workspaceId === 'ws-ops-cubby'
            ? [{ terminalId: 'term_live_cubby', title: 'Cubby', agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: 'sess-cubby-1' }]
            : [],
        }),
        'agent.listSessions': { sessions: [], truncated: false },
        'workspace.open': { opened: true },
      },
    }),
  })
  const b = await w.request('watches.list', { fresh: true })
  const row = b.rows.find(r => r.id === 'a1b2c3d4')!
  assert.equal(row.workspaceId, 'ws-ops-cubby')

  const o = await w.request('watches.open', { id: 'a1b2c3d4' })
  assert.equal(o.ok, true)
  assert.equal(o.message, 'Showed the session that started it.')
  assert.deepEqual(w.host.callsOf('terminal.focus').at(-1), { terminalId: 'term_live_cubby' })
  await w.deactivate()
})

test('open session falls back to unfiltered history when session is indexed under another workspace on the same repo', async () => {
  fakeMachine({
    '/home/test/.claude/watch/watches/a1b2c3d4.json': JSON.stringify({
      session_id: 'sess-indexed-elsewhere',
      orca: { worktree: 'ws-ops', agent: 'claude' },
    }),
  })
  const w = await mountWorker(main, {
    host: mockHost({
      results: {
        'workspace.list': { workspaces: WORKSPACES, truncated: false },
        'statusBar.update': { ok: true },
        'agents.list': { agents: [] },
        'agent.listSessions': (p?: { workspaceId?: string }) => ({
          sessions: p?.workspaceId
            ? []
            : [{ sessionId: 'sess-indexed-elsewhere', agent: 'claude', title: 't', workspaceId: 'ws-other', hostId: 'local', branch: null, createdAt: null, updatedAt: 1, messageCount: 1, totalTokens: 1, running: false }],
          truncated: false,
        }),
        'agent.resume': { terminalId: 'term-resumed', started: true },
        'terminal.focus': { focused: true },
      },
    }),
  })
  await w.request('watches.list', { fresh: true })
  const o = await w.request('watches.open', { id: 'a1b2c3d4' })
  assert.equal(o.ok, true)
  assert.equal(o.message, 'Reopened the session that started it.')
  assert.deepEqual(w.host.callsOf('agent.resume')[0], { workspaceId: 'ws-ops', agent: 'claude', sessionId: 'sess-indexed-elsewhere' })
  await w.deactivate()
})

test('save card writes a temporary file, calls edit-card, reports problems and cleans up', async () => {
  const m = fakeMachine()
  const w = await mountWorker(main, { host: host() })
  await w.request('watches.list', { fresh: true })
  const o = await w.request('watches.saveCard', { id: 'a1b2c3d4', text: '# Card' })
  assert.equal(o.ok, true)
  assert.deepEqual(o.problems, ['the reply has a link'])
  const call = m.runs.find(r => r[2] === 'edit-card')!
  assert.equal(call[3], 'a1b2c3d4')
  assert.deepEqual(Object.keys(m.written).filter(k => !k.endsWith('.jsonl')), [])
  await w.deactivate()
})

test('a failed read keeps the last good list', async () => {
  fakeMachine()
  const w = await mountWorker(main, { host: host() })
  await w.request('watches.list', { fresh: true })
  main.useDeps({ home: '/home/test', run: async () => ({ code: 1, stdout: '', stderr: 'boom' }), readText: async () => null, watchDir: () => () => undefined })
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows.length, FIXTURE_ROWS.length)
  assert.match(b.error, /last good list/)
  await w.deactivate()
})

test('the status bar command opens this plugin\'s own panel', async () => {
  const m = fakeMachine()
  const w = await mountWorker(main, { host: host(), commands: ['watches.show'] })
  const r = await w.command('watches.show')
  assert.deepEqual(r, { shown: true })
  assert.deepEqual(m.runs.find(r => r[2] === 'open')!.slice(1), ['plugin', 'open', 'local.watches', '--panel', 'watches', '--json'])
  await w.deactivate()
})

test('summaries: written by the summary command, kept in storage, abbreviated, and not rewritten', async () => {
  const runs: string[][] = []
  main.useDeps({
    home: '/home/test', tmp: '/tmp/test', listDir: () => [], watchDir: () => () => undefined, readText: async () => null,
    exists: p => p === '/home/test/.local/bin/claude',
    run: async argv => {
      runs.push(argv)
      if (argv[2] === 'list') return { code: 0, stdout: JSON.stringify(FIXTURE_ROWS.slice(0, 1)), stderr: '' }
      if (argv[0].endsWith('/claude')) return { code: 0, stdout: JSON.stringify({ result: '{"title":"Gate Co: repair quote for Acme Supply","waiting":"Price and date","onFire":["Draft a reply"],"changed":""}' }), stderr: '' }
      return { code: 0, stdout: '', stderr: '' }
    },
  })
  const w = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': { workspaces: WORKSPACES, truncated: false }, 'statusBar.update': { ok: true } }, settings: { abbreviations: 'Acme Supply=Acme', summarizer: 'haiku' } }) })
  await w.request('watches.list', { fresh: true })
  for (let i = 0; i < 200 && !runs.some(r => r[0].endsWith('/claude')); i++) await new Promise(r => setTimeout(r, 10))
  await new Promise(r => setTimeout(r, 50))
  const claude = runs.filter(r => r[0].endsWith('/claude'))
  assert.equal(claude.length, 1)
  assert.ok(claude[0].includes('haiku') && claude[0].includes('--strict-mcp-config'))
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows[0].summary?.title, 'Gate Co: repair quote for Acme')
  await new Promise(r => setTimeout(r, 20))
  assert.equal(runs.filter(r => r[0].endsWith('/claude')).length, 1)
  await w.deactivate()
})

test('rename: shows the new name, logs it to storage and the log file, and reset clears it', async () => {
  const m = fakeMachine()
  const w = await mountWorker(main, { host: host() })
  await w.request('watches.list', { fresh: true })
  const o = await w.request('watches.rename', { id: 'a1b2c3d4', title: 'Gate quote' })
  assert.equal(o.ok, true)
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows.find(r => r.id === 'a1b2c3d4')!.name, 'Gate quote')
  const log = m.written['/home/test/.claude/watch/panel-renames.jsonl'].trim().split('\n').map(l => JSON.parse(l))
  assert.equal(log.length, 1)
  assert.equal(log[0].to, 'Gate quote')
  assert.equal(log[0].id, 'a1b2c3d4')
  const stored = w.host.data().storage as Record<string, unknown>
  assert.deepEqual(stored.names, { a1b2c3d4: 'Gate quote' })
  await w.request('watches.rename', { id: 'a1b2c3d4', title: '' })
  const b2 = await w.request('watches.list', { fresh: true })
  assert.equal(b2.rows.find(r => r.id === 'a1b2c3d4')!.name, '')
  await w.deactivate()
})

test('summary failover: falls back to backup model when primary fails', async () => {
  const runs: string[][] = []
  main.useDeps({
    home: '/home/test', tmp: '/tmp/test', listDir: () => [], watchDir: () => () => undefined, readText: async () => null,
    exists: p => p === '/home/test/.local/bin/claude' || p === '/home/test/.local/bin/codex',
    run: async argv => {
      runs.push(argv)
      if (argv[2] === 'list') return { code: 0, stdout: JSON.stringify(FIXTURE_ROWS.slice(0, 1)), stderr: '' }
      if (argv[0].endsWith('/claude')) return { code: 1, stdout: '', stderr: 'usage limit reached' }
      if (argv[0].endsWith('/codex')) return { code: 0, stdout: '{"title":"Gate Co: quote reply","waiting":"Price and date","onFire":["Send quote"],"changed":""}', stderr: '' }
      return { code: 0, stdout: '', stderr: '' }
    },
  })
  const w = await mountWorker(main, {
    host: mockHost({
      results: { 'workspace.list': { workspaces: WORKSPACES, truncated: false }, 'statusBar.update': { ok: true } },
      settings: { summarizer: 'haiku', summarizerBackup: 'codex-luna' },
    }),
  })
  await w.request('watches.list', { fresh: true })
  for (let i = 0; i < 200 && !runs.some(r => r[0].endsWith('/codex')); i++) await new Promise(r => setTimeout(r, 10))
  await new Promise(r => setTimeout(r, 50))
  assert.equal(runs.filter(r => r[0].endsWith('/claude')).length, 1)
  assert.equal(runs.filter(r => r[0].endsWith('/codex')).length, 1)
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows[0].summary?.title, 'Gate Co: quote reply')
  assert.equal(b.rows[0].summary?.by, 'codex-luna')
  await w.deactivate()
})

test('settings: discovers Orca MCP servers, expands Composio inboxes, saves allowlist and custom icons', async () => {
  const written: Record<string, string> = {}
  main.useDeps({
    home: '/home/test',
    tmp: '/tmp/test',
    listDir: () => [],
    watchDir: () => () => undefined,
    exists: p => p === '/home/test/.local/bin/claude' || p === '/home/test/.local/bin/gemini',
    readText: async p => (p.endsWith('config.json') ? JSON.stringify({ own_emails: ['me@example.com'] }) : written[p] ?? null),
    writeText: async (p, t) => { written[p] = t },
    remove: async () => undefined,
    append: async () => undefined,
    run: async argv => {
      if (argv[1] === 'mcp' && argv[2] === 'list') {
        return {
          code: 0,
          stdout: JSON.stringify({
            ok: true,
            result: {
              servers: [
                { id: 's1', name: 'clickup', transport: 'http' },
                { id: 's2', name: 'connect-composio', transport: 'http' },
                { id: 's3', name: 'local-sqlite', transport: 'command' },
                { id: 's4', name: 'firecrawl', transport: 'http' },
              ],
            },
          }),
          stderr: '',
        }
      }
      if (argv[2] === 'list') return { code: 0, stdout: JSON.stringify(FIXTURE_ROWS), stderr: '' }
      if (argv[2] === 'setup' && argv[3] === 'status') {
        return {
          code: 0,
          stdout: [
            'SAVED  ClickUp key (CLICKUP_API_TOKEN), 40 characters',
            'SAVED  Composio key (COMPOSIO_CONSUMER_KEY), 32 characters',
            'Google sign-ins found: me@example.com',
          ].join('\n'),
          stderr: '',
        }
      }
      if (argv[2] === 'setup' && argv[3] === 'inboxes') {
        return { code: 0, stdout: '2 inboxes this Composio key opens:\n  ops@example.com\n  sales@example.com\n', stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })

  const w = await mountWorker(main, { host: host() })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  assert.equal(st.detectedClis.claude, true)
  assert.equal(st.detectedClis.gemini, true)
  assert.equal(st.detectedClis.codex, false)

  const clickup = st.tools.find(t => t.id === 'clickup')!
  assert.equal(clickup.status, 'ready')
  assert.match(clickup.statusNote, /connected in Orca/i)

  const composio = st.tools.find(t => t.id === 'mcp:connect-composio')!
  assert.equal(composio.isAggregator, true)
  assert.equal(composio.children?.length, 2)
  assert.deepEqual(composio.children?.map(c => c.label), ['ops@example.com', 'sales@example.com'])

  const localMcp = st.tools.find(t => t.id === 'mcp:local-sqlite')!
  assert.equal(localMcp.status, 'local-mcp')

  const firecrawl = st.tools.find(t => t.id === 'mcp:firecrawl')!
  assert.equal(firecrawl.status, 'online-only')

  const saveRes = await w.request('watches.saveTools', {
    enabledTools: ['gmail', 'clickup', 'mcp:connect-composio'],
    enabledSubItems: { 'mcp:connect-composio': ['inbox:ops@example.com'] },
  })
  assert.equal(saveRes.ok, true)
  const cfg = JSON.parse(written['/home/test/.claude/watch/config.json'])
  assert.deepEqual(cfg.own_emails, ['me@example.com'])
  assert.deepEqual(cfg.watch_allowed_tools, ['gmail', 'clickup', 'mcp:connect-composio'])
  assert.deepEqual(cfg.watch_allowed_sub_items, { 'mcp:connect-composio': ['inbox:ops@example.com'] })

  const iconRes = await w.request('watches.setIcon', { toolKey: 'clickup', iconId: 'kanban' })
  assert.equal(iconRes.ok, true)
  assert.deepEqual(iconRes.iconOverrides, { clickup: 'kanban' })
  const resetIconRes = await w.request('watches.setIcon', { toolKey: 'clickup', iconId: '' })
  assert.deepEqual(resetIconRes.iconOverrides, {})

  await w.deactivate()
})

test('status bar respects tone, format, and markSeen unread clearing', async () => {
  fakeMachine()
  const w = await mountWorker(main, {
    host: mockHost({
      results: { 'workspace.list': { workspaces: WORKSPACES, truncated: false }, 'statusBar.update': { ok: true } },
      settings: { statusBarTone: 'neutral', statusBarFormat: 'compact' },
    }),
  })
  await w.request('watches.list', { fresh: true })
  const bar1 = w.host.callsOf('statusBar.update').at(-1) as { text: string; tone: string; visible: boolean }
  assert.equal(bar1.visible, true)
  assert.equal(bar1.tone, 'neutral')
  assert.match(bar1.text, /^3 · 1 new$/)

  await w.request('watches.markSeen', {})
  const bar2 = w.host.callsOf('statusBar.update').at(-1) as { text: string; tone: string }
  assert.equal(bar2.text, '3')
  assert.equal(bar2.tone, 'neutral')

  await w.request('watches.saveSettings', { statusBarFormat: 'hidden' })
  const bar3 = w.host.callsOf('statusBar.update').at(-1) as { visible: boolean }
  assert.equal(bar3.visible, false)
  await w.deactivate()
})

test('settings: tool descriptions, Keychain setupKey allowlist, and guided setupWithAgent', async () => {
  const m = fakeMachine()
  const w = await mountWorker(main, {
    host: host({
      'workspace.readContext': { workspaceId: 'ws-ops', branch: 'main', displayName: 'ops', terminals: [] },
      'agent.launch': { terminalId: 'term-setup' },
      'terminal.focus': { focused: true },
    }),
  })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  const cmd = st.tools.find(t => t.id === 'command')!
  assert.match(cmd.description || '', /shell command/i)
  assert.match(cmd.setupHint || '', /no API key/i)

  const badKey = await w.request('watches.setupKey', { keyName: 'NOT_A_REAL_KEY' })
  assert.equal(badKey.ok, false)

  const okKey = await w.request('watches.setupKey', { keyName: 'CLICKUP_API_TOKEN' })
  assert.equal(okKey.ok, true)
  assert.ok(m.runs.some(r => r[2] === 'setup' && r[3] === 'ask' && r[4] === 'CLICKUP_API_TOKEN'))

  const inlineEmpty = await w.request('watches.setupKey', { keyName: 'CLICKUP_API_TOKEN', secret: '   ' })
  assert.equal(inlineEmpty.ok, false)

  const inlineBad = await w.request('watches.setupKey', { keyName: 'CLICKUP_API_TOKEN', secret: 'bad\nkey' })
  assert.equal(inlineBad.ok, false)

  const inlineOk = await w.request('watches.setupKey', { keyName: 'CLICKUP_API_TOKEN', secret: '  example-value-1  ' })
  assert.equal(inlineOk.ok, true)
  const secCall = m.runInputs.find(r => r.argv[0] === '/usr/bin/security' && r.input?.includes('CLICKUP_API_TOKEN'))
  assert.ok(secCall)
  assert.equal(secCall!.input, 'add-generic-password -U -s orca-watches -a CLICKUP_API_TOKEN -w "example-value-1"\n')

  const customOk = await w.request('watches.setupCustomKey', { toolName: 'Linear', keyName: 'LINEAR_API_KEY', secret: 'example-value-2' })
  assert.equal(customOk.ok, true)
  const customSecCall = m.runInputs.find(r => r.argv[0] === '/usr/bin/security' && r.input?.includes('LINEAR_API_KEY'))
  assert.ok(customSecCall)
  assert.equal(customSecCall!.input, 'add-generic-password -U -s orca-watches -a LINEAR_API_KEY -w "example-value-2"\n')
  assert.ok(!m.runs.some(r => r[0] === '/usr/bin/osascript'))

  const guided = await w.request('watches.setupWithAgent', { toolId: 'gmail', toolName: 'Email' })
  assert.equal(guided.ok, true)
  const launched = w.host.callsOf('agent.launch').at(-1) as { workspaceId: string; prompt: string }
  assert.equal(launched.workspaceId, 'ws-ops')
  assert.match(launched.prompt, /Email/)

  await w.deactivate()
})

test('engine config: saves alerts, owner identity, pickup models, and tests macOS alert', async () => {
  const m = fakeMachine({ '/home/test/.claude/watch/config.json': JSON.stringify({ existing_flag: true }) })
  const w = await mountWorker(main, { host: host() })
  const res = await w.request('watches.saveEngineConfig', {
    macosNotify: true,
    slackDmUser: 'U0123',
    alertsChannel: 'C0456',
    ownEmails: 'a@example.com, b@example.com',
    defaultGoogle: 'a@example.com',
    orcaWake: true,
    pickupModel: 'claude:claude-sonnet-5-5',
    pickupBackupModel: 'codex:gpt-6-luna',
    healthPingUrl: 'https://hc-ping.com/test-id',
  })
  assert.equal(res.ok, true)
  const saved = JSON.parse(m.written['/home/test/.claude/watch/config.json'])
  assert.equal(saved.existing_flag, true)
  assert.equal(saved.slack_dm_user, 'U0123')
  assert.equal(saved.alerts_channel, 'C0456')
  assert.deepEqual(saved.own_emails, ['a@example.com', 'b@example.com'])
  assert.equal(saved.pickup_model, 'claude:claude-sonnet-5-5')
  assert.equal(saved.pickup_backup_model, 'codex:gpt-6-luna')
  assert.equal(saved.health_ping_url, 'https://hc-ping.com/test-id')

  const testRes = await w.request('watches.testAlert', { channel: 'macos' })
  assert.equal(testRes.ok, true)
  await w.deactivate()
})

test('listTargets puts active session first and reassign calls watch.py reassign', async () => {
  const m = fakeMachine()
  const w = await mountWorker(main, {
    host: host({
      'workspace.readContext': { workspaceId: 'ws-ops', branch: 'main', displayName: 'ops/main', terminals: [{ id: 'term-active', title: 'Gate repair' }] },
      'agents.list': (p?: { workspaceId?: string }) => ({
        agents: p?.workspaceId === 'ws-ops' || !p?.workspaceId
          ? [{ terminalId: 'term-active', title: 'Gate repair', agent: 'codex', state: 'working', stateStartedAt: 1, sessionId: 'sess-new-999' }]
          : [],
      }),
      'agent.listSessions': {
        sessions: [
          { sessionId: 'sess-old-111', agent: 'claude', title: 'Older chat', workspaceId: 'ws-leases', hostId: 'local', branch: null, createdAt: null, updatedAt: 1, messageCount: 2, totalTokens: 100, running: false },
        ],
        truncated: false,
      },
    }),
  })
  await w.request('watches.list', { fresh: true })
  const { targets } = await w.request('watches.listTargets', {})
  assert.equal(targets.length, 2)
  assert.equal(targets[0].isCurrent, true)
  assert.equal(targets[0].sessionId, 'sess-new-999')
  assert.equal(targets[1].sessionId, 'sess-old-111')

  const res = await w.request('watches.reassign', {
    id: 'a1b2c3d4',
    workspaceId: 'ws-ops',
    cwd: '/Users/test/ops',
    terminalId: 'term-active',
    sessionId: 'sess-new-999',
    agent: 'codex',
  })
  assert.equal(res.ok, true)
  const reassignRun = m.runs.find(r => r[2] === 'reassign')!
  assert.ok(reassignRun)
  assert.equal(reassignRun[3], 'a1b2c3d4')
  assert.ok(reassignRun.includes('sess-new-999'))
  assert.ok(reassignRun.includes('codex'))
  await w.deactivate()
})
