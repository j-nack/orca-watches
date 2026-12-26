// Renders the real panel HTML/CSS/JS against a mock Orca host in headless Chrome and
// drives the list + settings interactions end to end. No network or real plugin data.
//
// Run: node tests/panel-smoke.mjs            (SCENARIO=list runs one part)
// Needs Google Chrome (or set CHROME_BIN).
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..')
const chrome = process.env.CHROME_BIN || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find(p => existsSync(p))
if (!chrome) {
  console.error('panel-smoke: Google Chrome not found; set CHROME_BIN')
  process.exit(1)
}

const mockOrca = String.raw`
window.__requests = []
window.__storageSets = []
window.__stored = []
const __mem = {}
const now = Math.floor(Date.now() / 1000)
const row = (id, o) => ({
  id, label: '', status: 'open', bucket: 'waiting', source: 'command', what: '', waitingFor: '', nextStep: '', onFire: '',
  started: now - 3600, expires: now + 5 * 86400, lastChecked: now - 16 * 60, fired: null, closed: null, nudgeDue: null,
  cwd: '', lastError: '', fails: 0, alert: 'needed', alertOwn: false, silent: false, needs: '', outcome: '', reportAt: null, lastOk: null, wakeFailed: '', waiter: false, workspaceId: '', workspaceName: '', repo: 'feature-request-bot', name: '', summary: null,
  sessionIds: ['d93b565a-2ab2-40aa-aa11-111111111111'], agent: 'claude', hasCard: true, hasPickup: false, ...o,
})
const rows = [
  row('a1', { summary: { title: 'Orca: Descriptive agent tab titles', waiting: 'Reviewing whether the tab title change is ready to ship', onFire: [], changed: '' } }),
  row('a2', { waitingText: 'Pat answers your question about the unit 27 plan.', label: 'Request: OpenCode effort levels', summary: null, summaryError: 'antigravity:gemini-4-hydrogen: flags provided but not defined: -m <b id="injected">x</b> ' + 'Z'.repeat(160) }),
  row('a3', { summary: { title: 'Orca: Usage-aware worker picker', waiting: '', onFire: [], changed: '' }, expires: null }),
  row('b1', { bucket: 'changed', needs: 'Approve the draft reply', alert: 'always', alertOwn: true, status: 'delivered', source: 'clickup', repo: 'studio', expires: null, fired: now - 300, summary: { title: 'ClickUp: Checklist reset on reopen', waiting: '', onFire: [], changed: 'Checklist now resets when a task moves back to To do.' }, sessionIds: ['other-session-1234'] }),
  row('c1', { bucket: 'ended', status: 'expired', source: 'sheets', repo: 'web-app', expires: now - 3600, closed: now - 1800, fired: null, summary: null, sessionIds: [] }),
]
window.__rows = rows
const settings = () => ({
  summarizer: 'claude-sonnet',
  summarizerCommand: '',
  summarizerBackup: 'none',
  summarizerBackupCommand: '',
  abbreviations: 'insurance=ins\nproperty=prop',
  reviseAgent: 'claude',
  statusBarTone: 'neutral-alerts',
  statusBarFormat: 'full',
  iconOverrides: {},
  availableModels: [
    { value: 'local:11434/llama3.2', label: 'On this computer · llama3.2', agent: 'local', modelId: '11434/llama3.2', group: 'On this computer' },
    { value: 'claude-sonnet', label: 'Claude Sonnet', agent: 'claude', modelId: 'sonnet', group: 'Claude' },
    { value: 'codex', label: 'GPT-5 Codex', agent: 'codex', modelId: 'codex', group: 'Codex' },
    { value: 'claude:claude-haiku-5-5', label: 'Claude · Haiku 5.5', agent: 'claude', modelId: 'claude-haiku-5-5', group: 'Claude', aliases: ['claude:haiku', 'haiku'] },
  ],
  tools: [
    { id: 'gmail', name: 'Email', kind: 'builtin', status: 'ready', statusNote: '2 added inboxes', enabled: true, description: 'Watches email.', setupHint: 'Add an inbox.', children: [
      { id: 'inbox:a@example.com', label: 'a@example.com', detail: 'Apple Mail', enabled: true, removable: true },
      { id: 'inbox:b@example.com', label: 'b@example.com', detail: 'App password', enabled: true },
    ] },
    { id: 'clickup', name: 'ClickUp', kind: 'builtin', status: 'needs-setup', statusNote: 'Needs API key', enabled: false, keyName: 'CLICKUP_API_TOKEN', hasKey: false, description: 'Watches ClickUp.', setupHint: 'Direct API key.' },
    { id: 'slack', name: 'Slack', kind: 'builtin', status: 'ready', statusNote: 'Key saved', enabled: true, description: 'Watches Slack.', setupHint: 'Uses token.' },
    { id: 'sheets', name: 'Google Sheets', kind: 'builtin', status: 'needs-setup', statusNote: 'Needs Google sign-in', enabled: false, description: 'Watches Sheets.', setupHint: 'Google sign-in.' },
    { id: 'drive', name: 'Google Drive', kind: 'builtin', status: 'needs-setup', statusNote: 'Needs Google sign-in', enabled: false, description: 'Watches Drive.', setupHint: 'Google sign-in.' },
    { id: 'command', name: 'CLI / Script', kind: 'builtin', status: 'ready', statusNote: 'Local shell commands', enabled: true, description: 'Optional source.', setupHint: 'Built in.' },
    { id: 'cubby', name: 'Cubby', kind: 'builtin', status: 'needs-setup', statusNote: 'Needs API key', enabled: false, hidden: true, description: 'Hidden built-in.', setupHint: 'Key.' },
    { id: 'mcp:github', name: 'GitHub MCP', kind: 'mcp', status: 'local-mcp', statusNote: 'Local MCP · ready to watch', enabled: false, description: 'Local MCP.', setupHint: 'Ready.' },
    { id: 'mcp:gitlab', name: 'GitLab', kind: 'mcp', status: 'online-only', statusNote: 'Agent sessions only', enabled: false, hidden: true, description: 'Hidden MCP.', setupHint: 'Online.' },
    { id: 'mcp:connect-composio', name: 'Composio', kind: 'mcp', status: 'ready', statusNote: '3 connected accounts across 3 apps', enabled: false, isAggregator: true, description: 'Multi-app connector.', setupHint: 'Save key.', keyName: 'COMPOSIO_CONSUMER_KEY', hasKey: true, children: [
      { id: 'github:alice', label: 'alice@example.com', detail: 'GitHub', enabled: false },
      { id: 'github:bob', label: 'bob@example.com', detail: 'GitHub', enabled: false },
      { id: 'linear:team', label: 'team@example.com', detail: 'Linear', enabled: true },
    ] },
  ],
  googleAccounts: [],
  detectedClis: { claude: true, codex: false, gemini: false },
  daemon: { installed: true, running: true, job: true, homeDir: '/Users/me/.watch', summary: 'Background watcher running (checks every 5 min)' },
  engineConfig: {
    alertDefault: 'needed', macosNotify: true, slackBotSaved: false, slackReadSaved: false, slackDmUser: '', alertsChannel: '',
    phoneCmd: '', notifyCmd: '', healthPingUrl: '', ownEmails: 'me@example.com', defaultGoogle: '', orcaWake: true, pickupCommand: '', pickupBackupCommand: '',
    pickupModel: 'claude-sonnet', pickupBackupModel: 'haiku',
  },
  lastScanError: '',
  damagedConfig: '',
  ...(window.__settings || {}),
})
window.orca = {
  storage: {
    get: async k => __mem[k] ?? null,
    set: async (k, v) => { __mem[k] = v; window.__storageSets.push({ key: k, value: v }); window.__stored.forEach(fn => fn({ key: k })) },
    onDidChange: fn => { window.__stored.push(fn); return { dispose() {} } },
  },
  plugin: {
    on: (name, fn) => { (window.__on ||= {})[name] = fn },
    request: async (type, input) => {
      window.__requests.push({ type, input })
      const delay = (window.__delay || {})[type]
      if (delay) await new Promise(r => setTimeout(r, delay))
      if (type === 'watches.list') return { rows, repos: ['feature-request-bot', 'studio', 'web-app'], iconOverrides: {}, enabledTools: [], readAt: 1, error: '' }
      if (type === 'watches.getSettings') return settings()
      if (type === 'watches.detail') return { card: '', pickup: '' }
      if ((window.__fail || {})[type]) return { ok: false, message: window.__fail[type] }
      return { ok: true, message: 'Saved.', iconOverrides: {} }
    },
  },
}
`

const driver = String.raw`
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms))
  const results = []
  const ok = (name, cond, extra) => results.push({ ok: !!cond, name, extra: extra ? String(extra) : '' })
  const scenario = location.hash.slice(1)
  try {
    await wait(500)
    if (scenario === 'settings') {
      document.querySelector('[data-action="open-settings"]').click()
      await wait(120)
      ok('settings opens on Sources', /Built-in sources/.test(document.querySelector('.settings-panel')?.textContent || ''))
      ok('settings has auto-save status instead of a Save button', !document.querySelector('[data-action="save-all"]') && document.querySelector('[data-save-status]')?.getAttribute('data-save-status') === 'saved')
      ok('source accounts wrap label and note separately', !!document.querySelector('.sub-item-label') && !!document.querySelector('.sub-item-note'))
      // Icon picker is a modal overlay, not an inline drawer buried under long inbox lists.
      document.querySelector('[data-open-icon-picker="gmail"]').click()
      await wait(40)
      ok('Icon picker opens as a modal over the list', !!document.querySelector('.icon-picker-backdrop[role="dialog"]') && !document.querySelector('.tool-item .icon-grid'))
      ok('Focus moves into icon search', document.activeElement?.id === 'icon-search-input')
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await wait(30)
      ok('Escape closes picker and returns focus to the icon button', !document.querySelector('.icon-picker-backdrop') && document.activeElement?.getAttribute('data-focus-key') === 'icon:gmail')
      document.querySelector('[data-open-icon-picker="gmail"]').click()
      await wait(40)
      document.querySelector('.icon-picker-backdrop').click()
      await wait(30)
      ok('Backdrop click closes picker', !document.querySelector('.icon-picker-backdrop'))
      document.querySelector('[data-open-icon-picker="gmail"]').click()
      await wait(40)
      document.querySelector('.icon-choice').click()
      await wait(60)
      ok('Choosing an icon applies and closes the modal', !document.querySelector('.icon-picker-backdrop') && document.activeElement?.getAttribute('data-focus-key') === 'icon:gmail')
      ok('setup-needed source checkbox is disabled', document.querySelector('[data-tool-toggle="clickup"]')?.disabled === true)
      ok('online-only/needs-setup disabled while ready sources stay enabled', document.querySelector('[data-tool-toggle="gmail"]')?.disabled === false)
      const hiddenBuiltin = document.querySelector('[data-hidden-scope="builtin"]')
      const hiddenMcp = document.querySelector('[data-hidden-scope="mcp"]')
      const connectedHeading = [...document.querySelectorAll('.settings-panel .section-heading')].find(h => /Connected in Orca/.test(h.textContent))
      ok('Hidden built-ins stay under Built-in sources', !!hiddenBuiltin && !!(hiddenBuiltin.compareDocumentPosition(connectedHeading) & Node.DOCUMENT_POSITION_FOLLOWING))
      ok('Hidden Orca connectors stay under Connected in Orca', !!hiddenMcp && !!(connectedHeading.compareDocumentPosition(hiddenMcp) & Node.DOCUMENT_POSITION_FOLLOWING))

      // Changing a model auto-saves both stores with no button press.
      document.querySelector('[data-settings-tab="models"]').click()
      await wait(40)
      ok('Models tab activates', !!document.querySelector('[data-settings-tab="models"].active'))
      const sel = id => document.getElementById(id)
      ok('Models are grouped by provider, each provider once', JSON.stringify([...sel('set-summarizer').querySelectorAll('optgroup')].map(g => g.label)) === JSON.stringify(['On this computer', 'Claude', 'Codex', 'Other options']))
      ok('A saved short name shows as the model it runs', sel('eng-pickup-backup').selectedOptions[0]?.textContent === 'Claude · Haiku 5.5' && !sel('eng-pickup-backup').querySelector('option[value="haiku"]'))
      ok('Local models are offered for summaries', ['set-summarizer', 'set-backup'].every(id => !!sel(id).querySelector('option[value="local:11434/llama3.2"]')))
ok('Write-ups can use every model summaries can, a command of your own, or none', ['eng-pickup-model', 'set-summarizer'].map(id => [...sel(id).options].map(o => o.value).filter(v => v && v !== 'claude-sonnet').sort().join()).every((v, i, a) => v === a[0] && /local:11434/.test(v) && /custom/.test(v) && /off/.test(v)))
      window.__requests.length = 0
      const sum = document.getElementById('set-summarizer')
      sum.value = 'codex'
      sum.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(90)
      ok('Model change auto-saves without a button press', window.__requests.some(r => r.type === 'watches.saveEngineConfig') && window.__requests.some(r => r.type === 'watches.saveSettings'))
      ok('Auto-save status returns to saved', document.querySelector('.save-state')?.textContent === 'All changes saved' && document.querySelector('[data-save-status]')?.getAttribute('data-save-status') === 'saved')

      // Test runs the current draft and keeps its drawer open.
      document.querySelector('[data-settings-tab="notifications"]').click()
      await wait(30)
      const level = document.getElementById('eng-alert-default')
      ok('Defaults exclude texting', level?.options.length === 3 && !level.querySelector('option[value=always]') && level.value === 'needed')
      window.__requests.length = 0
      level.value = 'message'
      level.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(90)
      ok('The usual alert level saves by itself', window.__requests.some(r => r.type === 'watches.saveEngineConfig' && r.input.alertDefault === 'message'))
      const drawer = document.querySelector('details[data-drawer="phone"]')
      drawer.querySelector('summary').click()
      await wait(30)
      const inputValue = (id, value) => {
        const el = document.getElementById(id)
        el.value = value
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      const press = name => document.querySelector('[data-action="' + name + '"]').click()
      const testCount = () => window.__requests.filter(r => r.type === 'watches.testAlert').length
      const lastSave = () => window.__requests.filter(r => r.type === 'watches.saveEngineConfig').at(-1)?.input
      window.__requests.length = 0
      ok('iMessage starts with an address, scripts stay closed', !!drawer.querySelector('#imessage-recipient') && !document.querySelector('[data-drawer="advanced-alerts"]').open)
      inputValue('imessage-recipient', '555')
      press('save-imessage')
      await wait(40)
      ok('Invalid recipient never saves or sends', !lastSave() && !testCount() && /country code/.test(document.querySelector('#imessage-error')?.textContent))
      inputValue('imessage-recipient', '+1 (202) 555-0100')
      press('save-imessage')
      await wait(90)
      const expected = JSON.stringify(['/usr/bin/osascript', '/Users/me/.watch/bin/imessage.applescript', '+12025550100'])
      ok('Phone is normalized and saved without a send', lastSave()?.phoneCmd === expected && !testCount())
      const reviewPhone = () => document.querySelector('[data-drawer="phone"] [data-test-alert="phone"]').click()
      reviewPhone()
      await wait(30)
      ok('Confirmation shows exact test destination', document.querySelector('[role=alertdialog]')?.textContent.includes('+12025550100') && !testCount())
      press('cancel-confirm')
      await wait(30)
      ok('Cancel sends nothing', !testCount())
      reviewPhone()
      press('confirm-destructive')
      await wait(70)
      ok('Confirmed test goes to the displayed address once', testCount() === 1 && window.__requests.filter(r => r.type === 'watches.testAlert').at(-1)?.input?.draft?.phoneCmd === expected)
      ok('Phone drawer stays open after Test', document.querySelector('details[data-drawer="phone"]')?.open === true)
      press('edit-imessage')
      inputValue('imessage-recipient', 'a@')
      press('save-imessage')
      ok('An edit cannot test the old recipient', !document.querySelector('[data-test-alert="phone"]') && testCount() === 1)
      inputValue('imessage-recipient', 'me@example.com')
      press('save-imessage')
      await wait(90)
      ok('An Apple email can replace a number', JSON.parse(lastSave().phoneCmd)[2] === 'me@example.com')
      press('remove-imessage')
      await wait(90)
      ok('Remove turns off texts without sending', lastSave()?.phoneCmd === '' && testCount() === 1)
      document.querySelector('[data-drawer="advanced-alerts"] summary').click()
      await wait(30)
      const legacy = '["/bin/bash","/tools/notify-imessage.sh"]'
      inputValue('eng-notify-cmd', legacy)
      await wait(600)
      ok('Legacy iMessage stays intact and blocks duplicate setup', !document.querySelector('#imessage-recipient, #eng-phone-cmd') && lastSave().notifyCmd === legacy && !lastSave().phoneCmd)
      document.querySelector('[data-test-alert="notify"]').click()
      press('cancel-confirm')
      await wait(40)
      ok('Canceling a legacy test leaves the send count unchanged', testCount() === 1)
      inputValue('eng-notify-cmd', '')
      await wait(600)
      inputValue('eng-phone-cmd', '["/bin/echo","draft"]')
      await wait(600)
      document.querySelector('[data-drawer="advanced-alerts"] [data-test-alert="phone"]').click()
      await wait(30)
      ok('Script test names the program before sending', /echo/.test(document.querySelector('[role=alertdialog]')?.textContent) && testCount() === 1)
      press('confirm-destructive')
      await wait(60)
      const testReq = window.__requests.filter(r => r.type === 'watches.testAlert').at(-1)
      ok('Confirmed script test uses the current phone command', testReq?.input?.draft?.phoneCmd === '["/bin/echo","draft"]')

      // Invalid JSON is not auto-saved; it shows inline and in the sticky status instead.
      const phone2 = document.getElementById('eng-phone-cmd')
      window.__requests.length = 0
      phone2.value = 'not json'
      phone2.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(600)
      ok('Invalid command shows inline error', /JSON array/.test(document.querySelector('.field-error')?.textContent || ''))
      ok('Invalid field does not auto-save', !window.__requests.some(r => r.type === 'watches.saveEngineConfig'))
      ok('Auto-save status reports the unsaved error', /Not saved/.test(document.querySelector('.save-state')?.textContent || '') && document.querySelector('[data-save-status]')?.getAttribute('data-save-status') === 'error')

      // Rescan with invalid/pending edits asks first.
      document.querySelector('[data-focus-key="rescan-tools"]').click()
      await wait(30)
      ok('Rescan with unsaved invalid edits asks first', /Discard unsaved changes and rescan/.test(document.body.textContent))
      document.querySelector('[data-action="cancel-confirm"]').click()
      await wait(30)

      // Back guard for changes that have not been saved.
      document.querySelector('[data-focus-key="settings-back"]').click()
      await wait(30)
      ok('Back with unsaved invalid edits shows guard', /Some changes haven.t been saved/.test(document.body.textContent))
      document.querySelector('[data-action="cancel-leave"]').click()
      await wait(30)
      ok('Cancel leave stays in settings with focus on Back', !!document.querySelector('.settings-tabs') && document.activeElement?.getAttribute('data-focus-key') === 'settings-back')
      document.querySelector('[data-focus-key="settings-back"]').click()
      await wait(30)
      document.querySelector('[data-action="confirm-leave"]').click()
      await wait(30)
      ok('Discard leaves settings', !document.querySelector('.settings-tabs') && document.activeElement?.getAttribute('data-focus-key') === 'open-settings')

      // Scope select-all only touches built-in sources.
      document.querySelector('[data-action="open-settings"]').click()
      await wait(120)
      window.__requests.length = 0
      document.querySelector('[data-tool-scope="builtin"]').click()
      await wait(30)
      document.querySelector('[data-tool-scope="builtin"]').click()
      await wait(30)
      const scoped = window.__requests.filter(r => r.type === 'watches.saveTools').at(-1)?.input?.enabledTools || []
      ok('Built-in Select all does not touch MCP tools', scoped.includes('gmail') && !scoped.some(id => id.startsWith('mcp:')) && !scoped.includes('clickup'), JSON.stringify(scoped))

      // Draft survives a reload of tools caused by saving a key, then auto-saves once idle.
      document.querySelector('[data-settings-tab="notifications"]').click()
      await wait(30)
      const owns = document.getElementById('eng-own-emails')
      owns.value = 'draft@example.com'
      owns.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(20)
      document.querySelector('[data-settings-tab="sources"]').click()
      await wait(20)
      document.querySelector('[data-expand-tool="clickup"]').click()
      await wait(20)
      document.querySelector('[data-setup-key="CLICKUP_API_TOKEN"]').click()
      await wait(20)
      const keyInput = document.getElementById('inline-key-secret')
      keyInput.value = 'fake-key'
      keyInput.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelector('[data-action="submit-inline-key"]').click()
      await wait(90)
      document.querySelector('[data-settings-tab="notifications"]').click()
      await wait(20)
      ok('Unsaved draft survives a settings refresh', document.getElementById('eng-own-emails').value === 'draft@example.com')
      ok('Auto-save status is pending/saving after refresh', document.querySelector('.save-state')?.textContent === 'Saving…')
      ok('Persistent live region announces status', /Saved/i.test(document.getElementById('live-region')?.textContent || ''))
      await wait(650)
      ok('Debounced edit auto-saves once idle', (window.__requests.filter(r => r.type === 'watches.saveEngineConfig').at(-1)?.input?.ownEmails === 'draft@example.com') && document.querySelector('.save-state')?.textContent === 'All changes saved')

      // Abbreviations modal: focus moves in, delete confirms, cancel restores, close returns focus.
      document.querySelector('[data-settings-tab="display"]').click()
      await wait(30)
      ok('Display tab has no color-style picker', !document.querySelector('.swatch-dropdown') && !/Color style/.test(document.querySelector('.settings-panel')?.textContent || ''))
      document.querySelector('[data-action="open-abbr-modal"]').click()
      await wait(40)
      ok('Abbreviations dialog opens', !!document.querySelector('[role="dialog"]'))
      ok('Focus moves into dialog', document.activeElement?.id === 'abbr-new-long')
      document.querySelector('[data-delete-abbr="0"]').click()
      await wait(30)
      ok('Delete abbreviation asks to confirm', !!document.querySelector('[role="alertdialog"]'))
      document.querySelector('[data-action="cancel-confirm"]').click()
      await wait(30)
      ok('Cancel keeps abbreviation and returns focus', /2 rules/.test(document.querySelector('.abbr-preview-row')?.textContent || '') && document.activeElement?.getAttribute('data-focus-key') === 'abbr-delete:0')
      document.querySelector('[data-action="close-abbr-modal"]').click()
      await wait(30)
      ok('Closing dialog returns focus to Manage', document.activeElement?.getAttribute('data-action') === 'open-abbr-modal')
    } else if (scenario === 'list') {
      const rows = [...document.querySelectorAll('.watch-row')]
      ok('Waiting rows stack title, summary, metadata', rows.length === 3 && !!rows[0].querySelector('.watch-row-summary') && !!rows[0].querySelector('.watch-row-meta'))
      const firstBadge = rows[0].querySelector('.watch-icon-badge')
      ok('Waiting row uses a smaller monochrome icon tile', !!firstBadge && getComputedStyle(firstBadge).width === '24px' && getComputedStyle(firstBadge).color === getComputedStyle(document.body).color)
      const header = document.querySelector('.session-group-header')
      ok('Session group has visible label and count', /feature-request-bot/.test(header?.textContent || '') && /3/.test(header?.textContent || ''))
      ok('Session count is a badged indicator with a clear title', /3/.test(document.querySelector('.session-group-header .group-count')?.textContent || '') && /3 watches/.test(document.querySelector('.session-group-header .group-count')?.getAttribute('title') || ''))
      header.click()
      await wait(30)
      ok('Session group collapses', document.querySelectorAll('.watch-row').length === 0)
      document.querySelector('.session-group-header').click()
      await wait(30)

      document.querySelector('[data-action="toggle-display-menu"]').click()
      await wait(30)
      ok('Customize list opens', /Customize list/.test(document.body.textContent))
      const sourceBox = document.querySelector('[data-display-field="source"]')
      sourceBox.checked = true
      sourceBox.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(30)
      ok('Source metadata appears when enabled', /CLI \/ Script/.test(document.querySelector('.watch-row .watch-row-meta')?.textContent || ''))
      ok('Display preference saves to storage', window.__storageSets.some(x => x.key === 'listDisplay' && x.value.fields.source === true))
      const density = document.getElementById('display-density')
      density.value = 'compact'
      density.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(30)
      const compact = () => document.querySelector('.watch-row.density-compact')
      ok('Compact honors the summary and two-line settings', !!compact()?.querySelector('.watch-row-summary') && getComputedStyle(compact().querySelector('.watch-row-title')).webkitLineClamp === '2')
      const toggleSummary = () => document.querySelector('[data-display-field="summaryLine"]').click()
      toggleSummary()
      await wait(30)
      ok('Compact can hide the summary', !compact()?.querySelector('.watch-row-summary'))
      toggleSummary()
      await wait(30)
      const density2 = document.getElementById('display-density')
      density2.value = 'comfortable'
      density2.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(30)

      // A name the list already shows as a heading is not repeated under it.
      const times = () => (document.querySelector('.repo-group, .watch-list')?.innerText.match(/feature-request-bot/gi) || []).length
      ok('Session heading: the rows under it do not repeat its name', times() === 1, 'shown ' + times())
      const setGroup = async on => {
        if (!document.getElementById('filter-group')) { document.querySelector('[data-action="toggle-filters"]').click(); await wait(30) }
        const g = document.getElementById('filter-group')
        g.value = on
        g.dispatchEvent(new Event('change', { bubbles: true }))
        await wait(30)
      }
      await setGroup('repo')
      ok('Grouped by repo: one heading, no second heading, all rows kept', times() === 1 && !document.querySelector('.session-group-header') && document.querySelectorAll('.watch-row').length === 3, 'shown ' + times())
      ok('One heading has nothing to fold all at once', !document.querySelector('[data-fold-all]'))
      const fold = document.querySelector('.repo-group-heading')
      fold.click()
      await wait(30)
      ok('A bot or repo heading folds its rows', !document.querySelector('.watch-row') && __mem.folded.length === 1)
      __mem.folded = []
      window.__stored.forEach(fn => fn({ key: 'folded' }))
      await wait(30)
      ok('A heading opened in another window opens here', document.querySelectorAll('.watch-row').length === 3)

      // Bots by folder, then workspaces.
      const data = window.__rows
      data[0].bot = 'bot-1'; data[0].botFolder = 'f-ops'; data[0].repo = 'Lease Bot'
      data[1].bot = 'bot-2'; data[1].repo = 'Loose Bot'
      window.__on['watches.changed']({ rows: data, repos: [], botFolders: [{ id: 'f-ops', name: 'Ops' }, { id: 'f-empty', name: 'Empty' }], iconOverrides: {}, enabledTools: [], readAt: 2, error: '' })
      await setGroup('folders')
      const areas = () => [...document.querySelectorAll('.area-heading .fold-label')].map(x => x.textContent).join(',')
      ok('Bots are listed by folder, apart from workspaces', areas() === 'Ops,Other bots,Workspaces', areas())
      const everyBtn = () => document.querySelector('[data-fold-all]')
      everyBtn().click()
      await wait(30)
      ok('Fold all leaves the folders and the names, no rows', !document.querySelector('.watch-row') && document.querySelectorAll('.repo-group-heading').length === 3 && areas() === 'Ops,Other bots,Workspaces')
      everyBtn().click()
      await wait(30)
      ok('The same button opens them again', document.querySelectorAll('.watch-row').length === 3 && __mem.folded.length === 0)

      // One bot, two conversations: one heading, whichever way the list is grouped.
      const two = data.map((r, i) => ({ ...r, bot: 'bot-1', botFolder: 'f-ops', repo: 'Lease Bot', workspaceName: 'Lease Bot', sessionIds: [i < 2 ? 'chat-one' : 'chat-two'] }))
      const four = [...two, { ...two[2], id: 'a4' }]
      const send = rows => window.__on['watches.changed']({ rows, repos: [], botFolders: [{ id: 'f-ops', name: 'Ops' }, { id: 'f-empty', name: 'Empty' }], iconOverrides: {}, enabledTools: [], readAt: 2, error: '' })
      send(four)
      await wait(30)
      const once = () => document.querySelectorAll('.repo-group-heading, .session-group-header').length === 1 && document.querySelectorAll('.watch-row').length === 4 && !/Same session/.test(document.body.textContent)
      const inFolders = once()
      await setGroup('none')
      ok('A bot with two conversations is one group', inFolders && once())
      await setGroup('folders')
      send(data)
      await wait(30)

      // Pins.
      const order = () => [...document.querySelectorAll('.pinned-list [data-open-id]')].map(x => x.getAttribute('data-open-id')).join(',')
      const pin = async id => { document.querySelector('[data-pin="' + id + '"]').click(); await wait(30) }
      await pin('a3'); await pin('a1'); await pin('a2')
      ok('Pinned watches come first, in the order pinned', order() === 'a3,a1,a2' && document.querySelectorAll('.watch-row').length === 3 && areas() === 'Pinned', order() + ' ' + areas())
      const box = id => document.querySelector('[data-pin-item="' + id + '"]').getBoundingClientRect()
      const drag = async (id, y) => {
        const el = document.querySelector('[data-pin-item="' + id + '"] .watch-row')
        const r = el.getBoundingClientRect(), x = r.left + 60, from = r.top + r.height / 2
        const fire = (type, at) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX: x, clientY: at }))
        fire('pointerdown', from); fire('pointermove', from + (y > from ? 10 : -10)); fire('pointermove', y)
        window.__on['watches.changed']({ rows: data, repos: [], botFolders: [], iconOverrides: {}, enabledTools: [], readAt: 3, error: '' })
        const kept = document.body.contains(el)
        fire('pointerup', y); el.click()
        await wait(40)
        return kept
      }
      const kept = await drag('a2', box('a3').top + 2)
      ok('Dragging a pinned watch up reorders it and does not open it', order() === 'a2,a3,a1' && !!document.getElementById('search-input'), order())
      ok('A refresh in the middle of a drag waits', kept)
      await drag('a2', box('a1').bottom + 40)
      ok('Dragging to the end works', order() === 'a3,a1,a2' && __mem.pinned.join() === 'a3,a1,a2', order())
      const mid = id => { const r = box(id); return r.top + r.height / 2 }
      await drag('a1', mid('a3'))
      const up = order()
      await drag('a1', mid('a3'))
      ok('Dropped on a row, a watch takes its place, up or down', up === 'a1,a3,a2' && order() === 'a3,a1,a2', up + ' then ' + order())
      const grip = document.querySelector('[data-grip="a1"]')
      grip.focus()
      grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
      await wait(30)
      ok('The arrow keys reorder too and keep focus', order() === 'a1,a3,a2' && document.activeElement?.getAttribute('data-grip') === 'a1', order())
      __mem.pinned = ['a2', 'a1']
      window.__stored.forEach(fn => fn({ key: 'pinned' }))
      await wait(30)
      ok('Pins changed in another window show here', order() === 'a2,a1', order())
      await pin('a2'); await pin('a1')
      ok('Unpinning puts a watch back under its heading', !document.querySelector('.pinned-list') && document.querySelectorAll('.watch-row').length === 3)
      await setGroup('none')

      // Arrow key moves both tab and focus.
      const waitingTab = document.getElementById('watch-tab-waiting')
      waitingTab.focus()
      waitingTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      await wait(40)
      ok('Arrow key selects Changed and moves focus', !!document.querySelector('[data-tab="changed"].active') && document.activeElement?.id === 'watch-tab-changed')
      const cr = document.querySelector('.watch-row')
      ok('A watch whose chat asked something is an ordinary changed watch', !/Needs you/i.test(document.body.textContent) && document.querySelectorAll('.watch-row').length === 1 && /Changed 1/.test(document.getElementById('watch-tab-changed').textContent) && getComputedStyle(cr?.querySelector('.watch-icon-badge')).width === '24px')
      ok('Changed uses the same metadata fields', /ClickUp/.test(cr?.querySelector('.watch-row-meta')?.textContent || ''))
      const search = document.getElementById('search-input')
      search.value = 'Checklist now resets'
      search.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(30)
      ok('Search matches the what-changed sentence', document.querySelectorAll('.watch-row').length === 1)
    } else if (scenario === 'detail') {
      // A watch whose summary model failed says why (escaped, wrapped); one still waiting for its first summary keeps the old wording.
      document.querySelector('[data-open-id="a2"]').click()
      await wait(150)
      ok('The watch says what it waits for in the words of its card', document.querySelector('.waiting-text')?.textContent === 'Pat answers your question about the unit 27 plan.')
      ok('Other watches of the same conversation are not listed', !/Also in this session/.test(document.body.textContent) && !document.querySelector('[data-open-id]'))
      const failed = document.querySelector('.summary-note[data-summary-state="failed"]')
      ok('Failed summary names the reason and where to fix it', !!failed && /flags provided but not defined/.test(failed.textContent) && /Settings → Models/.test(failed.textContent), failed && failed.textContent.slice(0, 120))
      ok('The reason is escaped text, not markup', !!failed && !failed.querySelector('#injected') && failed.innerHTML.includes('&lt;b'))
      const pick = document.getElementById('watch-alert')
      ok('A watch without its own level shows the usual one', pick?.value === 'default' && /Use my default/.test(pick.selectedOptions[0].textContent) && /When needed/.test(pick.parentElement.innerText))
      window.__requests.length = 0
      pick.value = 'quiet'
      pick.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(80)
      ok('Changing one watch sends its id and level', window.__requests.some(r => r.type === 'watches.setAlert' && r.input.id === 'a2' && r.input.level === 'quiet'))
      ok('A long reason wraps inside the panel', !!failed && failed.scrollWidth <= failed.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1)
      ok('Failed wording replaces the pending wording', !document.querySelector('.summary-note[data-summary-state="pending"]'))
      document.querySelector('[data-action="back-list"]').click()
      await wait(80)
      document.querySelector('[data-tab="changed"]').click()
      await wait(60)
      document.querySelector('[data-open-id="b1"]').click()
      await wait(120)
      ok('What the chat asked is still on the watch, with nothing to tick off', /The chat asked/.test(document.body.textContent) && /Approve the draft reply/.test(document.body.textContent) && !/Needs you/.test(document.body.textContent) && !document.querySelector('[data-action="mark-done"]'))
      ok('Only individual watches offer texting', document.getElementById('watch-alert')?.value === 'always' && /Text when it fires/.test(document.getElementById('watch-alert').selectedOptions[0].textContent))
      document.querySelector('[data-action="back-list"]').click()
      await wait(80)
      const ended = document.querySelector('[data-tab="ended"]')
      if (ended) { ended.click(); await wait(60) }
      document.querySelector('[data-open-id="c1"]').click()
      await wait(150)
      const card = () => [...document.querySelectorAll('details.drawer')].find(d => /Full details/.test(d.querySelector('summary').textContent))
      card().querySelector('summary').click()
      await wait(80)
      window.__on['watches.changed']({ rows, repos: [], iconOverrides: {}, enabledTools: [], readAt: 3, error: '' })
      await wait(120)
      ok('an opened section on a watch stays open through a background update', card().open)
      document.querySelector('[data-action="back-list"]').click()
      await wait(80)
      document.querySelector('[data-tab="waiting"]')?.click()
      await wait(60)
      document.querySelector('[data-open-id="a2"]').click()
      await wait(150)
      ok('a section opened on one watch is closed on the next watch', !card().open)
      document.querySelector('[data-action="back-list"]').click()
      await wait(80)
      document.querySelector('[data-tab="ended"]')?.click()
      await wait(60)
      document.querySelector('[data-open-id="c1"]').click()
      await wait(150)
      ok('A watch with no summary and no failure keeps the pending wording', !!document.querySelector('.summary-note[data-summary-state="pending"]') && !document.querySelector('.summary-note[data-summary-state="failed"]'))
    } else if (scenario === 'dropdown') {
      // Replacing a <select> closes its open menu, so nothing may re-render over one the person is using.
      const open = async () => {
        document.querySelector('[data-action="open-settings"]').click()
        await wait(40)
        document.querySelector('[data-settings-tab="models"]')?.click()
        await wait(40)
      }
      const back = async () => {
        document.activeElement?.blur?.()
        await wait(40)
        document.querySelector('[data-focus-key="settings-back"]').click()
        await wait(120)
      }
      await open()
      await wait(300)
      await back()
      window.__delay = { 'watches.getSettings': 900 }
      await open()
      ok('models are usable while the scan is still running', !!document.getElementById('set-summarizer') && !!document.querySelector('.settings-busy'))
      let node = document.getElementById('set-summarizer')
      node.focus()
      await wait(1300)
      ok('an open model menu survives the settings scan finishing', node.isConnected)
      node.blur()
      await wait(120)
      ok('the finished scan shows once the menu is done with', !document.querySelector('.settings-busy'))
      node = document.getElementById('set-backup')
      node.focus()
      window.__on['watches.changed']({ rows, repos: [], iconOverrides: {}, enabledTools: [], readAt: 2, error: '' })
      await wait(120)
      ok('an open model menu survives a background watch update', node.isConnected)
      node.blur()
      await wait(120)
      window.__delay = { 'watches.saveSettings': 500 }
      let sum = document.getElementById('set-summarizer')
      sum.value = 'codex'
      sum.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(150)
      node = document.getElementById('set-backup')
      node.focus()
      await wait(900)
      ok('an open model menu survives the previous choice finishing its save', node.isConnected)
      node.blur()
      await wait(200)
      await back()
      window.__delay = { 'watches.getSettings': 900 }
      await open()
      sum = document.getElementById('set-summarizer')
      sum.value = 'codex'
      sum.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(1500)
      document.activeElement?.blur?.()
      await wait(150)
      ok('a model picked while the scan is running is not reverted by it', document.getElementById('set-summarizer').value === 'codex', document.getElementById('set-summarizer').value)
    } else if (scenario === 'watcher') {
      const asked = () => window.__requests.filter(r => r.type === 'watches.uninstallDaemon').length
      document.querySelector('[data-action="open-settings"]').click()
      await wait(120)
      document.querySelector('[data-settings-tab="system"]').click()
      await wait(60)
      const press = async sel => { document.querySelector(sel).click(); await wait(60) }
      ok('the Watcher tab has an uninstall button', !!document.querySelector('[data-action="uninstall-daemon"]'))
      ok('it says the job outlives the plugin', /after the plugin is removed/.test(document.querySelector('.settings-panel').textContent))
      await press('[data-action="uninstall-daemon"]')
      ok('uninstall asks first', /Nothing checks your watches/.test(document.body.textContent) && asked() === 0)
      await press('[data-action="cancel-confirm"]')
      ok('cancel uninstalls nothing', asked() === 0)
      await press('[data-action="uninstall-daemon"]')
      await press('[data-action="confirm-destructive"]')
      ok('confirming uninstalls once', asked() === 1, asked())
    } else if (scenario === 'firstrun') {
      const text = () => document.getElementById('app').textContent.replace(/\s+/g, ' ')
      const click = async sel => { document.querySelector(sel).click(); await wait(80) }
      const board = o => ({ rows: [], repos: [], botFolders: [], iconOverrides: {}, enabledTools: [], readAt: 5, error: '', watcher: { state: 'none', outdated: false }, needsTools: false, connected: '', guide: '/Users/me/.watch/bin/INSTRUCTIONS.md', summariesOff: false, ...o })
      const send = async o => { window.__on['watches.changed'](board(o)); await wait(40) }
      const asked = type => window.__requests.filter(r => r.type === type).length
      await send({})
      ok('an empty first run shows the steps, no error and no tabs', /Set up Watches/.test(text()) && /1\. Turn on the background watcher/.test(text()) && /2\. Connect something to watch/.test(text()) && !document.querySelector('.tabs') && !/Could not|Nothing to wait on/.test(text()))
      ok('turning it on says it outlives Orca and the plugin, next to the button', /even when Orca is closed or this plugin is removed/.test(document.querySelector('[data-action="install-daemon"]').closest('.setup-step').textContent.replace(/\s+/g, ' ')))
      ok('nothing is installed until the click', asked('watches.installDaemon') === 0)
      await click('[data-action="install-daemon"]')
      ok('Turn on installs once', asked('watches.installDaemon') === 1)
      await send({ needsTools: true })
      ok('a Mac without the Apple tools is told what to get first', /Your Mac needs a free Apple add-on first/.test(text()) && !document.querySelector('[data-action="install-daemon"]'))
      await click('[data-action="get-apple-tools"]')
      ok('the Apple installer opens only on a click', asked('watches.getAppleTools') === 1)
      await send({ watcher: { state: 'on', outdated: false }, connected: 'you@example.com' })
      ok('finished steps shrink to one line', /✓ The background watcher is on/.test(text()) && /✓ you@example.com connected/.test(text()) && !document.querySelector('[data-action="install-daemon"]'))
      window.__copied = ''
      try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { window.__copied = t } } }) } catch {}
      await click('[data-action="copy-request"]')
      ok('the request to paste tells the agent where the instructions are', /^Watch my email for a reply from \[name\] and tell me when it comes\. Use the Watches plugin: read \/Users\/me\/\.watch\/bin\/INSTRUCTIONS\.md first\.$/.test(window.__copied), window.__copied)
      await send({ watcher: { state: 'on', outdated: false } })
      await click('[data-action="setup-inbox"]')
      await wait(150)
      ok('Add email inbox opens the form, ready to type in', !!document.getElementById('mail-address') && document.activeElement?.id === 'mail-address')
      const type = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })) }
      const hostBox = () => document.getElementById('mail-host').closest('[data-mail-host]')
      type('mail-address', 'me@gmail.com')
      ok('a known provider gets a link to make an app password and no server box', /Not your normal password/.test(text()) && /myaccount\.google\.com\/apppasswords/.test(document.getElementById('mail-help').innerHTML) && hostBox().hidden)
      type('mail-address', 'me@work.example')
      ok('an unknown provider is asked for its mail server', !hostBox().hidden && !document.querySelector('#mail-help a'))
      type('mail-host', 'imap.work.example')
      type('mail-address', 'me@gmail.com')
      type('mail-secret', 'app-pass')
      await click('[data-action="submit-add-inbox"]')
      await wait(80)
      const sent = window.__requests.filter(r => r.type === 'watches.addMailbox').at(-1)?.input
      ok('a password is never sent to a server box that is no longer shown', sent?.address === 'me@gmail.com' && sent.host === '', JSON.stringify(sent?.host))
      await click('[data-focus-key="settings-back"]')
      await wait(80)
      await send({ watcher: { state: 'on', outdated: false } })
      window.__delay = { 'watches.getSettings': 400 }
      await click('[data-action="setup-inbox"]')
      document.getElementById('mail-secret').focus()
      await wait(600)
      window.__delay = {}
      ok('the end of a scan does not move typing out of the password box', document.activeElement?.id === 'mail-secret', document.activeElement?.id)
      await click('[data-focus-key="settings-back"]')
      await wait(80)

      await send({ rows: rows.slice(0, 3), watcher: { state: 'off', outdated: false } })
      ok('a stopped watcher is said above the list', /The background watcher is off\. Nothing below is being checked\./.test(text()) && !!document.querySelector('[data-action="install-daemon"]') && !!document.querySelector('.tabs'))
      await send({ rows: [{ ...rows[0], waiter: true }], watcher: { state: 'off', outdated: false } })
      ok('a watch its own agent is checking is not called unchecked', /The background watcher is off\./.test(text()) && !/Nothing below is being checked/.test(text()))
      await send({ rows: rows.slice(0, 3), watcher: { state: 'on', outdated: true } })
      ok('an older watcher is offered an update, on a click', /Watches was updated\. Update the background watcher to match\./.test(text()) && /Update watcher/.test(document.querySelector('[data-action="install-daemon"]').textContent))
      await send({ rows: rows.slice(0, 3), watcher: { state: 'on', outdated: false } })
      ok('a healthy watcher says nothing', !document.querySelector('[data-action="install-daemon"]'))
      await send({ error: 'Could not read your watches.', watcher: { state: 'on', outdated: false } })
      ok('a failed first read offers to try again and claims nothing', /Could not read your watches\./.test(text()) && /Try again/.test(text()) && !/Nothing to wait on|Set up Watches/.test(text()))
    } else if (scenario === 'outcomes') {
      const words = { needs: 'Chat asked you something', waiting_chat: 'Waiting for the chat', chat: 'Chat is on it', woken: 'Chat is on it', no_word: 'No word from the chat', handled: 'Handled by the chat', writing: 'Writing up', written: 'Write-up ready', unwritten: 'Changed, no write-up' }
      const text = () => document.getElementById('app').textContent.replace(/\s+/g, ' ')
      const open = async (o, extra = {}) => {
        window.__on['watches.changed']({ rows: [{ ...rows[3], needs: '', hasPickup: true, summary: null, ...o }], repos: [], iconOverrides: {}, enabledTools: [], readAt: 9, error: '', summariesOff: false, ...extra })
        await wait(30)
        if (!document.querySelector('[data-action="back-list"]')) { (document.querySelector('[data-open-id="b1"]') || document.querySelector('[data-tab="' + (o.bucket || 'changed') + '"]')).click(); await wait(40); document.querySelector('[data-open-id="b1"]')?.click() }
        await wait(80)
      }
      const badge = () => document.querySelector('.row-between .badge').textContent
      const wrong = []
      for (const [outcome, word] of Object.entries(words)) {
        await open({ outcome, status: 'picked_up', needs: outcome === 'needs' ? 'Approve it' : '' })
        if (badge() !== word) wrong.push(outcome + ': ' + badge())
        const drawer = !!document.querySelector('[data-drawer="detail-writeup"]')
        if (drawer !== ['writing', 'written', 'unwritten', 'waiting_chat'].includes(outcome)) wrong.push(outcome + ' write-up section ' + drawer)
      }
      ok('each outcome has its own words, and a woken chat shows no empty write-up', !wrong.length, wrong.join('; '))
      await open({ outcome: 'written', status: 'picked_up', wakeFailed: 'that Orca chat was closed' })
      ok('a chat that was not woken says why', /The chat was not woken: that Orca chat was closed\. A write-up was made instead\./.test(text()))
      await open({ outcome: '', status: 'picked_up' })
      ok('a record from an older watcher says Changed', badge() === 'Changed')
      ok('with summaries on, one is promised', !!document.querySelector('.summary-note'))
      await open({ outcome: '', status: 'picked_up' }, { summariesOff: true })
      ok('with summaries off, none is promised', !document.querySelector('.summary-note'))
      await open({ outcome: 'unchecked', status: 'expired', bucket: 'ended', source: 'gmail' })
      ok('a watch that ended unread says so', badge() === 'Ended, not checked' && /may have been missed/.test(text()))
      await open({ outcome: '', status: 'open', bucket: 'waiting', source: 'github', fails: 9, lastError: 'gh: HTTP 401', lastOk: now - 3 * 86400 })
      const detail = document.querySelector('[data-drawer="detail-error"]')
      ok('a source that cannot be read says so plainly, with the raw error folded away', /Can’t check GitHub/.test(text()) && /The last 9 checks failed, so a change could be missed\. It keeps trying\./.test(text()) && !!detail && !detail.open && /HTTP 401/.test(detail.textContent))
      document.querySelector('[data-action="open-sources"]').click()
      await wait(150)
      ok('its button opens Sources', !!document.querySelector('[data-settings-tab="sources"].active'))
    } else if (scenario === 'honest') {
      const click = async sel => { document.querySelector(sel).click(); await wait(80) }
      const tab = async id => { document.querySelector('[data-settings-tab="' + id + '"]').click(); await wait(50) }
      const panel = () => document.querySelector('.settings-panel').textContent.replace(/\s+/g, ' ')
      await click('[data-action="open-settings"]')
      await wait(100)
      ok('Sources says what a tick does', /Tick what agents may use for new watches\. Unticking does not stop watches already running\./.test(panel()) && document.querySelector('[data-tool-toggle="gmail"]').title === 'Agents may start watches here')
      window.__fail = { 'watches.saveTools': 'Could not save your sources. Nothing was changed.' }
      const slack = () => document.querySelector('[data-tool-toggle="slack"]')
      slack().click()
      await wait(150)
      ok('Google is not mentioned to someone with one account or none', !document.getElementById('eng-default-google'))
      ok('a tick that could not be saved goes back, and says so', slack().checked === true && /Nothing was changed/.test(document.querySelector('.toast')?.textContent || ''))
      window.__fail = {}
      await tab('models')
      const opts = id => [...document.getElementById(id).options].map(o => o.value)
      const sel2 = id => document.getElementById(id)
      ok('nothing chosen reads as Automatic', sel2('eng-pickup-model').options[0].textContent.startsWith('Automatic'))
      ok('no agent is named as the only one that works', !/Only Claude|Claude and Codex/.test(panel()))
      sel2('eng-pickup-model').value = 'custom'
      sel2('eng-pickup-model').dispatchEvent(new Event('change', { bubbles: true }))
      await wait(60)
      ok('a command of your own for write-ups gets its box', !!document.getElementById('eng-pickup-cmd') && !document.getElementById('eng-pickup-backup-cmd'))
      sel2('eng-pickup-model').value = 'off'
      sel2('eng-pickup-model').dispatchEvent(new Event('change', { bubbles: true }))
      await wait(60)
      const pickSel = async (id, v) => { sel2(id).value = v; sel2(id).dispatchEvent(new Event('change', { bubbles: true })); await wait(60) }
      const saved = async () => { await wait(900); return window.__requests.filter(r => r.type === 'watches.saveEngineConfig').at(-1)?.input }
      await pickSel('eng-pickup-model', '')
      await pickSel('eng-pickup-backup', 'custom')
      await pickSel('eng-pickup-model', 'off')
      const off = await saved()
      ok('Off is saved even with an unfinished backup command', off?.pickupModel === 'off' && off?.pickupBackupModel === 'none', JSON.stringify(off))
      await pickSel('eng-pickup-model', 'custom')
      const own = sel2('eng-pickup-cmd'); own.value = 'not json'; own.dispatchEvent(new Event('input', { bubbles: true }))
      await pickSel('eng-pickup-model', '')
      const back = await saved()
      ok('a mistyped command left behind does not stop saving', back?.pickupModel === '' && back?.pickupCommand === '', JSON.stringify(back))
      await pickSel('eng-pickup-model', 'off')
      ok('with write-ups off there is no backup to choose', !document.getElementById('eng-pickup-backup') && !document.getElementById('eng-pickup-cmd'))
      ok('summary menus keep their own choices', opts('set-summarizer').includes('custom') && opts('set-summarizer').includes('off'))
      ok('only agents on this computer are offered as the helper', opts('set-agent').join() === 'claude', opts('set-agent').join())
      await tab('notifications')
      ok('Alerts names no kind of computer and no email company', !/\bMac\b|Google/.test(panel().replace(/Messages on this Mac/g, '')), panel().match(/.{30}(\bMac\b|Google).{20}/)?.[0])
      await click('[data-drawer="advanced-alerts"] summary')
      const cmd = document.getElementById('eng-phone-cmd')
      cmd.value = 'not json'
      cmd.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(600)
      await tab('display')
      const bar = () => document.querySelector('.save-bar')
      ok('the save bar names the field and the tab', bar().textContent.trim() === 'Not saved: check “Text service for urgent watches” in Alerts', bar().textContent.trim())
      document.querySelector('.save-bar button')?.click()
      await wait(80)
      ok('pressing it opens that field', document.activeElement?.id === 'eng-phone-cmd' && !!document.querySelector('[data-settings-tab="notifications"].active') && document.querySelector('[data-drawer="advanced-alerts"]').open)
      const label = document.getElementById('eng-macos-notify').closest('label')
      label.closest('.settings-panel').style.width = '250px'
      ok('a tick stays beside its label in a narrow panel', Math.abs(label.querySelector('input').getBoundingClientRect().top - label.querySelector('span').getBoundingClientRect().top) < 6)
      window.__settings = { damagedConfig: '/Users/me/.watch/config.json', daemon: { installed: true, running: false, job: false, homeDir: '/Users/me/.watch', summary: 'The background watcher is not running. Nothing is checking your watches.' } }
      const again = document.getElementById('eng-phone-cmd')
      again.value = ''
      again.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(700)
      await click('[data-focus-key="rescan-tools"]')
      await wait(150)
      ok('and nothing is called saved while it is', !/All changes saved/.test(document.getElementById('app').textContent))
      ok('a damaged settings file is announced', /Your settings file is damaged, so nothing can be saved\. Ask an agent to repair \/Users\/me\/\.watch\/config\.json\./.test(document.getElementById('app').textContent.replace(/\s+/g, ' ')))
      await tab('system')
      ok('after an uninstall there is nothing left to uninstall', !document.querySelector('[data-action="uninstall-daemon"]') && /Off/.test(document.querySelector('.settings-panel .badge').textContent) && /Turn on/.test(document.querySelector('[data-action="install-daemon"]').textContent))
      window.__settings = { googleAccounts: ['a@example.com', 'b@example.com'] }
      await click('[data-focus-key="rescan-tools"]')
      await wait(150)
      await tab('sources')
      const google = document.getElementById('eng-default-google')
      ok('with two Google accounts, Sources asks which one to use', google?.tagName === 'SELECT' && [...google.options].map(o => o.value).join() === ',a@example.com,b@example.com')
      window.__requests.length = 0
      google.value = 'b@example.com'
      google.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(700)
      ok('and saves the choice', window.__requests.some(r => r.type === 'watches.saveEngineConfig' && r.input.defaultGoogle === 'b@example.com'))
    } else {
      ok('known scenario', false, scenario)
    }
  } catch (err) {
    ok('driver completed without throwing', false, err && err.stack || err)
  }
  const pre = document.createElement('pre')
  pre.id = 'smoke-result'
  pre.textContent = JSON.stringify(results)
  document.body.appendChild(pre)
})()
`

const dir = mkdtempSync(join(tmpdir(), 'watches-panel-smoke-'))
try {
  for (const f of ['app.js', 'styles.css', 'icons.js']) cpSync(join(repo, 'panel', f), join(dir, f))
  let html = readFileSync(join(repo, 'panel', 'index.html'), 'utf8')
  html = html.replace('<script src="./icons.js"></script>', '<script src="./icons.js"></script>\n    <script src="./mock-orca.js"></script>')
  html = html.replace('</body>', '  <script src="./driver.js"></script>\n  </body>')
  writeFileSync(join(dir, 'index.html'), html)
  writeFileSync(join(dir, 'mock-orca.js'), mockOrca)
  writeFileSync(join(dir, 'driver.js'), driver)

  let failed = 0
  let total = 0
  for (const scenario of (process.env.SCENARIO || 'settings,list,detail,dropdown,watcher,firstrun,outcomes,honest').split(',')) {
    const url = `file://${join(dir, 'index.html')}#${scenario}`
    const render = () => execFileSync(chrome, [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', '--window-size=500,1200',
      '--virtual-time-budget=20000', '--dump-dom', url,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000 })
    // Chrome itself sometimes fails to start on a busy computer. That says nothing about the panel, so it gets another go.
    let dom = ''
    for (let left = 3; !dom; left--) {
      try { dom = render() } catch (err) { if (left <= 1) throw err }
    }
    const m = dom.match(/<pre id="smoke-result">([\s\S]*?)<\/pre>/)
    if (!m) throw new Error(`panel-smoke (${scenario}): no result block rendered`)
    const results = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'))
    for (const r of results) {
      total++
      if (!r.ok) failed++
      console.log(`${r.ok ? 'PASS' : 'FAIL'} [${scenario}] ${r.name}${r.extra ? ' :: ' + r.extra : ''}`)
    }
  }
  console.log(`\npanel-smoke: ${total - failed}/${total} passed`)
  if (failed) process.exitCode = 1
} finally {
  rmSync(dir, { recursive: true, force: true })
}
