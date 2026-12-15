import { assert, test } from 'orca/testing'
import {
  applyCardEdits, classifyAndSortModels, isAggregatorName, matchBuiltinForMcp, parseAbbreviationsCsv,
  parseCard, parseComposioInboxes, parseSetupStatus, parseSummary, repoOf,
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

test('classifyAndSortModels puts frontier models first ahead of other connected models', () => {
  const out = classifyAndSortModels([
    { agent: 'opencode', agentName: 'OpenCode', models: [{ id: 'opencode/deepseek-v4', label: 'DeepSeek V4' }] },
    { agent: 'codex', agentName: 'Codex', models: [{ id: 'gpt-6-luna', label: 'GPT-6-Luna' }] },
    { agent: 'claude', agentName: 'Claude', models: [{ id: 'claude-haiku-5-5', label: 'Haiku 5.5' }] },
    { agent: 'antigravity', agentName: 'Antigravity', models: [{ id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' }, { id: 'gemini-pro-orchestrator', label: 'Orchestrator' }] },
  ])
  assert.deepEqual(out.map(m => [m.value, m.tier]), [
    ['claude:claude-haiku-5-5', 'frontier'],
    ['codex:gpt-6-luna', 'frontier'],
    ['antigravity:gemini-4-hydrogen', 'frontier'],
    ['antigravity:gemini-pro-orchestrator', 'other'],
    ['opencode:opencode/deepseek-v4', 'other'],
  ])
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
