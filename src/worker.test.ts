// Runs src/worker.ts over a mock host with the machine swapped out: nothing real is read or changed.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { FIXTURE_ROWS, WORKSPACES } from './fixtures'

/** An installed watcher: without it the list is empty. */
const ENGINE = '/home/test/.claude/watch/bin/watch.py'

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
    exists: p => p === ENGINE, // no claude on the fake machine: summaries are skipped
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
  assert.equal(bar.tone, 'neutral') // status bar stays monochrome like Orca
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

test('alert level: only a known level for a known watch reaches the watcher', async () => {
  const m = fakeMachine()
  const w = await mountWorker(main, { host: host() })
  await w.request('watches.list', { fresh: true })
  assert.equal((await w.request('watches.setAlert', { id: 'a1b2c3d4', level: 'quiet' })).ok, true)
  assert.equal((await w.request('watches.setAlert', { id: 'a1b2c3d4', level: 'default' })).ok, true)
  assert.equal((await w.request('watches.setAlert', { id: 'a1b2c3d4', level: '--help' as never })).ok, false)
  assert.equal((await w.request('watches.setAlert', { id: 'nope', level: 'quiet' })).ok, false)
  assert.deepEqual(m.runs.filter(r => r[2] === 'alert').map(r => r.slice(3)), [['a1b2c3d4', 'quiet'], ['a1b2c3d4', 'default']])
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

test('open session uses the original chat when an older watch recorded another chat’s terminal', async () => {
  fakeMachine({
    '/home/test/.claude/watch/watches/a1b2c3d4.json': JSON.stringify({
      session_id: 'sess-camera-111',
      orca: { worktree: 'ws-ops', terminal: 'term_wrong-chat', agent: 'opencode',
        provider: { key: 'session_id', id: 'sess-wrong-111' } },
    }),
  })
  const w = await mountWorker(main, {
    host: host({
      'agents.list': { agents: [{ sessionId: 'sess-wrong-111', terminalId: 'term_wrong-chat' }] },
      'agent.listSessions': () => ({ truncated: false, sessions: [
        { sessionId: 'sess-camera-111', agent: 'claude', workspaceId: 'ws-leases', running: false, title: 'Camera', hostId: 'local', branch: null, createdAt: null, updatedAt: 1, messageCount: 1, totalTokens: 1 },
      ] }),
      'agent.resume': { terminalId: 'term_camera', started: true },
      'terminal.focus': { focused: true },
    }),
  })
  await w.request('watches.list', { fresh: true })
  const opened = await w.request('watches.open', { id: 'a1b2c3d4' })
  assert.equal(opened.ok, true, JSON.stringify({ opened, row: (await w.request('watches.list', {})).rows[0], history: w.host.callsOf('agent.listSessions'), resumes: w.host.callsOf('agent.resume') }))
  assert.deepEqual(w.host.callsOf('terminal.focus'), [{ terminalId: 'term_camera' }])
  assert.deepEqual(w.host.callsOf('agent.resume'), [
    { workspaceId: 'ws-leases', sessionId: 'sess-camera-111', agent: 'claude' },
  ])
  await w.deactivate()
})

test('open session refuses an older route whose original conversation is missing', async () => {
  fakeMachine({
    '/home/test/.claude/watch/watches/a1b2c3d4.json': JSON.stringify({
      orca: { worktree: 'ws-ops', terminal: 'term_wrong-chat', agent: 'opencode',
        provider: { key: 'session_id', id: 'sess-wrong-111' } },
    }),
  })
  const w = await mountWorker(main, { host: host({ 'terminal.focus': { focused: true } }) })
  await w.request('watches.list', { fresh: true })
  const opened = await w.request('watches.open', { id: 'a1b2c3d4' })
  assert.equal(opened.ok, false)
  assert.equal(w.host.callsOf('terminal.focus').length, 0)
  assert.equal(w.host.callsOf('agent.resume').length, 0)
  await w.deactivate()
})

test('open session for a watch started in an Orca chat shows the workspace and never resumes a second copy', async () => {
  fakeMachine({
    '/home/test/.claude/watch/watches/a1b2c3d4.json': JSON.stringify({
      session_id: 'sess-chat-0001', owner_recorded: true,
      orca: { chat: 'chat0001-aaaa-bbbb', worktree: 'ws-leases', agent: 'claude',
        provider: { key: 'session_id', id: 'sess-chat-0001' } },
    }),
  })
  const w = await mountWorker(main, {
    host: host({
      'agents.list': { agents: [] },
      'agent.listSessions': { sessions: [{ sessionId: 'sess-chat-0001', agent: 'claude', title: 't', workspaceId: 'ws-leases', hostId: 'local', branch: null, createdAt: null, updatedAt: 1, messageCount: 1, totalTokens: 1, running: false }], truncated: false },
      'agent.resume': { terminalId: 'term-copy', started: true },
      'terminal.focus': { focused: true },
      'workspace.open': { opened: true },
    }),
  })
  const b = await w.request('watches.list', { fresh: true })
  const row = b.rows.find(r => r.id === 'a1b2c3d4')!
  assert.equal(row.workspaceId, 'ws-leases')
  assert.deepEqual(row.sessionIds, ['sess-chat-0001'])
  const opened = await w.request('watches.open', { id: 'a1b2c3d4' })
  assert.equal(opened.ok, true)
  assert.match(opened.message, /Orca chat/)
  assert.deepEqual(w.host.callsOf('workspace.open').at(-1), { workspaceId: 'ws-leases' })
  assert.equal(w.host.callsOf('agent.resume').length, 0)
  assert.equal(w.host.callsOf('terminal.focus').length, 0)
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
  main.useDeps({ home: '/home/test', exists: p => p === ENGINE, run: async () => ({ code: 1, stdout: '', stderr: 'boom' }), readText: async () => null, watchDir: () => () => undefined })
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
    exists: p => p === ENGINE || p === '/home/test/.local/bin/claude',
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
  // Saving unrelated settings while the same summarizer values are submitted must not wipe cached summaries.
  const storedBefore = JSON.stringify(w.host.data().storage.summaries)
  await w.request('watches.saveSettings', { summarizer: 'haiku', summarizerCommand: '', summarizerBackup: 'none', summarizerBackupCommand: '', statusBarFormat: 'compact' })
  assert.equal(JSON.stringify(w.host.data().storage.summaries), storedBefore)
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
    exists: p => p === ENGINE || p === '/home/test/.local/bin/claude' || p === '/home/test/.local/bin/codex',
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

let composioListing = ''

test('settings: discovers Orca MCP servers, expands Composio inboxes, saves allowlist and custom icons', async () => {
  const written: Record<string, string> = {}
  main.useDeps({
    home: '/home/test',
    tmp: '/tmp/test',
    listDir: () => [],
    watchDir: () => () => undefined,
    exists: p => p === ENGINE || p === '/home/test/.local/bin/claude' || p === '/home/test/.local/bin/gemini',
    readText: async p => (p.endsWith('config.json') ? JSON.stringify({ own_emails: ['me@example.com'] }) : p.endsWith('/.claude.json') ? JSON.stringify({ mcpServers: { 'local-sqlite': { command: 'x' } } }) : written[p] ?? null),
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
      if (argv[2] === 'setup' && argv[3] === 'connections' && composioListing) {
        return { code: 0, stdout: composioListing, stderr: '' }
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
  assert.equal(composio.name, 'Composio')
  assert.deepEqual(composio.children?.map(c => c.detail), ['Gmail', 'Gmail'])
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

  composioListing = JSON.stringify([
    { id: 'googledrive:googledrive_a-b', toolkit: 'googledrive', name: 'Google Drive', account: 'googledrive_a-b', display: 'me@example.com' },
  ])
  const named = await w.request('watches.getSettings', { refreshTools: true })
  const row = named.tools.find(t => t.id === 'mcp:connect-composio')!.children![0]
  assert.deepEqual([row.id, row.label, row.detail], ['googledrive:googledrive_a-b', 'me@example.com', 'Google Drive'])

  const iconRes = await w.request('watches.setIcon', { toolKey: 'clickup', iconId: 'kanban' })
  assert.equal(iconRes.ok, true)
  assert.deepEqual(iconRes.iconOverrides, { clickup: 'kanban' })
  const resetIconRes = await w.request('watches.setIcon', { toolKey: 'clickup', iconId: '' })
  assert.deepEqual(resetIconRes.iconOverrides, {})

  await w.deactivate()
})

test('status bar respects format and markSeen unread clearing while staying neutral even for legacy full-color installs', async () => {
  fakeMachine()
  const w = await mountWorker(main, {
    host: mockHost({
      results: { 'workspace.list': { workspaces: WORKSPACES, truncated: false }, 'statusBar.update': { ok: true } },
      settings: { statusBarTone: 'full', statusBarFormat: 'compact' },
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

test('settings: legacy Orca settings migrate into plugin storage and edits stay in the panel store', async () => {
  fakeMachine()
  const w = await mountWorker(main, {
    host: mockHost({
      results: { 'workspace.list': { workspaces: WORKSPACES, truncated: false }, 'statusBar.update': { ok: true } },
      settings: { abbreviations: 'Old Phrase=OP', statusBarTone: 'full', summarizer: 'haiku' },
    }),
  })
  const before = await w.request('watches.getSettings', { refreshTools: true })
  assert.equal(before.abbreviations, 'Old Phrase=OP')
  assert.equal(before.statusBarTone, 'full')
  const saved = await w.request('watches.saveSettings', { abbreviations: 'New Phrase=NP', summarizer: 'off' })
  assert.equal(saved.ok, true)
  const stored = w.host.data().storage as Record<string, unknown>
  assert.equal(stored.legacySettingsMigrated, true)
  const ps = stored.panelSettings as Record<string, string>
  assert.equal(ps.abbreviations, 'New Phrase=NP')
  assert.equal(ps.summarizer, 'off')
  const after = await w.request('watches.getSettings', { refreshTools: true })
  assert.equal(after.abbreviations, 'New Phrase=NP')
  assert.equal(after.summarizer, 'off')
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
    alertDefault: 'message',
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
  assert.equal(saved.alert_default, 'message')
  assert.equal(saved.slack_dm_user, 'U0123')
  assert.equal(saved.alerts_channel, 'C0456')
  assert.deepEqual(saved.own_emails, ['a@example.com', 'b@example.com'])
  assert.equal(saved.pickup_model, 'claude:claude-sonnet-5-5')
  assert.equal(saved.pickup_backup_model, 'codex:gpt-6-luna')
  assert.equal(saved.health_ping_url, 'https://hc-ping.com/test-id')

  const testRes = await w.request('watches.testAlert', { channel: 'macos' })
  assert.equal(testRes.ok, true)

  // Testing a command tests the current draft, not only what was saved before.
  const draftTest = await w.request('watches.testAlert', {
    channel: 'notify',
    draft: { notifyCmd: '["/bin/echo","draft"]', phoneCmd: '' },
  })
  assert.equal(draftTest.ok, true)
  const draftRun = m.runs.find(r => r[0] === '/bin/echo')!
  assert.deepEqual(draftRun.slice(0, 3), ['/bin/echo', 'draft', 'Watches test alert — your notification channel is connected.'])
  const badDraft = await w.request('watches.testAlert', { channel: 'phone', draft: { phoneCmd: 'not json' } })
  assert.equal(badDraft.ok, false)
  assert.match(badDraft.message, /valid JSON array/)
  const emptyDraft = await w.request('watches.testAlert', { channel: 'phone', draft: { phoneCmd: '   ' } })
  assert.equal(emptyDraft.ok, false)
  assert.match(emptyDraft.message, /Enter a phone_cmd command/)

  // Slack tests call slack_dm directly with the draft destination, not a nonexistent notify --message command.
  const slackDraft = await w.request('watches.testAlert', { channel: 'slack', draft: { slackDmUser: 'U999', alertsChannel: '' } })
  assert.equal(slackDraft.ok, true)
  const slackRun = m.runs.find(r => r[0] === '/usr/bin/python3' && r[1] === '-c' && r[2].includes('m.slack_dm'))!
  assert.ok(slackRun)
  assert.equal(slackRun[5], 'U999')
  const slackNoDest = await w.request('watches.testAlert', { channel: 'slack', draft: { slackDmUser: '', alertsChannel: '' } })
  assert.equal(slackNoDest.ok, false)
  assert.match(slackNoDest.message, /Slack User ID or Alerts Channel ID/)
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

/** The machine with an installed engine, `launchctl list` answering only for `loaded`, and Orca's agent list. */
function jobMachine(loaded: string[], agents: unknown[] = []) {
  const runs: string[][] = []
  main.useDeps({
    home: '/home/test', tmp: '/tmp/test',
    exists: p => p.endsWith('/watch.py'),
    run: async argv => {
      runs.push(argv)
      if (argv[0] === '/bin/launchctl') return { code: loaded.includes(argv[2]!) ? 0 : 113, stdout: '', stderr: '' }
      if (argv[1] === 'agent' && argv[2] === 'list') return { code: 0, stdout: JSON.stringify({ ok: true, result: { agents } }), stderr: '' }
      if (argv[2] === 'uninstall') return { code: 0, stdout: 'Background watcher stopped and removed. Your watches are kept.\n', stderr: '' }
      if (argv[2] === 'reassign') return { code: 0, stdout: 'REASSIGNED  x\n' + (argv.includes('--chat') ? '' : 'NOT WOKEN  no Orca chat was given\n'), stderr: '' }
      if (argv[2] === 'list') return { code: 0, stdout: JSON.stringify(FIXTURE_ROWS), stderr: '' }
      return { code: 0, stdout: '', stderr: '' }
    },
    readText: async () => null, writeText: async () => undefined, remove: async () => undefined,
    append: async () => undefined, watchDir: () => () => undefined, listDir: () => [],
  })
  return runs
}

test('the watcher counts as running under its own name, and an old name asks for a reinstall', async () => {
  for (const [label, running, says] of [['com.j-nack.orca-watches', true, /checks every 5 min/], ['com.orca.watches', true, /[Rr]einstall/], ['com.vaulta.watch', true, /[Rr]einstall/], ['', false, /not running/]] as const) {
    jobMachine([label])
    const w = await mountWorker(main, { host: host() })
    const st = await w.request('watches.getSettings', {})
    assert.equal(st.daemon!.running, running, label)
    assert.match(st.daemon!.summary, says)
    await w.deactivate()
  }
})

test('uninstalling the watcher runs the engine once and passes on what it said', async () => {
  const runs = jobMachine(['com.j-nack.orca-watches'])
  const w = await mountWorker(main, { host: host() })
  const o = await w.request('watches.uninstallDaemon', {})
  assert.equal(o.ok, true)
  assert.match(o.message, /stopped and removed/)
  assert.equal(runs.filter(r => r[2] === 'uninstall').length, 1)
  assert.equal(runs.filter(r => r[2] === 'install').length, 0)
  await w.deactivate()
})

test('switching to a chat names the chat, and a session that cannot be matched to one says it will not be woken', async () => {
  const chat = (id: string, title: string) => ({ orcaSessionId: id, kind: 'chat', agent: 'claude', title, worktreeId: 'ws-ops', paneKey: `tab-${id}:x` })
  const agents = [chat('chat-gate-1', 'Gate repair'), chat('chat-twin-1', 'Twins'), chat('chat-twin-2', 'Twins')]
  const open = (sessionId: string, title: string) => ({ terminalId: null, title, agent: 'claude', state: 'done', stateStartedAt: 1, sessionId })
  const runs = jobMachine(['com.j-nack.orca-watches'], agents)
  const w = await mountWorker(main, { host: host({ 'agents.list': { agents: [open('sess-gate', 'Gate repair'), open('sess-twin', 'Twins')] } }) })
  await w.request('watches.list', { fresh: true })
  const { targets } = await w.request('watches.listTargets', {})
  const gate = targets.find(t => t.sessionId === 'sess-gate')!
  const twin = targets.find(t => t.sessionId === 'sess-twin')!
  assert.equal(gate.chat, 'chat-gate-1')
  assert.equal(twin.chat, undefined)
  const go = (t: typeof gate) => w.request('watches.reassign', { id: 'a1b2c3d4', workspaceId: t.workspaceId, cwd: t.cwd, terminalId: t.terminalId, sessionId: t.sessionId, agent: t.agent, ...(t.chat ? { chat: t.chat } : {}) })
  assert.ok(!/woken/.test((await go(gate)).message))
  const sent = runs.find(r => r[2] === 'reassign')!
  assert.equal(sent[sent.indexOf('--chat') + 1], 'chat-gate-1')
  assert.match((await go(twin)).message, /not be woken/)
  await w.deactivate()
})

/** A settings host: which keys are saved, which Google sign-ins exist, what Composio lists. */
function toolHost(written: Record<string, string>, opts: { saved?: string[]; google?: string; byService?: string[]; composio?: unknown[]; mailTest?: string } = {}) {
  const calls: { argv: string[][] } = { argv: [] }
  main.useDeps({
    home: '/home/test',
    tmp: '/tmp/test',
    listDir: () => [],
    watchDir: () => () => undefined,
    exists: () => false,
    readText: async p => written[p] ?? null,
    writeText: async (p, t) => { written[p] = t },
    remove: async () => undefined,
    append: async () => undefined,
    run: async argv => {
      calls.argv.push(argv)
      let stdout = ''
      if (argv[3] === 'mail-test') return { code: opts.mailTest ? 1 : 0, stdout: opts.mailTest ?? 'PASS', stderr: '' }
      if (argv[1] === 'mcp') stdout = JSON.stringify({ result: { servers: [{ name: 'connect-composio', transport: 'http' }] } })
      else if (argv[3] === 'status') stdout = [...(opts.saved ?? []).map(k => `SAVED  key (${k}), 9 characters`), `Google sign-ins found: ${opts.google ?? 'none'}`, ...(opts.byService ?? [])].join('\n')
      else if (argv[3] === 'connections') stdout = JSON.stringify(opts.composio ?? [])
      return { code: 0, stdout, stderr: '' }
    },
  })
  return calls
}

const gmailConn = (email: string) => ({ id: `gmail:${email}`, toolkit: 'gmail', name: 'Gmail', account: email, display: email })

test('settings: between email and scripts, set-up tools come before ones that need setup', async () => {
  toolHost({}, { saved: ['QUO_API_KEY'] })
  const w = await mountWorker(main, { host: host() })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  const builtin = st.tools.filter(t => t.kind === 'builtin' && t.id !== 'gmail' && t.id !== 'command').map(t => t.status === 'needs-setup')
  assert.deepEqual(builtin, [...builtin].sort((a, b) => Number(a) - Number(b)))
  assert.equal(builtin[0], false)
})

test('settings: an existing GitHub CLI login makes GitHub a ready built-in source', async () => {
  main.useDeps({
    home: '/home/test',
    tmp: '/tmp/test',
    listDir: () => [],
    watchDir: () => () => undefined,
    exists: p => p === '/opt/homebrew/bin/gh',
    readText: async () => null,
    writeText: async () => undefined,
    remove: async () => undefined,
    append: async () => undefined,
    run: async argv => {
      if (argv[0] === '/opt/homebrew/bin/gh' && argv[1] === 'api') return { code: 0, stdout: 'octocat\n', stderr: '' }
      if (argv[1] === 'mcp') return { code: 0, stdout: JSON.stringify({ result: { servers: [] } }), stderr: '' }
      return { code: 0, stdout: '', stderr: '' }
    },
  })
  const w = await mountWorker(main, { host: host() })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  const gh = st.tools.find(t => t.id === 'github')!
  assert.equal(gh.kind, 'builtin')
  assert.equal(gh.status, 'ready')
  assert.match(gh.statusNote, /GitHub CLI · @octocat/)
  assert.match(gh.setupHint || '', /gh auth login/)
  await w.deactivate()
})

test('settings: Email lists direct and Composio inboxes, and a tick shows under both parents', async () => {
  toolHost({}, { google: 'me@direct.com', composio: [gmailConn('a@x.com'), gmailConn('me@direct.com')] })
  const w = await mountWorker(main, { host: host() })
  await w.request('watches.saveTools', { enabledTools: ['gmail'], enabledSubItems: { gmail: ['inbox:a@x.com'] } })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  const email = st.tools.find(t => t.id === 'gmail')!
  assert.deepEqual(email.children?.map(c => [c.id, c.detail, c.enabled]), [
    ['inbox:a@x.com', 'Composio', true],
    ['inbox:me@direct.com', 'Google sign-in', false],
  ])
  const inComposio = st.tools.find(t => t.id === 'mcp:connect-composio')!.children!.find(c => c.id === 'inbox:a@x.com')!
  assert.equal(inComposio.enabled, true)
})

test('settings: Email works with only a direct sign-in and no Composio', async () => {
  toolHost({}, { google: 'me@direct.com' })
  const w = await mountWorker(main, { host: host() })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  const email = st.tools.find(t => t.id === 'gmail')!
  assert.equal(email.status, 'ready')
  assert.deepEqual(email.children?.map(c => c.label), ['me@direct.com'])
})

test('settings: a Drive and Chat sign-in serves Sheets, Drive and Chat but is not an inbox', async () => {
  toolHost({}, { google: 'me@work.com', byService: [
    'Google sign-ins for Gmail: none',
    'Google sign-ins for Sheets and Drive: me@work.com',
    'Google sign-ins for Chat: me@work.com',
  ] })
  const w = await mountWorker(main, { host: host() })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  const row = (id: string) => st.tools.find(t => t.id === id)
  assert.equal(row('gmail')!.status, 'needs-setup')
  assert.equal(row('gmail')!.children, undefined)
  assert.deepEqual(['sheets', 'drive', 'gchat'].map(id => row(id)?.status), ['ready', 'ready', 'ready'])
})

test('settings: the Google accounts to choose between are the ones that open Sheets, Drive or Chat', async () => {
  toolHost({}, { google: 'a@work.com, b@work.com, mail@only.com', byService: [
    'Google sign-ins for Gmail: mail@only.com',
    'Google sign-ins for Sheets and Drive: a@work.com, b@work.com',
    'Google sign-ins for Chat: b@work.com',
  ] })
  const w = await mountWorker(main, { host: host() })
  assert.deepEqual((await w.request('watches.getSettings', { refreshTools: true })).googleAccounts, ['a@work.com', 'b@work.com'])
})

test('settings: Google Chat is not listed without a sign-in that reads it', async () => {
  toolHost({})
  const w = await mountWorker(main, { host: host() })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  assert.equal(st.tools.some(t => t.id === 'gchat'), false)
})

test('settings: Cubby shows only where its key is saved', async () => {
  toolHost({})
  const w = await mountWorker(main, { host: host() })
  const without = await w.request('watches.getSettings', { refreshTools: true })
  assert.equal(without.tools.some(t => t.id === 'cubby'), false)
  toolHost({}, { saved: ['CUBBY_READONLY_API_KEY'] })
  const withKey = await w.request('watches.getSettings', { refreshTools: true })
  assert.equal(withKey.tools.some(t => t.id === 'cubby'), true)
})

test('custom API connector: saved to the watcher config, listed, removable; bad input refused', async () => {
  const written: Record<string, string> = {}
  toolHost(written)
  const w = await mountWorker(main, { host: host() })
  const cfg = () => JSON.parse(written['/home/test/.claude/watch/config.json'] ?? '{}')
  const save = (patch: Record<string, string>) => w.request('watches.saveConnector', {
    toolName: 'Linear', url: 'https://api.linear.app/issues', keyName: 'LINEAR_API_KEY', auth: 'bearer', header: '', secret: 'abc123', ...patch,
  })
  assert.equal((await save({ url: 'http://example.com' })).ok, false)
  assert.equal((await save({ url: 'https://user:pw@example.com' })).ok, false)
  assert.equal((await save({ keyName: 'CLICKUP_API_TOKEN' })).ok, false)
  assert.equal((await save({ auth: 'header', header: 'bad header' })).ok, false)
  assert.equal(cfg().custom_apis, undefined)

  assert.equal((await save({})).ok, true)
  assert.deepEqual(cfg().custom_apis.linear, {
    name: 'Linear', url: 'https://api.linear.app/issues', key_name: 'LINEAR_API_KEY', header: 'Authorization', prefix: 'Bearer ',
  })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  const tool = st.tools.find(t => t.id === 'custom:linear')!
  assert.deepEqual([tool.status, tool.custom], ['ready', true])
  assert.match(tool.statusNote, /api\.linear\.app/)

  assert.equal((await w.request('watches.removeConnector', { id: 'custom:linear' })).ok, true)
  assert.deepEqual(cfg().custom_apis, {})
  const after = await w.request('watches.getSettings', { refreshTools: true })
  assert.equal(after.tools.some(t => t.id === 'custom:linear'), false)
})

test('custom connector: a key-only save cannot take over or strip a connector that has an address', async () => {
  const written: Record<string, string> = {}
  toolHost(written)
  const w = await mountWorker(main, { host: host() })
  const save = (patch: Record<string, string>) => w.request('watches.saveConnector', {
    toolName: 'Service A', url: 'https://a.example/v1', keyName: 'SHARED_API_KEY', auth: 'bearer', secret: 'aaa', ...patch,
  })
  assert.equal((await save({})).ok, true)
  assert.equal((await save({ toolName: 'Service B', url: '', secret: 'bbb' })).ok, false)
  assert.equal((await save({ url: '', keyName: 'OTHER_API_KEY', secret: 'bbb' })).ok, false)
  assert.equal((await save({ toolName: 'Health', keyName: 'HEALTHCHECKS_IO_API_KEY' })).ok, false)
  // saving again without retyping the key keeps it
  assert.equal((await save({ url: 'https://a.example/v2', secret: '' })).ok, true)
  const api = JSON.parse(written['/home/test/.claude/watch/config.json']).custom_apis['service-a']
  assert.deepEqual([api.url, api.key_name], ['https://a.example/v2', 'SHARED_API_KEY'])
})

test('custom connector: removing it also removes it from the allowlist', async () => {
  const written: Record<string, string> = {}
  toolHost(written)
  const w = await mountWorker(main, { host: host() })
  await w.request('watches.saveConnector', { toolName: 'Demo', url: 'https://d.example', secret: '' })
  await w.request('watches.saveTools', { enabledTools: ['command', 'custom:demo'], enabledSubItems: {} })
  await w.request('watches.removeConnector', { id: 'custom:demo' })
  assert.deepEqual(JSON.parse(written['/home/test/.claude/watch/config.json']).watch_allowed_tools, ['command'])
})

test('settings: Slack is ready only with a Slack key', async () => {
  toolHost({})
  const w = await mountWorker(main, { host: host() })
  const slack = async () => (await w.request('watches.getSettings', { refreshTools: true })).tools.find(t => t.id === 'slack')!
  assert.equal((await slack()).status, 'needs-setup')
  toolHost({}, { saved: ['WATCH_SLACK_READ_TOKEN'] })
  assert.equal((await slack()).status, 'ready')
})

const HOME_DIR = '/home/test/.claude/watch'

test('settings: an inbox added with an app password is listed and removable, with no Composio', async () => {
  const written: Record<string, string> = {}
  const calls = toolHost(written)
  const w = await mountWorker(main, { host: host() })
  const email = async () => (await w.request('watches.getSettings', { refreshTools: true })).tools.find(t => t.id === 'gmail')!
  assert.equal((await email()).status, 'needs-setup')

  const add = (patch: Record<string, string>) => w.request('watches.addMailbox', { address: 'Me@Fastmail.com', via: 'imap', host: '', secret: 'app pass', ...patch })
  assert.equal((await add({ address: 'me@x.com" x' })).ok, false)
  assert.equal((await add({ address: 'me@outlook.com' })).ok, false) // Microsoft takes no app passwords
  assert.equal((await add({ host: 'bad host' })).ok, false)
  assert.equal((await add({ secret: '' })).ok, false)
  assert.equal((await add({})).ok, true)

  const cfg = JSON.parse(written[`${HOME_DIR}/config.json`])
  assert.deepEqual(cfg.mail_accounts['me@fastmail.com'], { via: 'imap', host: 'imap.fastmail.com', port: 993 })
  assert.ok(!JSON.stringify(written).includes('app pass'), 'the password is in no file')
  assert.ok(!calls.argv.some(a => a.join(' ').includes('app pass')), 'and in no command line')
  const row = await email()
  assert.equal(row.status, 'ready')
  assert.deepEqual(row.children?.map(c => [c.id, c.detail, c.removable]), [['inbox:me@fastmail.com', 'App password', true]])

  assert.equal((await w.request('watches.removeMailbox', { address: 'me@fastmail.com' })).ok, true)
  assert.deepEqual(JSON.parse(written[`${HOME_DIR}/config.json`]).mail_accounts, {})
})

test('settings: an inbox that cannot sign in is not kept', async () => {
  const written: Record<string, string> = {}
  toolHost(written, { mailTest: 'FAIL  imap.fastmail.com refused the sign-in' })
  const w = await mountWorker(main, { host: host() })
  const r = await w.request('watches.addMailbox', { address: 'me@fastmail.com', via: 'imap', host: '', secret: 'wrong' })
  assert.equal(r.ok, false)
  assert.match(r.message, /did not accept that password.*Nothing was saved/)
  assert.equal(written[`${HOME_DIR}/config.json`], undefined)
})

test('settings: a failed retry leaves the working inbox and its saved password alone', async () => {
  const written: Record<string, string> = {}
  const opts: { mailTest?: string } = {}
  const calls = toolHost(written, opts)
  const w = await mountWorker(main, { host: host() })
  const add = (secret: string) => w.request('watches.addMailbox', { address: 'me@fastmail.com', via: 'imap', host: '', secret })
  assert.equal((await add('good')).ok, true)
  const before = written[`${HOME_DIR}/config.json`]
  const saves = () => calls.argv.filter(a => a[0] === '/usr/bin/security').length
  const count = saves()
  opts.mailTest = 'FAIL  imap.fastmail.com refused the sign-in'
  assert.equal((await add('typo')).ok, false)
  assert.equal(written[`${HOME_DIR}/config.json`], before)
  assert.equal(saves(), count, 'nothing was written to the Keychain')
})

test('settings: Quo shows only for someone who has it', async () => {
  const has = async (opts: Parameters<typeof toolHost>[1]) => {
    toolHost({}, opts)
    const w = await mountWorker(main, { host: host() })
    const st = await w.request('watches.getSettings', { refreshTools: true })
    await w.deactivate()
    return st.tools.some(t => t.id === 'quo')
  }
  assert.equal(await has({}), false)
  assert.equal(await has({ saved: ['QUO_API_KEY'] }), true)
  assert.equal(await has({ composio: [{ id: 'openphone:a', toolkit: 'openphone', name: 'OpenPhone', account: 'a' }] }), true)
})

test('settings: hiding a tool is reversible and keeps its enablement and account choices', async () => {
  const written: Record<string, string> = {}
  toolHost(written)
  const w = await mountWorker(main, { host: host() })
  await w.request('watches.saveTools', { enabledTools: ['command', 'clickup'], enabledSubItems: { clickup: ['clickup:one'] } })
  const get = async () => (await w.request('watches.getSettings', { refreshTools: true })).tools.find(t => t.id === 'clickup')!
  await w.request('watches.setHidden', { id: 'clickup', hidden: true })
  assert.deepEqual([(await get()).hidden, (await get()).enabled], [true, true])
  assert.deepEqual(JSON.parse(written[`${HOME_DIR}/config.json`]).watch_allowed_tools, ['command', 'clickup'])
  // saving something else afterwards does not forget what is hidden or enabled
  await w.request('watches.saveTools', { enabledTools: ['command', 'clickup'], enabledSubItems: { clickup: ['clickup:one'] } })
  assert.equal((await get()).hidden, true)
  await w.request('watches.setHidden', { id: 'clickup', hidden: false })
  assert.deepEqual([(await get()).hidden, (await get()).enabled], [false, true])
})

test('backup: choices are copied to the watch folder and read back into an empty install', async () => {
  const written: Record<string, string> = {}
  toolHost(written)
  const first = await mountWorker(main, { host: host() })
  await first.request('watches.saveTools', { enabledTools: ['command'], enabledSubItems: {} })
  await first.request('watches.setHidden', { id: 'clickup', hidden: true })
  await first.request('watches.saveSettings', { abbreviations: 'maintenance=mx' })
  const saved = JSON.parse(written[`${HOME_DIR}/panel-settings.json`])
  assert.deepEqual(saved.storage.toolConfig.hiddenTools, ['clickup'])
  assert.equal(saved.settings.abbreviations, 'maintenance=mx')
  await first.deactivate()

  const fresh = await mountWorker(main, { host: host() }) // empty storage and settings
  const st = await fresh.request('watches.getSettings', { refreshTools: true })
  assert.equal(st.abbreviations, 'maintenance=mx')
  assert.equal(st.tools.find(t => t.id === 'clickup')!.hidden, true)
  assert.equal(st.tools.find(t => t.id === 'command')!.enabled, true)
})

test('backup: an install that has its own choices is left alone', async () => {
  const written: Record<string, string> = {
    [`${HOME_DIR}/panel-settings.json`]: JSON.stringify({ version: 1, storage: { toolConfig: { enabledTools: ['clickup'], enabledSubItems: {} } }, settings: {} }),
  }
  toolHost(written)
  const w = await mountWorker(main, {
    host: mockHost({ results: { 'workspace.list': { workspaces: WORKSPACES, truncated: false }, 'statusBar.update': { ok: true } }, storage: { toolConfig: { enabledTools: ['command'], enabledSubItems: {} } } }),
  })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  assert.equal(st.tools.find(t => t.id === 'command')!.enabled, true)
  assert.equal(st.tools.find(t => t.id === 'clickup')!.enabled, false)
})

// ---------------------------------------------------------------- summary command fixes (0.5.1)

type SumRun = (argv: string[]) => { code: number; stdout: string; stderr: string }
const SUMMARY_OK = '{"title":"Gate Co: quote reply","waiting":"Price and date","onFire":["Send quote"],"changed":""}'
const sumHost = (settings: Record<string, unknown>, storage: Record<string, unknown> = {}) =>
  mockHost({ results: { 'workspace.list': { workspaces: WORKSPACES, truncated: false }, 'statusBar.update': { ok: true } }, settings: settings as never, storage: storage as never })

function summaryMachine(bins: string[], responder: { current: SumRun }) {
  const runs: string[][] = []
  main.useDeps({
    home: '/home/test', tmp: '/tmp/test', listDir: () => [], watchDir: () => () => undefined, readText: async () => null,
    exists: p => p === ENGINE || bins.some(b => p === '/home/test/.local/bin/' + b),
    run: async argv => {
      runs.push(argv)
      if (argv[2] === 'list') return { code: 0, stdout: JSON.stringify(FIXTURE_ROWS.slice(0, 1)), stderr: '' }
      if (/\/(claude|codex|agy|gemini|opencode|grok|pi)$/.test(argv[0])) return responder.current(argv)
      return { code: 0, stdout: '', stderr: '' }
    },
  })
  return runs
}
const settle = async (runs: string[][], bin: RegExp, n = 1) => {
  for (let i = 0; i < 300 && runs.filter(r => bin.test(r[0])).length < n; i++) await new Promise(r => setTimeout(r, 10))
  await new Promise(r => setTimeout(r, 80))
}

test('summaries: Antigravity (agy) is called with --model; its old -m flag is refused', async () => {
  const responder = { current: ((argv: string[]) => argv.includes('-m')
    ? { code: 2, stdout: '', stderr: 'flags provided but not defined: -m' }
    : argv.includes('--model') ? { code: 0, stdout: SUMMARY_OK, stderr: '' } : { code: 1, stdout: '', stderr: 'no model' }) as SumRun }
  const runs = summaryMachine(['agy'], responder)
  const w = await mountWorker(main, { host: sumHost({ summarizer: 'antigravity:gemini-4-hydrogen', summarizerBackup: 'none' }) })
  await w.request('watches.list', { fresh: true })
  await settle(runs, /\/agy$/)
  const agy = runs.filter(r => r[0].endsWith('/agy'))
  assert.equal(agy.length, 1)
  assert.equal(agy[0][agy[0].indexOf('--model') + 1], 'gemini-4-hydrogen')
  assert.ok(!agy[0].includes('-m'))
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows[0].summary?.title, 'Gate Co: quote reply')
  assert.equal(b.rows[0].summary?.by, 'antigravity:gemini-4-hydrogen')
  assert.ok(!b.rows[0].summaryError)
  await w.deactivate()
})

test('summaries: every agent runs with its tools blocked, and never with a flag that skips permission', async () => {
  const cases: Array<[string, string, RegExp]> = [
    ['agy', 'antigravity:m', /"deny":\["command\(\*\)","write_file\(\*\)"/], ['gemini', 'gemini:m', /--policy \S+gemini-no-tools\.toml/],
    ['opencode', 'opencode:a/m', /--agent watches-writer/], ['codex', 'codex:m', /--sandbox read-only --ignore-user-config/], ['grok', 'grok:m', /--permission-mode dontAsk --deny Bash/], ['pi', 'pi:a/m', /--no-tools/],
  ]
  for (const [bin, id, block] of cases) {
    const runs = summaryMachine([bin], { current: () => ({ code: 0, stdout: SUMMARY_OK, stderr: '' }) })
    const w = await mountWorker(main, { host: sumHost({ summarizer: id, summarizerBackup: 'none' }) })
    await w.request('watches.list', { fresh: true })
    await settle(runs, new RegExp(`/${bin}$`))
    const line = runs.filter(r => r[0].endsWith('/' + bin)).at(-1)!.join(' ')
    assert.match(line, block, bin)
    assert.ok(!/skip-permissions|yolo|always-approve|--auto\b|--approve\b/.test(line), line)
    await w.deactivate()
  }
})

test('summaries: with nothing chosen and no Claude, an agent that is here writes them', async () => {
  const runs = summaryMachine(['agy'], { current: () => ({ code: 0, stdout: SUMMARY_OK, stderr: '' }) })
  const w = await mountWorker(main, { host: sumHost({ summarizerBackup: 'none' }) })
  await w.request('watches.list', { fresh: true })
  await settle(runs, /\/agy$/)
  const agy = runs.filter(r => r[0].endsWith('/agy'))
  assert.equal(agy.length, 1)
  assert.ok(!agy[0].includes('--model'))
  assert.equal((await w.request('watches.getSettings', {})).summarizer, '')
  await w.request('watches.saveSettings', { abbreviations: 'Acme Supply=Acme' })
  await w.request('watches.saveSettings', { summarizer: '' })
  await w.request('watches.list', { fresh: true })
  await new Promise(r => setTimeout(r, 60))
  assert.equal((await w.request('watches.getSettings', {})).summarizer, '')
  assert.equal(runs.filter(r => r[0].endsWith('/agy')).length, 1) // and saving something else rewrites nothing
  await w.deactivate()
})

test('summaries: no agy on the machine means no command is run (the Gemini CLI does not know Antigravity model ids) and the row says so', async () => {
  const responder = { current: (() => ({ code: 0, stdout: SUMMARY_OK, stderr: '' })) as SumRun }
  const runs = summaryMachine(['gemini'], responder)
  const w = await mountWorker(main, { host: sumHost({ summarizer: 'antigravity:gemini-4-hydrogen', summarizerBackup: 'none' }) })
  await w.request('watches.list', { fresh: true })
  await new Promise(r => setTimeout(r, 150))
  assert.equal(runs.filter(r => r[0].endsWith('/gemini')).length, 0)
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows[0].summary, null)
  assert.match(b.rows[0].summaryError ?? '', /no agent or model was found/i)
  await w.deactivate()
})

test('summaries: when every model fails the row carries both reasons, and a settings-only save does not retry', async () => {
  const responder = { current: ((argv: string[]) => argv[0].endsWith('/claude')
    ? { code: 1, stdout: '', stderr: 'banner\nusage limit reached' }
    : { code: 1, stdout: '', stderr: 'login required' }) as SumRun }
  const runs = summaryMachine(['claude', 'codex'], responder)
  const w = await mountWorker(main, { host: sumHost({ summarizer: 'haiku', summarizerBackup: 'codex-luna' }) })
  await w.request('watches.list', { fresh: true })
  await settle(runs, /\/codex$/)
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows[0].summary, null)
  assert.match(b.rows[0].summaryError ?? '', /usage limit reached/)
  assert.match(b.rows[0].summaryError ?? '', /login required/)
  assert.ok(b.rows[0].summaryError!.length <= 260)
  const calls = runs.filter(r => /\/(claude|codex)$/.test(r[0])).length
  await w.request('watches.saveSettings', { statusBarFormat: 'compact' })
  await new Promise(r => setTimeout(r, 100))
  assert.equal(runs.filter(r => /\/(claude|codex)$/.test(r[0])).length, calls)
  const again = await w.request('watches.list', { fresh: true })
  assert.match(again.rows[0].summaryError ?? '', /usage limit reached/)
  await w.deactivate()
})

test('summaries: a plug-in restart retries rows that failed earlier, and a success clears the error', async () => {
  const responder = { current: ((argv: string[]) => ({ code: 1, stdout: '', stderr: 'down' })) as SumRun }
  const runs = summaryMachine(['claude'], responder)
  const h = sumHost({ summarizer: 'haiku', summarizerBackup: 'none' }, { summaries: { a1b2c3d4: { h: 'stale', failedAt: Date.now() - 1000 } } })
  const w = await mountWorker(main, { host: h })
  await w.request('watches.list', { fresh: true })
  await settle(runs, /\/claude$/)
  // 0.5.0 stored a recent failedAt and no reason: the restart must have tried again anyway.
  assert.equal(runs.filter(r => r[0].endsWith('/claude')).length, 1)
  assert.match((await w.request('watches.list', { fresh: true })).rows[0].summaryError ?? '', /down/)
  await w.deactivate()
  responder.current = () => ({ code: 0, stdout: SUMMARY_OK, stderr: '' })
  const w2 = await mountWorker(main, { host: h })
  await w2.request('watches.list', { fresh: true })
  await settle(runs, /\/claude$/, 2)
  const b = await w2.request('watches.list', { fresh: true })
  assert.equal(b.rows[0].summary?.title, 'Gate Co: quote reply')
  assert.ok(!b.rows[0].summaryError)
  await w2.deactivate()
})

test('summaries: a failed refresh keeps the older summary and shows no error', async () => {
  const responder = { current: (() => ({ code: 1, stdout: '', stderr: 'down' })) as SumRun }
  const runs = summaryMachine(['claude'], responder)
  const old = { title: 'Older title', waiting: 'x', onFire: [], changed: '' }
  const w = await mountWorker(main, { host: sumHost({ summarizer: 'haiku', summarizerBackup: 'none' }, { summaries: { a1b2c3d4: { h: 'old-hash', s: old } } }) })
  await w.request('watches.list', { fresh: true })
  await settle(runs, /\/claude$/)
  assert.equal(runs.filter(r => r[0].endsWith('/claude')).length, 1)
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows[0].summary?.title, 'Older title')
  assert.ok(!b.rows[0].summaryError)
  await w.deactivate()
})

function modelsMachine(opts: { bins: string[]; files?: Record<string, string>; local?: Record<number, string[]>; agents: string[]; responder?: (argv: string[]) => { code: number; stdout: string; stderr: string } }) {
  const runs: string[][] & { inputs?: Array<string | undefined> } = []
  runs.inputs = []
  const files = opts.files ?? {}
  main.useDeps({
    home: '/home/test', tmp: '/tmp/test', listDir: () => [], watchDir: () => () => undefined,
    readText: async p => files[p] ?? null,
    exists: p => p === ENGINE || opts.bins.some(b => p === '/home/test/.local/bin/' + b) || p in files,
    run: async (argv, _ms, o) => {
      runs.push(argv)
      runs.inputs!.push(o?.input)
      if (argv[2] === 'list') return { code: 0, stdout: JSON.stringify(FIXTURE_ROWS.slice(0, 1)), stderr: '' }
      if (argv[1] === 'agent' && argv[2] === 'installed') return { code: 0, stdout: JSON.stringify({ result: { agents: opts.agents.map(id => ({ id, name: id[0].toUpperCase() + id.slice(1) })) } }), stderr: '' }
      if (argv[1] === 'agent' && argv[2] === 'models') return argv[4] === 'gemini'
        ? { code: 1, stdout: '', stderr: 'unsupported' }
        : { code: 0, stdout: JSON.stringify({ ok: true, result: { models: [{ id: argv[4] + '-model-1', label: 'Model 1' }] } }), stderr: '' }
      if (argv[0] === '/usr/bin/curl') {
        const url = argv[argv.length - 1]
        const port = Number(/:(\d+)\//.exec(url)?.[1])
        const ids = opts.local?.[port]
        if (!ids) return { code: 7, stdout: '', stderr: 'curl: (7) Failed to connect' }
        if (url.endsWith('/v1/models')) return { code: 0, stdout: JSON.stringify({ data: ids.map(id => ({ id })) }), stderr: '' }
        return opts.responder ? opts.responder(argv) : { code: 1, stdout: '', stderr: 'no responder' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })
  return runs
}
const PI_MODELS = { '/home/test/.pi/agent/models.json': JSON.stringify({ providers: { llamacpp: { baseUrl: 'http://127.0.0.1:9931/v1' }, cloud: { baseUrl: 'https://api.example.com:4443/v1' } } }) }

test('models: a model server running on this computer is offered, including one on a port named in Pi', async () => {
  const runs = modelsMachine({ bins: ['claude'], agents: ['claude'], files: PI_MODELS, local: { 9931: ['Qwen-9B', 'nomic-embed-text'], 11434: ['llama3.2'] } })
  const w = await mountWorker(main, { host: sumHost({ summarizer: 'off' }) })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  assert.deepEqual(st.availableModels.filter(x => x.agent === 'local').map(x => x.value).sort(), ['local:11434/llama3.2', 'local:9931/Qwen-9B'])
  assert.ok(!runs.some(r => r[0] === '/usr/bin/curl' && r.some(a => a.includes('example.com') || a.includes(':4443'))))
  await w.deactivate()
})

test('models: an agent whose command is not on this computer, or that summaries cannot run, is not listed', async () => {
  modelsMachine({ bins: ['claude'], agents: ['claude', 'grok', 'codex', 'cursor', 'pi'] })
  const w = await mountWorker(main, { host: sumHost({ summarizer: 'off' }) })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  assert.deepEqual([...new Set(st.availableModels.map(x => x.agent))], ['claude'])
  await w.deactivate()
})

test('models: Gemini CLI models are listed only when the CLI has a way to sign in', async () => {
  const settingsPath = '/home/test/.gemini/settings.json'
  const cases: Array<[Record<string, string>, boolean]> = [
    [{ [settingsPath]: JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }), '/home/test/.gemini/.env': 'OTHER=1\n' }, false],
    [{ '/home/test/.gemini/.env': 'GEMINI_API_KEY=\nOTHER=1\n' }, false],
    [{ '/home/test/.gemini/.env': '# GEMINI_API_KEY=abc123\n' }, false],
    [{ '/home/test/.gemini/.env': 'export GEMINI_API_KEY="abc123"\n' }, true],
    [{ '/home/test/.gemini/.env': 'GEMINI_API_KEY=abc123\n' }, true],
    [{ [settingsPath]: JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }) }, false],
    [{ [settingsPath]: JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }), '/home/test/.gemini/oauth_creds.json': '{}' }, true],
  ]
  for (const [files, shown] of cases) {
    modelsMachine({ bins: ['gemini'], agents: ['gemini'], files })
    const w = await mountWorker(main, { host: sumHost({ summarizer: 'off' }) })
    const st = await w.request('watches.getSettings', { refreshTools: true })
    assert.equal(st.availableModels.some(x => x.agent === 'gemini'), shown, JSON.stringify(files))
    assert.ok(!st.availableModels.some(x => x.modelId === 'gemini-2.5-pro'), 'Google retired gemini-2.5-pro (404 on 2026-12-15)')
    await w.deactivate()
  }
})

test('summaries: a local model is called on 127.0.0.1 and its reply becomes the summary', async () => {
  const reply = JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"title":"Local summary","waiting":"a reply","onFire":[],"changed":""}' } }] })
  const runs = modelsMachine({ bins: [], agents: [], local: { 9931: ['Qwen-9B'] }, responder: () => ({ code: 0, stdout: reply, stderr: '' }) })
  const w = await mountWorker(main, { host: sumHost({ summarizer: 'local:9931/Qwen-9B', summarizerBackup: 'none' }) })
  await w.request('watches.list', { fresh: true })
  const posted = () => runs.filter(r => r[0] === '/usr/bin/curl' && r.includes('http://127.0.0.1:9931/v1/chat/completions'))
  for (let i = 0; i < 300 && !posted().length; i++) await new Promise(r => setTimeout(r, 10))
  await new Promise(r => setTimeout(r, 80))
  assert.equal(posted().length, 1)
  const call = posted()[0]
  assert.equal(call[1], '-q') // ignore ~/.curlrc
  assert.equal(call[call.indexOf('--data-binary') + 1], '@-') // the watch's text goes over stdin, not in the process list
  assert.equal(JSON.parse(runs.inputs![runs.indexOf(call)]!).model, 'Qwen-9B')
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows[0].summary?.title, 'Local summary')
  assert.equal(b.rows[0].summary?.by, 'local:9931/Qwen-9B')
  await w.deactivate()
})

test('summaries: the Gemini CLI is told it may read its saved key in the summary folder (it skips ~/.gemini/.env in an untrusted folder)', async () => {
  const seen: Array<Record<string, string | undefined> | undefined> = []
  main.useDeps({
    home: '/home/test', tmp: '/tmp/test', listDir: () => [], watchDir: () => () => undefined, readText: async () => null,
    exists: p => p === ENGINE || p === '/home/test/.local/bin/gemini',
    run: async (argv, _ms, opts) => {
      if (argv[2] === 'list') return { code: 0, stdout: JSON.stringify(FIXTURE_ROWS.slice(0, 1)), stderr: '' }
      if (argv[0].endsWith('/gemini')) {
        seen.push(opts?.env as Record<string, string | undefined> | undefined)
        return opts?.env?.GEMINI_CLI_TRUST_WORKSPACE === 'true'
          ? { code: 0, stdout: SUMMARY_OK, stderr: '' }
          : { code: 1, stdout: '', stderr: 'When using Gemini API, you must specify the GEMINI_API_KEY environment variable.' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })
  const w = await mountWorker(main, { host: sumHost({ summarizer: 'gemini:gemini-3.5-flash-lite', summarizerBackup: 'none' }) })
  await w.request('watches.list', { fresh: true })
  for (let i = 0; i < 300 && !seen.length; i++) await new Promise(r => setTimeout(r, 10))
  await new Promise(r => setTimeout(r, 80))
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows[0].summary?.by, 'gemini:gemini-3.5-flash-lite')
  await w.deactivate()
})

test('models: an unreadable OpenCode config leaves every OpenRouter model listed', async () => {
  modelsMachine({ bins: ['opencode'], agents: ['opencode'], files: { '/home/test/.config/opencode/opencode.json': '{ not json' } })
  const w = await mountWorker(main, { host: sumHost({ summarizer: 'off' }) })
  const st = await w.request('watches.getSettings', { refreshTools: true })
  assert.equal(st.availableModels.filter(x => x.agent === 'opencode').length, 1)
  await w.deactivate()
})

// A llama.cpp model server: reports whether each model is loaded, answers summaries, and takes unload requests.
function routerMachine(opts: { before?: string; busyAfter?: boolean; fail?: boolean; rows?: number }) {
  const calls: string[] = []
  let state = opts.before
  main.useDeps({
    home: '/home/test', tmp: '/tmp/test', listDir: () => [], watchDir: () => () => undefined, readText: async () => null,
    exists: p => p === ENGINE,
    run: async (argv, _ms, o) => {
      if (argv[2] === 'list') return { code: 0, stdout: JSON.stringify(FIXTURE_ROWS.slice(0, opts.rows ?? 1)), stderr: '' }
      if (argv[0] !== '/usr/bin/curl') return { code: 0, stdout: '', stderr: '' }
      const url = argv[argv.length - 1]
      if (url.endsWith('/v1/models')) { calls.push('state'); return { code: 0, stdout: JSON.stringify({ data: [{ id: 'Qwen-9B', ...(state ? { status: { value: state } } : {}) }] }), stderr: '' } }
      if (url.includes('/slots?model=')) { calls.push('slots'); return { code: 0, stdout: JSON.stringify([{ id: 0, is_processing: !!opts.busyAfter }]), stderr: '' } }
      if (url.endsWith('/models/unload')) { calls.push('unload ' + JSON.parse(o?.input ?? '{}').model); state = 'unloaded'; return { code: 0, stdout: '{"success":true}', stderr: '' } }
      if (url.endsWith('/v1/chat/completions')) {
        calls.push('summary')
        if (state) state = 'loaded'
        return opts.fail
          ? { code: 22, stdout: '', stderr: 'curl: (22) The requested URL returned error: 500' }
          : { code: 0, stdout: JSON.stringify({ choices: [{ message: { content: SUMMARY_OK } }] }), stderr: '' }
      }
      return { code: 7, stdout: '', stderr: 'unexpected ' + url }
    },
  })
  return calls
}
const runRouter = async (calls: string[], summaries = 1) => {
  const w = await mountWorker(main, { host: sumHost({ summarizer: 'local:9931/Qwen-9B', summarizerBackup: 'none' }) })
  await w.request('watches.list', { fresh: true })
  for (let i = 0; i < 300 && calls.filter(c => c === 'summary').length < summaries; i++) await new Promise(r => setTimeout(r, 10))
  await new Promise(r => setTimeout(r, 400))
  const board = await w.request('watches.list', {})
  await w.deactivate()
  return board
}

for (const before of ['unloaded', 'sleeping']) {
  test(`local model: one that was ${before} when Watches needed it is unloaded again after the summary`, async () => {
    const calls = routerMachine({ before })
    await runRouter(calls)
    assert.ok(calls.includes('summary'))
    assert.deepEqual(calls.filter(c => c.startsWith('unload')), ['unload Qwen-9B'])
    assert.ok(calls.indexOf('unload Qwen-9B') > calls.lastIndexOf('summary'))
  })
}
test('local model: several summaries share one load, and it is unloaded once at the end', async () => {
  const calls = routerMachine({ before: 'unloaded', rows: 3 })
  await runRouter(calls, 2)
  assert.ok(calls.filter(c => c === 'summary').length >= 2)
  assert.deepEqual(calls.filter(c => c.startsWith('unload')), ['unload Qwen-9B'])
  assert.ok(calls.indexOf('unload Qwen-9B') > calls.lastIndexOf('summary'))
})
test('local model: one that something else already had loaded is left alone', async () => {
  const calls = routerMachine({ before: 'loaded' })
  await runRouter(calls)
  assert.ok(calls.includes('summary'))
  assert.ok(!calls.some(c => c.startsWith('unload')))
})
test('local model: not unloaded while something else is in the middle of using it', async () => {
  const calls = routerMachine({ before: 'unloaded', busyAfter: true })
  await runRouter(calls)
  assert.ok(calls.includes('slots'))
  assert.ok(!calls.some(c => c.startsWith('unload')))
})
test('local model: a failed summary still gives the memory back', async () => {
  const calls = routerMachine({ before: 'unloaded', fail: true })
  await runRouter(calls)
  assert.deepEqual(calls.filter(c => c.startsWith('unload')), ['unload Qwen-9B'])
})
test('local model: a server that does not report load state is never sent an unload', async () => {
  const calls = routerMachine({})
  await runRouter(calls)
  assert.ok(calls.includes('summary'))
  assert.ok(!calls.some(c => c.startsWith('unload') || c === 'slots'))
})

test('the list kept after a summary is written holds nothing Orca cannot pass on to the panel', async () => {
  const calls = routerMachine({ before: 'unloaded' })
  const board = await runRouter(calls)
  const holes: string[] = []
  const walk = (v: unknown, at: string) => {
    if (v === undefined) holes.push(at)
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`)
  }
  walk(board, 'board')
  assert.ok(calls.includes('summary'))
  assert.deepEqual(holes, [])
})

test('bots: a watch started in a bot home carries its bot and sidebar folder; without the saved folders it carries the bot alone', async () => {
  const home = '/home/test/.orca/bots/lease-bot'
  for (const saved of [true, false]) {
    fakeMachine({ [`${home}/bot.json`]: JSON.stringify({ id: 'bot-1' }) })
    const queries: string[][] = []
    main.useDeps({
      home: '/home/test', tmp: '/tmp/test',
      run: async argv => {
        if (argv[0] === '/usr/bin/sqlite3') { queries.push(argv); return { code: 0, stdout: JSON.stringify({ folders: [{ id: 'f1', name: 'Ops', keys: ['local/bot-1'] }] }), stderr: '' } }
        return { code: 0, stdout: argv[2] === 'list' ? JSON.stringify([{ ...FIXTURE_ROWS[0], cwd: home }, FIXTURE_ROWS[1]]) : '', stderr: '' }
      },
      readText: async p => (p === `${home}/bot.json` ? JSON.stringify({ id: 'bot-1' }) : null),
      writeText: async () => undefined, remove: async () => undefined, append: async () => undefined,
      watchDir: () => () => undefined, listDir: () => [],
      exists: p => p === ENGINE || (saved && p.endsWith('/profiles/local-default/profile-state.db')),
    })
    const w = await mountWorker(main, { host: host() })
    const b = await w.request('watches.list', { fresh: true })
    assert.deepEqual(b.rows.map(r => [r.bot, r.botFolder]), [['bot-1', saved ? 'f1' : ''], ['', '']])
    assert.deepEqual(b.botFolders, saved ? [{ id: 'f1', name: 'Ops' }] : [])
    // Read-only, and only the folders field.
    assert.ok(queries.every(q => q[1] === '-readonly' && /botSidebarFolders/.test(q.at(-1)!)))
    await w.deactivate()
  }
})

test('cached summaries lead with the company from the thread, keeping the topic', async () => {
  fakeMachine()
  const old = { title: 'Sam: invoice corrections', waiting: 'Any reply in the NorthWind email thread from Sam.', onFire: [], changed: '' }
  const w = await mountWorker(main, { host: sumHost({ summarizer: 'off' }, { summaries: { a1b2c3d4: { h: 'old-hash', s: old } } }) })
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows[0].summary?.title, 'NorthWind: invoice corrections')
  await w.deactivate()
})

test('old global phone preference keeps notice frequency without enabling texts', async () => {
  const path = '/home/test/.claude/watch/config.json'
  const machine = fakeMachine({ [path]: JSON.stringify({ alert_default: 'always' }) })
  const w = await mountWorker(main, { host: host() })
  assert.equal((await w.request('watches.getSettings')).engineConfig.alertDefault, 'message')
  await w.request('watches.saveEngineConfig', { alertDefault: 'always' })
  assert.equal(JSON.parse(machine.written[path]).alert_default, 'message')
  await w.deactivate()
})

test('a panel update detects a stale background watcher until the engine is updated', async () => {
  const path = '/home/test/.claude/watch/bin/watch.py'
  const files = { [path]: 'def tell_owner(w, dm, text): pass' }
  fakeMachine(files)
  const w = await mountWorker(main, { host: host() })
  assert.equal((await w.request('watches.list', { fresh: true })).needsAlertUpdate, true)
  files[path] = 'def custom_is_phone(cfg): pass'
  assert.equal((await w.request('watches.list', { fresh: true })).needsAlertUpdate, false)
  await w.deactivate()
})

test('a reply after a dated message is not a deadline for the contact', async () => {
  const row = { ...FIXTURE_ROWS[0], label: 'Acme: lease renewal', waiting_for: 'Any reply in the Acme thread after our December 25, 2026 message to Sam.' }
  main.useDeps({
    home: '/home/test', tmp: '/tmp/test', listDir: () => [], watchDir: () => () => undefined,
    readText: async () => null, exists: p => p === ENGINE,
    run: async argv => ({ code: 0, stdout: argv[2] === 'list' ? JSON.stringify([row]) : '', stderr: '' }),
  })
  const old = { title: 'Acme: lease renewal', waiting: 'Reply from Sam by Dec 25, 2026', onFire: [], changed: '' }
  const w = await mountWorker(main, { host: sumHost({ summarizer: 'off' }, { summaries: { a1b2c3d4: { h: 'old-hash', s: old } } }) })
  const b = await w.request('watches.list', { fresh: true })
  assert.equal(b.rows[0].summary?.waiting, 'Reply from Sam')
  await w.deactivate()
})
