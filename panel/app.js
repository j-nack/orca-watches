/* Watches custom Orca frame panel.
 * Communicates strictly through window.orca.plugin + window.orca.storage.
 * Uses window.WATCH_ICONS (panel/icons.js) for the public SVG icon pool and UI chrome.
 */
;(function () {
  'use strict'

  const root = document.getElementById('app')
  const ICONS = () => window.WATCH_ICONS || {
    ICON_POOL: [],
    ICON_MAP: {},
    UI_ICONS: {},
    CATEGORIES: [],
    defaultIconForTool: () => 'plug',
    renderIcon: () => '',
  }

  const SOURCES = {
    gmail: 'Email',
    clickup: 'ClickUp',
    github: 'GitHub',
    quo: 'Quo',
    slack: 'Slack',
    gchat: 'Google Chat',
    cubby: 'Cubby',
    api: 'API',
    sheets: 'Sheet',
    drive: 'Drive',
    command: 'CLI / Script',
    mcp: 'Connector',
  }

  const SORTS = [
    { value: 'recent', label: 'Most recent' },
    { value: 'deadline', label: 'Gives up soonest' },
    { value: 'checked', label: 'Checked longest ago' },
    { value: 'name', label: 'Name' },
  ]
  const GROUPS = [
    { value: 'none', label: 'No groups' },
    { value: 'repo', label: 'By bot or repo' },
    { value: 'folders', label: 'Bots by folder, then workspaces' },
  ]

  const REVISE_AGENTS = ['claude', 'codex', 'opencode', 'antigravity', 'gemini', 'grok', 'pi', 'cursor']

  const STATUS_BAR_FORMATS = [
    { value: 'full', label: 'Full (2 waiting · 1 new)' },
    { value: 'compact', label: 'Compact (2 · 1 new)' },
    { value: 'count', label: 'Waiting count only (2)' },
    { value: 'hidden', label: 'Hidden' },
  ]

  const LIST_DISPLAY_FIELDS = [
    { key: 'summaryLine', label: 'Waiting / what changed line' },
    { key: 'checked', label: 'Last checked / changed / ended time' },
    { key: 'deadline', label: 'Time left (Waiting)' },
    { key: 'repo', label: 'Repo / workspace' },
    { key: 'source', label: 'Source / tool' },
  ]

  const LIST_DISPLAY_DEFAULT = Object.freeze({
    density: 'comfortable',
    titleLines: 2,
    fields: { summaryLine: true, checked: true, deadline: true, repo: true, source: false },
    sessionGroups: true,
  })

  const SETTINGS_TABS = [
    { id: 'sources', label: 'Sources' },
    { id: 'notifications', label: 'Alerts' },
    { id: 'models', label: 'Models' },
    { id: 'display', label: 'Display' },
    { id: 'system', label: 'Watcher' },
  ]

  function normalizeListDisplay(raw) {
    const src = raw && typeof raw === 'object' ? raw : {}
    const f = src.fields && typeof src.fields === 'object' ? src.fields : {}
    const fields = {}
    for (const { key } of LIST_DISPLAY_FIELDS) fields[key] = typeof f[key] === 'boolean' ? f[key] : LIST_DISPLAY_DEFAULT.fields[key]
    return {
      density: src.density === 'compact' ? 'compact' : 'comfortable',
      titleLines: src.titleLines === 1 ? 1 : 2,
      fields,
      sessionGroups: typeof src.sessionGroups === 'boolean' ? src.sessionGroups : LIST_DISPLAY_DEFAULT.sessionGroups,
    }
  }

  const EMPTY_BOARD = {
    rows: [], repos: [], botFolders: [], iconOverrides: {}, enabledTools: [], readAt: 0, error: '',
    watcher: { state: 'on', outdated: false }, needsTools: false, connected: '', guide: '', summariesOff: false,
  }

  const state = {
    view: 'list', // 'list' | 'detail' | 'settings'
    board: { ...EMPTY_BOARD },
    now: Date.now(),
    tab: 'waiting',
    sort: 'recent',
    source: '',
    repo: '',
    query: '',
    showFilters: false,
    showDisplayMenu: false,
    listDisplay: normalizeListDisplay(null),
    folded: [], // headings and sessions the person closed
    pinned: [], // watch ids, in the person's own order
    showHidden: false,
    groupBy: 'none', // 'none' | 'repo' | 'folders'
    drag: null,
    hidden: [],
    selectedId: '',
    detail: { id: '', card: '', pickup: '', loading: false },
    nameDraft: null,
    editOpen: false,
    editMode: 'guided', // 'guided' | 'raw'
    rawDraft: '',
    guidedFields: [], // [{ heading, value }]
    problems: [],
    confirmStop: false,
    note: null,
    busy: '',
    // Settings state
    settings: null,
    settingsLoading: false,
    settingsDirty: false,
    recipientDraft: null,
    recipientError: '',
    settingsRevision: 0,
    autoSaveTimer: null,
    autoSaveQueued: false,
    saveError: '',
    settingsTab: 'sources',
    confirmLeave: false,
    confirmAction: null,
    confirmReturnKey: '',
    pendingFocusKey: '',
    fieldErrors: {},
    openDrawers: {},
    sourceReportAt: 0,
    iconPickerTool: '', // tool id whose icon picker is open
    iconPickerQuery: '',
    expandedTool: '', // tool id whose info/setup drawer is expanded
    showAddTool: false,
    // Add API key form (supports any separate/custom tool or built-in preset)
    addKeyPreset: 'custom', // 'custom' | 'COMPOSIO_CONSUMER_KEY' | 'CLICKUP_API_TOKEN' | 'QUO_API_KEY' | 'CUBBY_READONLY_API_KEY'
    customToolName: '',
    customKeyName: '',
    customKeyTouched: false,
    customKeySecret: '',
    customUrl: '',
    customAuth: 'bearer', // 'bearer' | 'raw' | 'header'
    customHeader: '',
    // Inline API key prompt (replaces bare osascript dialog which cannot accept Cmd+V paste)
    keyPromptKey: '',
    keyPromptDraft: '',
    // Abbreviations modal
    abbrModalOpen: false,
    abbrSearch: '',
    subQuery: {},
    showHiddenTools: { builtin: false, mcp: false },
    mail: { open: false, address: '', via: 'imap', host: '', secret: '', accounts: [] },
    subGroup: 'service',
    abbrNewLong: '',
    abbrNewShort: '',
    abbrEditIdx: -1,
    abbrEditLong: '',
    abbrEditShort: '',
    abbrImportOpen: false,
    abbrCsvDraft: '',
    sourceReport: '',
    // Switch session picker in Detail view
    switchOpen: false,
    switchLoading: false,
    switchTargets: [],
    switchQuery: '',
  }

  let lastLiveMessage = ''

  // --------------------------------------------------------------------------- helpers

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  }

  function renderInlineMd(text) {
    let s = esc(text)
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>')
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    s = s.replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;!?]|$)/g, '$1<em>$2</em>')
    return s
  }

  function renderMarkdown(md) {
    const lines = String(md || '').replace(/\r\n/g, '\n').split('\n')
    const out = []
    let listTag = ''
    let para = []

    const flushPara = () => {
      if (!para.length) return
      out.push(`<p>${para.map(renderInlineMd).join('<br>')}</p>`)
      para = []
    }
    const flushList = () => {
      if (!listTag) return
      out.push(`</${listTag}>`)
      listTag = ''
    }

    for (const raw of lines) {
      const line = raw.trim()
      if (!line) {
        flushPara()
        flushList()
        continue
      }
      const h = line.match(/^(#{1,3})\s+(.+)$/)
      if (h) {
        flushPara()
        flushList()
        const lvl = h[1].length
        out.push(`<h${lvl}>${renderInlineMd(h[2])}</h${lvl}>`)
        continue
      }
      if (/^[-*_]{3,}$/.test(line)) {
        flushPara()
        flushList()
        out.push('<div class="divider"></div>')
        continue
      }
      const bq = line.match(/^>\s?(.*)$/)
      if (bq) {
        flushPara()
        flushList()
        out.push(`<blockquote>${renderInlineMd(bq[1])}</blockquote>`)
        continue
      }
      const ul = line.match(/^[-*•]\s+(.+)$/)
      if (ul) {
        flushPara()
        if (listTag !== 'ul') { flushList(); listTag = 'ul'; out.push('<ul>') }
        out.push(`<li>${renderInlineMd(ul[1])}</li>`)
        continue
      }
      const ol = line.match(/^\d+\.\s+(.+)$/)
      if (ol) {
        flushPara()
        if (listTag !== 'ol') { flushList(); listTag = 'ol'; out.push('<ol>') }
        out.push(`<li>${renderInlineMd(ol[1])}</li>`)
        continue
      }
      flushList()
      para.push(line)
    }
    flushPara()
    flushList()
    return out.join('')
  }

  function sourceName(s) {
    return SOURCES[s] || (s ? s[0].toUpperCase() + s.slice(1) : 'Other')
  }

  function uiIcon(name, size) {
    const lib = ICONS()
    const svg = (lib.UI_ICONS && lib.UI_ICONS[name]) || ''
    if (!svg) return ''
    const sz = size || 15
    const sized = svg.replace(/<svg\b/, `<svg width="${sz}" height="${sz}"`)
    return `<span class="icon-svg" aria-hidden="true">${sized}</span>`
  }

  function toolIconSvg(toolKey, label, size) {
    const lib = ICONS()
    const overrides = (state.settings && state.settings.iconOverrides) || state.board.iconOverrides || {}
    const k = String(toolKey || '').toLowerCase()
    const stripped = k.replace(/^mcp:/, '')
    const chosenId = overrides[k] || overrides[stripped] || lib.defaultIconForTool(stripped || k, label || stripped)
    const svg = lib.renderIcon ? lib.renderIcon(chosenId, { size: size || 16 }) : ''
    return `<span class="icon-svg" aria-hidden="true">${svg}</span>`
  }

  function ago(sec, nowMs) {
    if (sec == null) return 'never'
    const s = Math.max(0, Math.round(nowMs / 1000 - sec))
    if (s < 60) return 'now'
    if (s < 3600) return `${Math.round(s / 60)}m`
    if (s < 86400) return `${Math.round(s / 3600)}h`
    return `${Math.round(s / 86400)}d`
  }

  function since(sec, nowMs) {
    const a = ago(sec, nowMs)
    return a === 'never' ? 'never' : a === 'now' ? 'just now' : `${a} ago`
  }

  function left(sec, nowMs) {
    if (sec == null) return ''
    const s = Math.round(sec - nowMs / 1000)
    if (s <= 0) return ''
    if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m left`
    if (s < 86400) return `${Math.round(s / 3600)}h left`
    return `${Math.round(s / 86400)}d left`
  }

  /** What became of a watch, in the engine's word for it. A woken chat has no write-up of its own. */
  const OUTCOMES = {
    waiting_chat: { word: 'Waiting for the chat' },
    chat: { word: 'Chat is on it', woken: true },
    woken: { word: 'Chat is on it', woken: true },
    no_word: { word: 'No word from the chat', woken: true },
    handled: { word: 'Handled by the chat', woken: true },
    needs: { word: 'Chat asked you something', woken: true },
    writing: { word: 'Writing up' },
    written: { word: 'Write-up ready' },
    unwritten: { word: 'Changed, no write-up' },
    unchecked: { word: 'Ended, not checked' },
  }
  const cannotRead = r => r.status === 'open' && r.fails >= 6
  const cannotCheck = r => `Can’t check ${sourceName(r.source)}`

  function statusWord(r) {
    if (cannotRead(r)) return cannotCheck(r)
    if (r.status !== 'open' && OUTCOMES[r.outcome]) return OUTCOMES[r.outcome].word
    switch (r.status) {
      case 'open': return 'Waiting'
      case 'picking_up': return 'Writing up'
      case 'delivered': return 'Handed to session'
      case 'picked_up': return 'Changed' // from a watcher too old to say more
      case 'stopped': return 'Stopped'
      case 'expired': return 'Gave up'
      default: return r.status || 'Unknown'
    }
  }

  function statusBadgeClass(r) {
    return toneBadgeClass(statusTone(r))
  }

  function clip(text, max) {
    const t = String(text || '').replace(/\s+/g, ' ').trim()
    if (t.length <= max) return t
    const cut = t.slice(0, max - 1)
    const sp = cut.lastIndexOf(' ')
    return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.-]+$/, '') + '…'
  }

  function declutter(text) {
    return String(text || '')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\b(?:thread|message|task|watch|id)\s+[0-9a-z]{8,}\b/gi, ' ')
      .replace(/\b[0-9a-f]{12,}\b/g, ' ')
      .replace(/(?:~|\/)[\w./-]*\/[\w.-]+/g, ' ')
      .replace(/\s+([,.;:])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
  }

  /** A title without the repo or bot name in front (mirrors src/logic.ts). */
  function withoutHome(title, home) {
    const words = String(home || '').match(/[\p{L}\p{N}]+/gu)
    if (!words) return title
    const m = new RegExp(`^\\s*${words.join('[^\\p{L}\\p{N}]*')}\\s*(?::|\\s[-–—])\\s*(?=\\S)`, 'iu').exec(title)
    if (!m) return title
    const rest = title.slice(m[0].length)
    return rest.charAt(0).toUpperCase() + rest.slice(1)
  }

  function displayOf(r) {
    const base = r.summary || {
      title: r.fallbackTitle || clip(declutter(r.label) || r.label, 60),
      waiting: clip(declutter(r.waitingFor).split(/(?<=[.;!?])\s/)[0] || '', 110),
      onFire: String(r.onFire || '').split(/\s\/\s|\n+/).map(s => declutter(s.replace(/^[-*•\s]+/, ''))).filter(Boolean).slice(0, 4).map(s => clip(s, 64)),
      changed: '',
    }
    return { ...base, title: r.name || withoutHome(base.title, r.repo) }
  }

  /** One status tone for the list icon, detail badge, and tests: accent/success/warning/danger/neutral. */
  function statusTone(r) {
    if (r.status === 'open') return r.fails >= 6 ? 'danger' : 'accent'
    if (r.bucket === 'changed') return 'success'
    if (r.status === 'expired') return 'warning'
    return 'neutral'
  }

  function toneBadgeClass(tone) {
    return tone === 'neutral' ? 'badge-muted' : `badge-${tone}`
  }

  function toneIconClass(tone) {
    return `tone-${tone}`
  }

  function isWatchableTool(t) {
    return t.status !== 'needs-setup' && t.status !== 'online-only'
  }

  function listDisplay() {
    return normalizeListDisplay(state.listDisplay)
  }

  function saveListDisplay(next) {
    state.listDisplay = normalizeListDisplay(next)
    void saveView('listDisplay')
    render()
  }

  // --------------------------------------------------------------------------- the list's look, shared by every window
  // Orca can show this panel in several windows at once. How the list looks is stored, and each window follows what the
  // others store. The tab, the search and filters, and the open watch stay with their own window.

  const ids = (v, max) => (Array.isArray(v) ? [...new Set(v.filter(x => typeof x === 'string' && x))].slice(-max) : [])
  const SHARED_VIEW = {
    hidden: v => ids(v, 5000),
    pinned: v => ids(v, 500),
    folded: v => ids(v, 500),
    listDisplay: v => normalizeListDisplay(v),
    sort: v => (SORTS.some(s => s.value === v) ? v : 'recent'),
    groupBy: v => (GROUPS.some(g => g.value === v) ? v : 'none'),
  }
  const saving = {}

  async function saveView(key) {
    if (!window.orca || !window.orca.storage) return
    saving[key] = (saving[key] || 0) + 1
    try { await window.orca.storage.set(key, state[key]) } catch { /* the read below shows what is really stored */ }
    saving[key]--
    // Another window may have written in between; every window ends on the last write.
    if (!saving[key]) void loadView(key)
  }

  /** Read one stored choice; true when it changed what this window shows. */
  async function readView(key) {
    let v = await window.orca.storage.get(key).catch(() => undefined)
    if (v === undefined) return false
    // Before 0.11 grouping was a yes/no choice.
    if (key === 'groupBy' && v === null) v = (await window.orca.storage.get('groupByRepo').catch(() => false)) === true ? 'folders' : 'none'
    if (saving[key]) return false
    const next = SHARED_VIEW[key](v)
    if (JSON.stringify(next) === JSON.stringify(state[key])) return false
    state[key] = next
    return true
  }

  async function loadView(key) {
    if (await readView(key)) renderInBackground()
  }

  function toggleFoldAll(keys) {
    const others = state.folded.filter(k => !keys.includes(k))
    state.folded = keys.every(k => state.folded.includes(k)) ? others : [...others, ...keys]
    void saveView('folded')
    render()
  }

  function toggleFold(key) {
    state.folded = state.folded.includes(key) ? state.folded.filter(k => k !== key) : [...state.folded, key]
    void saveView('folded')
    render()
  }

  function togglePin(id) {
    // A watch that left the list for good leaves the pins too.
    const known = new Set(state.board.rows.map(r => r.id))
    const kept = state.pinned.filter(x => x !== id && known.has(x))
    state.note = null
    state.pinned = state.pinned.includes(id) ? kept : [...kept, id]
    void saveView('pinned')
    render()
  }

  /** Put the pinned watches on screen in this order; pins that are not on screen keep their places. */
  function orderPins(visible) {
    const moved = new Set(visible)
    const queue = [...visible]
    state.pinned = state.pinned.map(id => (moved.has(id) ? queue.shift() : id))
    void saveView('pinned')
    render()
  }

  const pinsOnScreen = () => [...root.querySelectorAll('.pinned-item')].map(el => el.getAttribute('data-pin-item'))

  function stepPin(id, by) {
    const order = pinsOnScreen()
    const from = order.indexOf(id)
    const to = from + by
    if (from < 0 || to < 0 || to >= order.length) return
    order.splice(to, 0, order.splice(from, 1)[0])
    state.pendingFocusKey = `grip:${id}`
    orderPins(order)
  }

  /** The human sentence under a title: what it waits for, what changed, or how it ended. */
  function rowSubstance(r, d) {
    if (cannotRead(r)) return cannotCheck(r)
    if (r.bucket === 'waiting') return d.waiting || r.waitingText || ''
    if (r.bucket === 'changed') return d.changed || statusWord(r)
    return d.changed || ''
  }

  /** User-selected metadata facts for one row, in a stable order across all tabs. */
  function rowMetaItems(r, nowMs, shownUnder = '') {
    const display = listDisplay()
    const out = []
    if (display.fields.checked) {
      if (r.bucket === 'waiting') out.push(r.fails >= 6 ? (r.lastOk ? `last read ${since(r.lastOk, nowMs)}` : 'not read yet') : `checked ${since(r.lastChecked, nowMs)}`)
      else if (r.bucket === 'changed') out.push(`changed ${since(r.fired, nowMs)}`)
      else out.push(`${statusWord(r).toLowerCase()} ${since(r.closed ?? r.lastChecked, nowMs)}`)
    }
    if (display.fields.deadline && r.bucket === 'waiting') {
      const l = left(r.expires, nowMs)
      if (l) out.push(l)
    }
    if (display.fields.repo && r.repo && r.repo !== shownUnder) out.push(r.repo)
    if (display.fields.source) out.push(sourceName(r.source))
    return out
  }

  function rowSearchText(r) {
    const d = displayOf(r)
    return [r.label, r.name, d.title, d.waiting, d.changed, r.needs, r.what, r.waitingFor, r.workspaceName, r.repo, r.id]
  }

  function whenStr(sec) {
    if (sec == null) return '—'
    return new Date(sec * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  }

  function pickupProblem(pickup) {
    if (!/did not finish|ended with an error/i.test(pickup || '')) return ''
    if (/spend limit|usage/i.test(pickup)) return 'The write-up did not finish: the usage limit was reached.'
    return 'The write-up did not finish.'
  }

  // Guided card parser & applier (mirrors src/logic.ts)
  function parseCard(md) {
    const lines = String(md || '').replace(/\r\n/g, '\n').split('\n')
    const preamble = []
    const sections = []
    let cur = null
    for (const line of lines) {
      const m = line.match(/^##\s+(.+?)\s*$/)
      if (m) {
        if (cur) sections.push({ heading: cur.heading, body: cur.lines.join('\n').trim() })
        cur = { heading: m[1], lines: [] }
      } else if (cur) {
        cur.lines.push(line)
      } else {
        preamble.push(line)
      }
    }
    if (cur) sections.push({ heading: cur.heading, body: cur.lines.join('\n').trim() })
    return { preamble: preamble.join('\n').trimEnd(), sections }
  }

  function applyCardEdits(md, updates) {
    const parsed = parseCard(md)
    const seen = new Set()
    const next = parsed.sections.map(sec => {
      if (Object.prototype.hasOwnProperty.call(updates, sec.heading)) {
        seen.add(sec.heading)
        return { heading: sec.heading, body: updates[sec.heading].trim() }
      }
      return sec
    })
    for (const [heading, body] of Object.entries(updates)) {
      if (!seen.has(heading) && body.trim()) next.push({ heading, body: body.trim() })
    }
    const parts = []
    if (parsed.preamble.trim()) parts.push(parsed.preamble.trimEnd())
    for (const s of next) parts.push(`## ${s.heading}\n${s.body}`)
    return parts.join('\n\n') + '\n'
  }

  function buildGuidedFields(md) {
    const parsed = parseCard(md)
    const primaryRe = /^(waiting for|when it (changes|fires)|check when it fires|do without asking|needs .*ok|tell you|give up)/i
    const picked = parsed.sections.filter(s => primaryRe.test(s.heading))
    if (picked.length) return picked.map(s => ({ heading: s.heading, value: s.body }))
    return [
      { heading: 'Waiting for', value: '' },
      { heading: 'When it changes', value: '' },
      { heading: 'Do without asking', value: '' },
      { heading: 'Give up', value: '' },
    ]
  }

  // --------------------------------------------------------------------------- data & actions

  // Replacing a <select> closes its open menu, so renders nobody asked for wait until the person is done with it.
  let renderPending = false
  function renderInBackground() {
    const el = document.activeElement
    if (state.drag || (el && el.tagName === 'SELECT' && root.contains(el))) { renderPending = true; return }
    render()
  }
  root.addEventListener('focusout', () => {
    if (renderPending) setTimeout(() => { if (renderPending) renderInBackground() }, 0)
  })

  function takeBoard(b) {
    state.board = { ...EMPTY_BOARD, ...(b || {}) }
    state.now = Date.now()
    if (state.view === 'detail' && !state.board.rows.some(r => r.id === state.selectedId)) {
      state.view = 'list'
      state.selectedId = ''
    }
    renderInBackground()
  }

  async function reloadBoard() {
    state.busy = 'refresh'
    render()
    try {
      takeBoard(await window.orca.plugin.request('watches.list', { fresh: true }))
    } finally {
      state.busy = ''
      render()
    }
  }

  async function openDetail(id) {
    for (const k of ['detail-info', 'detail-writeup', 'detail-card', 'detail-error']) delete state.openDrawers[k]
    state.view = 'detail'
    state.selectedId = id
    state.nameDraft = null
    state.editOpen = false
    state.editMode = 'guided'
    state.problems = []
    state.confirmStop = false
    state.switchOpen = false
    state.switchTargets = []
    state.note = null
    state.detail = { id, card: '', pickup: '', loading: true }
    render()
    try {
      const d = await window.orca.plugin.request('watches.detail', { id })
      if (state.selectedId === id) {
        state.detail = { id, card: d.card || '', pickup: d.pickup || '', loading: false }
        render()
      }
    } catch {
      if (state.selectedId === id) {
        state.detail = { id, card: '', pickup: '', loading: false }
        render()
      }
    }
  }

  function startEditCard() {
    state.editOpen = true
    state.editMode = 'guided'
    state.rawDraft = state.detail.card || ''
    state.guidedFields = buildGuidedFields(state.rawDraft)
    state.problems = []
    state.note = null
    render()
  }

  function switchEditMode(mode) {
    if (mode === state.editMode) return
    if (mode === 'raw') {
      const updates = {}
      for (const f of state.guidedFields) updates[f.heading] = f.value
      state.rawDraft = applyCardEdits(state.rawDraft, updates)
    } else {
      state.guidedFields = buildGuidedFields(state.rawDraft)
    }
    state.editMode = mode
    render()
  }

  async function saveCard(id) {
    let text = state.rawDraft
    if (state.editMode === 'guided') {
      const updates = {}
      for (const f of state.guidedFields) updates[f.heading] = f.value
      text = applyCardEdits(state.rawDraft, updates)
    }
    state.busy = 'save'
    render()
    try {
      const o = await window.orca.plugin.request('watches.saveCard', { id, text })
      state.problems = o.problems || []
      state.note = { tone: o.ok ? 'success' : 'danger', text: o.message }
      if (o.ok) {
        state.editOpen = false
        const d = await window.orca.plugin.request('watches.detail', { id })
        state.detail = { id, card: d.card || '', pickup: d.pickup || '', loading: false }
      }
    } catch (err) {
      state.note = { tone: 'danger', text: `Save failed: ${String(err && err.message || err).slice(0, 140)}` }
    } finally {
      state.busy = ''
      render()
    }
  }

  async function saveName(id, title) {
    state.busy = 'rename'
    render()
    try {
      const o = await window.orca.plugin.request('watches.rename', { id, title })
      state.note = { tone: o.ok ? 'success' : 'danger', text: o.message }
      if (o.ok) state.nameDraft = null
    } finally {
      state.busy = ''
      render()
    }
  }

  async function openSwitchSession() {
    if (!window.orca || !window.orca.plugin) return
    if (state.switchOpen) {
      state.switchOpen = false
      render()
      return
    }
    state.switchOpen = true
    state.switchLoading = true
    state.switchTargets = []
    state.switchQuery = ''
    render()
    try {
      const res = await window.orca.plugin.request('watches.listTargets', {})
      state.switchTargets = Array.isArray(res && res.targets) ? res.targets : []
    } catch {
      state.switchTargets = []
    }
    state.switchLoading = false
    render()
  }

  async function applyReassign(targetIdx) {
    const t = state.switchTargets[targetIdx]
    if (!t || !state.selectedId || !window.orca || !window.orca.plugin) return
    state.busy = 'reassign'
    render()
    try {
      const res = await window.orca.plugin.request('watches.reassign', {
        id: state.selectedId,
        workspaceId: t.workspaceId,
        cwd: t.cwd,
        terminalId: t.terminalId,
        sessionId: t.sessionId,
        agent: t.agent,
        ...(t.chat ? { chat: t.chat } : {}),
      })
      state.note = { tone: res.ok ? 'success' : 'danger', text: res.message }
      if (res.ok) state.switchOpen = false
    } catch {
      state.note = { tone: 'danger', text: 'Could not switch session.' }
    }
    state.busy = ''
    render()
  }

  const ALERT_LABELS = {
    needed: ['When needed', 'The chat handles the change. You hear if it needs you, stops without finishing, or can’t be reached.'],
    always: ['Text when it fires', 'For urgent watches only. Each firing also sends a text if you set up texts in Alerts. Follow-ups and reminders stay off your phone.'],
    message: ['Every change', 'A notice for every change, even when the chat is handling it. Never a text.'],
    quiet: ['Panel only', 'Changes only show in this panel. You still hear if a watch stops working.'],
  }
  const alertOptions = (current, perWatch = false) => Object.entries(ALERT_LABELS)
    .filter(([level]) => perWatch || level !== 'always')
    .map(([v, [label]]) => `<option value="${v}" ${v === current ? 'selected' : ''}>${label}</option>`).join('')

  async function setAlert(id, level) {
    state.busy = 'alert'
    state.note = null
    render()
    try {
      const o = await window.orca.plugin.request('watches.setAlert', { id, level }, { timeoutMs: 60000 })
      if (!o.ok) state.note = { tone: 'danger', text: o.message }
    } catch (err) {
      state.note = { tone: 'danger', text: `That did not work: ${String(err && err.message || err).slice(0, 160)}` }
    }
    state.busy = ''
    render()
  }

  async function runAction(kind, id) {
    state.busy = kind
    state.note = null
    render()
    try {
      const o = await window.orca.plugin.request(`watches.${kind}`, { id }, { timeoutMs: 60000 })
      state.note = { tone: o.ok ? 'success' : 'danger', text: o.message }
      if (kind === 'stop') state.confirmStop = false
    } catch (err) {
      state.note = { tone: 'danger', text: `That did not work: ${String(err && err.message || err).slice(0, 160)}` }
    } finally {
      state.busy = ''
      render()
    }
  }

  async function toggleHidden(id) {
    const next = state.hidden.includes(id) ? state.hidden.filter(x => x !== id) : [...state.hidden, id]
    state.hidden = next
    state.note = next.includes(id) ? { tone: 'info', text: 'Hidden from the list. It still checks and can still notify you.' } : null
    render()
    await saveView('hidden')
  }

  const DRAFT_SETTING_KEYS = ['summarizer', 'summarizerCommand', 'summarizerBackup', 'summarizerBackupCommand', 'abbreviations', 'reviseAgent', 'statusBarFormat']
  const DRAFT_ENGINE_KEYS = ['alertDefault', 'macosNotify', 'slackDmUser', 'alertsChannel', 'phoneCmd', 'notifyCmd', 'healthPingUrl', 'ownEmails', 'defaultGoogle', 'orcaWake', 'pickupModel', 'pickupCommand', 'pickupBackupModel', 'pickupBackupCommand']

  /** Keep unsaved form values over fresh tools/daemon data. Actions like saving a token must not erase a draft. */
  function mergeSettingsPreservingDraft(fresh, touched = state.settingsDirty) {
    const prev = state.settings
    if (!prev || !touched) return fresh
    const merged = { ...fresh }
    for (const k of DRAFT_SETTING_KEYS) if (prev[k] !== undefined) merged[k] = prev[k]
    if (prev.engineConfig) {
      merged.engineConfig = { ...(fresh.engineConfig || {}), ...prev.engineConfig }
      if (fresh.engineConfig) {
        merged.engineConfig.slackBotSaved = fresh.engineConfig.slackBotSaved
        merged.engineConfig.slackReadSaved = fresh.engineConfig.slackReadSaved
      }
    }
    return merged
  }

  async function refreshSettingsPreservingDraft(refreshTools) {
    const fresh = await window.orca.plugin.request('watches.getSettings', { refreshTools: !!refreshTools }, { timeoutMs: 30000 })
    state.settings = mergeSettingsPreservingDraft(fresh)
    return state.settings
  }

  function clearAutoSaveTimer() {
    if (state.autoSaveTimer != null) {
      clearTimeout(state.autoSaveTimer)
      state.autoSaveTimer = null
    }
  }

  async function openSettings(refreshTools) {
    state.view = 'settings'
    clearAutoSaveTimer()
    state.autoSaveQueued = false
    state.note = null
    state.iconPickerTool = ''
    state.confirmLeave = false
    state.confirmAction = null
    state.fieldErrors = {}
    state.saveError = ''
    if (!state.settings || refreshTools) {
      state.sourceReport = ''
      state.sourceReportAt = 0
    }
    state.settingsLoading = true
    render()
    const revision = state.settingsRevision || 0
    try {
      const fresh = await window.orca.plugin.request('watches.getSettings', { refreshTools: !!refreshTools }, { timeoutMs: 30000 })
      // The scan takes a few seconds and the form is usable meanwhile: a choice made since it started wins.
      const touched = (state.settingsRevision || 0) !== revision
      state.settings = mergeSettingsPreservingDraft(fresh, touched)
      if (!touched) state.settingsDirty = false
    } catch (err) {
      state.note = { tone: 'danger', text: `Could not load settings: ${String(err && err.message || err).slice(0, 180)}` }
    } finally {
      state.settingsLoading = false
      renderInBackground()
    }
  }

  /** Where each box that can hold a mistake is, so the save bar can name it and open it. */
  const FIELD_PLACES = {
    phoneCmd: { tab: 'notifications', drawer: 'advanced-alerts', id: 'eng-phone-cmd', label: 'Text service for urgent watches' },
    notifyCmd: { tab: 'notifications', drawer: 'advanced-alerts', id: 'eng-notify-cmd', label: 'Script to use when Slack isn’t set up' },
    summarizerCommand: { tab: 'models', id: 'set-summarizer-cmd', label: 'Command' },
    summarizerBackupCommand: { tab: 'models', id: 'set-backup-cmd', label: 'Backup command' },
    pickupCommand: { tab: 'models', id: 'eng-pickup-cmd', label: 'Write-up command' },
    pickupBackupCommand: { tab: 'models', id: 'eng-pickup-backup-cmd', label: 'Write-up backup command' },
  }

  function openField(key) {
    const place = FIELD_PLACES[key]
    if (!place) return
    state.settingsTab = place.tab
    if (place.drawer) state.openDrawers[place.drawer] = true
    state.pendingFocusKey = `#${place.id}`
    render()
  }

  const saveStateHtml = status => (status.field
    ? `<button type="button" class="save-state save-state-link" data-open-field="${esc(status.field)}" data-focus-key="save-state">${esc(status.text)}</button>`
    : `<span class="save-state">${esc(status.text)}</span>`)

  function settingsSaveStatus() {
    const bad = Object.keys(state.fieldErrors || {})[0]
    const place = bad && FIELD_PLACES[bad]
    if (place) return { cls: 'error', text: `Not saved: check “${place.label}” in ${SETTINGS_TABS.find(t => t.id === place.tab).label}`, field: bad }
    if (state.settings && state.settings.damagedConfig) return { cls: 'error', text: 'Nothing can be saved: the settings file is damaged' }
    if (state.saveError) return { cls: 'error', text: `Not saved: ${state.saveError}` }
    if (state.recipientDraft != null && state.settingsTab === 'notifications') return { cls: 'dirty', text: 'Save the address to apply it' }
    if (state.busy === 'saveAll' || state.settingsDirty) return { cls: 'saving', text: 'Saving…' }
    return { cls: '', text: 'All changes saved' }
  }

  function markSettingsDirty({ immediate = false } = {}) {
    state.settingsDirty = true
    state.settingsRevision = (state.settingsRevision || 0) + 1
    state.saveError = ''
    state.confirmLeave = false
    clearAutoSaveTimer()
    state.autoSaveTimer = setTimeout(() => {
      state.autoSaveTimer = null
      void autoSaveNow()
    }, immediate ? 0 : 450)
    refreshSaveBar()
  }

  function refreshSaveBar() {
    const bar = root && root.querySelector('.save-bar')
    if (!bar) return
    const status = settingsSaveStatus()
    bar.classList.remove('saving', 'error', 'dirty')
    if (status.cls) bar.classList.add(status.cls)
    bar.setAttribute('data-save-status', status.cls || 'saved')
    bar.innerHTML = saveStateHtml(status)
  }

  function goToWatchList() {
    clearAutoSaveTimer()
    state.autoSaveQueued = false
    state.view = 'list'
    state.selectedId = ''
    state.editOpen = false
    state.nameDraft = null
    state.confirmStop = false
    state.note = null
    state.settingsTab = 'sources'
    state.recipientDraft = null
    state.recipientError = ''
    state.confirmLeave = false
    render()
  }

  async function waitForSettingsIdle(maxMs = 4000) {
    const start = Date.now()
    while (state.busy && Date.now() - start < maxMs) await new Promise(resolve => setTimeout(resolve, 40))
  }

  async function leaveSettings() {
    clearAutoSaveTimer()
    if (!state.settingsDirty) return goToWatchList()
    if (!Object.keys(state.fieldErrors || {}).length) {
      await waitForSettingsIdle()
      if (!state.settingsDirty) return goToWatchList()
      const ok = await autoSaveNow()
      if (ok && !state.settingsDirty) return goToWatchList()
    }
    state.confirmLeave = true
    render()
  }

  async function handleSettingsRescan(target) {
    clearAutoSaveTimer()
    if (state.view !== 'settings' || !state.settingsDirty) {
      await openSettings(true)
      return
    }
    if (!Object.keys(state.fieldErrors || {}).length) {
      await waitForSettingsIdle()
      if (!state.settingsDirty) { await openSettings(true); return }
      const ok = await autoSaveNow()
      if (ok && !state.settingsDirty) { await openSettings(true); return }
    }
    state.confirmReturnKey = target ? focusKeyOf(target) : ''
    state.confirmAction = {
      kind: 'rescan',
      id: '',
      title: 'Discard unsaved changes and rescan?',
      body: 'Rescanning reloads settings from disk. Unsaved edits on this page will be lost.',
      confirmLabel: 'Discard and rescan',
    }
    render()
  }

  function parseCommandArray(raw) {
    const t = String(raw || '').trim()
    if (!t) return { ok: true, argv: [] }
    try {
      const arr = JSON.parse(t)
      if (Array.isArray(arr) && arr.every(x => typeof x === 'string')) return { ok: true, argv: arr }
    } catch { /* invalid */ }
    return { ok: false }
  }

  function validateSettingsDraft() {
    const st = state.settings
    const errors = {}
    if (!st) return errors
    if (st.summarizer === 'custom') {
      const p = parseCommandArray(st.summarizerCommand)
      if (!p.ok || !p.argv.length) errors.summarizerCommand = 'Enter a JSON array of strings, such as ["ollama","run","llama3.2"].'
    }
    if (st.summarizerBackup === 'custom') {
      const p = parseCommandArray(st.summarizerBackupCommand)
      if (!p.ok || !p.argv.length) errors.summarizerBackupCommand = 'Enter a JSON array of strings, such as ["ollama","run","llama3.2"].'
    }
    if (st.engineConfig) {
      for (const [chosen, key] of [['pickupModel', 'pickupCommand'], ['pickupBackupModel', 'pickupBackupCommand']]) {
        const p = parseCommandArray(st.engineConfig[key])
        if (st.engineConfig[chosen] === 'custom' && (!p.ok || !p.argv.length)) errors[key] = 'Enter a JSON array of strings, such as ["ollama","run","llama3.2"].'
      }
      for (const [key, label] of [['phoneCmd', 'Phone / messaging command'], ['notifyCmd', 'Custom alert command']]) {
        const raw = st.engineConfig[key]
        if (raw && raw.trim()) {
          const p = parseCommandArray(raw)
          if (!p.ok || !p.argv.length) errors[key] = `${label} must be a JSON array of strings.`
        }
      }
    }
    return errors
  }

  async function persistToolsFromSettings() {
    if (!state.settings) return
    // Keep hidden tools and tools whose setup check failed (shown as needs-setup) untouched.
    const allTools = state.settings.tools
    const enabledTools = allTools.filter(t => t.enabled).map(t => t.id)
    const enabledSubItems = {}
    for (const t of allTools) {
      if (Array.isArray(t.children)) {
        enabledSubItems[t.id] = t.children.filter(c => c.enabled).map(c => c.id)
      }
    }
    let o
    try {
      o = await window.orca.plugin.request('watches.saveTools', { enabledTools, enabledSubItems })
    } catch {
      o = { ok: false, message: 'Could not save your sources. Nothing was changed.' }
    }
    state.note = { tone: o.ok ? 'success' : 'danger', text: o.message }
    // A tick that was not saved must not stay on screen as if it was.
    if (!o.ok) await refreshSettingsPreservingDraft(false).catch(() => undefined)
    render()
  }

  async function autoSaveNow() {
    if (!state.settings) return false
    if (state.busy) {
      if (state.busy === 'saveAll') {
        state.autoSaveQueued = true
        return false
      }
      clearAutoSaveTimer()
      state.autoSaveTimer = setTimeout(() => {
        state.autoSaveTimer = null
        void autoSaveNow()
      }, 150)
      return false
    }
    clearAutoSaveTimer()
    const errors = validateSettingsDraft()
    state.fieldErrors = errors
    if (Object.keys(errors).length) {
      state.settingsDirty = true
      refreshSaveBar()
      render()
      return false
    }
    const rev = state.settingsRevision
    state.busy = 'saveAll'
    state.autoSaveQueued = false
    state.saveError = ''
    refreshSaveBar()
    let ok = false
    try {
      if (state.settings.engineConfig) {
        const engine = await window.orca.plugin.request('watches.saveEngineConfig', state.settings.engineConfig)
        if (!engine.ok) {
          if (/phone_cmd/.test(engine.message)) state.fieldErrors.phoneCmd = engine.message
          else if (/notify_cmd/.test(engine.message)) state.fieldErrors.notifyCmd = engine.message
          else state.saveError = engine.message
          state.settingsDirty = true
          return false
        }
      }
      const o = await window.orca.plugin.request('watches.saveSettings', {
        summarizer: state.settings.summarizer,
        summarizerCommand: state.settings.summarizerCommand,
        summarizerBackup: state.settings.summarizerBackup,
        summarizerBackupCommand: state.settings.summarizerBackupCommand,
        abbreviations: state.settings.abbreviations,
        reviseAgent: state.settings.reviseAgent,
        statusBarFormat: state.settings.statusBarFormat,
      })
      if (!o.ok) {
        state.settingsDirty = true
        state.saveError = o.message
        state.note = { tone: 'danger', text: o.message }
        return false
      }
      state.fieldErrors = {}
      state.saveError = ''
      if (state.note && state.note.tone === 'danger') state.note = null
      state.settingsDirty = state.settingsRevision !== rev
      ok = !state.settingsDirty
    } catch (err) {
      state.settingsDirty = true
      state.saveError = String(err && err.message || err).slice(0, 140)
      state.note = { tone: 'danger', text: `Could not save changes: ${state.saveError}` }
    } finally {
      state.busy = ''
      refreshSaveBar()
      if (state.autoSaveQueued && !Object.keys(state.fieldErrors || {}).length) {
        state.autoSaveQueued = false
        if (!state.autoSaveTimer) {
          state.autoSaveTimer = setTimeout(() => {
            state.autoSaveTimer = null
            void autoSaveNow()
          }, 120)
        }
      }
      const needsRender = ok || state.saveError || Object.keys(state.fieldErrors || {}).length || (state.note && state.note.tone === 'danger')
      if (needsRender && state.view === 'settings') renderInBackground()
    }
    return ok
  }

  async function pickIcon(toolKey, iconId) {
    const o = await window.orca.plugin.request('watches.setIcon', { toolKey, iconId })
    if (state.settings) state.settings.iconOverrides = o.iconOverrides || {}
    state.board.iconOverrides = o.iconOverrides || {}
    state.iconPickerTool = ''
    state.note = { tone: o.ok ? 'success' : 'danger', text: o.message }
    render()
    const back = root.querySelector(`[data-focus-key="icon:${String(toolKey).replace(/"/g, '\\"')}"]`)
    if (back) back.focus()
  }

  function closeIconPicker() {
    const tool = state.iconPickerTool
    state.iconPickerTool = ''
    state.iconPickerQuery = ''
    render()
    if (tool) {
      const back = root.querySelector(`[data-focus-key="icon:${String(tool).replace(/"/g, '\\"')}"]`)
      if (back) back.focus()
    }
  }

  function openKeyPrompt(keyName) {
    if (!keyName) return
    if (state.keyPromptKey === keyName) {
      state.keyPromptKey = ''
      state.keyPromptDraft = ''
      render()
      return
    }
    state.keyPromptKey = keyName
    state.keyPromptDraft = ''
    render()
    const input = document.getElementById('inline-key-secret')
    if (input) input.focus()
  }

  function cancelInlineKey() {
    state.keyPromptKey = ''
    state.keyPromptDraft = ''
    render()
  }

  async function submitInlineKey() {
    if (!window.orca || !window.orca.plugin || !state.keyPromptKey) return
    const keyName = state.keyPromptKey
    const el = document.getElementById('inline-key-secret')
    const secret = String(el ? el.value : state.keyPromptDraft).trim()
    if (!secret) {
      state.note = { tone: 'danger', text: 'Paste or type your API key before saving.' }
      render()
      const input = document.getElementById('inline-key-secret')
      if (input) input.focus()
      return
    }
    state.busy = `key:${keyName}`
    state.note = { tone: 'info', text: 'Saving API key to Keychain…' }
    render()
    try {
      const res = await window.orca.plugin.request('watches.setupKey', { keyName, secret })
      state.note = { tone: res.ok ? 'success' : 'danger', text: res.message }
      if (res.ok) {
        state.keyPromptKey = ''
        state.keyPromptDraft = ''
        await refreshSettingsPreservingDraft(true)
      }
    } catch {
      state.note = { tone: 'danger', text: 'Could not save API key to Keychain.' }
    }
    state.busy = ''
    render()
    const toast = root.querySelector('.toast')
    if (toast && typeof toast.scrollIntoView === 'function') toast.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  async function launchSetupAgent(toolId, toolName) {
    if (!window.orca || !window.orca.plugin) return
    state.busy = `agent:${toolId}`
    render()
    try {
      const res = await window.orca.plugin.request('watches.setupWithAgent', { toolId, toolName })
      state.note = { tone: res.ok ? 'success' : 'danger', text: res.message }
    } catch {
      state.note = { tone: 'danger', text: 'Could not start setup agent.' }
    }
    state.busy = ''
    render()
  }

  /** Copy text; the older way still works where the panel may not use the clipboard directly. */
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true } catch { /* try the older way */ }
    const box = document.createElement('textarea')
    box.value = text
    box.style.cssText = 'position:fixed;opacity:0;'
    document.body.appendChild(box)
    box.select()
    let done = false
    try { done = document.execCommand('copy') } catch { /* not allowed */ }
    box.remove()
    return done
  }

  const REQUEST_TEXT = 'Watch my email for a reply from [name] and tell me when it comes.'
  const requestToPaste = () => `${REQUEST_TEXT} Use the Watches plugin: read ${state.board.guide || '~/.watch/bin/INSTRUCTIONS.md'} first.`

  async function getAppleTools() {
    if (state.busy) return
    state.busy = 'apple-tools'
    render()
    try {
      const res = await window.orca.plugin.request('watches.getAppleTools', {})
      state.note = { tone: res.ok ? 'info' : 'danger', text: res.message }
    } catch {
      state.note = { tone: 'danger', text: 'Could not open Apple’s installer.' }
    }
    state.busy = ''
    render()
  }

  /** Open Settings on Sources, from the set-up steps or from a source that cannot be read. */
  async function openSources(addInbox) {
    state.settingsTab = 'sources'
    if (addInbox) {
      state.mail.open = true
      state.pendingFocusKey = '#mail-address'
    }
    await openSettings(false)
    // The form is usable while Settings loads: never pull someone out of a box they are typing in.
    const typing = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)
    if (addInbox && !typing) {
      state.pendingFocusKey = '#mail-address'
      render()
    }
  }

  async function runInstallDaemon() {
    if (!window.orca || !window.orca.plugin) return
    state.busy = 'install-daemon'
    state.note = { tone: 'info', text: 'Starting the background watcher…' }
    render()
    try {
      const res = await window.orca.plugin.request('watches.installDaemon', {})
      state.note = { tone: res.ok ? 'success' : 'danger', text: res.message }
      if (res.ok && state.settings) await refreshSettingsPreservingDraft(true)
    } catch {
      state.note = { tone: 'danger', text: 'Could not turn on the background watcher.' }
    }
    state.busy = ''
    render()
  }

  async function runUninstallDaemon() {
    if (!window.orca || !window.orca.plugin) return
    state.busy = 'uninstall-daemon'
    state.note = { tone: 'info', text: 'Removing the background watcher…' }
    render()
    try {
      const res = await window.orca.plugin.request('watches.uninstallDaemon', {})
      state.note = { tone: res.ok ? 'success' : 'danger', text: res.message }
      await refreshSettingsPreservingDraft(true)
    } catch {
      state.note = { tone: 'danger', text: 'Could not remove the background watcher.' }
    }
    state.busy = ''
    render()
  }

  async function runCheckSources() {
    if (!window.orca || !window.orca.plugin) return
    state.busy = 'check-sources'
    state.sourceReport = ''
    state.sourceReportAt = 0
    state.note = { tone: 'info', text: 'Checking your sources…' }
    render()
    try {
      const res = await window.orca.plugin.request('watches.checkSources', {}, { timeoutMs: 50000 })
      state.sourceReport = res.report || res.message
      state.sourceReportAt = Date.now()
      state.note = { tone: res.ok ? 'success' : 'danger', text: res.message }
    } catch {
      state.note = { tone: 'danger', text: 'Could not run source check.' }
    }
    state.busy = ''
    render()
  }

  async function sendTestAlert(channel, approvedDraft) {
    if (!window.orca || !window.orca.plugin) return
    state.busy = `test:${channel}`
    render()
    try {
      const draft = approvedDraft || { ...state.settings.engineConfig }
      const res = await window.orca.plugin.request('watches.testAlert', { channel, draft })
      state.note = { tone: res.ok ? 'success' : 'danger', text: res.message }
    } catch {
      state.note = { tone: 'danger', text: `Test alert (${channel}) failed.` }
    }
    state.busy = ''
    render()
  }

  async function removeConnector(id) {
    if (state.busy) return
    state.busy = 'remove-connector'
    render()
    try {
      const res = await window.orca.plugin.request('watches.removeConnector', { id })
      state.note = { tone: res.ok ? 'success' : 'danger', text: res.message }
      if (res.ok) await refreshSettingsPreservingDraft(true)
    } catch {
      state.note = { tone: 'danger', text: 'Could not remove that connector.' }
    }
    state.busy = ''
    render()
  }

  async function saveAnyApiKey() {
    if (!window.orca || !window.orca.plugin) return
    const el = document.getElementById('custom-key-secret')
    const secret = String(el ? el.value : state.customKeySecret).trim()
    const url = state.addKeyPreset === 'custom' ? state.customUrl.trim() : ''
    if (!secret && !url) {
      state.note = { tone: 'danger', text: 'Paste or type your API key before saving.' }
      render()
      const input = document.getElementById('custom-key-secret')
      if (input) input.focus()
      return
    }
    if (state.addKeyPreset !== 'custom') {
      const keyName = state.addKeyPreset
      state.busy = `key:${keyName}`
      state.note = { tone: 'info', text: 'Saving API key to Keychain…' }
      render()
      try {
        const res = await window.orca.plugin.request('watches.setupKey', { keyName, secret })
        state.note = { tone: res.ok ? 'success' : 'danger', text: res.message }
        if (res.ok) {
          state.customKeySecret = ''
          await refreshSettingsPreservingDraft(true)
        }
      } catch {
        state.note = { tone: 'danger', text: 'Could not save API key to Keychain.' }
      }
      state.busy = ''
      render()
      const toast = root.querySelector('.toast')
      if (toast && typeof toast.scrollIntoView === 'function') toast.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      return
    }
    const toolName = state.customToolName.trim()
    const keyName = state.customKeyName.trim().toUpperCase()
    if (!toolName || (secret && !keyName)) {
      state.note = { tone: 'danger', text: 'Enter both a name and a Keychain key name (e.g. LINEAR_API_KEY).' }
      render()
      return
    }
    state.busy = 'custom-key'
    state.note = { tone: 'info', text: 'Saving…' }
    render()
    try {
      const res = await window.orca.plugin.request('watches.saveConnector', { toolName, url, keyName, secret, auth: state.customAuth, header: state.customHeader.trim() })
      state.note = { tone: res.ok ? 'success' : 'danger', text: res.message }
      if (res.ok) {
        state.customToolName = ''
        state.customKeyName = ''
        state.customKeyTouched = false
        state.customKeySecret = ''
        state.customUrl = ''
        state.customAuth = 'bearer'
        state.customHeader = ''
        await refreshSettingsPreservingDraft(true)
      }
    } catch {
      state.note = { tone: 'danger', text: 'Could not save the connector.' }
    }
    state.busy = ''
    render()
    const toast = root.querySelector('.toast')
    if (toast && typeof toast.scrollIntoView === 'function') toast.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  function suggestKeyName(toolName) {
    const slug = String(toolName || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
    return slug ? `${slug}_API_KEY` : ''
  }

  // Abbreviations helpers (structured pairs <-> long=short text, plus CSV import/export)
  function parseAbbrPairs(text) {
    return String(text || '')
      .split(/\r?\n/)
      .map(line => {
        const eq = line.indexOf('=')
        if (eq <= 0) return null
        const long = line.slice(0, eq).trim()
        const short = line.slice(eq + 1).trim()
        return long && short ? { long, short } : null
      })
      .filter(Boolean)
  }

  function serializeAbbrPairs(pairs) {
    return pairs.map(p => `${p.long}=${p.short}`).join('\n')
  }

  function parseCsvAbbr(text) {
    const out = []
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
    const splitCsv = line => {
      const cols = []
      let cur = ''
      let q = false
      for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (q) {
          if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++ }
          else if (ch === '"') q = false
          else cur += ch
        } else if (ch === '"') q = true
        else if (ch === ',') { cols.push(cur.trim()); cur = '' }
        else cur += ch
      }
      cols.push(cur.trim())
      return cols
    }
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i].trim()
      if (!raw) continue
      let long = ''
      let short = ''
      if (raw.includes(',')) {
        const cols = splitCsv(raw)
        long = cols[0] || ''
        short = cols[1] || ''
      } else if (raw.includes('=')) {
        const eq = raw.indexOf('=')
        long = raw.slice(0, eq).trim()
        short = raw.slice(eq + 1).trim()
      }
      if (!long || !short) continue
      if (i === 0 && /^(full|long|phrase|term|name|original)/i.test(long) && /^(short|abbr|abbreviation|code|replacement)/i.test(short)) continue
      out.push({ long, short })
    }
    return out
  }

  async function saveAbbrPairs(pairs, toastText) {
    if (!state.settings) return
    const text = serializeAbbrPairs(pairs)
    state.settings.abbreviations = text
    render()
    try {
      const res = await window.orca.plugin.request('watches.saveSettings', { abbreviations: text })
      state.note = { tone: res.ok ? 'success' : 'danger', text: res.ok ? (toastText || 'Abbreviations saved.') : res.message }
    } catch {
      state.note = { tone: 'danger', text: 'Could not save abbreviations.' }
    }
    render()
  }

  function exportAbbrCsv() {
    if (!state.settings) return
    const pairs = parseAbbrPairs(state.settings.abbreviations)
    const escCsv = s => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
    const csv = ['Full phrase,Short', ...pairs.map(p => `${escCsv(p.long)},${escCsv(p.short)}`)].join('\n') + '\n'
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'watches-abbreviations.csv'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  function renderModelSelectOptions(availableModels, currentValue, isBackup, offLabel) {
    const models = Array.isArray(availableModels) ? availableModels : []
    const isSelected = m => currentValue === m.value || (m.aliases || []).includes(currentValue)
    const knownValues = new Set(models.flatMap(m => [m.value, ...(m.aliases || [])]))
    knownValues.add('custom')
    knownValues.add(isBackup ? 'none' : 'off')

    const legacyLabels = {
      haiku: 'Claude · Haiku',
      'codex-luna': 'Codex · GPT Luna',
      'gemini-flash': 'Gemini · Flash Lite',
    }

    const parts = []
    if (isBackup) {
      parts.push(`<option value="none" ${currentValue === 'none' ? 'selected' : ''}>None</option>`)
    }
    if (!isBackup) parts.push(`<option value="" ${currentValue ? '' : 'selected'}>Automatic: Claude if you have it, or another agent</option>`)
    if (currentValue && !knownValues.has(currentValue)) {
      const lbl = legacyLabels[currentValue] || currentValue
      parts.push(`<option value="${esc(currentValue)}" selected>${esc(lbl)}</option>`)
    }
    const groups = new Map()
    for (const m of models) {
      const g = m.group || 'Other models'
      if (!groups.has(g)) groups.set(g, [])
      groups.get(g).push(m)
    }
    for (const [g, list] of groups) {
      parts.push(`<optgroup label="${esc(g)}">${list.map(m => `<option value="${esc(m.value)}" ${isSelected(m) ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</optgroup>`)
    }
    const extra = isBackup
      ? `<option value="custom" ${currentValue === 'custom' ? 'selected' : ''}>My own backup command</option>`
      : `<option value="custom" ${currentValue === 'custom' ? 'selected' : ''}>My own command</option><option value="off" ${currentValue === 'off' ? 'selected' : ''}>${offLabel}</option>`
    parts.push(`<optgroup label="Other options">${extra}</optgroup>`)
    return parts.join('')
  }

  function renderAbbrModal() {
    if (!state.abbrModalOpen || !state.settings) return ''
    const all = parseAbbrPairs(state.settings.abbreviations)
    const q = state.abbrSearch.trim().toLowerCase()
    const filtered = all
      .map((item, idx) => ({ ...item, idx }))
      .filter(it => !q || it.long.toLowerCase().includes(q) || it.short.toLowerCase().includes(q))

    return `
      <div class="modal-backdrop" role="dialog" aria-modal="true" aria-label="Manage abbreviations">
        <div class="modal-sheet">
          <div class="modal-header">
            <div class="row">
              <strong style="font-size:14px;">Abbreviations</strong>
              <span class="badge badge-muted">${all.length}</span>
            </div>
            <button type="button" class="icon-btn" data-action="close-abbr-modal" aria-label="Close">${uiIcon('x', 15)}</button>
          </div>

          <div class="modal-body">
            <div class="muted text-xs">Used automatically in every watch title and summary.</div>

            <div class="abbr-add-grid">
              <input class="input" id="abbr-new-long" placeholder="Full phrase" value="${esc(state.abbrNewLong)}" />
              <input class="input" id="abbr-new-short" placeholder="Short" value="${esc(state.abbrNewShort)}" />
              <button type="button" class="btn btn-primary" data-action="add-abbr" style="height:28px;">${uiIcon('plus', 13)} Add</button>
            </div>

            <div class="row-between" style="gap:6px;">
              <div class="search-wrap" style="flex:1;">
                <span class="search-icon">${uiIcon('search', 13)}</span>
                <input class="input" type="search" id="abbr-search" placeholder="Filter" value="${esc(state.abbrSearch)}" />
              </div>
              <button type="button" class="btn btn-sm" data-action="toggle-abbr-import">${state.abbrImportOpen ? 'Hide CSV' : 'Import CSV'}</button>
              ${all.length ? `<button type="button" class="btn btn-sm btn-ghost" data-action="export-abbr-csv" title="Download CSV">Export</button>` : ''}
            </div>

            ${state.abbrImportOpen ? `
              <div class="card-box stack">
                <div class="row-between">
                  <span class="text-xs" style="font-weight:600;">Import from CSV (Full phrase, Short)</span>
                  <label class="btn btn-sm" style="cursor:pointer;">
                    Choose .csv file
                    <input type="file" id="abbr-csv-file" accept=".csv,.txt,text/csv" style="display:none;" />
                  </label>
                </div>
                <textarea class="textarea mono" id="abbr-csv-paste" rows="4" placeholder="Acme Supply,Acme&#10;Northstar Tools,Northstar&#10;Summit Services,SS">${esc(state.abbrCsvDraft)}</textarea>
                <div class="row">
                  <button type="button" class="btn btn-sm btn-primary" data-action="apply-abbr-csv">${uiIcon('check', 13)} Import rows</button>
                  <button type="button" class="btn btn-sm btn-ghost" data-action="toggle-abbr-import">Cancel</button>
                </div>
              </div>
            ` : ''}

            ${filtered.length ? `
              <div class="abbr-list">
                ${filtered.map(it => state.abbrEditIdx === it.idx ? `
                  <div class="abbr-row-edit">
                    <div class="key-form-grid">
                      <input class="input" id="abbr-edit-long" value="${esc(state.abbrEditLong)}" placeholder="Full phrase" />
                      <input class="input" id="abbr-edit-short" value="${esc(state.abbrEditShort)}" placeholder="Short form" />
                    </div>
                    <div class="row">
                      <button type="button" class="btn btn-sm btn-primary" data-action="save-edit-abbr">${uiIcon('check', 13)} Save</button>
                      <button type="button" class="btn btn-sm btn-ghost" data-action="cancel-edit-abbr">Cancel</button>
                    </div>
                  </div>
                ` : `
                  <div class="abbr-row">
                    <div class="row" style="min-width:0;flex:1;gap:6px;">
                      <span class="abbr-long" title="${esc(it.long)}">${esc(it.long)}</span>
                      <span class="muted">→</span>
                      <span class="badge">${esc(it.short)}</span>
                    </div>
                    <div class="row" style="gap:2px;flex-shrink:0;">
                      <button type="button" class="icon-btn" style="width:24px;height:24px;" data-edit-abbr="${it.idx}" data-focus-key="abbr-edit:${it.idx}" title="Edit" aria-label="Edit">${uiIcon('edit', 13)}</button>
                      <button type="button" class="icon-btn danger" style="width:24px;height:24px;" data-delete-abbr="${it.idx}" data-focus-key="abbr-delete:${it.idx}" title="Delete" aria-label="Delete">${uiIcon('x', 13)}</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : `<div class="empty-state" style="padding:18px 8px;"><div class="text-xs">${q ? 'No matching abbreviations.' : 'No abbreviations yet. Add one above or import a CSV.'}</div></div>`}
          </div>

          <div class="modal-footer">
            <span class="muted text-xs">Changes save automatically.</span>
            <button type="button" class="btn btn-primary" data-action="close-abbr-modal">Done</button>
          </div>
        </div>
      </div>
    `
  }

  // --------------------------------------------------------------------------- rendering

  function renderListDisplayMenu() {
    const d = listDisplay()
    return `
      <div class="card-box stack display-menu" role="group" aria-label="Customize list">
        <div class="row-between">
          <strong style="font-size:12.5px;">Customize list</strong>
          <button type="button" class="btn btn-sm btn-ghost" data-action="reset-display-menu" data-focus-key="reset-display">Reset</button>
        </div>
        <div class="key-form-grid">
          <div>
            <label class="field-label" for="display-density">Density</label>
            <select class="select" id="display-density" data-display-density>
              <option value="comfortable" ${d.density === 'comfortable' ? 'selected' : ''}>Comfortable</option>
              <option value="compact" ${d.density === 'compact' ? 'selected' : ''}>Compact</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="display-title-lines">Title lines</label>
            <select class="select" id="display-title-lines" data-display-title-lines>
              <option value="2" ${d.titleLines === 2 ? 'selected' : ''}>Up to 2 lines</option>
              <option value="1" ${d.titleLines === 1 ? 'selected' : ''}>1 line</option>
            </select>
          </div>
        </div>
        <div class="display-field-list" role="group" aria-label="Fields to show">
          ${LIST_DISPLAY_FIELDS.map(f => `
            <label class="display-check">
              <input type="checkbox" class="tool-checkbox" data-display-field="${f.key}" data-focus-key="display-field-${f.key}" ${d.fields[f.key] ? 'checked' : ''} />
              <span>${esc(f.label)}</span>
            </label>
          `).join('')}
        </div>
        <label class="display-check">
          <input type="checkbox" class="tool-checkbox" data-display-session-groups data-focus-key="display-session-groups" ${d.sessionGroups ? 'checked' : ''} />
          <span>Keep watches from the same bot or workspace together</span>
        </label>
        <div class="muted text-xs">Applies to Waiting, Changed, and Ended alike. Saved automatically and included in your settings backup.</div>
      </div>
    `
  }

  const watcherButton = (label, primary) => `<div><button type="button" class="btn btn-sm ${primary ? 'btn-primary' : ''}" data-action="install-daemon" data-focus-key="install-daemon" ${state.busy ? 'disabled' : ''}>${state.busy === 'install-daemon' ? 'Starting…' : label}</button></div>`
  const REPLACES = '<div class="muted text-xs">This replaces any changes you made to its code.</div>'

  function alertUpdateNotice() {
    return `<div class="callout warning stack-sm"><div>Your background watcher can still text you for routine updates. Update it to choose texts per watch.</div>${watcherButton('Update watcher')}${REPLACES}</div>`
  }

  /** One line when the background watcher is not doing its part; nothing when it is. */
  function watcherNotice() {
    const b = state.board
    if (b.needsTools) return needsToolsNotice()
    if (b.watcher.state !== 'on') {
      const watched = b.rows.some(r => r.status === 'open' && r.waiter)
      return `<div class="callout warning stack-sm"><div>The background watcher is off.${watched ? '' : ' Nothing below is being checked.'}</div>${watcherButton('Turn on', true)}</div>`
    }
    if (b.needsAlertUpdate) return alertUpdateNotice()
    if (b.watcher.outdated) return `<div class="callout stack-sm"><div>Watches was updated. Update the background watcher to match.</div>${watcherButton('Update watcher', true)}${REPLACES}</div>`
    return ''
  }

  function needsToolsNotice() {
    return `<div class="stack-sm">
      <div><strong>Your Mac needs a free Apple add-on first</strong></div>
      <div class="text-xs">Watches uses Python, which comes with Apple’s Command Line Tools. The download can take a while.</div>
      <div class="row">
        <button type="button" class="btn btn-sm btn-primary" data-action="get-apple-tools" ${state.busy ? 'disabled' : ''}>Get it from Apple</button>
        <button type="button" class="btn btn-sm" data-action="refresh" ${state.busy ? 'disabled' : ''}>Check again</button>
      </div>
    </div>`
  }

  /** What a new person sees instead of an empty list. A finished step shrinks to one line. */
  function renderSetup() {
    const b = state.board
    const on = b.watcher.state === 'on'
    const done = text => `<div class="setup-done">✓ ${esc(text)}</div>`
    return `
      <div class="setup stack">
        <div>
          <h2 class="setup-title">${on && b.connected ? 'No watches yet' : 'Set up Watches'}</h2>
          <div class="muted">Your agents can wait for a reply or a change, and pick the work back up when it comes.</div>
        </div>
        ${b.needsTools ? `<div class="setup-step">${needsToolsNotice()}</div>` : on ? done('The background watcher is on') : `
          <div class="setup-step stack-sm">
            <strong>1. Turn on the background watcher</strong>
            <div class="text-xs">It checks every 5 minutes while this computer is awake, even when Orca is closed or this plugin is removed. Turn it off anytime in Settings → Watcher.</div>
            ${watcherButton('Turn on', true)}
          </div>`}
        ${b.connected ? done(`${b.connected} connected`) : `
          <div class="setup-step stack-sm">
            <strong>2. Connect something to watch</strong>
            <div class="row">
              <button type="button" class="btn btn-sm ${on ? 'btn-primary' : ''}" data-action="setup-inbox">Add email inbox</button>
              <button type="button" class="btn btn-sm" data-action="open-sources">Other sources</button>
            </div>
          </div>`}
        <div class="setup-step stack-sm">
          <strong>3. Ask an agent</strong>
          <div class="text-xs">Paste this into an Orca chat and fill in the name.</div>
          <div class="setup-quote">“${esc(REQUEST_TEXT)}”</div>
          <div><button type="button" class="btn btn-sm ${on && b.connected ? 'btn-primary' : ''}" data-action="copy-request">${uiIcon('copy', 13)} Copy request</button></div>
        </div>
      </div>`
  }

  const watcherIsStale = () => state.board.watcher.state === 'on' && (state.board.watcher.outdated || state.board.needsAlertUpdate)

  function renderListView() {
    const b = state.board
    const hSet = new Set(state.hidden)
    const counts = { waiting: 0, changed: 0, ended: 0 }
    for (const r of b.rows) if (!hSet.has(r.id)) counts[r.bucket]++

    const q = state.query.trim().toLowerCase()
    const matches = b.rows.filter(r =>
      (state.source === '' || r.source === state.source) &&
      (state.showHidden ? hSet.has(r.id) : !hSet.has(r.id)) &&
      (state.repo === '' || r.repo === state.repo) &&
      (!q || rowSearchText(r).some(s => String(s || '').toLowerCase().includes(q))),
    )
    let rows = matches.filter(r => state.showHidden || r.bucket === state.tab)
    const act = r => Math.max(r.fired || 0, r.closed || 0, r.started || 0)
    if (state.sort === 'name') rows.sort((a, z) => displayOf(a).title.localeCompare(displayOf(z).title))
    else if (state.sort === 'deadline') rows.sort((a, z) => (a.expires ?? Infinity) - (z.expires ?? Infinity))
    else if (state.sort === 'checked') rows.sort((a, z) => (a.lastChecked ?? 0) - (z.lastChecked ?? 0))
    else rows.sort((a, z) => act(z) - act(a))

    const sources = [...new Set([...b.rows.map(r => r.source), ...(b.enabledTools || []).filter(t => !t.startsWith('mcp:') && !t.startsWith('custom:') && t !== 'cubby')].filter(Boolean))].sort()
    const filtersOn = state.source !== '' || state.repo !== '' || state.sort !== 'recent' || state.showHidden || state.groupBy !== 'none'
    const hiddenVisibleCount = state.hidden.filter(id => b.rows.some(r => r.id === id)).length

    const display = listDisplay()
    const renderRowBtn = (r, shownUnder = '', movable = false) => {
      const d = displayOf(r)
      const broken = r.status === 'open' && r.fails >= 6
      const tone = statusTone(r)
      const iconHtml = broken ? uiIcon('warning', 14) : toolIconSvg(r.source, sourceName(r.source), 14)
      const substance = rowSubstance(r, d)
      const showSubstance = display.fields.summaryLine && !!substance
      const meta = rowMetaItems(r, state.now, shownUnder)
      const pinned = state.pinned.includes(r.id)
      return `<div class="watch-item ${pinned ? 'is-pinned' : ''} ${movable ? 'pinned-item' : ''}" role="listitem" ${movable ? `data-pin-item="${esc(r.id)}"` : ''}>
      ${movable ? `<button type="button" class="pin-grip" data-grip="${esc(r.id)}" data-focus-key="grip:${esc(r.id)}" title="Drag to reorder" aria-label="Reorder ${esc(d.title)}: press the up or down arrow">${uiIcon('grip', 14)}</button>` : ''}
      <button type="button" class="watch-row density-${display.density} title-lines-${display.titleLines}" data-open-id="${esc(r.id)}">
        <span class="watch-icon-badge ${toneIconClass(tone)}">${iconHtml}</span>
        <span class="watch-row-text">
          <span class="watch-row-title" title="${esc(d.title)}">${esc(d.title)}</span>
          ${showSubstance ? `<span class="watch-row-summary" title="${esc(substance)}">${esc(substance)}</span>` : ''}
          ${meta.length ? `<span class="watch-row-meta">${meta.map(m => `<span class="watch-meta-chip">${esc(m)}</span>`).join('')}</span>` : ''}
        </span>
        <span class="muted watch-row-chevron">${uiIcon('chevron-right', 14)}</span>
      </button>
      <button type="button" class="pin-btn" data-pin="${esc(r.id)}" data-focus-key="pin:${esc(r.id)}" aria-pressed="${pinned}" title="${pinned ? 'Unpin' : 'Pin to the top'}" aria-label="${pinned ? 'Unpin' : 'Pin to the top'}: ${esc(d.title)}">${uiIcon('pin', 14)}</button>
      </div>`
    }

    // Watches of one bot, repo or workspace sit behind one heading that folds, however many conversations started them.
    // A search looks inside closed headings too.
    const isFolded = key => !q && state.folded.includes(key)
    const foldable = [] // the bot, repo and workspace headings of this list, for "Fold all"
    // `section` is the repo heading the rows already sit under; a name shown there is not repeated below it.
    const renderPlaces = (list, section = '') => {
      const placeOf = r => {
        const ws = String(r.workspaceName || '')
        const name = section ? (ws.startsWith(`${section}/`) ? ws.slice(section.length + 1) : ws) : r.repo || ws
        return name && name !== section ? name : ''
      }
      const places = new Map()
      for (const r of list) places.set(placeOf(r), [...(places.get(placeOf(r)) || []), r])
      if (!display.sessionGroups || (section && places.size === 1)) return list.map(r => renderRowBtn(r, section)).join('')
      const blocks = []
      const emitted = new Set()
      for (const r of list) {
        const place = placeOf(r)
        const groupRows = places.get(place)
        if (!place || groupRows.length < 2) { blocks.push(renderRowBtn(r, section)); continue }
        if (emitted.has(place)) continue
        emitted.add(place)
        const foldKey = `place:${section}:${place}`
        foldable.push(foldKey)
        const collapsed = isFolded(foldKey)
        blocks.push(`
          <div class="session-group ${collapsed ? 'collapsed' : ''}" role="group" aria-label="${groupRows.length} watches in ${esc(place)}">
            <button type="button" class="session-group-header" data-fold="${esc(foldKey)}" aria-expanded="${collapsed ? 'false' : 'true'}" data-focus-key="group:${esc(foldKey)}">
              <span class="session-group-label">${uiIcon(collapsed ? 'chevron-right' : 'chevron-down', 12)} <span>${esc(place)}</span></span>
              <span class="group-count" title="${groupRows.length} watches">${groupRows.length}<span class="sr-only"> watches</span></span>
            </button>
            ${collapsed ? '' : `<div class="session-group-rows">
              ${groupRows.map(x => renderRowBtn(x, section || place)).join('')}
            </div>`}
          </div>
        `)
      }
      return blocks.join('')
    }

    let listBodyHtml = ''
    if (rows.length) {
      const heading = (key, label, count, cls, icon) => {
        const shut = isFolded(key)
        return `<button type="button" class="fold-heading ${cls}" data-fold="${esc(key)}" data-focus-key="fold:${esc(key)}" aria-expanded="${!shut}">
          ${uiIcon(shut ? 'chevron-right' : 'chevron-down', 12)}${icon ? uiIcon(icon, 13) : ''}
          <span class="fold-label">${esc(label)}</span>
          <span class="group-count" title="${count} watch${count === 1 ? '' : 'es'}">${count}<span class="sr-only"> watch${count === 1 ? '' : 'es'}</span></span>
        </button>`
      }
      const byKey = (list, keyOf) => {
        const out = new Map()
        for (const r of list) out.set(keyOf(r), [...(out.get(keyOf(r)) || []), r])
        return out
      }
      const renderRepos = (list, area) => [...byKey(list, r => r.repo || 'Other')].map(([rp, group]) => {
        const key = `repo:${area}:${rp}`
        foldable.push(key)
        return `<div class="repo-group">
          ${heading(key, rp, group.length, 'repo-group-heading')}
          ${isFolded(key) ? '' : `<div class="watch-list" role="list">${renderPlaces(group, rp)}</div>`}
        </div>`
      }).join('')
      const flat = list => `<div class="watch-list" role="list">${renderPlaces(list)}</div>`

      // Pinned watches come first, in the person's own order, whatever the sort and grouping below them.
      const pins = state.pinned.map(id => rows.find(r => r.id === id)).filter(Boolean)
      const rest = rows.filter(r => !state.pinned.includes(r.id))
      const parts = []
      if (pins.length) {
        parts.push(`<div class="area-group">
          ${heading('area:pinned', 'Pinned', pins.length, 'area-heading', 'pin')}
          ${isFolded('area:pinned') ? '' : `<div class="watch-list pinned-list" role="list">${pins.map(r => renderRowBtn(r, '', pins.length > 1)).join('')}</div>`}
        </div>`)
      }
      if (state.groupBy === 'folders') {
        // Bots by their Orca sidebar folder, then the other bots, then workspaces.
        const areas = byKey(rest, r => (r.bot ? (b.botFolders.some(f => f.id === r.botFolder) ? `folder:${r.botFolder}` : 'bots') : 'workspaces'))
        const known = [
          ...b.botFolders.map(f => [`folder:${f.id}`, f.name, 'folder']),
          ['bots', b.botFolders.length ? 'Other bots' : 'Bots', 'agent'],
          ['workspaces', 'Workspaces', 'layers'],
        ].filter(([key]) => areas.has(key))
        for (const [key, label, icon] of known) {
          const list = areas.get(key)
          const body = renderRepos(list, key)
          // With only workspaces there is nothing to keep apart.
          if (known.length === 1 && key === 'workspaces' && !pins.length) { parts.push(body); continue }
          parts.push(`<div class="area-group">
            ${heading(`area:${key}`, label, list.length, 'area-heading', icon)}
            ${isFolded(`area:${key}`) ? '' : `<div class="area-body">${body}</div>`}
          </div>`)
        }
      } else if (rest.length) {
        if (pins.length) parts.push('<div class="divider"></div>')
        parts.push(state.groupBy === 'repo' ? renderRepos(rest, 'all') : flat(rest))
      }
      listBodyHtml = `<div class="stack">${parts.join('')}</div>`
    }

    // Folds every bot, repo and workspace, so the list is only their names and counts; folders and pins stay as they are.
    const allFolded = foldable.length > 0 && foldable.every(k => state.folded.includes(k))
    const foldAllHtml = foldable.length > 1 && !q
      ? `<button type="button" class="icon-btn" data-fold-all="${esc(JSON.stringify(foldable))}" data-focus-key="fold-all" title="${allFolded ? 'Unfold all' : 'Fold all'}" aria-label="${allFolded ? 'Unfold every bot and workspace' : 'Fold every bot and workspace'}">
          ${uiIcon(allFolded ? 'unfold' : 'fold', 15)}
        </button>`
      : ''

    const top = `${state.note ? `<div class="toast ${esc(state.note.tone)}">${esc(state.note.text)}</div>` : ''}`
    const nothingRead = !!b.error && !b.rows.length
    if (nothingRead) {
      return `${top}<div class="callout warning stack-sm"><div>${esc(b.error)}</div>
        <div><button type="button" class="btn btn-sm" data-action="refresh" data-focus-key="refresh" ${state.busy === 'refresh' ? 'disabled' : ''}>Try again</button>
        <button type="button" class="btn btn-sm btn-ghost" data-action="open-settings" data-focus-key="open-settings">Settings</button></div></div>`
    }
    if (b.readAt && !b.rows.length) {
      return `<div class="row list-toolbar setup-toolbar">
          <button type="button" class="icon-btn" data-action="refresh" data-focus-key="refresh" title="Refresh" aria-label="Refresh" ${state.busy === 'refresh' ? 'disabled' : ''}>${uiIcon('refresh', 15)}</button>
          <button type="button" class="icon-btn" data-action="open-settings" data-focus-key="open-settings" title="Watches settings" aria-label="Watches settings">${uiIcon('settings', 15)}</button>
        </div>${top}${watcherIsStale() ? watcherNotice() : ''}${renderSetup()}`
    }

    const listHtml = rows.length
      ? listBodyHtml
      : b.readAt === 0 && !b.error
        ? `<div class="empty-state"><div class="text-xs">Reading your watches…</div></div>`
        : `<div class="empty-state">
            ${uiIcon(state.showHidden ? 'eye-off' : 'check', 22)}
            <div>${esc(state.query || state.source || state.repo ? 'Nothing matches' : state.showHidden ? 'Nothing hidden' : state.tab === 'waiting' ? 'Nothing to wait on' : state.tab === 'changed' ? 'Nothing has changed yet' : 'Nothing ended')}</div>
          </div>`

    return `
      <div class="row list-toolbar">
        <div class="search-wrap${state.query ? ' has-query' : ''}" title="Search watches">
          <span class="search-icon">${uiIcon('search', 14)}</span>
          <input class="input" type="search" id="search-input" placeholder="Search watches" value="${esc(state.query)}" aria-label="Search watches" />
        </div>
        ${foldAllHtml}
        <button type="button" class="icon-btn ${state.showDisplayMenu ? 'active' : ''}" data-action="toggle-display-menu" data-focus-key="toggle-display" title="Customize list" aria-label="Customize list" aria-expanded="${state.showDisplayMenu ? 'true' : 'false'}">
          ${uiIcon('sliders', 15)}
        </button>
        <button type="button" class="icon-btn ${filtersOn ? 'active' : ''}" data-action="toggle-filters" data-focus-key="toggle-filters" title="Sort and filter" aria-label="Sort and filter" aria-expanded="${state.showFilters ? 'true' : 'false'}">
          ${uiIcon('filter', 15)}${filtersOn ? '<span class="dot"></span>' : ''}
        </button>
        <button type="button" class="icon-btn" data-action="refresh" data-focus-key="refresh" title="Refresh" aria-label="Refresh" ${state.busy === 'refresh' ? 'disabled' : ''}>
          ${uiIcon('refresh', 15)}
        </button>
        <button type="button" class="icon-btn" data-action="open-settings" data-focus-key="open-settings" title="Watches settings" aria-label="Watches settings">
          ${uiIcon('settings', 15)}
        </button>
      </div>

      ${state.showDisplayMenu ? renderListDisplayMenu() : ''}

      ${state.showFilters ? `
        <div class="card-box stack">
          <div>
            <label class="field-label" for="filter-sort">Sort</label>
            <select class="select" id="filter-sort">
              ${SORTS.map(s => `<option value="${s.value}" ${state.sort === s.value ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="filter-group">Group</label>
            <select class="select" id="filter-group">
              ${GROUPS.map(g => `<option value="${g.value}" ${state.groupBy === g.value ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="filter-repo">Bot or repo</label>
            <select class="select" id="filter-repo">
              <option value="">Every bot and repo</option>
              ${b.repos.map(rp => `<option value="${esc(rp)}" ${state.repo === rp ? 'selected' : ''}>${esc(rp)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="filter-source">Tool</label>
            <select class="select" id="filter-source">
              <option value="">Every tool</option>
              ${sources.map(src => `<option value="${esc(src)}" ${state.source === src ? 'selected' : ''}>${esc(sourceName(src))}</option>`).join('')}
            </select>
          </div>
          <label class="row text-xs" style="cursor:pointer;">
            <input type="checkbox" class="tool-checkbox" id="filter-hidden" ${state.showHidden ? 'checked' : ''} />
            <span>Show hidden (${hiddenVisibleCount})</span>
          </label>
        </div>
      ` : ''}

      ${top}
      ${watcherNotice()}
      ${b.error ? `<div class="callout warning">${esc(b.error)}</div>` : ''}

      ${state.showHidden ? listHtml : `
        <div class="tabs" role="tablist" aria-label="Watches by state">
          <button type="button" id="watch-tab-waiting" class="tab-btn ${state.tab === 'waiting' ? 'active' : ''}" data-tab="waiting" data-focus-key="tab:waiting" role="tab" aria-controls="watch-list-panel" aria-selected="${state.tab === 'waiting' ? 'true' : 'false'}" tabindex="${state.tab === 'waiting' ? '0' : '-1'}">Waiting <span class="tab-count">${counts.waiting}</span></button>
          <button type="button" id="watch-tab-changed" class="tab-btn ${state.tab === 'changed' ? 'active' : ''}" data-tab="changed" data-focus-key="tab:changed" role="tab" aria-controls="watch-list-panel" aria-selected="${state.tab === 'changed' ? 'true' : 'false'}" tabindex="${state.tab === 'changed' ? '0' : '-1'}">Changed <span class="tab-count">${counts.changed}</span></button>
          <button type="button" id="watch-tab-ended" class="tab-btn ${state.tab === 'ended' ? 'active' : ''}" data-tab="ended" data-focus-key="tab:ended" role="tab" aria-controls="watch-list-panel" aria-selected="${state.tab === 'ended' ? 'true' : 'false'}" tabindex="${state.tab === 'ended' ? '0' : '-1'}">Ended <span class="tab-count">${counts.ended}</span></button>
        </div>
        <div id="watch-list-panel" role="tabpanel" aria-labelledby="watch-tab-${state.tab}">
          ${listHtml}
          ${state.tab !== 'waiting' ? `<div class="muted text-xs">Changed and ended watches stay here for 7 days.</div>` : ''}
        </div>
      `}
    `
  }

  function renderDetailView(r) {
    const s = displayOf(r)
    const d = state.detail
    const isHidden = state.hidden.includes(r.id)
    const woken = !!(OUTCOMES[r.outcome] && OUTCOMES[r.outcome].woken)
    const stuck = r.hasPickup && !woken && !d.loading ? pickupProblem(d.pickup) : ''
    const sourcesButton = '<div><button type="button" class="btn btn-sm" data-action="open-sources">Open Sources</button></div>'
    const timeText = r.bucket === 'waiting'
      ? [`checked ${since(r.lastChecked, state.now)}`, left(r.expires, state.now)].filter(Boolean).join(' · ')
      : r.bucket === 'changed'
        ? `changed ${since(r.fired, state.now)}`
        : `${statusWord(r).toLowerCase()} ${since(r.closed ?? r.lastChecked, state.now)}`

    const kvRows = [
      r.waitingFor ? ['Waiting for', r.waitingFor] : null,
      r.onFire ? ['When it fires', r.onFire] : null,
      ['Started', whenStr(r.started)],
      r.bucket === 'waiting' ? ['Gives up', whenStr(r.expires)] : null,
      r.fired ? ['Changed', whenStr(r.fired)] : null,
      r.nudgeDue && r.bucket === 'waiting' ? ['Follow-up due', whenStr(r.nudgeDue)] : null,
      ['Workspace', r.workspaceName || 'Not an Orca workspace'],
      ['Watch', r.id],
    ].filter(Boolean)

    return `
      <div class="row-between">
        <button type="button" class="btn btn-ghost" data-action="back-list" style="padding-left:4px;">
          ${uiIcon('back', 14)} All watches
        </button>
        <span class="badge ${statusBadgeClass(r)}">${esc(statusWord(r))}</span>
      </div>

      <div class="stack-sm">
        ${state.nameDraft != null ? `
          <div class="stack-sm">
            <input class="input" id="rename-input" maxlength="60" value="${esc(state.nameDraft)}" placeholder="${esc((r.summary && r.summary.title) || s.title)}" />
            <div class="row">
              <button type="button" class="btn btn-primary" data-action="save-name" ${state.busy ? 'disabled' : ''}>${uiIcon('check', 14)} Save name</button>
              ${r.name ? `<button type="button" class="btn btn-ghost" data-action="reset-name" ${state.busy ? 'disabled' : ''}>Use summary</button>` : ''}
              <button type="button" class="btn btn-ghost" data-action="cancel-name">Cancel</button>
            </div>
          </div>
        ` : `
          <div class="row-between" style="align-items:flex-start;">
            <h3 class="detail-title">${esc(s.title)}</h3>
            <button type="button" class="icon-btn" data-action="start-rename" title="Rename watch" aria-label="Rename watch">${uiIcon('edit', 14)}</button>
          </div>
        `}

        <div class="row" style="flex-wrap:wrap;">
          <span class="badge">${toolIconSvg(r.source, sourceName(r.source), 12)} ${esc(sourceName(r.source))}</span>
          ${r.repo ? `<span class="badge">${esc(r.repo)}</span>` : ''}
          <span class="muted text-xs">${esc(timeText)}</span>
        </div>
      </div>

      <div class="action-bar">
        <button type="button" class="btn btn-primary" data-action="open-session" ${!r.workspaceId || r.status === 'picking_up' || state.busy ? 'disabled' : ''} title="${esc(r.workspaceId ? 'Bring up the session that started this watch' : 'Its folder is not an Orca workspace')}">
          ${uiIcon('agent', 14)} Open session
        </button>
        ${r.status === 'open' && r.hasCard ? `
          <button type="button" class="btn" data-action="open-edit-card" ${d.loading || !d.card || state.busy ? 'disabled' : ''} title="Edit what this watch checks and does">
            ${uiIcon('edit', 14)} Edit
          </button>
        ` : ''}
        <span class="spacer"></span>
        <button type="button" class="icon-btn ${state.switchOpen ? 'active' : ''}" data-action="toggle-switch-session" ${state.busy ? 'disabled' : ''} title="Move watch to another Orca session" aria-label="Switch session">
          ${uiIcon('external', 15)}
        </button>
        ${r.status === 'open' ? `
          <button type="button" class="icon-btn danger" data-action="ask-stop" ${state.busy ? 'disabled' : ''} title="Stop watching" aria-label="Stop watching">
            ${uiIcon('stop', 15)}
          </button>
        ` : ''}
        <button type="button" class="icon-btn ${state.pinned.includes(r.id) ? 'active' : ''}" data-pin="${esc(r.id)}" data-focus-key="pin:${esc(r.id)}" aria-pressed="${state.pinned.includes(r.id)}" title="${state.pinned.includes(r.id) ? 'Unpin' : 'Pin to the top of the list'}" aria-label="${state.pinned.includes(r.id) ? 'Unpin' : 'Pin to the top of the list'}">
          ${uiIcon('pin', 15)}
        </button>
        <button type="button" class="icon-btn" data-action="toggle-hide" title="${isHidden ? 'Show in list again' : 'Hide from list and status bar'}" aria-label="${isHidden ? 'Unhide' : 'Hide'}">
          ${uiIcon(isHidden ? 'eye' : 'eye-off', 15)}
        </button>
      </div>

      ${state.switchOpen ? `
        <div class="card-box stack">
          <div class="row-between">
            <strong class="text-xs">Move watch to another session or bot</strong>
            <button type="button" class="icon-btn" style="width:22px;height:22px;" data-action="toggle-switch-session" aria-label="Close">${uiIcon('x', 13)}</button>
          </div>
          <div class="search-wrap">
            <span class="search-icon">${uiIcon('search', 13)}</span>
            <input class="input" type="search" id="switch-search" placeholder="Search" aria-label="Search bots and sessions, or paste an Orca Tab ID" value="${esc(state.switchQuery)}" />
          </div>
          ${state.switchLoading
            ? `<div class="muted text-xs">Loading Orca sessions &amp; bots…</div>`
            : (() => {
                const rawQ = state.switchQuery.trim().toLowerCase()
                const tabPart = rawQ.includes(':') ? rawQ.split(':')[0] : rawQ
                const indexed = state.switchTargets.map((t, idx) => ({ t, idx }))
                const matches = rawQ
                  ? indexed.filter(({ t }) =>
                      [t.label, t.detail, t.agent, t.tabId || '', t.terminalId || '', t.sessionId || '', t.workspaceId || '']
                        .some(v => String(v).toLowerCase().includes(rawQ) || (tabPart && String(v).toLowerCase().includes(tabPart))))
                  : indexed
                if (!matches.length) return `<div class="muted text-xs">${rawQ ? 'No session or bot matches that search / Tab ID.' : 'No open or recent Orca sessions found.'}</div>`
                const renderItem = ({ t, idx }) => `
                  <button type="button" class="watch-row" style="padding:6px 8px;border:1px solid ${t.isCurrent ? 'var(--w-accent)' : 'var(--w-border)'};background:${t.isCurrent ? 'var(--w-accent-soft)' : 'var(--w-bg)'};" data-reassign-idx="${idx}" ${state.busy ? 'disabled' : ''}>
                    <span class="watch-row-text">
                      <div class="row" style="gap:5px;">
                        <span class="watch-row-title" style="font-size:12.5px;">${t.isCurrent ? 'Move to current session' : esc(t.label)}</span>
                        ${t.isBot ? `<span class="badge badge-accent" style="height:17px;font-size:10.5px;padding:0 5px;">Bot</span>` : ''}
                      </div>
                      <div class="watch-row-sub" style="font-size:11.5px;">${esc(t.isCurrent ? `${t.label} · ${t.detail.replace(/^Current session\s*·\s*/, '')}` : t.detail)}</div>
                    </span>
                    <span class="muted">${uiIcon('chevron-right', 13)}</span>
                  </button>
                `
                return `<div class="stack-sm" style="max-height:240px;overflow-y:auto;">${matches.slice(0, 24).map(renderItem).join('')}</div>`
              })()
          }
        </div>
      ` : ''}

      ${state.confirmStop ? `
        <div class="callout danger stack">
          <div class="callout-title">Stop this watch?</div>
          <div class="text-xs">It stops checking and cannot be restarted from here. To keep it but get no notices, choose <strong>Panel only</strong> under How it tells you.</div>
          <div class="row">
            <button type="button" class="btn btn-danger-solid" data-action="confirm-stop" ${state.busy ? 'disabled' : ''}>Yes, stop it</button>
            <button type="button" class="btn btn-ghost" data-action="cancel-stop">Keep watching</button>
          </div>
        </div>
      ` : ''}

      ${state.note ? `<div class="toast ${state.note.tone}">${esc(state.note.text)}</div>` : ''}
      ${cannotRead(r) ? `
        <div class="callout danger stack-sm">
          <div class="callout-title">${esc(cannotCheck(r))}</div>
          <div>The last ${r.fails} checks failed, so a change could be missed. It keeps trying.</div>
          ${sourcesButton}
          ${r.lastError ? `<details class="drawer" data-drawer="detail-error" ${state.openDrawers['detail-error'] ? 'open' : ''}>
            <summary><span>Technical detail</span>${uiIcon('chevron-down', 14)}</summary>
            <div class="drawer-body text-xs">${esc(r.lastError)}</div>
          </details>` : ''}
        </div>` : ''}
      ${r.outcome === 'unchecked' ? `
        <div class="callout warning stack-sm">
          <div class="callout-title">Ended without a full check</div>
          <div>${esc(sourceName(r.source))} could not be read${r.lastOk ? ` since ${esc(whenStr(r.lastOk))}` : ''}, so a reply or change may have been missed. Look for it yourself, then fix the connection.</div>
          ${sourcesButton}
        </div>` : ''}
      ${r.wakeFailed && !woken ? `<div class="callout">The chat was not woken: ${esc(r.wakeFailed.replace(/[.\s]+$/, ''))}.${r.outcome === 'written' ? ' A write-up was made instead.' : ''}</div>` : ''}
      ${stuck ? `<div class="callout warning">${esc(stuck)}</div>` : ''}
      ${state.problems.length ? `
        <div class="callout warning stack-sm">
          <div class="callout-title">Card problems</div>
          ${state.problems.map(p => `<div class="text-xs">• ${esc(p)}</div>`).join('')}
        </div>
      ` : ''}

      ${state.editOpen ? `
        <div class="card-box stack">
          <div class="row-between">
            <div class="segmented" role="tablist">
              <button type="button" class="${state.editMode === 'guided' ? 'active' : ''}" data-edit-mode="guided">Guided</button>
              <button type="button" class="${state.editMode === 'raw' ? 'active' : ''}" data-edit-mode="raw">Raw markdown</button>
            </div>
            <button type="button" class="btn btn-ghost" data-action="revise-agent" ${!r.workspaceId || state.busy ? 'disabled' : ''} title="Start an agent in this workspace to revise the card with you">
              ${uiIcon('agent', 14)} Revise with agent
            </button>
          </div>

          ${state.editMode === 'guided'
            ? state.guidedFields.map((f, idx) => `
              <div>
                <label class="field-label" for="guided-${idx}">${esc(f.heading)}</label>
                <textarea class="textarea" id="guided-${idx}" data-guided-idx="${idx}" rows="3">${esc(f.value)}</textarea>
              </div>
            `).join('')
            : `<textarea class="textarea mono" id="raw-card-input" rows="14">${esc(state.rawDraft)}</textarea>`
          }

          <div class="row">
            <button type="button" class="btn btn-primary" data-action="save-card" ${state.busy ? 'disabled' : ''}>${uiIcon('check', 14)} Save card</button>
            <button type="button" class="btn btn-ghost" data-action="cancel-edit-card">Cancel</button>
          </div>
        </div>
      ` : ''}

      <div class="divider"></div>

      ${r.needs ? `<div><div class="section-heading">The chat asked</div><div>${esc(r.needs)}</div></div>` : ''}
      ${s.changed ? `<div><div class="section-heading">What changed</div><div>${esc(s.changed)}</div></div>` : ''}
      ${r.waitingText || s.waiting ? `<div><div class="section-heading">Waiting for</div><div class="waiting-text">${esc(r.waitingText || s.waiting)}</div></div>` : ''}
      ${s.onFire && s.onFire.length ? `
        <div>
          <div class="section-heading">When it fires</div>
          <ul class="bullet-list">
            ${s.onFire.map(x => `<li><span class="bullet-arrow">→</span><span>${esc(x)}</span></li>`).join('')}
          </ul>
        </div>
      ` : ''}
      ${r.alert && r.bucket !== 'ended' ? `
        <div>
          <label class="section-heading" for="watch-alert">How it tells you</label>
          ${state.board.needsAlertUpdate ? watcherNotice() : r.silent ? `<div>Nothing is sent. This is an agent’s own watch.</div>` : `
            <select class="select" id="watch-alert" data-focus-key="watch-alert" ${state.busy ? 'disabled' : ''}>
              <option value="default" ${r.alertOwn ? '' : 'selected'}>Use my default</option>
              ${alertOptions(r.alertOwn ? r.alert : '', true)}
            </select>
            <div class="muted text-xs" style="margin-top:4px;">${r.alertOwn ? '' : `<strong>${ALERT_LABELS[r.alert][0]}.</strong> `}${ALERT_LABELS[r.alert][1]}</div>
          `}
        </div>
      ` : ''}
      ${!r.summary && !state.board.summariesOff ? (r.summaryError
        ? `<div class="muted text-xs summary-note" data-summary-state="failed">Shortened automatically. The summary model did not answer (${esc(r.summaryError)}). Check Settings → Models. It tries again about every hour.</div>`
        : `<div class="muted text-xs summary-note" data-summary-state="pending">Shortened automatically; a clearer summary is on its way.</div>`) : ''}

      <div class="stack">
        <details class="drawer" data-drawer="detail-info" ${state.openDrawers['detail-info'] ? 'open' : ''}>
          <summary><span>Full details</span>${uiIcon('chevron-down', 14)}</summary>
          <div class="drawer-body">
            <div class="kv-grid">
              ${kvRows.map(([k, v]) => `<div class="kv-label">${esc(k)}</div><div class="kv-val">${esc(v)}</div>`).join('')}
            </div>
          </div>
        </details>

        ${r.hasPickup && !woken ? `
          <details class="drawer" data-drawer="detail-writeup" ${state.openDrawers['detail-writeup'] ? 'open' : ''}>
            <summary><span>Write-up</span>${uiIcon('chevron-down', 14)}</summary>
            <div class="drawer-body">
              <div class="md-body">${d.loading ? 'Loading…' : d.pickup ? renderMarkdown(d.pickup) : '<p class="muted">The write-up file is gone.</p>'}</div>
            </div>
          </details>
        ` : ''}

        ${r.hasCard ? `
          <details class="drawer" data-drawer="detail-card" ${state.openDrawers['detail-card'] ? 'open' : ''}>
            <summary><span>Card</span>${uiIcon('chevron-down', 14)}</summary>
            <div class="drawer-body stack">
              ${r.status === 'open' ? `
                <div class="row">
                  <button type="button" class="btn" data-action="open-edit-card" ${!d.card ? 'disabled' : ''}>${uiIcon('edit', 14)} Edit card</button>
                  <button type="button" class="btn btn-ghost" data-action="revise-agent" ${!r.workspaceId || state.busy ? 'disabled' : ''}>${uiIcon('agent', 14)} Revise with agent</button>
                </div>
              ` : ''}
              <div class="md-body">${d.loading ? 'Loading…' : d.card ? renderMarkdown(d.card) : '<p class="muted">The card file is gone.</p>'}</div>
            </div>
          </details>
        ` : ''}
      </div>
    `
  }

  function renderIconPicker(toolKey, toolName) {
    const lib = ICONS()
    const pool = lib.ICON_POOL || []
    const q = state.iconPickerQuery.trim().toLowerCase()
    const overrides = (state.settings && state.settings.iconOverrides) || {}
    const currentId = overrides[toolKey.toLowerCase()] || overrides[toolKey.replace(/^mcp:/i, '').toLowerCase()] || lib.defaultIconForTool(toolKey.replace(/^mcp:/i, ''), toolName)
    const filtered = q
      ? pool.filter(it => it.id.includes(q) || it.label.toLowerCase().includes(q) || (it.keywords || []).some(k => k.toLowerCase().includes(q)))
      : pool

    return `
      <div class="modal-backdrop icon-picker-backdrop" role="dialog" aria-modal="true" aria-label="Choose icon for ${esc(toolName)}">
        <div class="modal-sheet icon-picker-sheet">
          <div class="modal-header">
            <div class="row" style="min-width:0;gap:6px;">
              <strong style="font-size:14px;white-space:nowrap;">Choose icon</strong>
              <span class="muted text-xs" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">for ${esc(toolName)}</span>
            </div>
            <div class="row">
              <button type="button" class="btn btn-ghost text-xs" style="height:24px;padding:0 6px;" data-pick-icon="" data-pick-tool="${esc(toolKey)}">Reset</button>
              <button type="button" class="icon-btn" data-action="close-icon-picker" aria-label="Close icon picker">${uiIcon('x', 15)}</button>
            </div>
          </div>
          <div class="modal-body stack-sm">
            <input class="input" type="search" id="icon-search-input" placeholder="Search icons" aria-label="Search icons" value="${esc(state.iconPickerQuery)}" />
            ${filtered.length ? `
              <div class="icon-grid" role="group" aria-label="Available icons">
                ${filtered.map(it => `
                  <button type="button" class="icon-choice ${it.id === currentId ? 'selected' : ''}" data-pick-tool="${esc(toolKey)}" data-pick-icon="${esc(it.id)}" title="${esc(it.label)} (${esc(it.category)})" aria-label="${esc(it.label)}" aria-pressed="${it.id === currentId ? 'true' : 'false'}">
                    ${lib.renderIcon(it.id, { size: 15 })}
                  </button>
                `).join('')}
              </div>
            ` : `<div class="muted text-xs" style="padding:12px 4px;">No icons match that search.</div>`}
          </div>
          <div class="modal-footer">
            <span class="muted text-xs">Click an icon to apply it.</span>
            <button type="button" class="btn btn-sm btn-ghost" data-action="close-icon-picker">Close</button>
          </div>
        </div>
      </div>
    `
  }

  function renderToolRow(t) {
    const statusMap = {
      ready: { cls: 'badge-success', text: 'Ready' },
      'local-mcp': { cls: 'badge-accent', text: 'Local MCP' },
      'needs-setup': { cls: 'badge-warning', text: 'Needs setup' },
      'online-only': { cls: 'badge-muted', text: 'Chats only' },
    }
    const st = statusMap[t.status] || statusMap['online-only']
    const expanded = state.expandedTool === t.id
    const watchable = isWatchableTool(t)
    const enabled = watchable && t.enabled
    const blockedNote = t.status === 'needs-setup'
      ? 'Finish setup before enabling this source.'
      : t.status === 'online-only' ? 'Works only inside a chat; it cannot run as a background watch.' : ''

    return `
      <div class="tool-item ${expanded ? 'expanded' : ''}" title="${esc(t.description || t.statusNote || '')}">
        <div class="tool-main">
          <input type="checkbox" class="tool-checkbox" data-tool-toggle="${esc(t.id)}" data-focus-key="tool:${esc(t.id)}" ${enabled ? 'checked' : ''} ${watchable ? '' : 'disabled'} aria-label="Agents may watch ${esc(t.name)}" title="${esc(blockedNote || (enabled ? 'Agents may start watches here' : 'Agents won’t start new watches here'))}" />
          <button type="button" class="tool-icon-pick-btn" data-open-icon-picker="${esc(t.id)}" data-focus-key="icon:${esc(t.id)}" title="Click to change icon" aria-label="Change icon for ${esc(t.name)}">
            ${toolIconSvg(t.id, t.name, 14)}
          </button>
          <button type="button" class="tool-info tool-expand-btn" data-expand-tool="${esc(t.id)}" data-focus-key="expand:${esc(t.id)}" aria-expanded="${expanded ? 'true' : 'false'}" title="Click for details and setup">
            <div class="row-between">
              <span class="tool-name">${esc(t.name)}</span>
              <span class="row" style="gap:5px;">
                <span class="badge ${st.cls}" style="height:19px;font-size:11px;">${esc(st.text)}</span>
                <span class="tool-chevron ${expanded ? 'open' : ''}">${uiIcon('chevron-right', 13)}</span>
              </span>
            </div>
            <div class="tool-note">${esc(t.statusNote)}</div>
          </button>
          <button type="button" class="btn btn-sm btn-ghost tool-hide" data-hide-tool="${esc(t.id)}" data-focus-key="hide:${esc(t.id)}" title="Hide ${esc(t.name)} from this list. Its watches keep running." aria-label="Hide ${esc(t.name)} (keeps its watch settings)" ${state.busy ? 'disabled' : ''}>Hide</button>
        </div>
        ${expanded ? `
          <div class="tool-drawer">
            ${t.description ? `<div class="tool-drawer-desc">${esc(t.description)}</div>` : ''}
            ${t.setupHint ? `<div class="tool-drawer-hint"><strong>Setup:</strong> ${esc(t.setupHint)}</div>` : ''}
            <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px;">
              ${t.keyName ? `
                <button type="button" class="btn btn-sm ${t.hasKey ? '' : 'btn-primary'}" data-setup-key="${esc(t.keyName)}" ${state.busy ? 'disabled' : ''}>
                  ${t.id === 'slack' ? (t.hasKey ? 'Update reading token' : 'Save reading token') : t.hasKey ? 'Update API key' : 'Save API key'}
                </button>
              ` : ''}
              ${t.custom ? `<button type="button" class="btn btn-sm btn-ghost" data-remove-connector="${esc(t.id)}" data-remove-connector-name="${esc(t.name)}" data-focus-key="remove-connector:${esc(t.id)}" ${state.busy ? 'disabled' : ''}>Remove connector</button>` : ''}
              ${t.id !== 'command' ? `
                <button type="button" class="btn btn-sm" data-setup-agent-id="${esc(t.id)}" data-setup-agent-name="${esc(t.name)}" ${state.busy ? 'disabled' : ''}>
                  ${uiIcon('agent', 13)} Guided setup
                </button>
              ` : ''}
            </div>
            ${t.keyName && state.keyPromptKey === t.keyName ? renderInlineKeyPrompt(t.keyName) : ''}
          </div>
        ` : ''}
        ${(Array.isArray(t.children) && t.children.length) || t.id === 'gmail' ? `
          <div class="tool-children">
            ${Array.isArray(t.children) && t.children.length ? renderSubItems(t) : ''}
            ${t.id === 'gmail' ? renderAddInbox() : ''}
          </div>
        ` : ''}
      </div>
    `
  }

  /** Connected accounts, grouped by service or by account. Filtering hides rows only; ticks are kept. */
  function renderSubItems(t) {
    if (!t.isAggregator) {
      // Say where each comes from only when they differ.
      // Email always says how each inbox is read.
      const mixed = t.id === 'gmail' || new Set(t.children.map(c => c.detail)).size > 1
      return t.children.map(c => c.removable ? `
        <div class="sub-item-row">
          ${subItem(t, c, c.label, c.detail)}
          <button type="button" class="btn btn-sm btn-ghost sub-item-action" data-remove-inbox="${esc(c.label)}" data-focus-key="remove-inbox:${esc(c.label)}" aria-label="Remove ${esc(c.label)}" ${state.busy ? 'disabled' : ''}>Remove</button>
        </div>
      ` : subItem(t, c, c.label, mixed ? c.detail : '')).join('')
    }
    const byAccount = state.subGroup === 'account'
    const query = state.subQuery[t.id] || ''
    const q = query.trim().toLowerCase()
    const groups = new Map()
    for (const c of t.children) {
      if (q && !`${c.label} ${c.detail || ''}`.toLowerCase().includes(q)) continue
      const head = (byAccount ? c.label : c.detail) || 'Other'
      const key = head.toLowerCase()
      if (!groups.has(key)) groups.set(key, { head, rows: [] })
      groups.get(key).rows.push({ c, text: (byAccount ? c.detail : c.label) || c.label })
    }
    const seg = (value, text) => `<button type="button" data-sub-group="${value}" class="${state.subGroup === value ? 'active' : ''}" aria-pressed="${state.subGroup === value}">${text}</button>`
    return `
      <div class="search-wrap">
        <span class="search-icon">${uiIcon('search', 13)}</span>
        <input class="input" type="search" id="sub-search:${esc(t.id)}" data-sub-search="${esc(t.id)}" placeholder="Filter" value="${esc(query)}" aria-label="Filter accounts or services" />
      </div>
      <div><div class="segmented">${seg('service', 'Service')}${seg('account', 'Account')}</div></div>
      ${[...groups.keys()].sort().map(key => {
        const g = groups.get(key)
        return `
          <div class="sub-group">${esc(g.head)} <span class="muted">(${g.rows.length})</span></div>
          ${g.rows.sort((a, b) => a.text.localeCompare(b.text)).map(({ c, text }) => subItem(t, c, text)).join('')}
        `
      }).join('') || '<div class="muted text-xs">No account or service matches.</div>'}
    `
  }

  function subItem(t, c, text, note) {
    return `
      <label class="sub-item" style="cursor:pointer;">
        <input type="checkbox" class="tool-checkbox" data-sub-parent="${esc(t.id)}" data-sub-id="${esc(c.id)}" data-focus-key="sub:${esc(t.id)}:${esc(c.id)}" ${c.enabled ? 'checked' : ''} />
        <span class="sub-item-text">
          <span class="sub-item-label">${esc(text)}</span>
          ${note ? `<span class="sub-item-note muted">${esc(note)}</span>` : ''}
        </span>
      </label>
    `
  }

  // Providers whose mail server Watches already knows (IMAP_HOSTS in src/worker.ts), and where each makes app passwords.
  const MAIL_PROVIDERS = [
    { domains: ['gmail.com', 'googlemail.com'], name: 'Google', url: 'https://myaccount.google.com/apppasswords', more: ' Google needs 2-Step Verification on first.' },
    { domains: ['icloud.com', 'me.com', 'mac.com'], name: 'Apple', url: 'https://account.apple.com', more: ' It is under Sign-In and Security.' },
    { domains: ['yahoo.com'], name: 'Yahoo', url: 'https://login.yahoo.com/account/security' },
    { domains: ['aol.com'], name: 'AOL', url: 'https://login.aol.com/account/security' },
    { domains: ['fastmail.com'], name: 'Fastmail', url: 'https://app.fastmail.com/settings/security' },
    { domains: ['zoho.com'], name: 'Zoho', url: 'https://accounts.zoho.com/home' },
  ]
  const mailProvider = address => MAIL_PROVIDERS.find(p => p.domains.includes(String(address || '').trim().toLowerCase().split('@')[1]))
  function mailHelp(address) {
    const p = mailProvider(address)
    return `Not your normal password. ${p
      ? `<a href="${p.url}" target="_blank" rel="noopener noreferrer">Create one at ${p.name}</a>.${p.more || ''}`
      : 'Your email provider makes one for a single app.'} Saved in Keychain.`
  }

  /** An inbox read directly: with an app password, or through Apple Mail. */
  function renderAddInbox() {
    const m = state.mail
    if (!m.open) return `<div><button type="button" class="btn btn-sm" data-action="open-add-inbox">${uiIcon('plus', 13)} Add an inbox</button></div>`
    return `
      <div class="add-tool-box">
        <div>
          <label class="field-label" for="mail-via">How should Watches read it?</label>
          <select class="select" id="mail-via">
            <option value="imap" ${m.via === 'imap' ? 'selected' : ''}>App password</option>
            <option value="apple-mail" ${m.via === 'apple-mail' ? 'selected' : ''}>Mail app</option>
          </select>
            <div class="muted text-xs">Outlook and Microsoft 365 need the Mail app.</div>
        </div>
        <div>
          <label class="field-label" for="mail-address">Email address</label>
          <input class="input" id="mail-address" type="email" list="mail-accounts" placeholder="you@example.com" value="${esc(m.address)}" spellcheck="false" />
          <datalist id="mail-accounts">${m.accounts.map(a => `<option value="${esc(a)}"></option>`).join('')}</datalist>
        </div>
        ${m.via === 'imap' ? `
          <div>
            <label class="field-label" for="mail-secret">App password</label>
            <input class="input mono" type="password" id="mail-secret" placeholder="Paste it (⌘V)…" autocomplete="off" spellcheck="false" value="${esc(m.secret)}" />
            <div class="muted text-xs" id="mail-help">${mailHelp(m.address)}</div>
          </div>
          <div data-mail-host ${mailProvider(m.address) || !m.address.includes('@') ? 'hidden' : ''}>
            <label class="field-label" for="mail-host">Mail server (for work addresses and other providers)</label>
            <input class="input mono" id="mail-host" placeholder="imap.example.com" value="${esc(m.host)}" spellcheck="false" />
          </div>
        ` : `
          <div class="muted text-xs">Mail must be open when Watches checks. macOS asks once to let Watches control Mail; choose Allow.</div>
          <div><button type="button" class="btn btn-sm" data-action="find-mail-accounts" ${state.busy ? 'disabled' : ''}>Show my Mail accounts</button>
            ${m.accounts.map(a => `<button type="button" class="btn btn-sm btn-ghost" data-pick-account="${esc(a)}">${esc(a)}</button>`).join('')}</div>
        `}
        <div class="row" style="gap:6px;">
          <button type="button" class="btn btn-sm btn-primary" data-action="submit-add-inbox" ${state.busy ? 'disabled' : ''}>${state.busy === 'mail' ? 'Checking…' : 'Add inbox'}</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="cancel-add-inbox">Cancel</button>
        </div>
      </div>
    `
  }

  function renderHiddenTools(tools, scope, label) {
    if (!tools.length) return ''
    const open = !!state.showHiddenTools[scope]
    return `
      <div class="stack-sm" style="margin-top:8px;">
        <div><button type="button" class="btn btn-sm btn-ghost" data-action="toggle-hidden-tools" data-hidden-scope="${esc(scope)}" data-focus-key="hidden-section:${esc(scope)}" aria-expanded="${open ? 'true' : 'false'}">
          <span class="tool-chevron ${open ? 'open' : ''}">${uiIcon('chevron-right', 13)}</span> Hidden ${esc(label)} (${tools.length})
        </button></div>
        ${open ? tools.map(t => {
          const watchable = isWatchableTool(t)
          const watching = watchable && t.enabled
          return `
          <div class="row-between text-xs hidden-tool-row">
            <span class="muted">${esc(t.name)}</span>
            <span class="row" style="gap:8px;">
              ${watchable ? `<label class="row text-xs" style="cursor:pointer;gap:4px;">
                <input type="checkbox" class="tool-checkbox" data-tool-toggle="${esc(t.id)}" data-focus-key="hidden-toggle:${esc(t.id)}" ${watching ? 'checked' : ''} />
                <span>${watching ? 'Allowed' : 'Not allowed'}</span>
              </label>` : `<span class="muted">Not available for background watching</span>`}
              <button type="button" class="btn btn-sm btn-ghost" data-show-tool="${esc(t.id)}" data-focus-key="show:${esc(t.id)}" ${state.busy ? 'disabled' : ''}>Show</button>
            </span>
          </div>`
        }).join('') : ''}
      </div>
    `
  }

  /** Run one settings request, say how it went, and read the tools again. */
  async function settingsRequest(busy, type, input, failed, timeoutMs) {
    if (state.busy) return null
    state.busy = busy
    render()
    let res = null
    try {
      res = await window.orca.plugin.request(type, input, { timeoutMs: timeoutMs || 30000 })
      state.note = { tone: res.ok ? 'success' : 'danger', text: res.message }
      if (res.ok) await refreshSettingsPreservingDraft(true)
    } catch (err) {
      state.note = { tone: 'danger', text: `${failed} ${String(err && err.message || err).slice(0, 120)}` }
    }
    state.busy = ''
    render()
    return res
  }

  async function addInbox() {
    const m = state.mail
    const res = await settingsRequest('mail', 'watches.addMailbox', { address: m.address, via: m.via, host: mailProvider(m.address) ? '' : m.host, secret: m.secret }, 'Could not add that inbox.', 180000)
    if (res && res.ok) {
      state.mail = { open: false, address: '', via: 'imap', host: '', secret: '', accounts: [] }
      render()
    }
  }

  async function findMailAccounts() {
    if (state.busy) return
    state.busy = 'mail-accounts'
    render()
    try {
      const res = await window.orca.plugin.request('watches.listMailAccounts', {}, { timeoutMs: 180000 })
      state.mail.accounts = res.addresses || []
      state.note = { tone: res.ok ? 'success' : 'danger', text: res.message }
    } catch (err) {
      state.note = { tone: 'danger', text: `Could not read Mail. ${String(err && err.message || err).slice(0, 120)}` }
    }
    state.busy = ''
    render()
  }

  const KEY_LABELS = {
    CLICKUP_API_TOKEN: 'ClickUp API key', QUO_API_KEY: 'Quo API key', CUBBY_READONLY_API_KEY: 'Cubby read-only API key',
    COMPOSIO_CONSUMER_KEY: 'Composio consumer key', ALERT_BOT_TOKEN: 'Slack bot token', WATCH_SLACK_READ_TOKEN: 'Slack token for reading',
  }

  function renderInlineKeyPrompt(keyName) {
    return `
      <div class="stack-sm" style="margin-top:8px;">
        <label class="field-label" for="inline-key-secret">${esc(KEY_LABELS[keyName] || keyName)}</label>
        <div class="row" style="gap:6px;">
          <input class="input mono" type="password" id="inline-key-secret" placeholder="Paste API key (⌘V)…" autocomplete="off" spellcheck="false" value="${esc(state.keyPromptDraft)}" style="flex:1;min-width:0;" />
          <button type="button" class="btn btn-sm btn-primary" data-action="submit-inline-key" ${state.busy ? 'disabled' : ''}>Save</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="cancel-inline-key" ${state.busy ? 'disabled' : ''}>Cancel</button>
        </div>
        <div class="muted text-xs">Saved directly in Keychain on this computer only; agents never see it.</div>
      </div>
    `
  }

  function fieldError(key) {
    const msg = state.fieldErrors && state.fieldErrors[key]
    return msg ? `<div class="field-error" data-field-error="${esc(key)}">${esc(msg)}</div>` : ''
  }

  function clearFieldErrorDom(key) {
    const el = root && root.querySelector(`[data-field-error="${key}"]`)
    if (el) el.remove()
  }

  function renderScopeToggle(scope, tools) {
    const watchable = tools.filter(isWatchableTool)
    const allChecked = watchable.length > 0 && watchable.every(t => t.enabled && (!Array.isArray(t.children) || t.children.every(c => c.enabled)))
    if (!watchable.length) return ''
    return `<button type="button" class="btn btn-sm btn-ghost" data-action="${allChecked ? 'clear-tool-scope' : 'select-tool-scope'}" data-tool-scope="${esc(scope)}" data-focus-key="scope:${esc(scope)}">${allChecked ? 'Clear all' : 'Select all'}</button>`
  }

  function renderAddConnectorForm() {
    const preset = state.addKeyPreset === 'custom' ? 'custom' : state.addKeyPreset
    return `
      <div class="add-tool-box">
        <div class="text-xs" style="line-height:1.45;">
          <strong>Custom connector or API key.</strong> Choose a built-in service below to save its key, or build a custom HTTPS connector. Watches reads the endpoint read-only and tells you when the response changes. Keys stay in your macOS Keychain.
        </div>
        <div>
          <label class="field-label" for="add-key-preset">What are you adding?</label>
          <select class="select" id="add-key-preset" data-focus-key="add-key-preset">
            <option value="custom" ${preset === 'custom' ? 'selected' : ''}>Custom</option>
            <option value="COMPOSIO_CONSUMER_KEY" ${preset === 'COMPOSIO_CONSUMER_KEY' ? 'selected' : ''}>Composio consumer key</option>
            <option value="QUO_API_KEY" ${preset === 'QUO_API_KEY' ? 'selected' : ''}>Quo API key</option>
          </select>
        </div>
        ${preset === 'custom' ? `
          <div class="key-form-grid">
            <div>
              <label class="field-label" for="custom-tool-name">Tool name</label>
              <input class="input" id="custom-tool-name" placeholder="e.g. Linear, Stripe" value="${esc(state.customToolName)}" />
            </div>
            <div>
              <label class="field-label" for="custom-key-name">Keychain key name</label>
              <input class="input mono" id="custom-key-name" placeholder="LINEAR_API_KEY" value="${esc(state.customKeyName)}" />
            </div>
          </div>
          <div class="muted text-xs">The key name is filled from the tool name. Agents reference it by this name; change it only if your script expects a specific one.</div>
          <div>
            <label class="field-label" for="custom-url">API address to watch (optional)</label>
            <input class="input mono" id="custom-url" placeholder="https://api.example.com/v1/tickets" value="${esc(state.customUrl)}" spellcheck="false" />
          </div>
          <div>
            <label class="field-label" for="custom-auth">How the key is sent</label>
            <select class="select" id="custom-auth">
              <option value="bearer" ${state.customAuth === 'bearer' ? 'selected' : ''}>Bearer token</option>
              <option value="raw" ${state.customAuth === 'raw' ? 'selected' : ''}>Key only</option>
              <option value="header" ${state.customAuth === 'header' ? 'selected' : ''}>Other header…</option>
            </select>
          </div>
          ${state.customAuth === 'header' ? `
            <div>
              <label class="field-label" for="custom-header">Header name</label>
              <input class="input mono" id="custom-header" placeholder="X-API-Key" value="${esc(state.customHeader)}" spellcheck="false" />
            </div>
          ` : ''}
        ` : `
          <div class="muted text-xs">Saved in Keychain for the matching built-in source. If that source is hidden, restore it under Hidden or the built-in list after saving.</div>
        `}
        <div>
          <label class="field-label" for="custom-key-secret">API key</label>
          <input class="input mono" type="password" id="custom-key-secret" placeholder="Paste API key (⌘V)…" autocomplete="off" spellcheck="false" value="${esc(state.customKeySecret)}" />
        </div>
        ${preset === 'custom' ? `<div class="muted text-xs">Read-only GET requests are made on the watcher's 5-minute cycle. The whole response is compared; use a narrow endpoint or add query parameters to watch one resource.</div>` : ''}
        <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:2px;">
          <button type="button" class="btn btn-sm btn-primary" data-action="save-any-key" ${state.busy ? 'disabled' : ''}>
            ${preset === 'custom' ? 'Save connector / key' : 'Save API key'}
          </button>
          <button type="button" class="btn btn-sm" data-setup-agent-id="add-new" data-setup-agent-name="new watch source" ${state.busy ? 'disabled' : ''}>
            ${uiIcon('agent', 13)} Guided setup with agent
          </button>
        </div>
        <div class="text-xs muted" style="line-height:1.45;">
          <strong>Local MCP server:</strong> Add it in Orca Settings → MCP, then press ⟳ at the top. <strong>CLI or script:</strong> use <strong>CLI / Script</strong> above — no API key needed.
        </div>
      </div>
    `
  }

  /** Only a person with several Google sign-ins has anything to choose here. */
  function renderGoogleChoice(st) {
    const accounts = st.googleAccounts || []
    if (accounts.length < 2 || !st.engineConfig) return ''
    const saved = st.engineConfig.defaultGoogle
    return `
      <div style="margin-top:10px;">
        <label class="field-label" for="eng-default-google">Google account for Sheets, Drive and Chat</label>
        <select class="select" id="eng-default-google" data-focus-key="eng-default-google">
          <option value="" ${accounts.includes(saved) ? '' : 'selected'}>Choose an account</option>
          ${accounts.map(a => `<option value="${esc(a)}" ${a === saved ? 'selected' : ''}>${esc(a)}</option>`).join('')}
        </select>
        <div class="muted text-xs" style="margin-top:4px;">Used when a watch doesn’t name one.</div>
      </div>`
  }

  function renderSourcesTab(st) {
    const builtins = st.tools.filter(t => t.kind === 'builtin' && !t.hidden)
    const mcps = st.tools.filter(t => t.kind === 'mcp' && !t.hidden)
    return `
      <div class="stack">
        <div>
          <div class="row-between" style="align-items:flex-start;">
            <div>
              <h3 class="section-heading">Built-in sources</h3>
              <div class="muted text-xs">Tick what agents may use for new watches. Unticking does not stop watches already running. Checking uses no AI.</div>
            </div>
            ${renderScopeToggle('builtin', builtins)}
          </div>
          <div class="stack-sm" style="margin-top:8px;">
            ${builtins.map(renderToolRow).join('')}
          </div>
          ${renderHiddenTools(st.tools.filter(t => t.hidden && t.kind === 'builtin'), 'builtin', 'built-in sources')}
          ${renderGoogleChoice(st)}
        </div>

        <div>
          <div class="row-between" style="align-items:flex-start;">
            <div>
              <h3 class="section-heading">Connected in Orca</h3>
              <div class="muted text-xs">Connectors that run on this computer can be watched. Online ones work only inside a chat.</div>
            </div>
            ${renderScopeToggle('mcp', mcps)}
          </div>
          ${mcps.length ? `<div class="stack-sm" style="margin-top:8px;">${mcps.map(renderToolRow).join('')}</div>` : `<div class="muted text-xs" style="margin-top:6px;">No other connectors found in Orca.</div>`}
          ${renderHiddenTools(st.tools.filter(t => t.hidden && t.kind === 'mcp'), 'mcp', 'Orca connectors')}
        </div>

        <div>
          <button type="button" class="btn btn-sm" data-action="toggle-add-tool" data-focus-key="toggle-add-tool" aria-expanded="${state.showAddTool ? 'true' : 'false'}">
            ${state.showAddTool ? 'Cancel' : `${uiIcon('plus', 13)} Add custom connector or key`}
          </button>
          ${state.showAddTool ? renderAddConnectorForm() : ''}
        </div>
      </div>
    `
  }

  function renderNotificationDrawer(id, title, badge, badgeClass, body) {
    return `
      <details class="drawer" data-drawer="${esc(id)}" ${state.openDrawers[id] ? 'open' : ''}>
        <summary>
          <span>${esc(title)}</span>
          <span class="row" style="gap:6px;">
            <span class="badge ${badgeClass}" style="height:19px;font-size:12px;">${esc(badge)}</span>
            <span class="drawer-chevron">${uiIcon('chevron-down', 13)}</span>
          </span>
        </summary>
        <div class="drawer-body stack">
          ${body}
        </div>
      </details>
    `
  }

  function iMessageAddress(raw) {
    const value = String(raw || '').trim()
    const number = value.replace(/[ ().-]/g, '')
    if (/^\+[1-9]\d{6,14}$/.test(number)) return number
    return /^[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+$/.test(value) ? value : ''
  }

  function textSetup(st) {
    const e = st.engineConfig
    const script = st.daemon?.homeDir + '/bin/imessage.applescript'
    const phone = parseCommandArray(e.phoneCmd).argv || []
    const notify = parseCommandArray(e.notifyCmd).argv || []
    // Older installs used the fallback command for iMessage. Leave it intact.
    const legacy = notify.length > 0 && (JSON.stringify(phone) === JSON.stringify(notify) ||
      notify.some(arg => /imessage|(?:^|[^a-z])(?:sms|quo|text|twilio|phone)(?:[^a-z]|$)/i.test(arg.split('/').pop())))
    const address = phone.length === 3 && phone[0] === '/usr/bin/osascript' && phone[1] === script ? phone[2] : ''
    return { script, legacy, address }
  }

  function renderTextSetup(st) {
    const e = st.engineConfig
    const { legacy, address } = textSetup(st)
    const custom = !!e.phoneCmd && !address
    const editing = state.recipientDraft != null
    const busy = state.busy ? 'disabled' : ''
    const test = channel => `<button type="button" class="btn btn-sm" data-test-alert="${channel}" data-focus-key="test-${channel}" ${busy}>Review test</button>`
    let body = ''
    if ((legacy && !address) || custom) {
      body = `<div>${legacy && !e.phoneCmd ? 'Your existing messaging script is reserved for watches you choose.' : 'Text delivery uses your custom setup.'} Manage it under Advanced alerts.</div>`
    } else if (address && !editing) {
      body = `<div class="stack-sm"><strong>iMessage to ${esc(address)}</strong>
        <div class="row">${test('phone')}
          <button class="btn btn-sm" data-action="edit-imessage" ${busy}>Change</button>
          ${legacy ? '' : `<button class="btn btn-sm btn-ghost" data-action="remove-imessage" ${busy}>Turn off</button>`}
        </div>
        ${legacy ? '<div>Another text service is saved. Clear it in Advanced alerts before turning off iMessage.</div>' : ''}
      </div>`
    } else if (!st.daemon?.installed || !st.daemon?.homeDir) {
      body = '<div>Turn on the background watcher in Settings → Watcher to use iMessage.</div>'
    } else {
      body = `<div class="stack-sm">
        <label for="imessage-recipient"><strong>iMessage number or email</strong></label>
        <input class="input" id="imessage-recipient" autocomplete="off" spellcheck="false" aria-describedby="imessage-help imessage-error" value="${esc(state.recipientDraft || '')}" />
        <div id="imessage-help" class="muted">Include the country code, like +1 202 555 0100, or use your Apple Account email. Sign in to Messages on this Mac.</div>
        ${state.recipientError ? `<div id="imessage-error" role="alert" class="field-error">${esc(state.recipientError)}</div>` : ''}
        <div class="row">
          <button class="btn btn-sm btn-primary" data-action="save-imessage" ${busy}>Save address</button>
          ${editing ? '<button class="btn btn-sm" data-action="cancel-imessage">Cancel</button>' : ''}
        </div>
        <div class="muted">${address ? 'Your current address stays active until you save.' : 'Saving sends nothing. You can review a test next.'}</div>
      </div>`
    }
    const badge = address ? 'iMessage' : legacy || custom ? 'Custom' : 'Off'
    const setup = renderNotificationDrawer('phone', 'Text messages', badge, badge === 'Off' ? 'badge-muted' : 'badge-success', `
      <div>Only urgent watches you choose can text you. Open a watch and select <strong>Text when it fires</strong> under How it tells you.</div>
      ${body}`)
    const command = (key, title, channel) => `<div class="stack-sm">
      <label class="field-label" for="eng-${channel}-cmd">${title}</label>
      <input class="input mono" id="eng-${channel}-cmd" placeholder='["/path/to/script"]' value="${esc(e[key])}" />
      ${fieldError(key)}
      ${e[key] ? `<div>${test(channel)}</div>` : ''}
    </div>`
    return setup + renderNotificationDrawer('advanced-alerts', 'Advanced alerts', custom || e.notifyCmd ? 'Custom' : 'Optional', 'badge-muted', `
      <div>For developers. Watches runs your script with the notice text as the last argument. Write it as a list, like <code>["/path/to/script"]</code>. Clear a field to remove it.</div>
      ${address || editing ? '<div>Turn off iMessage or cancel editing before setting a custom text service.</div>' :
        legacy && !e.phoneCmd ? '' : command('phoneCmd', 'Text service for urgent watches', 'phone')}
      ${legacy ? '<div>This existing script is treated as a text service. It only runs for opted-in watches when there is no other text service.</div>' : ''}
      ${command('notifyCmd', legacy ? 'Existing text service' : 'Script to use when Slack isn’t set up', 'notify')}
    `)
  }

  function reviewTest(channel, target) {
    const draft = { ...state.settings.engineConfig }
    const raw = channel === 'phone' ? draft.phoneCmd : draft.notifyCmd
    const argv = parseCommandArray(raw).argv
    if (!argv?.[0]) {
      state.fieldErrors = validateSettingsDraft()
      render()
      return
    }
    const address = channel === 'phone' && textSetup(state.settings).address
    state.confirmReturnKey = focusKeyOf(target)
    state.confirmAction = {
      kind: 'test-alert', channel, draft, title: 'Send a real test?',
      body: address ? `Messages on this Mac will send one test to ${address}. macOS may ask for permission.` :
        `This runs ${argv[0]} with the current settings. The script controls who receives the test. Check its destination before sending.`,
      confirmLabel: 'Send test',
    }
    render()
  }

  function renderNotificationsTab(st) {
    if (state.board.needsAlertUpdate) return watcherNotice()
    const e = st.engineConfig
    if (!e) return `<div class="muted text-xs">Engine configuration is not available.</div>`
    return `
      <div class="stack" style="gap:12px;">
        <div>
          <h3 class="section-heading">Alerts &amp; identity</h3>
          <div class="muted text-xs">How you hear about your watches, and which accounts are yours.</div>
        </div>

        <div>
          <label class="field-label" for="eng-alert-default">When something changes, tell me</label>
          <select class="select" id="eng-alert-default" data-focus-key="eng-alert-default">
            ${alertOptions(e.alertDefault || 'needed')}
          </select>
          <div class="muted text-xs" style="margin-top:4px;">${ALERT_LABELS[e.alertDefault || 'needed'][1]} To be texted, set up Text messages below, then choose “Text when it fires” on a watch.</div>
        </div>

        <div class="row-between card-box" style="padding:8px 10px;">
          <label class="row text-xs" style="cursor:pointer;">
            <input type="checkbox" class="tool-checkbox" id="eng-macos-notify" data-focus-key="eng-macos-notify" ${e.macosNotify ? 'checked' : ''} />
            <span><strong>Desktop notifications</strong></span>
          </label>
          <button type="button" class="btn btn-sm btn-ghost" data-test-alert="macos" ${state.busy ? 'disabled' : ''}>Test</button>
        </div>

        ${renderNotificationDrawer('slack', 'Slack', e.slackBotSaved ? 'Token saved' : 'Optional', e.slackBotSaved ? 'badge-success' : 'badge-muted', `
          <div class="muted text-xs">Get notices in Slack from your own Slack app. To watch Slack messages, save a reading token under Sources → Slack.</div>
          <div class="row" style="gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm ${e.slackBotSaved ? '' : 'btn-primary'}" data-setup-key="ALERT_BOT_TOKEN" ${state.busy ? 'disabled' : ''}>${e.slackBotSaved ? 'Update bot token' : 'Save bot token'}</button>
            <button type="button" class="btn btn-sm btn-ghost" data-test-alert="slack" ${state.busy ? 'disabled' : ''}>Test Slack</button>
          </div>
          ${state.keyPromptKey === 'ALERT_BOT_TOKEN' ? renderInlineKeyPrompt(state.keyPromptKey) : ''}
          <div class="key-form-grid">
            <div>
              <label class="field-label" for="eng-slack-user">Send notices to (your Slack member ID)</label>
              <input class="input" id="eng-slack-user" placeholder="U01234567" value="${esc(e.slackDmUser)}" />
            </div>
            <div>
              <label class="field-label" for="eng-alerts-ch">Send problem warnings to (channel ID)</label>
              <input class="input" id="eng-alerts-ch" placeholder="C01234567" value="${esc(e.alertsChannel)}" />
            </div>
          </div>
          <div class="muted text-xs">In Slack: your profile → ⋯ → Copy member ID. If one box is empty, the other is used for both.</div>
        `)}

        ${renderTextSetup(st)}

        ${renderNotificationDrawer('health', 'Tell me if checking stops', e.healthPingUrl ? 'Active' : 'Optional', e.healthPingUrl ? 'badge-success' : 'badge-muted', `
          <div class="muted text-xs">Paste a check address from Healthchecks.io. It warns you if this computer stops checking, including when it is asleep or off.</div>
          <div>
            <label class="field-label" for="eng-health-url">Check address</label>
            <input class="input mono" id="eng-health-url" placeholder="https://hc-ping.com/..." value="${esc(e.healthPingUrl)}" />
          </div>
        `)}

        <div>
          <label class="field-label" for="eng-own-emails">My other email addresses</label>
          <input class="input" id="eng-own-emails" placeholder="you@company.com" value="${esc(e.ownEmails)}" />
        </div>
        <div class="muted text-xs">Messages from your other addresses never count as a reply. Separate them with commas. Inboxes you added are already included.</div>

        <label class="row text-xs" style="cursor:pointer;">
          <input type="checkbox" class="tool-checkbox" id="eng-orca-wake" data-focus-key="eng-orca-wake" ${e.orcaWake ? 'checked' : ''} />
          <span>Wake the Orca chat that owns a watch when it fires<br><span class="muted">Off: the chat isn’t told. You get a write-up and a notice instead.</span></span>
        </label>
      </div>
    `
  }

  function agentIsAvailable(st, agent) {
    if (st.detectedClis && Object.prototype.hasOwnProperty.call(st.detectedClis, agent)) return !!st.detectedClis[agent]
    return (st.availableModels || []).some(m => m.agent === agent)
  }

  const writeUpCommand = (id, key, label, st) => `
    <div>
      <label class="field-label" for="${id}">${label}</label>
      <input class="input mono" id="${id}" placeholder='["ollama","run","llama3.2"]' value="${esc(st.engineConfig[key])}" />
      ${fieldError(key)}
      <div class="muted text-xs" style="margin-top:4px;">It gets the watch and the change on its input and prints the report. Watches can’t limit what your own command does.</div>
    </div>`

  /** A box that is no longer shown must not stop a save with what was left in it. */
  function dropHiddenCommands(e) {
    if (e.pickupModel === 'off' && e.pickupBackupModel === 'custom' && !(parseCommandArray(e.pickupBackupCommand).argv || []).length) e.pickupBackupModel = 'none'
    for (const [chosen, key] of [['pickupModel', 'pickupCommand'], ['pickupBackupModel', 'pickupBackupCommand']]) {
      if (e[chosen] !== 'custom') { delete state.fieldErrors[key]; if (!parseCommandArray(e[key]).ok) e[key] = '' }
    }
  }

  function renderModelsTab(st) {
    const noModels = !Array.isArray(st.availableModels) || st.availableModels.length === 0
    return `
      <div class="stack" style="gap:14px;">
        <div class="stack">
          <div>
            <h3 class="section-heading">Summaries</h3>
            <div class="muted text-xs">Writes the short titles and lines in your list. A small, cheap model is enough. A model running on this computer works too.</div>
          </div>
          ${noModels ? `<div class="callout warning text-xs">No connected models were detected. You can still pick <strong>My own command</strong> or <strong>Off</strong>, or connect an agent in Orca and rescan.</div>` : ''}
          <div>
            <label class="field-label" for="set-summarizer">Model</label>
            <select class="select" id="set-summarizer" data-focus-key="set-summarizer">
              ${renderModelSelectOptions(st.availableModels, st.summarizer, false, 'Off: shorten without a model')}
            </select>
            <div class="muted text-xs" style="margin-top:4px;">Changing this rewrites all current summaries.</div>
          </div>
          ${st.summarizer === 'custom' ? `
            <div>
              <label class="field-label" for="set-summarizer-cmd">Command</label>
              <input class="input mono" id="set-summarizer-cmd" placeholder='["ollama","run","llama3.2"]' value="${esc(st.summarizerCommand)}" />
              ${fieldError('summarizerCommand')}
            </div>
          ` : ''}
          <div>
            <label class="field-label" for="set-backup">If that fails, use</label>
            <select class="select" id="set-backup" data-focus-key="set-backup">
              ${renderModelSelectOptions(st.availableModels, st.summarizerBackup, true)}
            </select>
          </div>
          ${st.summarizerBackup === 'custom' ? `
            <div>
              <label class="field-label" for="set-backup-cmd">Backup command</label>
              <input class="input mono" id="set-backup-cmd" placeholder='["ollama","run","llama3.2"]' value="${esc(st.summarizerBackupCommand)}" />
              ${fieldError('summarizerBackupCommand')}
            </div>
          ` : ''}
        </div>

        <div class="divider"></div>

        ${st.engineConfig ? `
          <div class="stack">
            <div>
              <h3 class="section-heading">Write-ups</h3>
              <div class="muted text-xs">When a chat can’t be woken, this model reads the change and writes you a short report. It can’t change anything on this computer or send anything.</div>
            </div>
            ${watcherIsStale() ? watcherNotice() : ''}
            <div>
              <label class="field-label" for="eng-pickup-model">Model</label>
              <select class="select" id="eng-pickup-model" data-focus-key="eng-pickup-model">
                ${renderModelSelectOptions(st.availableModels, st.engineConfig.pickupModel, false, 'Off: just tell me what changed')}
              </select>
            </div>
            ${st.engineConfig.pickupModel === 'custom' ? writeUpCommand('eng-pickup-cmd', 'pickupCommand', 'Command', st) : ''}
            ${st.engineConfig.pickupModel === 'off' ? '' : `
              <div>
                <label class="field-label" for="eng-pickup-backup">If that fails, use</label>
                <select class="select" id="eng-pickup-backup" data-focus-key="eng-pickup-backup">
                  ${renderModelSelectOptions(st.availableModels, st.engineConfig.pickupBackupModel, true)}
                </select>
              </div>
              ${st.engineConfig.pickupBackupModel === 'custom' ? writeUpCommand('eng-pickup-backup-cmd', 'pickupBackupCommand', 'Backup command', st) : ''}
            `}
          </div>

          <div class="divider"></div>
        ` : ''}

        <div class="stack">
          <div>
            <h3 class="section-heading">Helper agent</h3>
            <div class="muted text-xs">Opens when you press <strong>Revise with agent</strong> or <strong>Guided setup</strong>.</div>
          </div>
          <div>
            <label class="field-label" for="set-agent">Agent</label>
            <select class="select" id="set-agent" data-focus-key="set-agent">
              ${REVISE_AGENTS.filter(a => st.reviseAgent === a || agentIsAvailable(st, a)).map(a =>
                `<option value="${esc(a)}" ${st.reviseAgent === a ? 'selected' : ''}>${esc(a + (agentIsAvailable(st, a) ? '' : ' (not found on this computer)'))}</option>`).join('')}
            </select>
          </div>
        </div>
      </div>
    `
  }

  function renderDisplayTab(st) {
    return `
      <div class="stack" style="gap:14px;">
        <div class="stack">
          <div>
            <h3 class="section-heading">Status bar</h3>
            <div class="muted text-xs">Choose how much the bottom-right Watches indicator shows. Unread "new" counts clear when you open the Changed tab.</div>
          </div>
          <div>
            <label class="field-label" for="set-sb-format">Display format</label>
            <select class="select" id="set-sb-format" data-focus-key="set-sb-format">
              ${STATUS_BAR_FORMATS.map(m => `<option value="${m.value}" ${st.statusBarFormat === m.value ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="divider"></div>

        <div class="stack">
          <h3 class="section-heading">Preferences</h3>
          ${(() => {
            const pairs = parseAbbrPairs(st.abbreviations)
            const preview = pairs.slice(0, 3)
            return `
              <div class="abbr-preview-row">
                <div style="min-width:0;flex:1;">
                  <div class="row" style="gap:6px;">
                    <span style="font-size:12.5px;font-weight:500;">Abbreviations</span>
                    <span class="badge badge-muted" style="height:19px;font-size:11px;">${pairs.length} ${pairs.length === 1 ? 'rule' : 'rules'}</span>
                  </div>
                  ${preview.length ? `
                    <div class="abbr-chips">
                      ${preview.map(p => `<span class="badge" style="height:19px;font-size:11px;">${esc(p.short)}</span>`).join('')}
                      ${pairs.length > 3 ? `<span class="muted text-xs">+${pairs.length - 3} more</span>` : ''}
                    </div>
                  ` : `<div class="muted text-xs">None configured yet</div>`}
                </div>
                <button type="button" class="btn btn-sm" data-action="open-abbr-modal" data-focus-key="open-abbr">Manage…</button>
              </div>
            `
          })()}
          <div class="muted text-xs">Abbreviations have their own editor and save as you change them.</div>
        </div>
      </div>
    `
  }

  function renderSystemTab(st) {
    return `
      <div class="stack" style="gap:14px;">
        <div class="stack">
          <h3 class="section-heading">Background watcher</h3>
          ${watcherIsStale() ? watcherNotice() : ''}
          <div class="card-box stack">
            <div class="row" style="gap:6px;flex-wrap:wrap;">
              <strong style="font-size:12.5px;">Background watcher</strong>
              <span class="badge ${st.daemon && st.daemon.running ? 'badge-success' : 'badge-warning'}" style="height:19px;font-size:11px;">${st.daemon ? (st.daemon.running ? 'Running' : st.daemon.job ? 'Stopped' : 'Off') : 'Unknown'}</span>
            </div>
            <div class="muted text-xs">${esc(st.daemon ? st.daemon.summary : 'Watcher status is not available.')}${st.daemon && st.daemon.summary && !/[.!?]$/.test(st.daemon.summary) ? '.' : ''} It is a macOS background job that checks your watches every 5 minutes while this computer is awake. It keeps running when Orca is closed, and after the plugin is removed, until you uninstall it here.</div>
            <div class="row" style="gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm ${st.daemon && st.daemon.running ? '' : 'btn-primary'}" data-action="install-daemon" ${state.busy ? 'disabled' : ''}>
                ${st.daemon && st.daemon.running ? 'Reinstall &amp; restart watcher' : 'Turn on the background watcher'}
              </button>
              ${st.daemon && st.daemon.job ? `
              <button type="button" class="btn btn-sm" data-action="uninstall-daemon" data-focus-key="uninstall-daemon" ${state.busy ? 'disabled' : ''}>Uninstall watcher</button>` : ''}
            </div>
            ${st.daemon ? `
              <div class="kv-grid">
                <div class="kv-label">Watch folder</div><div class="kv-val mono">${esc(st.daemon.homeDir)}</div>
                <div class="kv-label">Config</div><div class="kv-val mono">${esc(st.daemon.homeDir + '/config.json')}</div>
                <div class="kv-label">Logs</div><div class="kv-val mono">${esc(st.daemon.homeDir + '/sweep.log')}<br>${esc(st.daemon.homeDir + '/launchd.out')}</div>
              </div>
            ` : ''}
          </div>
        </div>

        <div class="divider"></div>

        <div class="stack">
          <h3 class="section-heading">Diagnostics</h3>
          <div class="muted text-xs">Checks that Watches can still sign in to each source you set up. Sends nothing.</div>
          <div class="row" style="gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm" data-action="check-sources" ${state.busy ? 'disabled' : ''}>
              ${state.busy === 'check-sources' ? 'Checking sources…' : 'Check my sources'}
            </button>
            ${state.sourceReport ? `<button type="button" class="btn btn-sm btn-ghost" data-action="copy-source-report" ${state.busy ? 'disabled' : ''}>${uiIcon('copy', 13)} Copy report</button>` : ''}
          </div>
          ${state.sourceReport ? `
            <div class="stack-sm">
              <div class="muted text-xs">Last run: ${esc(whenStr(Math.floor(state.sourceReportAt / 1000)))}</div>
              <pre class="source-report">${esc(state.sourceReport)}</pre>
            </div>
          ` : `<div class="muted text-xs">No source test has been run in this session.</div>`}
        </div>
      </div>
    `
  }

  function renderSaveBar() {
    const status = settingsSaveStatus()
    return `
      <div class="save-bar ${status.cls}" data-save-status="${status.cls || 'saved'}">
        ${saveStateHtml(status)}
      </div>
    `
  }

  function renderConfirmDialog() {
    const c = state.confirmAction
    if (!c) return ''
    return `
      <div class="modal-backdrop confirm-backdrop" role="alertdialog" aria-modal="true" aria-label="${esc(c.title)}">
        <div class="modal-sheet confirm-sheet">
          <div class="modal-header"><strong style="font-size:14px;">${esc(c.title)}</strong></div>
          <div class="modal-body"><div class="text-xs" style="line-height:1.5;">${esc(c.body)}</div></div>
          <div class="modal-footer">
            <span></span>
            <div class="row">
              <button type="button" class="btn btn-sm btn-ghost" data-action="cancel-confirm" data-focus-key="cancel-confirm">Cancel</button>
              <button type="button" class="btn btn-sm btn-danger-solid" data-action="confirm-destructive" data-focus-key="confirm-destructive" ${state.busy ? 'disabled' : ''}>${esc(c.confirmLabel)}</button>
            </div>
          </div>
        </div>
      </div>
    `
  }

  function renderSettingsView() {
    const st = state.settings
    if (state.settingsLoading && !st) {
      return `
        <div class="row-between">
          <button type="button" class="btn btn-ghost" data-action="back-list" style="padding-left:4px;">${uiIcon('back', 14)} Back</button>
          <h2 class="panel-title">Settings</h2>
          <span style="width:28px;"></span>
        </div>
        <div class="empty-state"><div class="text-xs">Scanning connected tools and MCP servers…</div></div>
      `
    }
    if (!st) {
      const detail = state.note && state.note.text ? state.note.text.replace(/^Could not load settings:\s*/i, '') : ''
      return `
        <div class="row-between">
          <button type="button" class="btn btn-ghost" data-action="back-list" style="padding-left:4px;">${uiIcon('back', 14)} Back</button>
          <h2 class="panel-title">Settings</h2>
          <span style="width:28px;"></span>
        </div>
        <div class="callout danger stack-sm" role="alert">
          <strong>Could not load settings.</strong>
          ${detail ? `<span class="text-xs">${esc(detail)}</span>` : ''}
          <div><button type="button" class="btn btn-sm" data-action="rescan-tools">${uiIcon('refresh', 13)} Retry</button></div>
        </div>
      `
    }

    const tab = SETTINGS_TABS.some(t => t.id === state.settingsTab) ? state.settingsTab : 'sources'
    const note = state.note
    return `
      <div class="row-between">
        <button type="button" class="btn btn-ghost" data-action="back-list" data-focus-key="settings-back" style="padding-left:4px;">${uiIcon('back', 14)} Watches</button>
        <h2 class="panel-title">Settings</h2>
        <button type="button" class="icon-btn" data-action="rescan-tools" data-focus-key="rescan-tools" title="Rescan all sources and settings" aria-label="Rescan all sources and settings" ${state.settingsLoading ? 'disabled' : ''}>
          <span class="${state.settingsLoading ? 'spin' : ''}">${uiIcon('refresh', 15)}</span>
        </button>
      </div>

      ${state.confirmLeave ? `
        <div class="callout warning stack-sm" role="alert">
          <strong>Some changes haven’t been saved.</strong>
          <div class="row" style="gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm btn-danger-solid" data-action="confirm-leave">Discard and leave</button>
            <button type="button" class="btn btn-sm" data-action="cancel-leave">Keep editing</button>
          </div>
        </div>
      ` : ''}

      ${note ? `<div class="settings-toast-wrap"><div class="toast ${esc(note.tone)}">${esc(note.text)}</div></div>` : ''}
      ${state.settingsLoading ? `<div class="callout text-xs settings-busy">Scanning sources, MCP servers, models, and watcher status…</div>` : ''}
      ${st.damagedConfig ? `<div class="callout danger" role="alert">Your settings file is damaged, so nothing can be saved. Ask an agent to repair ${esc(st.damagedConfig)}.</div>` : ''}
      ${st.lastScanError ? `<div class="callout warning text-xs">${esc(st.lastScanError)}</div>` : ''}

      <div class="settings-tabs" role="tablist" aria-label="Settings sections">
        ${SETTINGS_TABS.map(t => `
          <button type="button" id="settings-tab-${t.id}" class="settings-tab ${tab === t.id ? 'active' : ''}" role="tab" aria-controls="settings-panel" aria-selected="${tab === t.id ? 'true' : 'false'}" tabindex="${tab === t.id ? '0' : '-1'}" data-settings-tab="${t.id}" data-focus-key="stab:${t.id}">${esc(t.label)}</button>
        `).join('')}
      </div>

      <div class="settings-panel" id="settings-panel" role="tabpanel" aria-labelledby="settings-tab-${tab}">
        ${tab === 'sources' ? renderSourcesTab(st)
          : tab === 'notifications' ? renderNotificationsTab(st)
          : tab === 'models' ? renderModelsTab(st)
          : tab === 'display' ? renderDisplayTab(st)
          : renderSystemTab(st)}
      </div>

      ${renderSaveBar()}
      ${renderConfirmDialog()}
      ${renderAbbrModal()}
      ${state.iconPickerTool && st.tools.some(t => t.id === state.iconPickerTool) ? renderIconPicker(state.iconPickerTool, st.tools.find(t => t.id === state.iconPickerTool).name) : ''}
    `
  }

  function focusKeyOf(el) {
    if (!el || typeof el.getAttribute !== 'function') return ''
    const key = el.getAttribute('data-focus-key')
    if (key) return key
    return el.id ? `#${el.id}` : ''
  }

  function findFocusTarget(key) {
    if (!key) return null
    if (key.startsWith('#')) return document.getElementById(key.slice(1))
    const safeKey = key.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    return root.querySelector(`[data-focus-key="${safeKey}"]`)
  }

  function render() {
    if (!root) return
    renderPending = false
    const activeEl = document.activeElement
    const activeId = activeEl && activeEl.id ? activeEl.id : ''
    const activeKey = focusKeyOf(activeEl)
    const pendingKey = state.pendingFocusKey
    state.pendingFocusKey = ''
    const selStart = activeEl && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null

    if (state.view === 'settings') {
      root.innerHTML = renderSettingsView()
    } else if (state.view === 'detail') {
      const r = state.board.rows.find(x => x.id === state.selectedId)
      root.innerHTML = r ? renderDetailView(r) : renderListView()
    } else {
      root.innerHTML = renderListView()
    }

    let nextEl = pendingKey ? findFocusTarget(pendingKey) : null
    if (!nextEl && activeKey) nextEl = findFocusTarget(activeKey)
    if (!nextEl && activeId) nextEl = document.getElementById(activeId)
    if (!nextEl && state.view === 'settings' && state.confirmAction) nextEl = root.querySelector('[data-focus-key="cancel-confirm"]')
    if (!nextEl && state.view === 'settings' && state.confirmLeave) nextEl = root.querySelector('[data-action="cancel-leave"]')
    if (nextEl && typeof nextEl.focus === 'function') {
      nextEl.focus()
      if (!pendingKey && selStart != null && typeof nextEl.setSelectionRange === 'function') {
        try { nextEl.setSelectionRange(selStart, selStart) } catch { /* ignore */ }
      }
    }

    // The #app subtree is replaced on every render, so announcements go through one persistent live region.
    const live = document.getElementById('live-region')
    if (live) {
      const msg = state.note && state.note.text ? state.note.text : ''
      if (msg !== lastLiveMessage) {
        live.textContent = msg
        lastLiveMessage = msg
      }
    }
  }

  // --------------------------------------------------------------------------- events

  root.addEventListener('toggle', e => {
    const drawer = e.target && e.target.closest ? e.target.closest('details.drawer[data-drawer]') : null
    if (drawer) state.openDrawers[drawer.getAttribute('data-drawer')] = drawer.open
  }, true)

  // Drag a pinned watch to a new place. Pointer events rather than HTML drag, which would also drop text into other panes.
  root.addEventListener('pointerdown', e => {
    const item = e.button === 0 && e.target.closest ? e.target.closest('.pinned-item') : null
    if (!item || e.target.closest('[data-pin]')) return
    state.drag = { id: item.getAttribute('data-pin-item'), item, pointer: e.pointerId, y: e.clientY, moving: false, to: -1 }
  })
  function endDrag() {
    const d = state.drag
    state.drag = null
    if (d) {
      d.item.classList.remove('dragging')
      d.item.style.transform = ''
      root.querySelectorAll('.drop-before, .drop-after').forEach(el => el.classList.remove('drop-before', 'drop-after'))
    }
    if (renderPending) setTimeout(() => { if (renderPending) renderInBackground() }, 0)
    return d
  }
  window.addEventListener('pointermove', e => {
    const d = state.drag
    if (!d || e.pointerId !== d.pointer) return
    const dy = e.clientY - d.y
    if (!d.moving) {
      if (Math.abs(dy) < 5) return
      d.moving = true
      d.item.classList.add('dragging')
      try { d.item.setPointerCapture(d.pointer) } catch { /* the pointer is already gone */ }
    }
    d.item.style.transform = `translateY(${dy}px)`
    const all = [...root.querySelectorAll('.pinned-item')]
    const from = all.indexOf(d.item)
    const others = all.filter(el => el !== d.item)
    // Dropped on a row, the watch takes that row's place, whichever way it came.
    const below = others.findIndex((el, i) => { const r = el.getBoundingClientRect(); return e.clientY < r.top + r.height * (i < from ? 0.75 : 0.25) })
    d.to = below < 0 ? others.length : below
    others.forEach((el, i) => {
      el.classList.toggle('drop-before', i === d.to)
      el.classList.toggle('drop-after', i === d.to - 1 && d.to === others.length)
    })
  })
  let dragged = false
  window.addEventListener('pointerup', e => {
    if (!state.drag || e.pointerId !== state.drag.pointer) return
    const d = endDrag()
    if (!d.moving) return
    // The click that ends a drag must not open the watch.
    dragged = true
    setTimeout(() => { dragged = false }, 0)
    const order = pinsOnScreen().filter(id => id !== d.id)
    order.splice(d.to, 0, d.id)
    orderPins(order)
  })
  window.addEventListener('pointercancel', endDrag)

  root.addEventListener('click', e => {
    if (dragged) return
    if (e.target && e.target.classList && e.target.classList.contains('icon-picker-backdrop')) {
      closeIconPicker()
      return
    }
    const summary = e.target && e.target.closest ? e.target.closest('details.drawer[data-drawer] > summary') : null
    if (summary) {
      const drawer = summary.parentElement
      // Let the browser flip the open state first.
      setTimeout(() => { state.openDrawers[drawer.getAttribute('data-drawer')] = drawer.open }, 0)
      return
    }
    const target = e.target.closest('button')
    if (!target) return

    const every = target.getAttribute('data-fold-all')
    if (every != null) {
      toggleFoldAll(JSON.parse(every))
      return
    }
    const groupKey = target.getAttribute('data-fold')
    if (groupKey != null) {
      toggleFold(groupKey)
      return
    }
    const pinId = target.getAttribute('data-pin')
    if (pinId) { togglePin(pinId); return }
    if (target.hasAttribute('data-grip')) return

    const hideId = target.getAttribute('data-hide-tool') || target.getAttribute('data-show-tool')
    if (hideId) {
      void settingsRequest('hide', 'watches.setHidden', { id: hideId, hidden: target.hasAttribute('data-hide-tool') }, 'Could not change that.')
      return
    }
    const removeInbox = target.getAttribute('data-remove-inbox')
    if (removeInbox) {
      state.confirmReturnKey = focusKeyOf(target)
      state.confirmAction = {
        kind: 'remove-inbox',
        id: removeInbox,
        title: 'Remove this inbox?',
        body: `This removes ${removeInbox} from Watches and deletes its saved app password from Keychain. Existing watches that use it will stop working.`,
        confirmLabel: 'Remove inbox',
      }
      render()
      return
    }
    const pickAccount = target.getAttribute('data-pick-account')
    if (pickAccount) { state.mail.address = pickAccount; render(); return }

    const removeId = target.getAttribute('data-remove-connector')
    if (removeId) {
      const name = target.getAttribute('data-remove-connector-name') || removeId
      state.confirmReturnKey = focusKeyOf(target)
      state.confirmAction = {
        kind: 'remove-connector',
        id: removeId,
        title: 'Remove this connector?',
        body: `This removes ${name} from Watches and removes it from the enabled sources. Its API key stays in Keychain.`,
        confirmLabel: 'Remove connector',
      }
      render()
      return
    }

    const badField = target.getAttribute('data-open-field')
    if (badField) { openField(badField); return }

    const settingsTab = target.getAttribute('data-settings-tab')
    if (settingsTab) {
      state.settingsTab = settingsTab
      render()
      if (typeof window.scrollTo === 'function') window.scrollTo(0, 0)
      return
    }

    const subGroup = target.getAttribute('data-sub-group')
    if (subGroup) { state.subGroup = subGroup; render(); return }

    const openId = target.getAttribute('data-open-id')
    if (openId) { void openDetail(openId); return }

    const openSessId = target.getAttribute('data-open-session-id')
    if (openSessId) { void runAction('open', openSessId); return }

    const tab = target.getAttribute('data-tab')
    if (tab) {
      state.tab = tab
      if (tab === 'changed' && window.orca && window.orca.plugin) {
        void window.orca.plugin.request('watches.markSeen', {}).catch(() => undefined)
      }
      render()
      return
    }

    const editMode = target.getAttribute('data-edit-mode')
    if (editMode) { switchEditMode(editMode); return }

    const pickerTool = target.getAttribute('data-open-icon-picker')
    if (pickerTool) {
      if (state.iconPickerTool === pickerTool) {
        closeIconPicker()
      } else {
        state.iconPickerTool = pickerTool
        state.iconPickerQuery = ''
        render()
        const input = document.getElementById('icon-search-input')
        if (input) input.focus()
      }
      return
    }

    const pickTool = target.getAttribute('data-pick-tool')
    if (pickTool != null && target.hasAttribute('data-pick-icon')) {
      void pickIcon(pickTool, target.getAttribute('data-pick-icon') || '')
      return
    }

    const expandTool = target.getAttribute('data-expand-tool')
    if (expandTool) {
      state.expandedTool = state.expandedTool === expandTool ? '' : expandTool
      render()
      return
    }

    const reassignIdx = target.getAttribute('data-reassign-idx')
    if (reassignIdx != null) {
      void applyReassign(Number(reassignIdx))
      return
    }

    const testAlertChan = target.getAttribute('data-test-alert')
    if (testAlertChan) {
      if (testAlertChan === 'phone' || testAlertChan === 'notify') reviewTest(testAlertChan, target)
      else void sendTestAlert(testAlertChan)
      return
    }

    const setupKeyName = target.getAttribute('data-setup-key')
    if (setupKeyName) {
      openKeyPrompt(setupKeyName)
      return
    }

    const setupAgentId = target.getAttribute('data-setup-agent-id')
    if (setupAgentId) {
      void launchSetupAgent(setupAgentId, target.getAttribute('data-setup-agent-name') || setupAgentId)
      return
    }

    const editAbbr = target.getAttribute('data-edit-abbr')
    if (editAbbr != null && state.settings) {
      const idx = Number(editAbbr)
      const pairs = parseAbbrPairs(state.settings.abbreviations)
      if (pairs[idx]) {
        state.abbrEditIdx = idx
        state.abbrEditLong = pairs[idx].long
        state.abbrEditShort = pairs[idx].short
        render()
      }
      return
    }

    const delAbbr = target.getAttribute('data-delete-abbr')
    if (delAbbr != null && state.settings) {
      const idx = Number(delAbbr)
      const pair = parseAbbrPairs(state.settings.abbreviations)[idx]
      if (pair) {
        state.confirmReturnKey = focusKeyOf(target)
        state.confirmAction = {
          kind: 'delete-abbr',
          id: idx,
          title: 'Delete this abbreviation?',
          body: `Delete "${pair.long} → ${pair.short}"? This cannot be undone.`,
          confirmLabel: 'Delete rule',
        }
        render()
      }
      return
    }

    const action = target.getAttribute('data-action')
    if (!action) return
    const id = state.selectedId

    switch (action) {
      case 'toggle-filters': state.showFilters = !state.showFilters; if (state.showFilters) state.showDisplayMenu = false; render(); break
      case 'toggle-display-menu': state.showDisplayMenu = !state.showDisplayMenu; if (state.showDisplayMenu) state.showFilters = false; render(); break
      case 'reset-display-menu': saveListDisplay(null); break
      case 'edit-imessage':
        state.recipientDraft = textSetup(state.settings).address
        state.pendingFocusKey = '#imessage-recipient'
        render()
        break
      case 'cancel-imessage':
        state.recipientDraft = null
        state.recipientError = ''
        render()
        break
      case 'save-imessage':
      case 'remove-imessage': {
        const { script, legacy, address } = textSetup(state.settings)
        const cfg = state.settings.engineConfig
        if ((legacy && (!address || action === 'remove-imessage')) || (cfg.phoneCmd && !address)) break
        const remove = action === 'remove-imessage'
        const recipient = iMessageAddress(state.recipientDraft)
        if (!remove && !recipient) {
          state.recipientError = 'Enter a number with + and country code, or a complete email address.'
          state.pendingFocusKey = '#imessage-recipient'
          render()
          break
        }
        cfg.phoneCmd = remove ? '' : JSON.stringify(['/usr/bin/osascript', script, recipient])
        state.recipientDraft = null
        state.recipientError = ''
        markSettingsDirty({ immediate: true })
        render()
        break
      }
      case 'open-add-inbox': state.mail.open = true; render(); break
      case 'cancel-add-inbox': state.mail = { open: false, address: '', via: 'imap', host: '', secret: '', accounts: [] }; render(); break
      case 'submit-add-inbox': void addInbox(); break
      case 'find-mail-accounts': void findMailAccounts(); break
      case 'toggle-hidden-tools': {
        const scope = target.getAttribute('data-hidden-scope') || 'builtin'
        state.showHiddenTools = { ...state.showHiddenTools, [scope]: !state.showHiddenTools[scope] }
        render()
        break
      }
      case 'toggle-add-tool': state.showAddTool = !state.showAddTool; render(); break
      case 'select-tool-scope':
      case 'clear-tool-scope': {
        if (!state.settings) break
        const scope = target.getAttribute('data-tool-scope') || ''
        const turnOn = action === 'select-tool-scope'
        const inScope = state.settings.tools.filter(x => !x.hidden && isWatchableTool(x) && (scope === 'mcp' ? x.kind === 'mcp' : x.kind === 'builtin'))
        for (const t of inScope) {
          t.enabled = turnOn
          if (Array.isArray(t.children)) for (const c of t.children) c.enabled = turnOn
        }
        void persistToolsFromSettings()
        break
      }
      case 'save-any-key': void saveAnyApiKey(); break
      case 'submit-inline-key': void submitInlineKey(); break
      case 'cancel-inline-key': cancelInlineKey(); break
      case 'install-daemon': void runInstallDaemon(); break
      case 'uninstall-daemon':
        state.confirmReturnKey = focusKeyOf(target)
        state.confirmAction = {
          kind: 'uninstall-daemon',
          id: '',
          title: 'Uninstall the background watcher?',
          body: 'Nothing checks your watches until you install it again. Your watches, cards and settings are kept.',
          confirmLabel: 'Uninstall watcher',
        }
        render()
        break
      case 'check-sources': void runCheckSources(); break
      case 'copy-source-report': {
        if (!state.sourceReport) break
        void copyText(state.sourceReport).then(ok => {
          state.note = ok ? { tone: 'success', text: 'Report copied.' } : { tone: 'danger', text: 'Could not copy the report.' }
          render()
        })
        break
      }
      case 'copy-request':
        void copyText(requestToPaste()).then(ok => {
          state.note = ok ? { tone: 'success', text: 'Copied. Paste it into an Orca chat and fill in the name.' } : { tone: 'danger', text: `Could not copy. Type this into a chat: ${requestToPaste()}` }
          render()
        })
        break
      case 'get-apple-tools': void getAppleTools(); break
      case 'setup-inbox': void openSources(true); break
      case 'open-sources': void openSources(false); break
      case 'confirm-leave':
        clearAutoSaveTimer()
        state.autoSaveQueued = false
        state.settingsDirty = false
        state.fieldErrors = {}
        state.saveError = ''
        state.pendingFocusKey = 'open-settings'
        goToWatchList()
        break
      case 'cancel-leave':
        state.pendingFocusKey = 'settings-back'
        state.confirmLeave = false
        render()
        break
      case 'cancel-confirm':
        state.pendingFocusKey = state.confirmReturnKey
        state.confirmReturnKey = ''
        state.confirmAction = null
        render()
        break
      case 'confirm-destructive': {
        const pending = state.confirmAction
        state.confirmAction = null
        state.confirmReturnKey = ''
        if (!pending) break
        if (pending.kind === 'test-alert') {
          void sendTestAlert(pending.channel, pending.draft)
        } else if (pending.kind === 'remove-inbox') {
          void settingsRequest('mail', 'watches.removeMailbox', { address: pending.id }, 'Could not remove that inbox.')
        } else if (pending.kind === 'remove-connector') {
          void removeConnector(pending.id)
        } else if (pending.kind === 'uninstall-daemon') {
          void runUninstallDaemon()
        } else if (pending.kind === 'delete-abbr' && state.settings) {
          const pairs = parseAbbrPairs(state.settings.abbreviations).filter((_, i) => i !== Number(pending.id))
          state.abbrEditIdx = -1
          state.pendingFocusKey = '#abbr-new-long'
          void saveAbbrPairs(pairs, 'Abbreviation removed.')
        } else if (pending.kind === 'rescan') {
          clearAutoSaveTimer()
          state.autoSaveQueued = false
          state.settingsDirty = false
          state.fieldErrors = {}
          state.saveError = ''
          state.confirmLeave = false
          void openSettings(true)
        }
        break
      }
      case 'open-abbr-modal':
        state.abbrModalOpen = true
        state.abbrSearch = ''
        state.abbrEditIdx = -1
        state.abbrImportOpen = false
        render()
        if (root.querySelector('#abbr-new-long')) root.querySelector('#abbr-new-long').focus()
        break
      case 'close-abbr-modal':
        state.abbrModalOpen = false
        state.abbrEditIdx = -1
        state.abbrImportOpen = false
        render()
        if (root.querySelector('[data-focus-key="open-abbr"]')) root.querySelector('[data-focus-key="open-abbr"]').focus()
        break
      case 'toggle-abbr-import':
        state.abbrImportOpen = !state.abbrImportOpen
        render()
        break
      case 'export-abbr-csv':
        exportAbbrCsv()
        break
      case 'add-abbr': {
        if (!state.settings) break
        const long = state.abbrNewLong.trim()
        const short = state.abbrNewShort.trim()
        if (!long || !short) {
          state.note = { tone: 'danger', text: 'Enter both a full phrase and a short form.' }
          render()
          break
        }
        const pairs = parseAbbrPairs(state.settings.abbreviations)
        const existingIdx = pairs.findIndex(p => p.long.toLowerCase() === long.toLowerCase())
        if (existingIdx >= 0) pairs[existingIdx] = { long, short }
        else pairs.push({ long, short })
        state.abbrNewLong = ''
        state.abbrNewShort = ''
        void saveAbbrPairs(pairs, `Added "${long}" → "${short}".`)
        break
      }
      case 'save-edit-abbr': {
        if (!state.settings || state.abbrEditIdx < 0) break
        const long = state.abbrEditLong.trim()
        const short = state.abbrEditShort.trim()
        if (!long || !short) break
        const pairs = parseAbbrPairs(state.settings.abbreviations)
        if (pairs[state.abbrEditIdx]) {
          pairs[state.abbrEditIdx] = { long, short }
          state.abbrEditIdx = -1
          void saveAbbrPairs(pairs, 'Abbreviation updated.')
        }
        break
      }
      case 'cancel-edit-abbr':
        state.abbrEditIdx = -1
        render()
        break
      case 'apply-abbr-csv': {
        if (!state.settings) break
        const imported = parseCsvAbbr(state.abbrCsvDraft)
        if (!imported.length) {
          state.note = { tone: 'danger', text: 'No valid rows found. Use "Full phrase,Short" (one per line).' }
          render()
          break
        }
        const pairs = parseAbbrPairs(state.settings.abbreviations)
        let added = 0
        for (const item of imported) {
          const i = pairs.findIndex(p => p.long.toLowerCase() === item.long.toLowerCase())
          if (i >= 0) pairs[i] = item
          else { pairs.push(item); added++ }
        }
        state.abbrCsvDraft = ''
        state.abbrImportOpen = false
        void saveAbbrPairs(pairs, `Imported ${imported.length} rule${imported.length === 1 ? '' : 's'} (${added} new).`)
        break
      }
      case 'refresh': void reloadBoard(); break
      case 'open-settings': void openSettings(false); break
      case 'rescan-tools': void handleSettingsRescan(target); break
      case 'close-icon-picker': closeIconPicker(); break
      case 'back-list':
        if (state.view === 'settings') { void leaveSettings(); break }
        state.view = 'list'
        state.selectedId = ''
        state.editOpen = false
        state.nameDraft = null
        state.confirmStop = false
        state.note = null
        render()
        break
      case 'start-rename': {
        const r = state.board.rows.find(x => x.id === id)
        if (r) { state.nameDraft = displayOf(r).title; render() }
        break
      }
      case 'cancel-name': state.nameDraft = null; render(); break
      case 'save-name': void saveName(id, state.nameDraft || ''); break
      case 'reset-name': void saveName(id, ''); break
      case 'open-session': void runAction('open', id); break
      case 'toggle-switch-session': void openSwitchSession(); break
      case 'open-edit-card': startEditCard(); break
      case 'cancel-edit-card': state.editOpen = false; render(); break
      case 'save-card': void saveCard(id); break
      case 'revise-agent': void runAction('revise', id); break
      case 'ask-stop': state.confirmStop = true; render(); break
      case 'cancel-stop': state.confirmStop = false; render(); break
      case 'confirm-stop': void runAction('stop', id); break
      case 'toggle-hide': void toggleHidden(id); break
    }
  })

  root.addEventListener('input', e => {
    const el = e.target
    if (el.id === 'search-input') { state.query = el.value; render(); return }
    if (el.id === 'rename-input') { state.nameDraft = el.value; return }
    if (el.id === 'raw-card-input') { state.rawDraft = el.value; return }
    if (el.id === 'icon-search-input') { state.iconPickerQuery = el.value; render(); return }
    if (el.id === 'custom-tool-name') {
      state.customToolName = el.value
      if (!state.customKeyTouched) {
        state.customKeyName = suggestKeyName(el.value)
        const keyInput = document.getElementById('custom-key-name')
        if (keyInput) keyInput.value = state.customKeyName
      }
      return
    }
    if (el.id === 'mail-address') {
      state.mail.address = el.value
      // Only these two parts follow the address; redrawing the box would move the cursor.
      const help = document.getElementById('mail-help')
      if (help) help.innerHTML = mailHelp(el.value)
      const box = root.querySelector('[data-mail-host]')
      if (box) box.hidden = !!mailProvider(el.value) || !el.value.includes('@')
      return
    }
    if (el.id === 'mail-secret') { state.mail.secret = el.value; return }
    if (el.id === 'mail-host') { state.mail.host = el.value; return }
    if (el.id === 'custom-url') { state.customUrl = el.value; return }
    if (el.id === 'custom-header') { state.customHeader = el.value; return }
    if (el.id === 'custom-key-name') { state.customKeyName = el.value; state.customKeyTouched = true; return }
    if (el.id === 'custom-key-secret') { state.customKeySecret = el.value; return }
    if (el.id === 'inline-key-secret') { state.keyPromptDraft = el.value; return }
    const listId = el.getAttribute('data-sub-search')
    if (listId) { state.subQuery[listId] = el.value; render(); return }
    if (el.id === 'abbr-search') { state.abbrSearch = el.value; render(); return }
    if (el.id === 'switch-search') { state.switchQuery = el.value; render(); return }
    if (el.id === 'abbr-new-long') { state.abbrNewLong = el.value; return }
    if (el.id === 'abbr-new-short') { state.abbrNewShort = el.value; return }
    if (el.id === 'abbr-edit-long') { state.abbrEditLong = el.value; return }
    if (el.id === 'abbr-edit-short') { state.abbrEditShort = el.value; return }
    if (el.id === 'abbr-csv-paste') { state.abbrCsvDraft = el.value; return }
    if (el.hasAttribute('data-guided-idx')) {
      const idx = Number(el.getAttribute('data-guided-idx'))
      if (state.guidedFields[idx]) state.guidedFields[idx].value = el.value
      return
    }
    if (state.settings) {
      let touched = false
      if (el.id === 'set-summarizer-cmd') { state.settings.summarizerCommand = el.value; delete state.fieldErrors.summarizerCommand; clearFieldErrorDom('summarizerCommand'); touched = true }
      if (el.id === 'set-backup-cmd') { state.settings.summarizerBackupCommand = el.value; delete state.fieldErrors.summarizerBackupCommand; clearFieldErrorDom('summarizerBackupCommand'); touched = true }
      if (state.settings.engineConfig) {
        if (el.id === 'eng-slack-user') { state.settings.engineConfig.slackDmUser = el.value; touched = true }
        if (el.id === 'eng-alerts-ch') { state.settings.engineConfig.alertsChannel = el.value; touched = true }
        if (el.id === 'imessage-recipient') {
          state.recipientDraft = el.value
          state.recipientError = ''
          document.getElementById('imessage-error')?.remove()
          refreshSaveBar()
          return
        }
        if (el.id === 'eng-phone-cmd') { state.settings.engineConfig.phoneCmd = el.value; delete state.fieldErrors.phoneCmd; clearFieldErrorDom('phoneCmd'); touched = true }
        if (el.id === 'eng-notify-cmd') { state.settings.engineConfig.notifyCmd = el.value; delete state.fieldErrors.notifyCmd; clearFieldErrorDom('notifyCmd'); touched = true }
        if (el.id === 'eng-health-url') { state.settings.engineConfig.healthPingUrl = el.value; touched = true }
        if (el.id === 'eng-own-emails') { state.settings.engineConfig.ownEmails = el.value; touched = true }
        for (const [id, key] of [['eng-pickup-cmd', 'pickupCommand'], ['eng-pickup-backup-cmd', 'pickupBackupCommand']]) {
          if (el.id === id) { state.settings.engineConfig[key] = el.value; delete state.fieldErrors[key]; clearFieldErrorDom(key); touched = true }
        }
      }
      if (touched) markSettingsDirty()
    }
  })

  root.addEventListener('change', e => {
    const el = e.target
    if (el.hasAttribute('data-display-density')) {
      const d = listDisplay(); d.density = el.value === 'compact' ? 'compact' : 'comfortable'; saveListDisplay(d); return
    }
    if (el.hasAttribute('data-display-title-lines')) {
      const d = listDisplay(); d.titleLines = el.value === '1' ? 1 : 2; saveListDisplay(d); return
    }
    if (el.hasAttribute('data-display-field')) {
      const d = listDisplay(); const key = el.getAttribute('data-display-field'); d.fields[key] = el.checked; saveListDisplay(d); return
    }
    if (el.hasAttribute('data-display-session-groups')) {
      const d = listDisplay(); d.sessionGroups = el.checked; saveListDisplay(d); return
    }
    if (el.id === 'filter-sort') { state.sort = el.value; void saveView('sort'); render(); return }
    if (el.id === 'filter-repo') { state.repo = el.value; render(); return }
    if (el.id === 'filter-source') { state.source = el.value; render(); return }
    if (el.id === 'filter-hidden') { state.showHidden = el.checked; render(); return }
    if (el.id === 'filter-group') { state.groupBy = el.value; void saveView('groupBy'); render(); return }
    if (el.id === 'mail-via') { state.mail.via = el.value; render(); return }
    if (el.id === 'custom-auth') { state.customAuth = el.value; render(); return }
    if (el.id === 'add-key-preset') { state.addKeyPreset = el.value; render(); return }
    if (el.id === 'abbr-csv-file' && el.files && el.files[0]) {
      const reader = new FileReader()
      reader.onload = () => {
        state.abbrCsvDraft = String(reader.result || '')
        render()
      }
      reader.readAsText(el.files[0])
      return
    }

    if (el.hasAttribute('data-tool-toggle') && state.settings) {
      const id = el.getAttribute('data-tool-toggle')
      const t = state.settings.tools.find(x => x.id === id)
      if (t) {
        t.enabled = el.checked
        void persistToolsFromSettings()
      }
      return
    }

    if (el.hasAttribute('data-sub-parent') && state.settings) {
      const pid = el.getAttribute('data-sub-parent')
      const sid = el.getAttribute('data-sub-id')
      const t = state.settings.tools.find(x => x.id === pid)
      const c = t && t.children && t.children.find(x => x.id === sid)
      if (c) {
        // The same inbox is listed under Email and under Composio: keep them in step.
        for (const tool of state.settings.tools) {
          for (const other of tool.children || []) if (other.id === sid) other.enabled = el.checked
        }
        if (el.checked) t.enabled = true
        void persistToolsFromSettings().then(render)
      }
      return
    }

    if (el.id === 'watch-alert') { void setAlert(state.selectedId, el.value); return }

    if (state.settings) {
      if (el.id === 'set-summarizer') { state.settings.summarizer = el.value; markSettingsDirty({ immediate: true }); render(); return }
      if (el.id === 'set-backup') { state.settings.summarizerBackup = el.value; markSettingsDirty({ immediate: true }); render(); return }
      if (el.id === 'set-agent') { state.settings.reviseAgent = el.value; markSettingsDirty({ immediate: true }); return }
      if (el.id === 'set-sb-format') { state.settings.statusBarFormat = el.value; markSettingsDirty({ immediate: true }); return }
      if (state.settings.engineConfig) {
        if (el.id === 'eng-alert-default') { state.settings.engineConfig.alertDefault = el.value; markSettingsDirty({ immediate: true }); render(); return }
        if (el.id === 'eng-macos-notify') { state.settings.engineConfig.macosNotify = el.checked; markSettingsDirty({ immediate: true }); return }
        if (el.id === 'eng-orca-wake') { state.settings.engineConfig.orcaWake = el.checked; markSettingsDirty({ immediate: true }); return }
        if (el.id === 'eng-pickup-model') { state.settings.engineConfig.pickupModel = el.value; dropHiddenCommands(state.settings.engineConfig); markSettingsDirty({ immediate: true }); render(); return }
        if (el.id === 'eng-pickup-backup') { state.settings.engineConfig.pickupBackupModel = el.value; dropHiddenCommands(state.settings.engineConfig); markSettingsDirty({ immediate: true }); render(); return }
        if (el.id === 'eng-default-google') { state.settings.engineConfig.defaultGoogle = el.value; markSettingsDirty({ immediate: true }); return }
      }
    }
  })

  root.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target && e.target.id === 'rename-input') {
      e.preventDefault()
      void saveName(state.selectedId, state.nameDraft || '')
    }
    if (e.key === 'Enter' && e.target && (e.target.id === 'abbr-new-long' || e.target.id === 'abbr-new-short')) {
      e.preventDefault()
      const btn = root.querySelector('[data-action="add-abbr"]')
      if (btn) btn.click()
    }
    if (e.key === 'Enter' && e.target && e.target.id === 'inline-key-secret') {
      e.preventDefault()
      void submitInlineKey()
    }
    if (e.key === 'Escape' && e.target && e.target.id === 'inline-key-secret') {
      e.preventDefault()
      cancelInlineKey()
    }
    if (e.key === 'Enter' && e.target && e.target.id === 'custom-key-secret') {
      e.preventDefault()
      void saveAnyApiKey()
    }

    if (e.key === 'Escape' && state.drag) { e.preventDefault(); endDrag(); return }
    const grip = (e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target.closest ? e.target.closest('[data-grip]') : null
    if (grip) { e.preventDefault(); stepPin(grip.getAttribute('data-grip'), e.key === 'ArrowUp' ? -1 : 1); return }

    // Modal focus trap: keep Tab inside the topmost open dialog or confirmation.
    if (e.key === 'Tab') {
      const backdrop = root.querySelector('.confirm-backdrop')
        || (state.iconPickerTool ? root.querySelector('.icon-picker-backdrop') : null)
        || (state.abbrModalOpen || state.abbrEditIdx >= 0 ? root.querySelector('.modal-backdrop') : null)
      if (backdrop) {
        const focusables = [...backdrop.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
          .filter(el => el.offsetParent !== null)
        if (focusables.length) {
          const first = focusables[0]
          const last = focusables[focusables.length - 1]
          if (e.shiftKey && (document.activeElement === first || !backdrop.contains(document.activeElement))) {
            e.preventDefault(); last.focus()
          } else if (!e.shiftKey && (document.activeElement === last || !backdrop.contains(document.activeElement))) {
            e.preventDefault(); first.focus()
          }
        }
      }
    }

    // Arrow / Home / End keys switch tab sets and keep focus on the selected tab.
    const tabNav = ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) && e.target && typeof e.target.closest === 'function'
    if (tabNav) {
      const tabBtn = e.target.closest('[data-tab]')
      if (tabBtn) {
        e.preventDefault()
        const order = ['waiting', 'changed', 'ended']
        const cur = order.indexOf(tabBtn.getAttribute('data-tab'))
        const nextTab = e.key === 'Home' ? order[0] : e.key === 'End' ? order[order.length - 1]
          : order[(cur + (e.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length]
        state.tab = nextTab
        state.pendingFocusKey = `tab:${nextTab}`
        if (nextTab === 'changed' && window.orca && window.orca.plugin) void window.orca.plugin.request('watches.markSeen', {}).catch(() => undefined)
        render()
        return
      }
      const secBtn = e.target.closest('[data-settings-tab]')
      if (secBtn) {
        e.preventDefault()
        const idx = SETTINGS_TABS.findIndex(t => t.id === state.settingsTab)
        const next = e.key === 'Home' ? SETTINGS_TABS[0]
          : e.key === 'End' ? SETTINGS_TABS[SETTINGS_TABS.length - 1]
            : SETTINGS_TABS[(Math.max(0, idx) + (e.key === 'ArrowRight' ? 1 : SETTINGS_TABS.length - 1)) % SETTINGS_TABS.length]
        state.settingsTab = next.id
        state.pendingFocusKey = `stab:${next.id}`
        render()
        return
      }
    }

    if (e.key === 'Escape') {
      if (state.confirmAction) {
        state.pendingFocusKey = state.confirmReturnKey
        state.confirmReturnKey = ''
        state.confirmAction = null
        render()
        return
      }
      if (state.confirmLeave) { state.pendingFocusKey = 'settings-back'; state.confirmLeave = false; render(); return }
      if (state.iconPickerTool) { e.preventDefault(); closeIconPicker(); return }
      if (state.abbrModalOpen) {
        state.abbrModalOpen = false
        state.abbrEditIdx = -1
        render()
      }
    }
  })

  // --------------------------------------------------------------------------- bootstrap

  async function init() {
    if (window.orca && typeof window.orca.on === 'function') {
      window.orca.on('theme', t => {
        if (t && t.colorScheme === 'dark') {
          document.documentElement.classList.add('dark')
          document.documentElement.classList.remove('light')
        } else if (t && t.colorScheme === 'light') {
          document.documentElement.classList.add('light')
          document.documentElement.classList.remove('dark')
        }
      })
    }

    if (window.orca && window.orca.storage) {
      if (typeof window.orca.storage.onDidChange === 'function') {
        window.orca.storage.onDidChange(change => { if (change && change.key in SHARED_VIEW) void loadView(change.key) })
      }
      await Promise.all(Object.keys(SHARED_VIEW).map(readView))
    }

    if (window.orca && window.orca.plugin) {
      window.orca.plugin.on('watches.changed', takeBoard)
      try {
        takeBoard(await window.orca.plugin.request('watches.list', {}))
      } catch {
        takeBoard({
          rows: [],
          repos: [],
          iconOverrides: {},
          enabledTools: [],
          readAt: Date.now(),
          error: 'The Watches worker did not answer. Press refresh to try again.',
        })
      }
    } else {
      render()
    }
  }

  void init()
})()
