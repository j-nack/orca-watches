# Watches for Orca

**Stop polling your agents.** Watches is a right-sidebar panel and status bar item for [Orca](https://orca.dev) that keeps track of everything your agents are waiting on — replies, reviews, status moves, file changes, CI results — and wakes the conversation when something changes.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.12.1-111827.svg)](https://github.com/j-nack/orca-watches/tree/v0.12.1)
![Platform](https://img.shields.io/badge/platform-macOS-lightgrey.svg)
![Orca](https://img.shields.io/badge/Orca-%E2%89%A51.4.291-6b7280.svg)

<p align="center">
  <img src="docs/watches-list.png" width="32%" alt="Watches list with pinned watches on top, then bots by folder, then workspaces" />
  <img src="docs/watches-detail.png" width="32%" alt="Watch detail with session controls, how the watch tells you, and its card" />
  <img src="docs/watches-alerts.png" width="32%" alt="Alerts settings with the usual alert level and the notification channels" />
</p>
<p align="center"><sub>List · detail · alerts — Watches 0.12.1 with example data.</sub></p>

**Contents:** [Why Watches](#why-watches) · [Requirements](#requirements) · [Install](#install) · [Quick start](#quick-start) · [Watchable sources](#watchable-sources) · [Settings](#settings) · [Features](#features) · [How it works](#how-it-works) · [Privacy & security](#privacy--security) · [Troubleshooting](#troubleshooting) · [Develop](#develop) · [Known limitations](#known-limitations) · [License](#license)

## Why Watches

- **No token burn while waiting.** A bundled Python watcher checks your sources every five minutes on this Mac; your agent only runs when something actually changes or a write-up is needed.
- **Works with the agents you already use.** Any agent in Orca can create a watch, and an Orca chat is woken when its watch fires. No agent-specific glue.
- **One place to see what is pending.** Waiting, Changed, and Ended watches live in the sidebar and status bar. Pin the ones you care about most, and group the rest by bot folder, repo, or workspace.
- **Your credentials stay yours.** API keys live in macOS Keychain. GitHub uses your existing `gh` login. Google reuses sign-ins already saved on this Mac.

## Requirements

| Requirement | Notes |
| --- | --- |
| **macOS** | Uses Keychain, Apple Mail (optional), and `launchd` for the background watcher. |
| **Orca 1.4.291+** | The plugin declares this minimum in `orca-plugin.json`. |
| **Python 3.9+** | `/usr/bin/python3`; the watcher engine is bundled and uses the standard library only. |
| **GitHub CLI (optional)** | `gh auth login` makes GitHub a ready built-in source. No token is copied. |
| **Agent CLIs (optional)** | Models connected in Orca power summaries, write-ups, and agent actions. |

## Install

1. In Orca, open **Settings → Plugins → Add plugin → From a Git URL**.
2. Enter:
   ```text
   https://github.com/j-nack/orca-watches#v0.13.0
   ```
3. Review the requested access and approve the plugin.
4. The [Orca plugin listing](https://orca.dev/plugins/j-nack/orca-watches) shows catalog availability.

To update later: **Settings → Plugins → Watches → Update**, or run:

```sh
orca plugin update j-nack.watches
```

An install from a version tag, like the one above, moves to the newest version tag. **Upgrading from 0.12 or earlier?**

- In **Settings → Watcher**, reinstall the background watcher. This moves it to its new name (`com.j-nack.orca-watches`), removes the old job (`com.orca.watches` or `com.vaulta.watch`), and replaces local changes to the watcher code.
- API keys now come only from this plugin's own Keychain items or environment variables. A key kept in `~/.claude/secrets.env`, or a Slack token in the Keychain item `slack` / `alert-bot`, is no longer read: save it again in **Settings**.
- A watch started in an Orca **terminal** no longer reopens that session by itself. You get the write-up and the notice, and **Open session** brings it back. Chats are still woken.

## Uninstall

The background watcher is a macOS job of its own, so it keeps running after the plugin is disabled or removed. Remove it first:

1. In **Settings → Watcher**, click **Uninstall watcher**. This stops the job and deletes `~/Library/LaunchAgents/com.j-nack.orca-watches.plist`.
2. Remove the plugin in **Settings → Plugins**.
3. To delete your watches, cards, logs and settings backup too, delete `~/.watch` (or `~/.claude/watch` on an older install). The settings backup is `panel-settings.json` in that folder.
4. Saved keys are in Keychain Access under `orca-watches` (and `vaulta-watch` on an older install).

If the plugin is already gone, run this in Terminal:

```sh
launchctl unload ~/Library/LaunchAgents/com.j-nack.orca-watches.plist
rm ~/Library/LaunchAgents/com.j-nack.orca-watches.plist
```

## Quick start

1. Open the **Watches** panel from the bell icon in Orca's right sidebar, the status bar item, or the command palette (**Watches: show the panel**).
2. Open **Settings → Watcher** and click **Install & start watcher**. This copies the watcher to `~/.watch/bin` and adds a macOS background job, `~/Library/LaunchAgents/com.j-nack.orca-watches.plist`, that runs every five minutes. Nothing is installed until you click it; starting a watch without it says that the watcher is off.
3. Open **Settings → Sources** and enable the tools you use. Add an email inbox, save an API key, or connect a service in Orca; **Test all sources** verifies credentials and connectivity.
4. Ask an agent to watch something — for example, *“Watch the vendor email thread for a reply and let me know.”* The agent proposes a watch card, starts the watch, and is woken when it fires.
5. Decide how loud it should be under **Settings → Alerts → When a watch fires, tell me**. The default, **When needed**, stays silent while a chat handles the change.

The watcher checks every five minutes while your Mac is awake. A watch can also be resumed in a new conversation: it remembers the session that started it. Use **Switch session** only when you want to move it deliberately.

## Texts for urgent watches

No default sends texts. Choose **When needed** for decisions and unhandled changes, **Always, no texts** for every change, or **Panel only** to read changes in Watches. Problems reading a source still raise a non-text alert.

1. Sign in to Messages on the Mac that checks your watches. In **Settings → Alerts → Text messages**, enter an iMessage phone number with country code or an Apple Account email. Saving sends nothing. **Review test** shows the destination before you send.
2. On a time-sensitive watch, choose **How it tells you → Text when it fires**. For example, a contractor may need a gate code before leaving the site. Your agent can suggest this option when proposing the watch. You decide whether to use it.
3. To stop texts for that watch, choose **Use my default**. Follow-ups, reports, retries of reports and expiration notices do not request a text.

An older **Every time** default keeps its frequency without texts. A watch individually set to **Every time** retains its opt-in. **Advanced alerts** supports a custom text service and a separate non-text fallback when Slack is unavailable. Keep texting scripts in the text service field. Watches recognizes common legacy phone scripts by name but cannot determine what an arbitrary script sends.

## Watchable sources

Watches ships direct, agent-agnostic pollers for the services below, and can also use connectors discovered in Orca.

| Source | How it authenticates | What it can watch |
| --- | --- | --- |
| **Email** | App password in Keychain (Gmail, iCloud, Yahoo, Fastmail, Zoho, IMAP), Apple Mail on this Mac, saved Google sign-in, or Composio Gmail | Replies in a thread, or new mail from a person/domain. Microsoft 365/Outlook.com need Apple Mail (app passwords are not supported). |
| **ClickUp** | ClickUp API key in Keychain | Task comments, status moves, assignees, due dates, description edits, archive state |
| **GitHub** | Existing `gh` CLI login (read-only API; no token copied) | Issue/PR comments, reviews, review comments, state/labels/assignees/requested reviewers, merge/draft changes, CI checks |
| **Slack** | Saved Watch Reader or Alert Bot token | Private channels and threads, replies from teammates (own and bot messages ignored by default) |
| **Google Sheets, Drive, Chat** | Saved Google sign-in already on this Mac (for example from a Google Workspace MCP server) | Sheet/range edits, Drive folder/file changes, Google Chat replies in a space or thread |
| **CLI / Script** | None | Output of a read-only local command or script |
| **Quo, Cubby** | Direct API key in Keychain (Cubby also needs its API address) | Quo conversations/new contacts; Cubby leases, customers, leads, and tasks |
| **Composio & local MCP servers** | Existing Orca MCP servers/aggregators | Local `stdio` MCP tools can be background-polled; Composio exposes its connected accounts. Online-only HTTP connectors are for agent sessions only. |
| **Custom API connector / key** | HTTPS address + API key in Keychain, or key-only for scripts | Any read-only JSON endpoint: fires when the answer changes. Keys are never handed to an agent. |

### GitHub via the `gh` CLI

If `gh` is installed on this Mac, GitHub appears as a built-in source and shows **Ready** with your GitHub CLI account when you are logged in. Watches reads the API through the CLI login; it never copies or stores the token.

```sh
gh auth status          # see the active account
gh auth login           # sign in if needed
```

Agents start a watch with:

```sh
watch.py start --source github --repo OWNER/NAME --issue 42 --rule any --card "<card-file>"
```

`--issue` accepts an issue or pull-request number. `--rule` can be `any`, `status`, `comment`, `review`, or `checks`.

### Email

Email needs no Composio. In **Settings → Sources**, open **Email** and click **Add an inbox**:

- **App password** — works with Gmail, iCloud, Yahoo, Fastmail, Zoho, and most IMAP servers. The password is stored in macOS Keychain.
- **Apple Mail on this Mac** — works with any account Mail already has, including Microsoft 365 and Outlook.com. Mail must be open, and macOS asks once to let Watches control it.

A watch can wait for a reply in a thread (`--account you@x.com --message <Message-ID>`) or for any new mail from a person (`--account you@x.com --from ann@vendor.com`, or `@vendor.com`).

### Custom connectors

In **Settings → Sources**, click **Add custom connector or key**:

- Pick a supported built-in service (Composio, Quo, Cubby) to save its key into Keychain.
- Or define a custom HTTPS endpoint and key. Watches makes read-only GET requests and fires when the response changes.
- Leave the address empty to save a key only, for agents and scripts to reference by Keychain key name.

## Settings

Settings has five tabs. Changes auto-save; the sticky bar shows **Saving…**, **All changes saved**, or **Not saved — fix highlighted field**. Invalid JSON fields stay unsaved with an inline error, and leaving with unsaved edits asks first.

| Tab | What lives there |
| --- | --- |
| **Sources** | Built-in sources, hidden sources, connected Orca MCP servers/aggregators, inboxes, API keys, custom connectors, and icons. **Hide** keeps a source's settings and stays under its own group; a hidden source that is still ticked keeps watching. |
| **Alerts** | How loudly a watch tells you by default, macOS desktop notifications, Slack Bot tokens and IDs, phone/SMS/custom alert command, Healthchecks.io heartbeat, your email addresses, and default Google sign-in |
| **Models** | Primary and backup summary models, closed-session write-up models, and the agent used for **Revise with agent** / **Guided setup** |
| **Display** | Status bar display format, plus the abbreviations manager with search, inline editing, and CSV import/export |
| **Watcher** | Background watcher state, install/restart/uninstall, watch-folder paths, and **Test all sources** with a copyable diagnostic report |

<p align="center">
  <img src="docs/watches-settings.png" width="45%" alt="Sources settings showing built-in sources and connectors found in Orca" />
</p>

List rows are customizable too: use the sliders button beside **Search watches** to choose **Comfortable** or **Compact** density, title lines, which metadata fields appear, and whether watches from the same bot or workspace are kept together. Each group has one heading that folds, with a count, however many conversations started its watches. A repo or bot name is shown once, as the heading, and not repeated on the rows under it.

Watches uses Orca's compact, monochrome visual language: neutral icon tiles, grayscale checkboxes, quiet borders, and no status colors. State is carried by wording and glyphs instead — `checked`, `changed`, `gave up`, `stopped`, and a warning triangle when a watch cannot read its tool — so it stays readable in light and dark themes without competing with Orca's own accents. The status bar item stays neutral too.

## Features

- **Glanceable list with smart grouping.** Compact monochrome rows that match Orca's chrome: wrapped titles, short summaries, selected metadata, search, filters, sort, and one folding group per bot or workspace.
- **Pinned watches.** Pin as many as you like with the pin on a row or in its detail view. They stay on top in your own order, outside the sort and grouping; drag them (or use the arrow keys on the handle) to reorder.
- **Bots apart from workspaces.** Under **Sort and filter → Group**, choose **Bots by folder, then workspaces** to see your bots under the same folders as in Orca's sidebar, then bots in no folder, then workspaces. Every heading folds, and **Fold all** beside the search box leaves only the names and counts.
- **The same in every window.** Pins, folded headings, sort, grouping, hidden watches and list display follow you between Orca windows as you change them. The tab, search, filters and open watch stay with each window.
- **Short summaries with primary + backup models.** Titles lead with a company, site or project and the topic. The line below shows the contact and expected change, or the action you need to take. Both Compact and Comfortable respect your title and summary choices. The watch's own page shows “Waiting for” in the full words of its card. Pick any model connected in Orca, a model running on your Mac (Ollama, LM Studio or llama.cpp), a custom command, or off; a backup model takes over if the primary fails or hits a limit. Each model is listed once, grouped by provider, and OpenRouter is cut to the models you have set up in OpenCode. With a llama.cpp model server, a model that wasn’t already in memory is unloaded again as soon as the summaries are written.
- **Rename and teach.** Give a watch your own title with the pencil; recent renames guide future summary titles.
- **Guided card editing.** Edit watch cards in a guided form, switch to raw markdown, or launch **Revise with agent** — validated through `watch.py edit-card`.
- **Alerts by watch.** Choose a default in **Settings → Alerts**. Texts require a configured service and a specific watch set to **Text when it fires**.
- **Flexible alerts.** macOS notifications work out of the box. Optionally connect Slack Bot alerts, phone/SMS or any custom command/webhook (Quo, iMessage, Pushover, Discord, scripts), or a Healthchecks.io dead-man's switch — each with a **Test** button.
- **Closed-session write-ups and wake.** When a watch fires, the chat in Orca's chat pane that started it is sent one fixed line with Orca's own `orca agent send`. That wakes it in its own conversation, with the model and permission mode the chat keeps. A chat that is mid-turn or waiting on a person is never sent to; the watcher tries again every 5 minutes (for up to an hour mid-turn, 20 minutes when it waits on a person; a due follow-up is not retried) and then falls back to the write-up. A watch started in an Orca terminal, or whose chat was closed, gets a read-only write-up and a notice; **Open session** brings a terminal session back. No background task runs inside a chat, and a waiter in any other session ends itself after 110 minutes; the watcher carries on, so nothing needs restarting. After a Mac restart the wake opens Orca if it is not running (it does not take the foreground), waits for it, and tries again on each sweep for 20 minutes before falling back to the write-up. For closed sessions, pick a write-up model and backup model for automatic failover.
- **Restart and downtime notes.** The watcher records when it last ran. When a sweep runs after a long silence (a restart, a shutdown, a long sleep), every watch that fires on that catch-up says so: "this Mac was not checking watches from … to … (41 hours); it restarted at …", in the write-up and the notice. Changes made while nobody was checking are still found, because each watch compares against its saved baseline.
- **Customizable status bar.** Choose Full, Compact, Count, or Hidden display. Unread `· N new` counts clear when you open **Changed**.
- **Abbreviations.** Keep long terms short everywhere in titles and summaries with a searchable editor and CSV import/export.
- **Portable choices.** Ticks, hidden sources, icons, renames, pins, sort, grouping, list display settings, preferences, and added connectors are backed up to `panel-settings.json` in the watch folder so a reinstall starts where you left off.

## How it works

```text
Agent → watch.py start → ~/.watch/watches/<id>.json
                              │
                    watcher sweep every 5 min
                              │
                 changed? → wake chat or write-up
                              │
Orca plugin worker ── panel UI, status bar, summaries, settings
```

- `engine/watch.py` is the bundled Python engine. It stores watches, checks sources, and records snapshots so changes made while nobody was looking are not lost.
- `src/worker.ts` runs in Orca's trusted worker process: it serves the panel, manages the status bar and session links, installs, restarts and uninstalls the watcher, discovers MCP servers and models, and stores settings.
- `panel/` is the custom Orca sidebar UI: the list, detail view, and tabbed settings panel.
- `INSTRUCTIONS.md` is the agent guide bundled with the plugin. It tells agents how to check the user's enabled sources, propose a watch card, and continue a watch in the conversation that owns it.

Direct API pollers spend zero AI tokens while checking; models are involved only when a watch needs a summary, a write-up, or an agent action.

## Privacy & security

- **No telemetry or hosted backend.** The plugin talks only to the sources and notification endpoints you configure, the model or agent CLIs you select, and Orca on this Mac. To list local models it asks `127.0.0.1` (ports 11434, 1234, 8080, and any local port set up in Pi) which models are running.
- **Keys stay in macOS Keychain.** Saved under `orca-watches` (with a legacy `vaulta-watch` fallback while older installs exist), or taken from environment variables of the same name. No other Keychain item or key file is read. They are never written to config, logs, or watch snapshots and are never sent to agents.
- **Reuse existing sign-ins without copying them.** GitHub uses the active `gh` CLI login; Google sign-ins are read from the local credentials already saved on this Mac. Watches only offers the Google services the sign-in was granted.
- **Files outside the watch folder that Watches reads**, all on this Mac and never changed:

  | Path | Why |
  | --- | --- |
  | `~/.config/workspace-mcp/credentials/`, `~/.google_workspace_mcp/credentials/` | Google sign-ins you already saved, for Gmail, Sheets, Drive and Chat watches |
  | `~/.claude.json`, and `.mcp.json` in a watch's folder | Which local MCP servers exist, for `--source mcp` watches |
  | `~/.gemini/.env`, `~/.gemini/settings.json`, `~/.gemini/oauth_creds.json` | Only whether Gemini CLI is signed in, to offer its models |
  | `~/.config/opencode/opencode.json` | Which OpenRouter models you set up |
  | `~/.pi/agent/models.json` | Local model servers set up in Pi |
  | `~/Library/Application Support/orca/orca-profile-index.json` and `profiles/*/profile-state.db` beside it | Bot folder names only (see below) |

- **One background job, only when you ask.** `com.j-nack.orca-watches` in `~/Library/LaunchAgents` runs `~/.watch/bin/watch.py sweep` every five minutes. See [Uninstall](#uninstall).
- **Orca is reached only through its public CLI and plugin API.** Watches never uses Orca's private runtime connection and never passes a flag that skips permission prompts.
- **Watch data stays local.** Records, cards, logs, and the settings backup live in `~/.watch` (or legacy `~/.claude/watch`). Watch baselines are never sent to the panel.
- **Bot folders are read from Orca's own saved state.** Orca has no plugin call for them yet, so Watches reads that single field from Orca's local state file, read-only, and only when one of your watches belongs to a bot. Without it, bots are listed without folders.
- **Requested Orca access.** The manifest asks for `storage:own`, `settings:own`, workspace read/write, agent read/launch, and history read. In practice this lets Watches store its own data, list and open workspaces, focus the session that owns a watch, resume/launch agents for session actions and guided setup, and match watches to past session metadata — not read conversation contents.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| **Watcher says Not installed / Stopped** | Open **Settings → Watcher → Install & start watcher** and check that your Mac is awake. |
| **GitHub shows Needs setup** | Install GitHub CLI and run `gh auth login`; confirm with `gh auth status`. GitHub is read through the active CLI account. |
| **A source says Needs setup or cannot read its tool** | Open **Settings → Watcher → Test all sources**, then fix the key, inbox, or sign-in shown in the report. |
| **Email inbox will not add** | Microsoft 365/Outlook.com require **Apple Mail on this Mac**; keep Mail open. Other providers work with an app password. |
| **Summaries are missing or wrong model** | Open **Settings → Models** and choose a connected primary/backup model, a custom command, or Off. |
| **Missed Healthchecks.io check-in** | Make sure the Mac is awake and the watcher is running, then run **Test all sources** under **Settings → Watcher**. |
| **Watches stop while the Mac restarts** | The watcher is a login item, so nothing runs while a FileVault Mac waits at its unlock screen. Turn off automatic macOS update installs (or restart with `sudo fdesetup authrestart`), and give the Healthchecks.io check a short grace (`watch.py setup-health --grace 600`) so a silent Mac is noticed within about 25 minutes. |
| **A watch fired but its chat was not woken after a restart** | Orca must be running to take the message. The wake opens it, but you can turn that off with `"orca_autostart": false` in `config.json`, or change the wait with `"orca_wait_minutes"` (default 20). `"gap_minutes"` sets how long a silence counts as downtime (default 20). |
| **Watch UI looks stale after an update** | Reopen the Watches panel or restart Orca. |

## Develop

```sh
orca plugin test .          # worker and logic tests (machine mocked out)
node tests/panel-smoke.mjs  # real panel HTML/CSS/JS driven in headless Chrome (needs Google Chrome or CHROME_BIN)
node tests/panel-layout.mjs # nothing cut off at any panel width
node tests/readme-shots.mjs # redraw the README screenshots from the real panel
python3 -m unittest discover -s tests -p 'test_*.py'
orca plugin validate .      # validate manifest and capabilities
npx -p typescript@5 tsc -p . --noEmit
orca plugin dev load .      # needs --approve <fingerprint> on first load or capability changes
```

Project layout:

| Path | Purpose |
| --- | --- |
| [`engine/`](engine) | Bundled Python watcher, source pollers, and setup helpers |
| [`src/`](src) | Orca worker, protocol, shared logic, and worker tests |
| [`panel/`](panel) | Sidebar HTML/CSS/JS and icon set |
| [`tests/`](tests) | Engine regression tests, the browser panel checks, and the README screenshot script |
| [`docs/`](docs) | README screenshots |
| [`INSTRUCTIONS.md`](INSTRUCTIONS.md) | Instructions loaded by agents using Watches |

Contributions and bug reports are welcome — open an issue or pull request on [GitHub](https://github.com/j-nack/orca-watches). For release or plugin behavior details, see the [Orca plugin docs](https://orca.dev).

## Known limitations

- **macOS only.** Background checks run every five minutes while the Mac is awake, not on a server.
- **Read-only connector cross-checks in closed-session write-ups:** When a watch fires while its session is closed, Claude CLI can cross-check read-only MCP connectors (`pickup_tools.json`) during the write-up. Non-Claude CLIs (Codex, Gemini, OpenCode, Grok) use the watch card and detected change without MCP connector cross-checks until those CLIs expose matching read-only allowlists.
- **Background MCP polling:** Direct API pollers (Email, ClickUp, GitHub, Quo, Slack, Google Chat, Sheets, Drive, Composio, and custom API connectors) are agent-agnostic and spend zero AI tokens. Generic `--source mcp` background polling reads local `stdio` servers from `~/.claude.json` / `.mcp.json`; online-only HTTP connectors are for agent sessions only.
- **No cloud sync between Macs.** Settings backup is local to the watch folder on this Mac.

## License

[MIT](LICENSE) © Josh Nackenson
