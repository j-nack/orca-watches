// Redraws the README screenshots in docs/ from the real panel with made-up data, so they match the version being released.
//
// Run: node tests/readme-shots.mjs            (a few seconds; needs Node 22+ and Google Chrome, or set CHROME_BIN)
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const dir = mkdtempSync(join(tmpdir(), 'watches-readme-'))
const prof = mkdtempSync(join(tmpdir(), 'watches-readme-chrome-'))

// The mock host is the panel test's own; only the example data is replaced.
const smoke = readFileSync(join(repo, 'tests/panel-smoke.mjs'), 'utf8')
const a = smoke.indexOf('const mockOrca = String.raw`') + 'const mockOrca = String.raw`'.length
const mock = smoke.slice(a, smoke.indexOf('\n`\n', a)) + `
__mem.groupBy = 'folders'
__mem.pinned = ['v4', 'v1']
const ex = (id, repo, source, min, days, title, waiting, o = {}) => row(id, { repo, bot: / Bot$/.test(repo) ? repo : '', botFolder: / Bot$/.test(repo) ? 'f-ops' : '', source, workspaceId: 'w-' + repo, workspaceName: repo, lastChecked: now - min * 60, expires: now + days * 86400 + 3600,
  sessionIds: ['s-' + id], summary: { title, waiting, onFire: [], changed: '' }, ...o })
rows.splice(0, rows.length,
  ex('v1', 'Studio Bot', 'gmail', 2, 8, 'Gate Co: front gate repair quote', 'Sam to confirm the gate repair price and install date', { sessionIds: ['s-one'],
    waitingText: 'Sam at Gate Co confirms the repair price for the front gate, and gives an install date before the end of the month.',
    waitingFor: 'Sam at Gate Co to confirm the repair price and an install date', onFire: 'Read the reply / Compare it with the budget / Draft an answer for approval' }),
  ex('v2', 'Studio Bot', 'clickup', 3, 7, 'Riverside: landing page sign-off', 'Alex to approve the new hero copy and photos', { sessionIds: ['s-one'] }),
  ex('v3', 'Studio Bot', 'slack', 4, 6, 'Riverside: Figma handoff', 'Maya to post the final Figma link in #design'),
  ex('v4', 'web-app', 'github', 2, 5, 'PR 482: review and checks', 'A review on the sign-in change, or a failed check'),
  ex('v5', 'web-app', 'command', 1, 2, 'Staging build: result', 'The staging build to finish and report its result'),
  ex('v6', 'Finance Bot', 'sheets', 4, 4, 'Budget sheet: updated totals', 'The totals row in the budget to change'),
  ex('n1', 'Studio Bot', 'gmail', 2, 1, 'Harbor Signs: revised quote', '', { bucket: 'changed', status: 'picked_up', outcome: 'needs', needs: 'Approve the draft reply accepting the new price', fired: now - 1500 }),
  ...[1, 2].map(i => ex('d' + i, 'Studio Bot', 'gmail', 2, 1, 'Pat: signed proposal', '', { bucket: 'changed', status: 'delivered', fired: now - 900 })),
  ex('e1', 'Studio Bot', 'gmail', 2, 1, 'Old thread', '', { bucket: 'ended', status: 'expired', closed: now - 9000 }))
const baseReq = window.orca.plugin.request
window.orca.plugin.request = async (type, input) => {
  if (type === 'watches.list') return { ...(await baseReq(type, input)), repos: ['Studio Bot', 'web-app', 'Finance Bot'], botFolders: [{ id: 'f-ops', name: 'Operations' }] }
  if (type === 'watches.detail') return { pickup: '', card: '# Watch card: Gate repair quote\\n\\n## Waiting for\\n- Sam at Gate Co to confirm the repair price and an install date\\n\\n## When it changes\\n- Read the reply and compare it with the budget\\n- Draft an answer for approval\\n\\n## Do without asking\\n- Nothing\\n\\n## Give up\\n- 8 days after the last message' }
  if (type === 'watches.getSettings') {
    const s = await baseReq(type, input)
    const mail = s.tools.find(t => t.id === 'gmail')
    mail.children = [{ id: 'inbox:ops', label: 'ops@example.com', detail: 'Apple Mail', enabled: true, removable: true }, { id: 'inbox:hello', label: 'hello@example.com', detail: 'App password', enabled: true, removable: true }]
    s.tools.splice(2, 0, { id: 'github', name: 'GitHub', kind: 'builtin', status: 'ready', statusNote: 'GitHub CLI login', enabled: true, description: 'Watches issues and pull requests.', setupHint: 'Uses gh.' })
    s.tools = s.tools.filter(t => !t.hidden && !['sheets', 'drive'].includes(t.id))
    return s
  }
  return baseReq(type, input)
}
`
for (const f of ['app.js', 'styles.css', 'icons.js']) cpSync(join(repo, 'panel', f), join(dir, f))
writeFileSync(join(dir, 'mock-orca.js'), mock)
writeFileSync(join(dir, 'index.html'), readFileSync(join(repo, 'panel/index.html'), 'utf8')
  .replace('<script src="./icons.js"></script>', '<script src="./icons.js"></script><script src="./mock-orca.js"></script>')
  .replace('<head>', '<head><script>document.documentElement.classList.add("dark")</script>'))

const click = s => `document.querySelector(${JSON.stringify(s)}).click()`
const settings = tab => [click('[data-action="open-settings"]'), click(`[data-settings-tab="${tab}"]`)]
const shots = {
  'watches-list': [],
  'watches-detail': [click('[data-open-id="v1"]'), "document.querySelectorAll('details.drawer')[1].open = true"],
  'watches-alerts': [...settings('notifications'), click('[data-drawer="phone"] summary')],
  'watches-settings': settings('sources'),
  'watches-setup': ["window.__on['watches.changed']({ rows: [], repos: [], botFolders: [], iconOverrides: {}, enabledTools: [], readAt: 3, error: '', watcher: { state: 'none', outdated: false }, needsTools: false, connected: '', guide: '', summariesOff: false })"],
}

const sleep = ms => new Promise(r => setTimeout(r, ms))
const chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', '--no-first-run', '--user-data-dir=' + prof, 'about:blank'], { stdio: 'ignore' })
try {
  const portFile = join(prof, 'DevToolsActivePort')
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100)
  const port = readFileSync(portFile, 'utf8').split('\n')[0]
  const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl)
  await new Promise(r => { ws.onopen = r })
  let id = 0
  const waiting = new Map()
  ws.onmessage = e => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); waiting.delete(m.id) }
  const send = (method, params = {}) => new Promise(r => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
  const run = async expression => {
    const r = (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result
    if (r.exceptionDetails) throw new Error(`${expression}: ${r.exceptionDetails.exception?.description}`)
    return r.result.value
  }
  await send('Page.enable')
  for (const [name, steps] of Object.entries(shots)) {
    const size = height => send('Emulation.setDeviceMetricsOverride', { width: 420, height, deviceScaleFactor: 2, mobile: false })
    await size(500)
    await send('Page.navigate', { url: `file://${join(dir, 'index.html')}?${name}` })
    for (let i = 0; i < 100 && !(await run("!!document.querySelector('.watch-row')")); i++) await sleep(100)
    for (const step of steps) { await run(step); await sleep(200) }
    const height = await run("document.documentElement.scrollHeight")
    await size(height)
    await sleep(200)
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(repo, 'docs', `${name}.png`), Buffer.from(shot.result.data, 'base64'))
    console.log(`docs/${name}.png  420 x ${height}`)
  }
  ws.close()
} finally {
  chrome.kill()
  await sleep(300)
  rmSync(dir, { recursive: true, force: true })
  rmSync(prof, { recursive: true, force: true })
}
