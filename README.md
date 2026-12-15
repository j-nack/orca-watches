# Watches for Orca

A custom right-sidebar panel and status bar item for [Orca](https://orca.dev) that shows everything your agents are waiting on — powered by a bundled watcher that runs on your Mac.

| Customizable list & linked sessions | Watch detail & formatted card | Tabbed settings & source setup |
| :---: | :---: | :---: |
| ![Watches list with wrapped summaries, metadata, and a labeled session group](docs/watches-list.png) | ![Watch detail with session controls, summary, and a formatted watch card](docs/watches-detail.png) | ![Tabbed Watches settings showing built-in sources and connected Orca connectors](docs/watches-settings.png) |

Screenshots show Watches 0.4.0 with example data.

## Get started

Requires macOS, Orca 1.4.291 or later, and Python 3.9 or later at `/usr/bin/python3`.

In Orca, open **Settings → Plugins → Add plugin → From a Git URL**. Enter `https://github.com/j-nack/orca-watches#v0.4.0` and review the requested access. Check the [Orca listing page](https://orca.dev/plugins/j-nack/orca-watches) for catalog availability.

Open the Watches panel and choose **Settings → Watcher → Install & start watcher**. Enable the tools you want to watch under **Sources**. For an API key, open the tool’s setup, choose **Save API key**, paste the key into the password field, and click **Save** to store it in macOS Keychain.

Email needs no Composio. In Settings → **Sources**, open **Email** and press **Add an inbox**:

- **App password** (Gmail, iCloud, Yahoo, Fastmail, Zoho, your own IMAP server). Make one with your email provider; it is kept in macOS Keychain. Microsoft 365 and Outlook.com do not allow this.
- **Apple Mail on this Mac**, for any account Mail already has, Microsoft 365 included. Mail must be open, and macOS asks once to let Watches control it.

A saved Google sign-in with Gmail access and Gmail connected in Composio also still work. A watch can wait for a reply in a thread (`--account you@x.com --message <Message-ID>`) or for any new mail from a person (`--account you@x.com --from ann@vendor.com`, or `@vendor.com`).

**Google sign-ins already on this Mac** are reused, including the one a Google Workspace MCP server saved (`~/.google_workspace_mcp/credentials/`). Watches reads Google directly, without starting the server or a model, and offers only what the sign-in was granted: Gmail, Sheets, Drive, and **Google Chat** (replies in a space, direct message or thread).

**Any other service with an API:** in Settings → **Sources** press **Add custom connector or key**, then give it a name, an `https` address to watch and its key. Watches only reads that address and keeps the key in macOS Keychain. Quo and Cubby are listed only once you have set them up.

Press **Hide** on any tool you do not use; it moves to **Hidden** at the bottom and keeps its watch and account choices. Hiding is only visual: a hidden source that is still ticked keeps watching, so untick **Still watching** in the Hidden list (or tick it off before hiding) to stop it. Showing it again restores the row with those choices intact. Your choices, list display settings, and preferences are also copied to `panel-settings.json` in the watch folder, so a reinstall starts where you left off. Testing the Sheets connection uses a spreadsheet from one of your existing Sheets watches. The optional Cubby integration needs a read-only API key and the API address provided by Cubby. Set the address as `cubby_api_base` in `~/.watch/config.json`.

The watcher checks every five minutes while your Mac is awake. If you configure Healthchecks.io, choose an alert destination you monitor. When it reports a missed check-in, check that the Mac is awake and the watcher is running, then run **Test all sources** under **Settings → Watcher**.

## Features

- **Glanceable, customizable list with smart grouping.** Rows show a wrapping title, a short Waiting/What changed sentence, and selected metadata fields; open the sliders button beside search to choose Comfortable or Compact density, title lines, which fields appear (waiting line, times, repo, source), and whether same-session watches are grouped. Status colors are shared across Waiting, Changed, and Ended: the tool icon sits in a status-tinted tile — blue for healthy Waiting, green for Changed, amber for an expired/Given-up watch, red (with a warning icon) when a watch cannot read its tool, and neutral gray for stopped/other Ended watches. Same-session groups have a labeled, collapsible header and a count badge. Custom SVG tool icons (38-icon public pool, customizable per tool) and **Group by repo** remain available.
- **Short summaries with Primary + Backup models.** Each watch gets a short title, a one-line "waiting for", what changed, and up to four "when it fires" bullets. Pick any model connected in your Orca (**frontier models listed first** — Claude, Codex, Gemini, Grok — followed by other connected models, custom commands, or off) plus a **Backup model** that runs automatically if the primary fails or hits a usage limit.
- **Inline rename that teaches future summaries.** Click the pencil beside a title to give it your own name; recent renames guide future summary titles automatically.
- **Watchable tools & connectors Settings.** Settings is organized into Sources, Notifications, Models & agents, Display, and Watcher tabs; edits auto-save with a sticky Saving / All changes saved status, invalid fields stay unsaved with an inline error, and leaving with unsaved changes asks first. GitHub appears as a built-in source whenever `gh` CLI has a login on this Mac — no key is copied — and watches issues/pull requests for comments, reviews, review comments, state/label/assignee changes, and CI checks (`--source github --repo owner/name --issue N`). Built-in sources and MCP servers have separate Select all/Clear all controls, each group keeps its own Hidden section, and sources that need setup or are online-only cannot be enabled accidentally. Scans, custom connectors, alerts, and the watcher diagnostic report live in the tab where they belong. Each tool's SVG icon is customizable.
- **Guided card editing & formatted markdown.** Click **Edit** right in the detail action bar to tweak key sections (*Waiting for*, *When it changes*, *Do without asking*, *Give up*) in a guided form, switch to raw markdown, or launch **Revise with agent** — validated through `watch.py edit-card`. Both the Card and Write-up drawers render formatted markdown.
- **Customizable status bar.** Choose between *Neutral + highlight unread & errors* (default), *Always neutral*, or *Full color*, pick your display format (*Full*, *Compact*, *Count only*, or *Hidden*), and clear unread `· N new` counts automatically when you open the **Changed** tab.
- **Open session.** Jumps straight to the terminal or agent conversation that started the watch (preferring the watch's own conversation `session_id`), falling back to its workspace.
- **Conversation ownership.** A watch returns to the conversation that started it, including when Orca puts it to sleep. Use **Switch session** to move a watch deliberately or to reconnect an older watch whose original conversation cannot be verified.
- **Self-contained background watcher.** Bundles the Python watch engine (`engine/`) and agent instructions (`INSTRUCTIONS.md`) directly inside the plugin. New users click **Install & start watcher** in Settings to install the 5-minute background daemon into `~/.watch` (existing `~/.claude/watch` setups continue working automatically with zero downtime) and run **Test all sources** anytime.
- **Flexible alerts & owner identity.** Zero-config **macOS desktop notifications** work out of the box. Optionally connect a **Slack Bot** (DM + alerts channel + Watch Reader token), route alerts to **Quo, iMessage, Pushover, Discord, or any custom command/webhook**, or add an optional **Healthchecks.io dead-man's-switch** — each with a 1-click **Test** button. Set your own email addresses and Slack user ID so your own messages never trigger a watch.
- **Closed-session write-ups & Orca session wake.** Automatically reopens sleeping Orca sessions when a watch fires. For closed sessions, pick any Orca-connected model (Claude, Codex, Gemini, OpenCode, Grok) with a backup model for automatic failover.
- **Abbreviations modal.** Manage long abbreviation lists cleanly in a dedicated modal with separate *Full phrase* and *Short* fields, live search, inline editing, and CSV import/export.

## Known limitations

- **Read-only connector cross-checks in closed-session write-ups:** When a watch fires while its session is closed, Claude CLI can cross-check your read-only MCP connectors (`pickup_tools.json`) during the write-up. Non-Claude CLIs (Codex, Gemini, OpenCode, Grok) run in read-only mode using the watch card and detected change without MCP connector cross-checks until those CLIs expose matching read-only connector allowlists.
- **Background MCP polling:** Direct API pollers (Email, ClickUp, Quo, Slack, Google Chat, Sheets, Drive, Composio, and your own API connectors) are 100% agent-agnostic and spend zero AI tokens. Generic `--source mcp` background polling currently reads local `stdio` servers from `~/.claude.json` / `.mcp.json`.

## How it works

`src/worker.ts` manages the bundled Python engine (`engine/watch.py`), reads `~/.watch` (falling back automatically to `~/.claude/watch` if present), enriches each watch with live Orca workspace and session metadata (`src/logic.ts`), discovers connected Orca MCP servers, Composio apps, and models, and serves the custom Orca frame (`panel/index.html`, `panel/app.js`, `panel/styles.css`, `panel/icons.js`). It never sends watch baselines to the panel and stores all API keys in macOS Keychain (`orca-watches`, with automatic fallback to legacy `vaulta-watch`).

## Develop

```sh
orca plugin test .          # worker and logic tests (machine mocked out)
node tests/panel-smoke.mjs  # real panel HTML/CSS/JS driven in headless Chrome (needs Google Chrome or CHROME_BIN)
orca plugin validate .      # validate manifest and capabilities
npx -p typescript@5 tsc -p . --noEmit
orca plugin dev load .      # needs --approve <fingerprint> on first load or capability changes
```
