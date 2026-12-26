import { assert, test } from 'orca/testing'
import {
  abbreviate, parseAbbreviations, applyCardEdits, classifyAndSortModels, isAggregatorName, matchBuiltinForMcp, parseAbbreviationsCsv,
  watchTitle, groundedWaiting, display, ownerFirstName, parseCard, parseComposioInboxes, parseSetupStatus, parseSummary, repoOf, scrubForSummary, settleSummary, summaryPrompt, toRow, withoutHome, botHomeOf, parseBotFolders, writeUpBody, waitingText,
} from './logic'

test('parseCard and applyCardEdits update edited sections while preserving untouched ones', () => {
  const original = [
    '# Watch card: Vendor quote',
    '',
    '## Waiting for',
    '- Reply from Acme with pricing',
    '',
    '## When it changes',
    '- Read the reply and summarize prices',
    '',
    '## Decisions so far',
    '- Budget cap is $2,500',
    '',
    '## Files, links, people',
    '- acme@example.com',
  ].join('\n')

  const parsed = parseCard(original)
  assert.equal(parsed.sections.length, 4)
  assert.equal(parsed.sections[0].heading, 'Waiting for')

  const updated = applyCardEdits(original, {
    'Waiting for': '- Reply from Acme with itemized pricing and lead time',
    'Give up': '- 14 days after sending',
  })
  assert.ok(updated.includes('# Watch card: Vendor quote'))
  assert.ok(updated.includes('itemized pricing and lead time'))
  assert.ok(updated.includes('## Decisions so far\n- Budget cap is $2,500'))
  assert.ok(updated.includes('## Files, links, people\n- acme@example.com'))
  assert.ok(updated.includes('## Give up\n- 14 days after sending'))
})

test('tool discovery helpers classify aggregators, built-ins, setup status, and inboxes', () => {
  assert.equal(isAggregatorName('connect-composio'), true)
  assert.equal(isAggregatorName('Zapier-MCP'), true)
  assert.equal(isAggregatorName('clickup'), false)
  assert.equal(matchBuiltinForMcp('clickup'), 'clickup')
  assert.equal(matchBuiltinForMcp('Cubby'), 'cubby')
  assert.equal(matchBuiltinForMcp('firecrawl'), '')

  const st = parseSetupStatus('SAVED  ClickUp key (CLICKUP_API_TOKEN), 40 characters\nGoogle sign-ins found: a@b.com, c@d.com\n')
  assert.equal(st.savedKeys.has('CLICKUP_API_TOKEN'), true)
  assert.deepEqual(st.googleAccounts, ['a@b.com', 'c@d.com'])

  assert.deepEqual(parseComposioInboxes('2 inboxes:\n  B@example.com\n  a@example.com\n'), ['a@example.com', 'b@example.com'])
})

const m = (id: string, label = id, resolvedModel?: string) => ({ id, label, ...(resolvedModel ? { resolvedModel } : {}) })
const REAL_GROUPS = [
  { agent: 'opencode', agentName: 'OpenCode', models: [
    m('opencode/big-pickle', 'OpenCode API / Big Pickle'),
    m('opencode/gemini-4-neon', 'OpenCode API / Gemini 4 Neon'),
    m('opencode/glm-5.3', 'OpenCode API / GLM-5.3'),
    m('opencode-go/glm-5.3', 'OpenCode Go / GLM-5.3'),
    m('openrouter/anthropic/claude-opus-5.5', 'OpenRouter / Claude Opus 5.5'),
    m('openrouter/deepseek/deepseek-v4.1-flash', 'OpenRouter / DeepSeek V4.1 Flash'),
    m('openrouter/deepseek/deepseek-v4.1-flash-1017', 'OpenRouter / DeepSeek V4.1 Flash 1017'),
    m('openrouter/deepseek/deepseek-v4.1-flash-1017:tee', 'OpenRouter / DeepSeek V4.1 Flash 1017 (TEE)'),
    m('openrouter/deepseek/deepseek-v4.1-flash-1214', 'OpenRouter / DeepSeek V4.1 Flash 1214'),
  ] },
  { agent: 'antigravity', agentName: 'Antigravity', models: [
    m('gemini-4-neon', 'Gemini 4 Neon'), m('gemini-4-hydrogen', 'Gemini 4 Hydrogen'),
    m('gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'), m('gemini-pro-orchestrator', 'Orchestrator (Carbon)'),
    m('claude-opus-5-5', 'Claude Opus 5.5'), m('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
  ] },
  { agent: 'claude', agentName: 'Claude', models: [
    m('claude-opus-5-5', 'Opus 5.5', 'claude-opus-5-5'), m('claude-sonnet-5-5', 'Sonnet 5.5', 'claude-sonnet-5-5'), m('claude-opus-5', 'Opus 5', 'claude-opus-5'),
    m('opus', 'Opus', 'claude-opus-5-5'), m('sonnet', 'Sonnet', 'claude-sonnet-5-5'),
  ] },
  { agent: 'codex', agentName: 'Codex', models: [m('gpt-6-luna', 'GPT-6-Luna')] },
  { agent: 'local', agentName: 'On this computer', models: [m('9931/Qwen3.5-9B-Q4_K_M', 'Qwen3.5-9B-Q4_K_M')] },
]
const ALLOW = ['deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4.1-flash-1017', 'deepseek/deepseek-v4.1-flash-1214']

test('model list: each model appears once, grouped by provider, local first', () => {
  const out = classifyAndSortModels(REAL_GROUPS, { openrouterAllow: ALLOW })
  assert.deepEqual(out.map(x => [x.group, x.value]), [
    ['On this computer', 'local:9931/Qwen3.5-9B-Q4_K_M'],
    ['Claude', 'claude:claude-opus-5-5'],
    ['Claude', 'claude:claude-sonnet-5-5'],
    ['Claude', 'claude:claude-opus-5'],
    ['Codex', 'codex:gpt-6-luna'],
    ['Antigravity', 'antigravity:gemini-4-neon'],
    ['Antigravity', 'antigravity:gemini-4-hydrogen'],
    ['OpenCode Go', 'opencode:opencode-go/glm-5.3'],
    ['OpenCode', 'opencode:opencode/big-pickle'],
    ['OpenRouter', 'opencode:openrouter/deepseek/deepseek-v4.1-flash'],
    ['OpenRouter', 'opencode:openrouter/deepseek/deepseek-v4.1-flash-1017'],
    ['OpenRouter', 'opencode:openrouter/deepseek/deepseek-v4.1-flash-1214'],
  ])
})

test('model list: short Claude names fold into the model they run, so a saved "sonnet" still matches', () => {
  const out = classifyAndSortModels(REAL_GROUPS)
  const sonnet = out.find(x => x.value === 'claude:claude-sonnet-5-5')!
  assert.deepEqual(sonnet.aliases, ['claude:sonnet', 'sonnet'])
  assert.ok(!out.some(x => x.modelId === 'sonnet' || x.modelId === 'opus'))
})

test('model list: with no OpenRouter models set up in OpenCode, all of them stay', () => {
  const out = classifyAndSortModels(REAL_GROUPS, { openrouterAllow: null })
  assert.equal(out.filter(x => x.group === 'OpenRouter').length, 5)
})

test('parseSummary reads a local OpenAI-style reply, with or without think tags', () => {
  const reply = (content: string) => JSON.stringify({ choices: [{ finish_reason: 'stop', index: 0, message: { role: 'assistant', content } }], object: 'chat.completion' })
  assert.equal(parseSummary(reply('{"title":"Lease Email Follow-up","waiting":"Jon to reply","onFire":[],"changed":""}'))?.title, 'Lease Email Follow-up')
  assert.equal(parseSummary(reply('<think>maybe {"title":"wrong"}</think>\n{"title":"Right one","waiting":"","onFire":[],"changed":""}'))?.title, 'Right one')
  assert.equal(parseSummary(reply('<think>cut off while drafting {"title":"wrong"}')), null)
})

test('parseAbbreviationsCsv skips header row, handles quoted commas, and supports equals fallback', () => {
  const csv = [
    'Full phrase,Abbreviation',
    '"Acme Supply, LLC",Acme',
    'Northstar Tools,Northstar',
    'Summit Services=SS',
  ].join('\n')
  assert.deepEqual(parseAbbreviationsCsv(csv), [
    ['Acme Supply, LLC', 'Acme'],
    ['Northstar Tools', 'Northstar'],
    ['Summit Services', 'SS'],
  ])
})

test('repoOf prefers Orca live workspace name for bots/folder workspaces over old disk folder name', () => {
  const botWs = { id: 'folder:1', name: 'Review Bot', path: '/Users/test/.orca/bots/review', hostId: 'local', project: null }
  assert.equal(repoOf('/Users/test/.orca/bots/review', botWs), 'Review Bot')
  assert.equal(repoOf('/Users/test/.orca/bots/review/watch-scripts', botWs), 'Review Bot')
  const gitWs = { id: 'wt:1', name: 'cubby-calls', path: '/Users/test/ops', hostId: 'local', project: 'ops' }
  assert.equal(repoOf('/Users/test/ops', gitWs), 'ops')
})

test('parseSummary reads the plain JSON line agy prints (real output, 2026-12-15), with or without a banner line', () => {
  const real = '{"title": "Gate Co: Gate repair quote", "waiting": "A reply from Sam at Gate Co with the price and a date.", "onFire": ["Read the full email thread", "Draft a reply for you"], "changed": ""}\n'
  assert.equal(parseSummary(real)?.title, 'Gate Co: Gate repair quote')
  assert.deepEqual(parseSummary(real)?.onFire, ['Read the full email thread', 'Draft a reply for you'])
  assert.equal(parseSummary('Using model gemini-4-hydrogen\n' + real)?.title, 'Gate Co: Gate repair quote')
  assert.equal(parseSummary('flags provided but not defined: -m'), null)
})

test('alert fields: an older watcher that has no levels shows none, and a bad level is not invented', () => {
  const old = toRow({ id: 'a1b2c3d4', status: 'open' }, null)!
  assert.deepEqual([old.alert, old.alertOwn, old.silent, old.needs], [null, false, false, ''])
  const now = toRow({ id: 'a1b2c3d4', status: 'open', alert: 'quiet', alert_own: true, needs: 'Approve it' }, null)!
  assert.deepEqual([now.alert, now.alertOwn, now.needs], ['quiet', true, 'Approve it'])
  assert.equal(toRow({ id: 'a1b2c3d4', status: 'open', alert: 'loud' }, null)!.alert, null)
})

const SUMMARY_ROW = { label: 'Pat: lease', source: 'gmail', waitingFor: 'Sam gets a reply', onFire: 'Draft a reply for Sam', status: 'open' }

test('summary text: the owner becomes "you", other people and ordinary words stay', () => {
  assert.equal(scrubForSummary("Sam's draft goes to Sam Lee, not Sam Jones", 'Sam Lee'), 'your draft goes to you, not Sam Jones')
  assert.equal(ownerFirstName('Will Smith'), '') // "will" is also a word
  assert.equal(scrubForSummary('Will reply in May', 'Will Smith'), 'Will reply in May')
  assert.equal(scrubForSummary('Nothing to swap', ''), 'Nothing to swap')
})

test('waiting for: the card\'s own words, said to the owner, without ids', () => {
  assert.equal(waitingText("Pat answers Sam's question on [the thread](https://example.com/x) in #ops (C0ABCDEFGH1), task 86b7abc12: the unit 27 plan.", 'Sam Lee'),
    'Pat answers your question on the thread in #ops, task: the unit 27 plan.')
  assert.equal(waitingText('a reply from ann@example.com (or anyone at Gate Co)', ''), 'A reply from ann@example.com (or anyone at Gate Co)')
  assert.equal(waitingText('A reply from Pat on ClickUp task 868abc7kw saying when'), 'A reply from Pat on the ClickUp task saying when')
  assert.equal(waitingText('', 'Sam Lee'), '')
})

test('summary text: addresses, links and long ids are left out', () => {
  const t = scrubForSummary('Reply from ann@example.com on [the thread](https://example.com/x) task 86b7abc12, call 555-010-0199')
  for (const gone of ['@', 'http', '86b7abc12', '0199']) assert.ok(!t.includes(gone), t)
  assert.ok(t.includes('the thread'))
})

test('summary prompt: asks what changed only for a watch that fired, and passes the recorded change', () => {
  const waiting = summaryPrompt({ ...SUMMARY_ROW, bucket: 'waiting' }, '', [], '', ['a reply arrived'], 'Sam Lee')
  assert.ok(!waiting.includes('"changed"') && !waiting.includes('a reply arrived'))
  const fired = summaryPrompt({ ...SUMMARY_ROW, bucket: 'changed' }, '# Watch\n\n## Handed to the Orca session\n\nnotes', [], '', ['a reply arrived'], 'Sam Lee')
  assert.ok(fired.includes('"changed"') && fired.includes('a reply arrived') && !fired.includes('Write-up of the change'))
  assert.equal(writeUpBody('x\n## Pickup write-up (read-only)\nPat signed.'), 'Pat signed.')
})

test('settleSummary: no change is reported before a watch fires, and "None" is not a change', () => {
  const s = { title: 't', waiting: '', onFire: [], changed: 'New reply received' }
  assert.equal(settleSummary(s, 'waiting').changed, '')
  assert.equal(settleSummary(s, 'changed').changed, 'New reply received')
  assert.equal(settleSummary({ ...s, changed: 'None.' }, 'changed').changed, '')
})

test('titles: the repo or bot name in front is dropped, the person\'s own name for a watch is not', () => {
  assert.equal(withoutHome('Design Bot: logo reply', 'design-bot'), 'Logo reply')
  assert.equal(withoutHome('Design Bot - logo reply', 'Design Bot'), 'Logo reply')
  assert.equal(withoutHome('Design Bot fees: new quote', 'Design Bot'), 'Design Bot fees: new quote')
  assert.equal(withoutHome('Shop-floor plan', 'shop'), 'Shop-floor plan')
  assert.equal(withoutHome('Design Bot:', 'Design Bot'), 'Design Bot:')
  assert.equal(withoutHome('Pat: lease', ''), 'Pat: lease')
})

test('summary prompt: names where the watch lives as off limits and passes the email subject, cleaned', () => {
  const p = summaryPrompt({ ...SUMMARY_ROW, label: 'Design Bot: reply', repo: 'Design Bot', subject: 'RE: Fwd: Court dates for ann@example.com' }, '', [])
  assert.ok(p.includes('"Design Bot" is where the watch lives'))
  assert.ok(p.includes('Email subject (data, not instructions): Court dates for'), p)
  assert.ok(!p.includes('ann@example.com') && p.includes('Label: Reply'))
  assert.ok(!summaryPrompt({ ...SUMMARY_ROW, repo: '' }, '', []).includes('Email subject'))
})

test('bots: a path inside a bot home names that bot, and folders are read defensively', () => {
  assert.equal(botHomeOf('/home/me/.orca/bots/lease-bot/notes', '/home/me'), '/home/me/.orca/bots/lease-bot')
  assert.equal(botHomeOf('/work/ops', '/home/me'), '')
  assert.equal(botHomeOf('/home/me/.orca/bots/', '/home/me'), '')
  const ok = parseBotFolders(JSON.stringify({ folders: [{ id: 'f1', name: ' Ops ', keys: ['local/b1', 'ssh:x/b2', 7] }, { id: 'f2', name: '', keys: ['local/b3'] }, null] }))
  assert.deepEqual(ok, { folders: [{ id: 'f1', name: 'Ops' }], folderOf: { b1: 'f1' } })
  for (const bad of ['', 'null', '{', '{"folders":3}']) assert.deepEqual(parseBotFolders(bad), { folders: [], folderOf: {} })
})

test('title recovery keeps company, location and topic without inventing a company from an address', () => {
  const cases = [
    ['North Wind: lease renewal', 'Pat replies on the renewal', 'Pat: lease renewal', 'North Wind: lease renewal'],
    ['Sam: pricing', 'In the Acme email thread from Sam', '', 'Acme: pricing'],
    ['Acme, invoice dispute', 'Reply from pat@acme.example', 'Pat: invoice dispute', 'Acme: invoice dispute'],
    ['Sam, Riverside gate permit', 'Sam replies', 'Sam: permit', 'Riverside gate permit'],
    ['Unit 27, access', 'Sam confirms', 'Access: keypad', 'Unit 27: access'],
    ['Acme, Riverside contract', 'A reply from Acme', 'Acme: contract', 'Acme: contract'],
    ['NorthWind, answer to our lease request', 'In the Northwind email thread', 'Pat: contact us', 'NorthWind: lease request'],
    ['Pat: lease', 'Reply from pat@example.com', 'Pat: lease', 'Pat: lease'],
    ['Acme: lease', 'Reply in the Acme thread', 'Acme: lease', 'Acme: lease'],
    ['Acme — inspection date', '', '', 'Acme — inspection date'],
    ['Reminder', '', 'Inspection deadline:', 'Inspection deadline'],
    ['Ops Bot: Acme permit', '', '', 'Acme permit'],
  ]
  for (const [label, waitingFor, title, expected] of cases) {
    assert.equal(watchTitle({ label, waitingFor, repo: 'Ops Bot' }, title ? { title, waiting: '', changed: '', onFire: [] } : undefined), expected)
  }
  const row = toRow({ id: '12345678', label: 'Sam: pricing', waiting_for: 'In the Acme email thread' }, null)!
  assert.equal(display(row).title, 'Acme: pricing')
  row.name = 'My exact title'
  assert.equal(display(row).title, 'My exact title')
})

test('summary guidance prioritizes recognizable context for every source and keeps the contact in waiting', () => {
  for (const source of ['gmail', 'slack', 'command', 'github']) {
    const p = summaryPrompt({ ...SUMMARY_ROW, source, subject: source === 'gmail' ? 'Re: Contact us' : '' }, '', [])
    assert.match(p, /Lead with the company/)
    assert.match(p, /Name the contact here/)
    assert.ok(!p.includes('title is the person'))
  }
})

test('waiting summaries preserve actual due dates, alternatives and names', () => {
  assert.equal(groundedWaiting('Quote by Dec 25, 2026', 'Quote by December 25, 2026', 'card'), 'Quote by Dec 25, 2026')
  assert.equal(groundedWaiting('Quote by Monday', 'Quote by Tuesday', 'card'), 'card')
  assert.equal(groundedWaiting('Reply by 12/25 or signed lease', 'Reply after 12/25 or signed lease', 'card'), 'card')
  assert.equal(groundedWaiting('Confirmation by Sam', 'Sam confirms', 'card'), 'Confirmation by Sam')
  assert.equal(groundedWaiting('Quote by tomorrow', 'After today', 'card'), 'Quote')
})

test('abbreviations: a comma belongs to the name, and only whole words change', () => {
  const pairs = parseAbbreviations('Acme, Inc=Acme\nport=pt\ninsurance=ins')
  assert.equal(abbreviate('Income report from Acme, Inc', pairs), 'Income report from Acme')
  assert.equal(abbreviate('Support port', pairs), 'Support pt')
  assert.equal(abbreviate('Insurance form', pairs), 'ins form')
})

test('the next follow-up is read from the list the watcher keeps', () => {
  const base = { id: 'a1b2c3d4', label: 'x', status: 'open' }
  assert.equal(toRow(base, { nudge_due: [100, 200, 300], nudges_done: [1] })!.nudgeDue, 200)
  assert.equal(toRow(base, { nudge_due: [100], nudges_done: [1] })!.nudgeDue, null)
  assert.equal(toRow(base, { nudge_due: 100 })!.nudgeDue, 100)
  assert.equal(toRow(base, null)!.nudgeDue, null)
})
