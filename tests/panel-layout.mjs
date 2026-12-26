// Renders the real panel in headless Chrome at widths from 200 to 520px, drives it into each view (list, a watch,
// every Settings tab, the modals), and fails if anything is cut off or sticks out past the edge.
//
// Run: node tests/panel-layout.mjs            (about 3 minutes; needs Node 22+ and Google Chrome, or set CHROME_BIN)
//      WIDTHS=255 SHOTS=255 OUT=/some/dir node tests/panel-layout.mjs   (one width, with screenshots)
//      ONLY='^setup' node tests/panel-layout.mjs   (only the views whose name matches)
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = process.env.OUT || join(tmpdir(), 'watches-panel-layout')
mkdirSync(out, { recursive: true })
const dir = mkdtempSync(join(tmpdir(), 'watches-ui-audit-'))
const smoke = readFileSync(join(repo, 'tests/panel-smoke.mjs'), 'utf8')
const a = smoke.indexOf('const mockOrca = String.raw`') + 'const mockOrca = String.raw`'.length
let mock = smoke.slice(a, smoke.indexOf('\n`\n', a))
mock += `
const many = (bucket, n, extra) => Array.from({ length: n }, (_, i) => row(bucket[0] + 'x' + i, { bucket, repo: 'ops', sessionIds: ['sess-' + bucket + (i < 2 ? 'same' : i)],
  summary: { title: i ? 'Vendor reply number ' + i : 'Pat Rivers: Main Street lease renewal and Riverside amendment', waiting: 'Reply from Pat Rivers regarding Riverside lease terms', onFire: ['Read the thread', 'Draft a reply'], changed: 'Pat replied with a countersigned copy of the amendment' }, ...extra }))
rows.splice(0, rows.length, ...many('waiting', 3, {}), ...many('changed', 9, { status: 'delivered', fired: now - 300, expires: null, hasPickup: true }), ...many('ended', 25, { status: 'expired', closed: now - 1800, expires: now - 3600 }))
rows[0].workspaceId = 'ws1'; rows[0].repo = 'operations-workspace/main-with-a-quite-long-name'
rows[2].summary = { title: 'https://example.com/a/very/long/url/without/any/spaces/at/all?query=123456789', waiting: 'Check https://example.com/another/very/long/url/without/any/spaces/at/all', onFire: [], changed: '' }; rows[0].workspaceName = 'operations-workspace/main'
const baseReq = window.orca.plugin.request
window.orca.plugin.request = async (type, input) => {
  if (type === 'watches.detail') return { card: '# Watch card\\n\\n## What it checks\\nAny reply on https://mail.google.com/mail/u/0/#inbox/FMfcgzQXKDkLwmVbNpRqStUvWxYz123456\\n\\n## When it fires\\n- Read \`a_really_long_identifier_name_without_spaces_at_all\`\\n- Draft a reply', pickup: '## Write-up\\nPat replied. See /Users/someone/code_projects/operations/leases/main-street-example-amendment-final.pdf' }
  if (type === 'watches.getSettings') return { ...(await baseReq(type, input)), abbreviations: 'insurance=ins\\nAcme Supply and Logistics International=Acme' }
  if (/mailAccounts|listMail/i.test(type)) return { ok: true, message: '', accounts: ['someone.with.a.very.long.name@example-corporation.com', 'short@example.com'] }
  if (/argets|sessions/.test(type)) return { targets: [{ label: 'Operations bot with a very long display name', detail: 'claude · operations-workspace/main · active 3m ago', agent: 'claude', isBot: true, isCurrent: false }, { label: 'This session', detail: 'Current session · codex', agent: 'codex', isCurrent: true }], ok: true }
  return baseReq(type, input)
}
`
for (const f of ['app.js', 'styles.css', 'icons.js']) cpSync(join(repo, 'panel', f), join(dir, f))
let html = readFileSync(join(repo, 'panel/index.html'), 'utf8')
html = html.replace('<script src="./icons.js"></script>', '<script src="./icons.js"></script><script src="./mock-orca.js"></script>')
html = html.replace('<head>', '<head><script>document.documentElement.classList.add("dark")</script>')
writeFileSync(join(dir, 'index.html'), html); writeFileSync(join(dir, 'mock-orca.js'), mock)

const click = s => `(() => { const e = document.querySelector(${JSON.stringify(s)}); if (e) e.click(); else window.__missing = ${JSON.stringify(s)} })()`
const act = n => click('[data-action="' + n + '"]')
const settings = t => [act('open-settings'), click('[data-settings-tab="' + t + '"]')]
const detail = [click('[data-open-id="wx0"]')]
const group = v => `(() => { const e = document.getElementById('filter-group'); e.value = '${v}'; e.dispatchEvent(new Event('change', { bubbles: true })) })()`
const board = "(() => { const d = window.__rows; d[0].bot = 'b1'; d[0].botFolder = 'f1'; d[1].bot = 'b2'; d[1].repo = 'A bot with quite a long name for a narrow panel'; window.__on['watches.changed']({ rows: d, repos: [], botFolders: [{ id: 'f1', name: 'Operations and everything else that belongs with it' }], iconOverrides: {}, enabledTools: [], readAt: 2, error: '' }) })()"
const send = (o, rows) => `window.__on['watches.changed']({ rows: ${rows || '[]'}, repos: [], botFolders: [], iconOverrides: {}, enabledTools: [], readAt: 3, error: '', watcher: { state: 'on', outdated: false }, needsTools: false, connected: '', guide: '/Users/someone/.watch/bin/INSTRUCTIONS.md', summariesOff: false, ...${JSON.stringify(o)} })`
// One watch, opened, in the given state.
const one = o => [send({}, `[{ ...window.__rows[3], needs: '', ...${JSON.stringify(o)} }]`), click('[data-tab="' + (o.bucket || 'changed') + '"]'), click('[data-open-id="cx0"]')]
const needs = 'Approve the draft reply to Pat Rivers about the countersigned Riverside amendment before Friday'
const states = Object.fromEntries(Object.entries({
  'setup': [send({ watcher: { state: 'none', outdated: false } })],
  'setup-apple-tools': [send({ watcher: { state: 'none', outdated: false }, needsTools: true })],
  'setup-done': [send({ connected: 'someone.with.a.very.long.name@example-corporation.com' })],
  'list-unread': [send({ error: 'Could not read your watches.' })],
  'list-needs': [send({}, `window.__rows.map((r, i) => i === 3 || i === 4 ? { ...r, needs: ${JSON.stringify(needs)}, outcome: 'needs' } : r)`)],
  'list-watcher-off': [send({ watcher: { state: 'off', outdated: false } }, 'window.__rows')],
  'list-watcher-outdated': [send({ watcher: { state: 'on', outdated: true } }, 'window.__rows')],
  'detail-needs': one({ needs, outcome: 'needs' }).filter((_, i) => i !== 1),
  'detail-unchecked': one({ bucket: 'ended', status: 'expired', outcome: 'unchecked', lastOk: 1700000000, source: 'github' }),
  'detail-cannot-read': [...one({ bucket: 'waiting', status: 'open', fails: 9, lastError: 'HTTP 401 from https://api.example.com/a/very/long/path/without/any/spaces: Bad credentials' }), "document.querySelectorAll('details.drawer').forEach(d => d.open = true)"],
  'detail-not-woken': one({ outcome: 'written', wakeFailed: 'The chat was busy for 30 minutes' }),
  'list': [], 'list-changed': [click('[data-tab="changed"]')], 'list-ended': [click('[data-tab="ended"]')],
  'list-customize': [act('toggle-display-menu')], 'list-compact': [act('toggle-display-menu'), "(() => { const e = document.getElementById('display-density'); e.value = 'compact'; e.dispatchEvent(new Event('change', { bubbles: true })) })()"], 'list-filters': [act('toggle-filters')],
  'list-search-focused': ["document.getElementById('search-input').focus()"],
  'list-search-typed': ["(() => { const e = document.getElementById('search-input'); e.focus(); e.value = 'vendor'; e.dispatchEvent(new Event('input', { bubbles: true })) })()"],
  'list-by-repo': [act('toggle-filters'), group('repo')],
  'list-folders': [board, act('toggle-filters'), group('folders'), act('toggle-filters')],
  'list-pinned': [board, act('toggle-filters'), group('folders'), act('toggle-filters'), click('[data-pin="wx0"]'), click('[data-pin="wx2"]')],
  'detail': detail, 'detail-drawers': [...detail, "document.querySelectorAll('details.drawer').forEach(d => d.open = true)"],
  'detail-rename': [...detail, act('start-rename')], 'detail-stop': [...detail, act('ask-stop')],
  'detail-move': [...detail, act('toggle-switch-session')], 'detail-edit': [...detail, act('open-edit-card')],
  'detail-edit-raw': [...detail, act('open-edit-card'), click('[data-edit-mode="raw"]')],
  'detail-changed': [click('[data-tab="changed"]'), click('[data-open-id="cx0"]'), "document.querySelectorAll('details.drawer').forEach(d => d.open = true)"],
  'settings-sources': settings('sources'),
  'settings-sources-open': [...settings('sources'), "document.querySelectorAll('.tool-expand-btn').forEach((b, i) => { document.querySelectorAll('.tool-expand-btn')[i]?.click() })"],
  'settings-hidden': [...settings('sources'), "document.querySelectorAll('[data-action=toggle-hidden-tools]').forEach(b => b.click())"],
  'settings-add-inbox': [...settings('sources'), "document.querySelector('.tool-expand-btn')?.click()", act('open-add-inbox')],
  'settings-add-inbox-work': [...settings('sources'), "document.querySelector('.tool-expand-btn')?.click()", act('open-add-inbox'), "(() => { const e = document.getElementById('mail-address'); e.value = 'someone@a-long-company-name.example'; e.dispatchEvent(new Event('input', { bubbles: true })) })()"],
  'settings-damaged': ["window.__settings = { damagedConfig: '/Users/someone/.watch/config.json' }", ...settings('sources')],
  'settings-mail-accounts': [...settings('sources'), "document.querySelector('.tool-expand-btn')?.click()", act('open-add-inbox'), "(() => { const e = document.getElementById('mail-via'); e.value = 'apple-mail'; e.dispatchEvent(new Event('change', { bubbles: true })) })()", act('find-mail-accounts')],
  'settings-add-key': [...settings('sources'), act('toggle-add-tool')],
  'settings-icon-picker': [...settings('sources'), click('[data-open-icon-picker="gmail"]')],
  'settings-text': [...settings('notifications'), click('[data-drawer="phone"] summary'), "document.querySelector('[data-drawer=phone]').scrollIntoView({block:'center'})"],
  'settings-text-test': [...settings('notifications'), click('[data-drawer="phone"] summary'), "(() => {const el = document.getElementById('imessage-recipient'); el.value = 'alex@example.com'; el.dispatchEvent(new Event('input', {bubbles:true}))})()", act('save-imessage'), click('[data-test-alert="phone"]')],
  'settings-advanced': [...settings('notifications'), click('[data-drawer="advanced-alerts"] summary'), "document.querySelector('[data-drawer=advanced-alerts]').scrollIntoView({block:'center'})"],
  'settings-notifications': [...settings('notifications'), "document.querySelectorAll('details.drawer').forEach(d => d.open = true)"],
  'settings-models': settings('models'),
  'settings-models-custom': [...settings('models'), "(() => { const e = document.getElementById('set-summarizer'); e.value = 'custom'; e.dispatchEvent(new Event('change', { bubbles: true })) })()"],
  'settings-display': settings('display'),
  'settings-abbr': [...settings('display'), act('open-abbr-modal')],
  'settings-abbr-import': [...settings('display'), act('open-abbr-modal'), act('toggle-abbr-import')],
  'settings-system': settings('system'),
  'settings-system-report': [...settings('system'), act('check-sources')],
}).filter(([k]) => !process.env.ONLY || new RegExp(process.env.ONLY).test(k)))
const detect = `(() => {
  const issues = [], W = document.documentElement.clientWidth
  const name = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).join('.') : '')
  const add = (kind, el, extra) => issues.push(kind + ' | ' + name(el) + ' | ' + (el.innerText || el.value || el.placeholder || '').replace(/\\s+/g, ' ').slice(0, 70) + (extra ? ' | ' + extra : ''))
  if (document.documentElement.scrollWidth > W + 1) issues.push('page scrolls sideways by ' + (document.documentElement.scrollWidth - W) + 'px')
  const ok = '.density-compact .watch-row-meta, .session-group-label, .watch-row-sub, .sr-only'
  const cv = document.createElement('canvas').getContext('2d')
  const roots = [...document.querySelectorAll('#app *, body > .modal-backdrop *')]
  for (const el of roots) {
    const st = getComputedStyle(el), r = el.getBoundingClientRect()
    if (!r.width || !r.height || st.visibility === 'hidden' || el.closest('.sr-only') || el.closest('svg') || el.closest('details:not([open]) > :not(summary)')) continue
    let clipper = null
    for (let p = el.parentElement; p && p.id !== 'app' && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== 'visible') { clipper = p; break }
    const bound = clipper ? clipper.getBoundingClientRect().right : W
    if (r.right > bound + 1.5 && !(clipper && /auto|scroll/.test(getComputedStyle(clipper).overflowX)) && !el.closest(ok) && !(el.parentElement && el.parentElement.getBoundingClientRect().right > bound + 1.5)) add('sticks out', el, Math.round(r.right - bound) + 'px')
    if (el.matches('select')) {
      cv.font = st.font
      const t = el.selectedOptions[0]?.textContent || '', room = el.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight) - 16
      if (cv.measureText(t).width > room) add('dropdown text cut', el, t)
    } else if (el.matches('input:not([type=checkbox]):not([type=radio]), textarea')) {
      if (el.placeholder && !el.value && el.matches('input:not(.mono):not([type=email])') && !/^[UC]0|@/.test(el.placeholder) && st.color !== 'rgba(0, 0, 0, 0)') {
        cv.font = st.font
        const room = el.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight)
        if (room > 24 && cv.measureText(el.placeholder).width > room + 1) add('placeholder cut', el, el.placeholder)
      }
    } else if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && !el.closest(ok) && !/auto|scroll/.test(st.overflowX) && st.display !== 'inline') {
      add(st.overflowX === 'visible' ? 'content spills' : 'text cut', el, (el.scrollWidth - el.clientWidth) + 'px')
    }
  }
  if (window.__missing) issues.push('SCRIPT: selector not found ' + window.__missing)
  return issues
})()`

const prof = mkdtempSync(join(tmpdir(), 'watches-ui-chrome-'))
const chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', '--no-first-run', '--user-data-dir=' + prof, 'about:blank'], { stdio: 'ignore' })
const sleep = ms => new Promise(r => setTimeout(r, ms))
try {
  let port = ''
  for (let i = 0; i < 100 && !port; i++) { await sleep(100); if (existsSync(join(prof, 'DevToolsActivePort'))) port = readFileSync(join(prof, 'DevToolsActivePort'), 'utf8').split('\n')[0] }
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json')).json()
  const ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl)
  await new Promise(r => ws.onopen = r)
  let id = 0; const wait = new Map()
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id) } }
  const send = (method, params = {}) => new Promise(r => { const n = ++id; wait.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) })
  const run = async expression => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value
  await send('Page.enable')
  const widths = (process.env.WIDTHS || '200,220,255,300,380,520').split(',').map(Number)
  const shotAt = (process.env.SHOTS || '0').split(',').map(Number)
  const report = {}
  for (const w of widths) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false })
    for (const [s, steps] of Object.entries(states)) {
      await send('Page.navigate', { url: 'file://' + join(dir, 'index.html') + '?' + w + s })
      for (let i = 0; i < 60 && !(await run("!!document.querySelector('.watch-row')")); i++) await sleep(50)
      await sleep(100)
      for (const step of steps) { await run(step); await sleep(130) }
      await sleep(120)
      const issues = await run(detect)
      for (const i of issues || ['SCRIPT: detector failed']) (report[i] ||= []).push(s + '@' + w)
      if (shotAt.includes(w)) {
        const p = await send('Page.captureScreenshot', { format: 'png' })
        writeFileSync(join(out, s + '@' + w + '.png'), Buffer.from(p.result.data, 'base64'))
      }
    }
  }
  const lines = Object.entries(report).map(([k, v]) => k + '\n    in ' + (v.length > 6 ? v.slice(0, 6).join(', ') + ' +' + (v.length - 6) + ' more' : v.join(', ')))
  console.log(lines.length ? lines.join('\n') : 'no issues')
  if (lines.length) process.exitCode = 1
  console.log('\n' + lines.length + ' distinct issues, ' + Object.keys(states).length + ' views x ' + widths.length + ' widths')
  ws.close()
} finally {
  chrome.kill(); await sleep(300)
  rmSync(dir, { recursive: true, force: true }); rmSync(prof, { recursive: true, force: true })
}
