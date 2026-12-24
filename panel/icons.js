(function () {
  'use strict';

  function svg(shapes) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + shapes + '</svg>';
  }

  const groups = {
    Communication: [
      ['mail', 'Email', ['email', 'envelope', 'mailbox', 'smtp', 'imap'],
        '<rect x="2.5" y="4.5" width="15" height="11" rx="2"/><path d="m3 5.5 7 5 7-5"/>'],
      ['inbox', 'Inbox', ['inbox', 'incoming', 'queue', 'triage'],
        '<path d="M2.5 10 5 4.5h10l2.5 5.5v4.5a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5Zm0 0h4l1.5 2h4l1.5-2h4"/>'],
      ['chat', 'Chat', ['chat', 'message', 'conversation', 'direct message', 'messenger'],
        '<path d="M6 15.5H16a1.5 1.5 0 0 0 1.5-1.5V5.5A1.5 1.5 0 0 0 16 4H4a1.5 1.5 0 0 0-1.5 1.5V18Z"/>'],
      ['hash', 'Channel', ['channel', 'hashtag', 'community', 'team chat'],
        '<path d="M8 3 5.5 17M14.5 3 12 17M3.5 7.5h13.75M2.75 12.5H16.5"/>'],
      ['phone', 'Phone', ['phone', 'call', 'dialer', 'telephony', 'voicemail'],
        '<path d="M6.2 2.9 8 6.5c.2.5.1 1-.3 1.4L6.3 9.3a12 12 0 0 0 4.4 4.4l1.4-1.4c.4-.4.9-.5 1.4-.3l3.6 1.8c.5.2.7.7.6 1.2l-.3 1.6c-.1.6-.6 1-1.2 1A14.8 14.8 0 0 1 2.4 3.8c0-.6.4-1.1 1-1.2L5 2.3c.5-.1 1 .1 1.2.6Z"/>'],
      ['sms', 'Text message', ['sms', 'texting', 'text message', 'mms'],
        '<path d="M10 3.5c4.1 0 7.5 2.7 7.5 6s-3.4 6-7.5 6c-.9 0-1.7-.1-2.5-.4L3.5 17l.8-3.6a5.4 5.4 0 0 1-1.8-3.9c0-3.3 3.4-6 7.5-6Z"/><path d="M6.5 9.5h.1m3.35 0h.1m3.35 0h.1"/>'],
      ['video', 'Video meeting', ['video', 'meeting', 'videoconference', 'video call'],
        '<rect x="2.5" y="5" width="10" height="10" rx="2"/><path d="m12.5 8 5-2.5v9l-5-2.5"/>'],
      ['bell', 'Notification', ['bell', 'notification', 'alert', 'reminder'],
        '<path d="M5.5 7.5a4.5 4.5 0 1 1 9 0c0 4 .9 5 2 6.5h-13c1.1-1.5 2-2.5 2-6.5ZM8.5 16.5a1.6 1.6 0 0 0 3 0"/>'],
    ],
    'Tasks & Docs': [
      ['check-square', 'Tasks', ['task', 'checklist', 'todo', 'issue tracker', 'project management'],
        '<rect x="3" y="3" width="14" height="14" rx="2"/><path d="m6.5 10 2.25 2.25 4.75-4.75"/>'],
      ['kanban', 'Kanban board', ['kanban', 'board', 'sprint', 'backlog'],
        '<rect x="2.5" y="3.5" width="6" height="13" rx="1.4"/><rect x="11.5" y="3.5" width="6" height="8.5" rx="1.4"/><path d="M4.75 7h1.5m7.5 0h1.5"/>'],
      ['file-text', 'Document', ['document', 'docs', 'notes', 'markdown', 'word processor'],
        '<path d="M12 2.5H5.5A1.5 1.5 0 0 0 4 4v12a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 16 16V6.5Zm0 0V7h4M7.5 10.5h5m-5 3h5"/>'],
      ['book', 'Wiki', ['book', 'wiki', 'knowledge base', 'handbook', 'sop', 'documentation'],
        '<path d="M10 5.5C8 3.7 5.5 3.4 2.5 4v11c3-.6 5.5-.3 7.5 1.5 2-1.8 4.5-2.1 7.5-1.5V4c-3-.6-5.5-.3-7.5 1.5Zm0 0v11"/>'],
      ['calendar', 'Calendar', ['calendar', 'event', 'agenda', 'appointment', 'booking'],
        '<rect x="3" y="4.5" width="14" height="12.5" rx="2"/><path d="M6.5 3v3m7-3v3M3 8.5h14M7 12h1m4 0h1"/>'],
      ['ticket', 'Support ticket', ['ticket', 'support', 'helpdesk', 'help desk', 'customer service'],
        '<path d="M2.5 5h15v2.5a2.5 2.5 0 0 0 0 5V15h-15v-2.5a2.5 2.5 0 0 0 0-5Zm10 2.25v.5m0 2v.5m0 2v.5"/>'],
    ],
    'Files & Data': [
      ['table', 'Spreadsheet', ['table', 'spreadsheet', 'sheets', 'workbook', 'grid', 'csv'],
        '<rect x="2.5" y="4" width="15" height="12" rx="1.5"/><path d="M2.5 8h15m-15 4h15M8 4v12"/>'],
      ['folder', 'Folder', ['folder', 'drive', 'file storage', 'filesystem', 'file browser'],
        '<path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h4l2 2h6a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5Z"/>'],
      ['database', 'Database', ['database', 'sql', 'data warehouse', 'warehouse', 'datastore'],
        '<ellipse cx="10" cy="5" rx="6.5" ry="2.5"/><path d="M3.5 5v10c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5V5M3.5 10c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5"/>'],
      ['cloud', 'Cloud storage', ['cloud', 'cloud storage', 'object storage', 'bucket', 'blob storage'],
        '<path d="M6 15.5a3.5 3.5 0 1 1 .5-7 4.8 4.8 0 0 1 9.3 1.1 3 3 0 0 1-.8 5.9Z"/>'],
      ['receipt', 'Billing', ['receipt', 'billing', 'invoice', 'payment', 'subscription', 'accounting'],
        '<path d="M5 3h10v14l-2.5-1.75L10 17l-2.5-1.75L5 17ZM8 7h4m-4 3.5h4"/>'],
      ['users', 'Contacts', ['contacts', 'people', 'users', 'crm', 'customer records', 'directory'],
        '<circle cx="8" cy="6.5" r="2.75"/><path d="M2.5 16v-.8A3.7 3.7 0 0 1 6.2 11.5h3.6a3.7 3.7 0 0 1 3.7 3.7v.8m-.75-12a2.75 2.75 0 0 1 0 5.4m2.4 2.35a3.7 3.7 0 0 1 2.35 3.45v.8"/>'],
    ],
    'Code & Ops': [
      ['git-branch', 'Git branch', ['git', 'branch', 'repository', 'pull request', 'version control'],
        '<circle cx="5.5" cy="4.5" r="1.75"/><circle cx="5.5" cy="15.5" r="1.75"/><circle cx="14.5" cy="5.5" r="1.75"/><path d="M5.5 6.25v7.5m9-6.5V8a3 3 0 0 1-3 3h-2a4 4 0 0 0-4 4"/>'],
      ['terminal', 'Terminal', ['terminal', 'command', 'shell', 'cli', 'console', 'bash'],
        '<rect x="2.5" y="4" width="15" height="12" rx="2"/><path d="m6 7.5 2.5 2.5L6 12.5m5 0h3"/>'],
      ['bug', 'Bug', ['bug', 'exception', 'error tracking', 'crash report', 'debugging'],
        '<rect x="6" y="6" width="8" height="10.5" rx="4"/><path d="m7.5 6.75-2-3m7 3 2-3M6 9H3m3 3.5H2.5m3.8 2.3L4 17m10-8h3m-3 3.5h3.5m-3.8 2.3L16 17m-6-7v3.5"/>'],
      ['server', 'Server', ['server', 'deploy', 'deployment', 'hosting', 'infrastructure', 'compute'],
        '<rect x="3" y="3.5" width="14" height="5" rx="1.4"/><rect x="3" y="11.5" width="14" height="5" rx="1.4"/><path d="M6 6h.1m-.1 8h.1M10 6h4m-4 8h4"/>'],
      ['activity', 'Monitoring', ['activity', 'monitoring', 'uptime', 'metrics', 'observability', 'health check'],
        '<path d="M2 10h4l2.5-5.5 3 11 2.5-5.5h4"/>'],
      ['webhook', 'Webhook', ['webhook', 'api', 'callback', 'http endpoint', 'event delivery'],
        '<path d="M7.4 6.2a2.6 2.6 0 1 1 4.1 2.1l2.8 4.5a2.6 2.6 0 1 0 2.2-.3m-4.2-.6H7.1a2.6 2.6 0 1 0 .2 2.7m-2.7-3.8 2.8-4.6"/><circle cx="10" cy="6.2" r=".85" fill="currentColor" stroke="none"/><circle cx="4.9" cy="14.3" r=".85" fill="currentColor" stroke="none"/><circle cx="15.1" cy="14.3" r=".85" fill="currentColor" stroke="none"/>'],
      ['globe', 'Web', ['globe', 'web', 'scraping', 'scraper', 'crawler', 'website', 'browser'],
        '<circle cx="10" cy="10" r="7.5"/><ellipse cx="10" cy="10" rx="3.25" ry="7.5"/><path d="M2.5 10h15"/>'],
      ['search', 'Search', ['search', 'research', 'lookup', 'discovery', 'indexing'],
        '<circle cx="8.75" cy="8.75" r="5.25"/><path d="m12.5 12.5 4.5 4.5"/>'],
    ],
    'Connectors & General': [
      ['plug', 'Connector', ['plug', 'connector', 'integration', 'mcp'],
        '<path d="M4.5 7h11M7 7V3m6 4V3M6 7v3a4 4 0 0 0 8 0V7m-4 7v3.5"/>'],
      ['layers', 'Integration platform', ['layers', 'aggregator', 'integration platform', 'workflow builder', 'automation platform'],
        '<path d="m10 3 7.5 4-7.5 4-7.5-4Zm-7.5 7.5 7.5 4 7.5-4m-15 3.5 7.5 4 7.5-4"/>'],
      ['zap', 'Automation', ['zap', 'automation', 'trigger', 'workflow', 'action'],
        '<path d="m11.25 2.5-7 9h5l-.5 6 7-9h-5Z"/>'],
      ['bot', 'AI agent', ['bot', 'agent', 'ai', 'assistant', 'llm', 'language model'],
        '<rect x="4" y="6.5" width="12" height="9.5" rx="2.5"/><path d="M10 6.5V4m-7.5 6v2.5m15-2.5v2.5M7.25 10.5h.1m5.3 0h.1"/><circle cx="10" cy="3" r="1" fill="currentColor" stroke="none"/>'],
      ['clock', 'Schedule', ['clock', 'schedule', 'cron', 'timer', 'interval', 'time tracking'],
        '<circle cx="10" cy="10" r="7.5"/><path d="M10 6v4.25l3 1.75"/>'],
      ['flag', 'Milestone', ['flag', 'milestone', 'goal', 'marker', 'checkpoint'],
        '<path d="M4.5 17V3.5c3.75-3 7.25 3 11 0v8c-3.75 3-7.25-3-11 0"/>'],
      ['star', 'Priority', ['star', 'priority', 'favorite', 'bookmark'],
        '<path d="m10 2.5 2.3 4.7 5.2.75-3.75 3.65.9 5.15L10 14.3l-4.65 2.45.9-5.15L2.5 7.95l5.2-.75Z"/>'],
      ['shield', 'Security', ['shield', 'security', 'auth', 'authentication', 'identity', 'access control'],
        '<path d="M10 2.5c2.2 1.45 4.3 2.1 6.5 2.5v4.4c0 3.6-2.4 6.45-6.5 8.1C5.9 15.85 3.5 13 3.5 9.4V5c2.2-.4 4.3-1.05 6.5-2.5Z"/><path d="m7.5 10 1.75 1.75 3.25-3.25"/>'],
      ['building', 'Facilities', ['building', 'facilities', 'property', 'office', 'workplace', 'real estate'],
        '<path d="M3 17h14M5 17V4h10v13m-7-9h.1m3.8 0h.1M8 11h.1m3.8 0h.1M9 17v-3h2v3"/>'],
      ['wrench', 'Maintenance', ['wrench', 'maintenance', 'repair', 'tooling', 'utilities'],
        '<path d="M11.6 3.3a4.6 4.6 0 0 1 4-.8l-2.8 2.8 1.9 1.9 2.8-2.8a4.6 4.6 0 0 1-5.7 5.7L5.3 17a1.65 1.65 0 0 1-2.3-2.3l6.9-6.5a4.6 4.6 0 0 1 1.7-4.9Z"/>'],
    ],
  };

  const CATEGORIES = Object.freeze(Object.keys(groups));
  const ICON_POOL = Object.freeze(CATEGORIES.flatMap(category =>
    groups[category].map(([id, label, keywords, shapes]) =>
      Object.freeze({ id, label, category, keywords: Object.freeze(keywords), svg: svg(shapes) })
    )
  ));
  const ICON_MAP = Object.freeze(Object.assign(
    Object.create(null),
    Object.fromEntries(ICON_POOL.map(icon => [icon.id, icon.svg]))
  ));

  const UI_ICONS = Object.freeze(Object.assign(Object.create(null), {
    settings: svg('<path d="m8.5 2.75-.5 2a5.5 5.5 0 0 0-1.5.85l-2-.55L3 7.65l1.5 1.45a5.4 5.4 0 0 0 0 1.8L3 12.35l1.5 2.6 2-.55a5.5 5.5 0 0 0 1.5.85l.5 2h3l.5-2a5.5 5.5 0 0 0 1.5-.85l2 .55 1.5-2.6-1.5-1.45a5.4 5.4 0 0 0 0-1.8L17 7.65l-1.5-2.6-2 .55A5.5 5.5 0 0 0 12 4.75l-.5-2Z"/><circle cx="10" cy="10" r="2.35"/>'),
    filter: svg('<path d="M3 4.5h14l-5.5 6.25V15l-3 1.5v-5.75Z"/>'),
    refresh: svg('<path d="M16.75 8a7 7 0 0 0-12-2.75L3 7m0-4v4h4m-3.75 5a7 7 0 0 0 12 2.75L17 13m0 4v-4h-4"/>'),
    search: ICON_MAP.search,
    edit: svg('<path d="m4 12.5 8.95-8.95a1.5 1.5 0 0 1 2.12 0l1.38 1.38a1.5 1.5 0 0 1 0 2.12L7.5 16H4Zm7.7-7.7 3.5 3.5"/>'),
    back: svg('<path d="M16.5 10h-13m5-5-5 5 5 5"/>'),
    stop: svg('<rect x="4.5" y="4.5" width="11" height="11" rx="1.75"/>'),
    eye: svg('<path d="M2 10s2.9-5.25 8-5.25S18 10 18 10s-2.9 5.25-8 5.25S2 10 2 10Z"/><circle cx="10" cy="10" r="2.25"/>'),
    'eye-off': svg('<path d="m3 3 14 14M4.8 6.55C3 8 2 10 2 10s2.9 5.25 8 5.25c1.45 0 2.75-.45 3.8-1.05M8 5a8 8 0 0 1 2-.25c5.1 0 8 5.25 8 5.25s-.65 1.2-1.9 2.4m-8.3-3.1a2.25 2.25 0 0 0 2.9 2.9"/>'),
    agent: ICON_MAP.bot,
    folder: ICON_MAP.folder,
    layers: ICON_MAP.layers,
    pin: svg('<path d="M7 3h6m-5 0v5l-2.5 3.5h9L12 8V3m-2 8.5V17"/>'),
    fold: svg('<path d="M4 10h12M10 2.5V7M7.5 5 10 7.5 12.5 5M10 17.5V13m-2.5 2 2.5-2.5 2.5 2.5"/>'),
    unfold: svg('<path d="M4 10h12M10 7V2.5M7.5 5 10 2.5 12.5 5M10 13v4.5M7.5 15l2.5 2.5 2.5-2.5"/>'),
    grip: svg('<path d="M7.5 5h.01M12.5 5h.01M7.5 10h.01M12.5 10h.01M7.5 15h.01M12.5 15h.01" stroke-width="2.2"/>'),
    check: svg('<path d="m4 10 4 4 8-8"/>'),
    x: svg('<path d="m5 5 10 10M15 5 5 15"/>'),
    'chevron-right': svg('<path d="m7.5 5 5 5-5 5"/>'),
    'chevron-down': svg('<path d="m5 7.5 5 5 5-5"/>'),
    warning: svg('<path d="M8.7 4.1a1.5 1.5 0 0 1 2.6 0l6.25 10.8a1.4 1.4 0 0 1-1.2 2.1H3.65a1.4 1.4 0 0 1-1.2-2.1ZM10 8v3m0 2.75h.1"/>'),
    plus: svg('<path d="M10 4v12M4 10h12"/>'),
    sparkle: svg('<path d="m8.5 3 1.7 4.3 4.3 1.7-4.3 1.7L8.5 15l-1.7-4.3L2.5 9l4.3-1.7Zm6 11.5H18m-1.75-1.75v3.5"/>'),
    external: svg('<path d="M11.5 3.5h5v5m0-5-7 7M8 5H5a1.5 1.5 0 0 0-1.5 1.5V15A1.5 1.5 0 0 0 5 16.5h8.5A1.5 1.5 0 0 0 15 15v-3"/>'),
    sliders: svg('<path d="M4 6h6m4 0h2M4 10h2m4 0h6M4 14h8m4 0h0"/><circle cx="12" cy="6" r="1.75"/><circle cx="8" cy="10" r="1.75"/><circle cx="14" cy="14" r="1.75"/>'),
    copy: svg('<rect x="7" y="7" width="9" height="9" rx="1.5"/><path d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7"/>'),
  }));

  // Known services take precedence over generic descriptions in a tool key.
  const aliasesByIcon = {
    mail: ['gmail', 'email', 'outlook', 'proton mail', 'sendgrid'],
    chat: ['teams', 'slack dm', 'telegram', 'whatsapp', 'mattermost', 'google chat'],
    hash: ['slack', 'discord'],
    phone: ['quo', 'openphone', 'open phone', 'twilio voice', 'ringcentral', 'dialpad'],
    sms: ['twilio sms', 'twilio messaging'],
    video: ['zoom', 'google meet', 'googlemeet', 'webex', 'loom'],
    'check-square': ['clickup', 'click up', 'linear', 'jira', 'asana', 'todoist', 'monday com'],
    kanban: ['trello'],
    'file-text': ['notion', 'google docs', 'googledocs', 'onenote', 'evernote'],
    book: ['confluence', 'gitbook', 'outline wiki'],
    calendar: ['google calendar', 'googlecalendar', 'calendly', 'cal com'],
    ticket: ['zendesk', 'intercom', 'freshdesk', 'helpscout', 'help scout'],
    table: ['sheets', 'google sheets', 'googlesheets', 'airtable', 'air table', 'excel', 'smartsheet'],
    folder: ['drive', 'google drive', 'googledrive', 'dropbox', 'box', 'onedrive', 'one drive', 'sharepoint', 'share point'],
    database: ['cubby', 'postgres', 'mysql', 'sqlite', 'mongo', 'redis'],
    cloud: ['s3', 'aws s3', 'cloudflare r2', 'azure blob', 'gcs'],
    receipt: ['stripe', 'quickbooks', 'xero', 'chargebee'],
    users: ['hubspot', 'hub spot', 'salesforce', 'sales force', 'pipedrive', 'zoho crm', 'common room'],
    'git-branch': ['github', 'git hub', 'gitlab', 'git lab', 'bitbucket', 'azure devops'],
    terminal: ['command', 'powershell'],
    bug: ['sentry', 'bugsnag', 'rollbar'],
    server: ['vercel', 'aws', 'netlify', 'kubernetes', 'docker', 'azure'],
    activity: ['datadog', 'data dog', 'grafana', 'prometheus', 'new relic', 'pagerduty'],
    globe: ['firecrawl', 'fire crawl', 'apify', 'playwright', 'browserbase'],
    search: ['brave search', 'tavily', 'perplexity', 'exa', 'elasticsearch'],
    layers: ['composio', 'zapier', 'make com', 'n8n', 'pipedream', 'workato'],
    bot: ['openai', 'open ai', 'anthropic', 'claude', 'ollama'],
    clock: ['cron'],
    shield: ['okta', 'auth0', '1password'],
  };

  function normalize(value) {
    return typeof value === 'string'
      ? value.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
        .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
      : '';
  }

  const aliases = Object.entries(aliasesByIcon)
    .flatMap(([id, names]) => names.map(name => [name, id]))
    .sort(([a], [b]) => b.length - a.length);
  const aliasMap = new Map(aliases);
  const matchesPhrase = (text, phrase) => ` ${text} `.includes(` ${phrase} `);
  const keywordMatchers = ICON_POOL.filter(icon => icon.id !== 'plug').flatMap(icon =>
    [...new Set([icon.id, icon.label, ...icon.keywords].map(normalize))].map(phrase => ({
      phrase,
      id: icon.id,
      score: phrase.split(' ').length * 100 + phrase.length,
    }))
  ).sort((a, b) => b.score - a.score);

  function defaultIconForTool(toolKey, label) {
    const key = normalize(toolKey);
    const name = normalize(label);
    const exactKey = aliasMap.get(key);
    if (exactKey) return exactKey;

    const provider = aliases.find(([alias]) => matchesPhrase(key, alias));
    if (provider) return provider[1];

    const exactLabel = aliasMap.get(name);
    if (exactLabel) return exactLabel;

    const namedProvider = aliases.find(([alias]) => matchesPhrase(name, alias));
    if (namedProvider) return namedProvider[1];

    // Match whole words (including common plurals) and prefer descriptive phrases.
    const withoutMcp = text => text.replace(/\bmcp (?:server|connector|tool)\b/g, ' ');
    const description = withoutMcp(key) + ' / ' + withoutMcp(name);
    const keyword = keywordMatchers.find(({ phrase }) =>
      matchesPhrase(description, phrase) || matchesPhrase(description, phrase + 's')
    );
    return keyword ? keyword.id : 'plug';
  }

  const escapeAttribute = value => value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);

  function renderIcon(id, opts) {
    const { className, size } = opts || {};
    const candidate = typeof size === 'number' || typeof size === 'string' ? Number(size) : NaN;
    const pixels = Number.isFinite(candidate) && candidate > 0 ? candidate : 16;
    const icon = typeof id === 'string' && (ICON_MAP[id] || UI_ICONS[id]) || ICON_MAP.plug;
    const classAttribute = typeof className === 'string' && className
      ? ` class="${escapeAttribute(className)}"`
      : '';

    return icon.replace(
      ' width="16" height="16"',
      () => ` width="${pixels}" height="${pixels}"${classAttribute}`
    );
  }

  const api = Object.freeze({ ICON_POOL, ICON_MAP, UI_ICONS, CATEGORIES, defaultIconForTool, renderIcon });
  if (typeof window !== 'undefined') window.WATCH_ICONS = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
