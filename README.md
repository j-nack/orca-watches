# Watches for Orca

Your agent asked someone a question, and now it has to wait. Watches does the waiting. It checks your email, pull request, task or file every few minutes, without using AI, and wakes the [Orca](https://orca.dev) chat when something changes. A panel in Orca's right sidebar shows everything your agents are waiting on.

Mac only. Checking happens on your Mac, so it pauses while the Mac is asleep or off, and catches up afterwards.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.14.0-111827.svg)](https://github.com/j-nack/orca-watches/tree/v0.14.0)
![Platform](https://img.shields.io/badge/platform-macOS-lightgrey.svg)
![Orca](https://img.shields.io/badge/Orca-%E2%89%A51.4.291-6b7280.svg)

<p align="center">
  <img src="docs/watches-list.png" width="32%" alt="The list: pinned watches first, then bots by folder" />
  <img src="docs/watches-detail.png" width="32%" alt="One watch: what it waits for, what happens then, and how it tells you" />
  <img src="docs/watches-setup.png" width="32%" alt="The first-run steps: turn on the background watcher, connect something, ask an agent" />
</p>
<p align="center"><sub>The list (grouped by bot folder), one watch, and the first-run steps. Watches 0.14.0 with example data.</sub></p>

## What you need

| | |
| --- | --- |
| **macOS and Orca 1.4.291 or newer** | |
| **Python 3.9 or newer** | Comes with Apple's free Command Line Tools. If they are missing, the panel offers to get them from Apple. |
| **An AI agent or model** (recommended) | Writes the short summaries and write-ups: Claude, Codex, Antigravity, Gemini, OpenCode, Grok, Pi, a model running on your Mac, or your own command. Choose in **Models**. Watching works without any. |
| **GitHub CLI** (optional) | Only for watching GitHub. Sign in once with `gh auth login`. |

## Install

1. In Orca, open **Settings → Plugins → Add plugin → From a Git URL**.
2. Paste `https://github.com/j-nack/orca-watches#v0.14.0`.
3. Review the access it asks for, and approve it. [What it reads and why](#privacy-and-security).

To update later, open **Settings → Plugins → Watches → Update** in Orca, or run `orca plugin update j-nack.watches`. If the panel then says "Watches was updated", click **Update watcher**.

## Quick start

From here on, **Watches settings** means the gear in the Watches panel, not Orca's own settings.

1. **Open the panel.** Click the bell in Orca's right sidebar. The first time, it shows these same steps.
2. **Turn on the background watcher.** Click **Turn on**. This adds a macOS background job that checks every 5 minutes, even when Orca is closed. Nothing is installed or checked until you click it.
3. **Connect something to watch.** Click **Add email inbox**, or **Other sources** for GitHub, ClickUp, Slack and more.
4. **Ask an agent.** Click **Copy request**, paste it into an Orca chat and fill in the name. The request also tells the agent where the Watches instructions are, because agents don't know about Watches until you tell them. To skip that every time, add this to your agent's standing instructions:

   > To wait for something, use the Watches plugin: read `~/.watch/bin/INSTRUCTIONS.md` first.

5. **Approve the card.** The agent shows a short card: what it waits for, what it will do then, and when to give up. Once you agree, the watch appears under **Waiting**. It ends after 14 days unless the card says otherwise.

If you installed Watches long ago, your folder may be `~/.claude/watch` instead of `~/.watch`. The panel uses whichever you have.

## What happens when a watch fires

"Fires" means the thing you were waiting on changed. Most sources are checked every 5 minutes, Cubby every 10 and scripts every 15. The first change ends the watch.

- **Started in an Orca chat:** the chat is woken and carries on with the card. If it is in the middle of something, Watches tries again every 5 minutes for up to an hour. If it is waiting for an answer from you, it tries for 20 minutes.
- **Started in an Orca terminal:** the agent can catch the change itself for about the first two hours. After that, a terminal can't be woken.
- **Nobody could take it:** the model you chose writes a short note on what changed and what to do next, and you get a notice. Open the watch and read **Write-up**.

Everything that fired is under **Changed** for 7 days, with what became of it: *Handled by the chat*, *Chat asked you something*, *Write-up ready*, *No word from the chat*.

By default you hear about it only **when needed**: the chat needs you, stops without finishing, or can't be reached.

## Why didn't it wake anything?

1. **Is there a line at the top of the panel?** "The background watcher is off" means nothing is being checked. Click **Turn on**.
2. **Is the watch still under Waiting?** Then no change was found yet. Your own replies don't count. If it says **Can't check**, open it and click **Open Sources** to fix the sign-in.
3. **Is it under Changed?** Then it fired. Open it to see what became of it. If the chat was not woken, the reason is there.
4. **Does it say "Ended, not checked"?** The source could not be read at the end, so something may have been missed. Look for the reply yourself.
5. **Was it started in a terminal?** Only chats can be woken. To move it, open the watch, click **Switch session** (the arrow icon) and pick a chat.
6. **Is waking on?** In Watches settings → **Alerts**, **Wake the Orca chat that owns a watch when it fires** should be ticked.

## Stop getting notices

- **From one watch:** open it and set **How it tells you** to **Panel only**. It keeps watching.
- **From all watches:** in Watches settings → **Alerts**, set **When something changes, tell me** to **Panel only**. A watch with its own setting keeps it. You still hear if a watch stops working.
- **End a watch:** open it and click the square **Stop watching** icon. The crossed-out eye only hides it; it keeps checking.
- **Stop everything:** in Watches settings → **Watcher**, click **Uninstall watcher**. Your watches are kept.

Texts are off unless you set up **Text messages** in **Alerts** and also choose **Text when it fires** on that one watch. To stop them, set the watch back to **Use my default**.

## What it can watch

| Source | How it signs in | What it can watch |
| --- | --- | --- |
| **Email** | An app password (Gmail, iCloud, Yahoo, AOL, Fastmail, Zoho, most others), or the Mail app on this Mac (needed for Outlook and Microsoft 365) | A reply in a thread, or new mail from a person or company |
| **GitHub** | Your GitHub CLI login | Comments, reviews, checks, labels, assignees and merges on an issue or pull request |
| **ClickUp** | API key | Comments, status, assignees, due dates and description of a task |
| **Slack** | Your own Slack app's token | Replies in a channel or thread |
| **Google Sheets, Drive, Chat** | A Google sign-in already saved on this Mac by a Google Workspace MCP server | Changes to a sheet, file or folder; replies in Chat |
| **CLI / Script** | None | The output of a read-only command |
| **Your own API** | HTTPS address and key | Any read-only JSON address, when its answer changes |
| **Composio and MCP servers on this Mac** | As set up in Orca or Claude Code | Whatever their read-only tools return. Online-only connectors work inside a chat but can't be watched. |
| **Quo, Cubby** | API key | Quo conversations and contacts; Cubby leases, customers, leads and tasks |

## Other problems

| Problem | What to do |
| --- | --- |
| **A source says "Needs setup"** | Watches settings → **Watcher** → **Check my sources**, then fix what the report names. |
| **An inbox won't add** | Use an app password, not your normal password. Outlook and Microsoft 365 need **Mail app**, with Mail open. |
| **Summaries are missing** | Watches settings → **Models**: choose a model you have, or **Off**. An agent has to be signed in before Watches can use it. |
| **"Your settings file is damaged"** | Watches won't overwrite it. Ask an agent to repair the file named in the message. |
| **You want to know if checking stops** | Watches settings → **Alerts** → **Tell me if checking stops**. |
| **Watches pause after a Mac restart** | Log in: nothing can run while the Mac waits at its unlock screen. More in the [reference](docs/reference.md#restarts-and-downtime). |

## Privacy and security

- **No telemetry and no server of ours.** Watches talks only to the sources and notice services you set up, the AI model you choose, and Orca. To list models running on this Mac, it asks `127.0.0.1` (ports 11434, 1234, 8080 and any local port set up in Pi).
- **Where your watch data goes.** Records, cards, logs and the settings backup stay in `~/.watch` (or the older `~/.claude/watch`). Two features send text to an AI model. **Summaries** send the watch's label, what it waits for, the email subject, what changed, part of the write-up, and your Mac account name so it can say "you". Email addresses, phone numbers and links are removed first. **Write-ups** send the watch card and the change. Until you choose, both use Claude if it is installed, or the first other agent found. In **Models** you can pick another, use a model that runs on your Mac so nothing leaves it, or turn either off.
- **The model that writes is locked down.** What it reads came from outside, so its tools are blocked by the agent's own documented options, for that one run and whatever your own settings allow:
  - **Claude** has a fixed list of reading tools. **Codex** runs in its read-only sandbox without your settings, connectors or plugins. For write-ups these two may also read files in the watch's folder.
  - **Antigravity, Gemini, OpenCode, Grok and Pi** get only the text, in an empty folder, with every tool blocked. Grok's lock follows its documentation and has not been tested by us yet.
  - **A model on your Mac** only sends text back.
  - **Your own command** runs as you wrote it. Watches can't limit it.
- **Keys stay in macOS Keychain**, under `orca-watches` (and the older `vaulta-watch` where it exists), or come from environment variables of the same name. No other Keychain item or key file is read. Keys are never written to settings, logs or watch records, and never given to an agent.
- **One background job, only when you ask.** `com.j-nack.orca-watches` runs `~/.watch/bin/watch.py sweep` every 5 minutes. It is installed or updated only when you click the button, or approve an agent's request to do it. See [Uninstall](#uninstall).
- **Orca is reached only through its public CLI and plugin API.** Watches never uses Orca's private runtime connection and never passes a flag that skips permission prompts.
- **Files outside the watch folder that Watches reads.** All are on this Mac and never changed, except its own background job file:

  | Path | Why |
  | --- | --- |
  | `~/.config/workspace-mcp/credentials/`, `~/.google_workspace_mcp/credentials/` | Google sign-ins you already saved, for Gmail, Sheets, Drive and Chat watches |
  | `~/.claude.json`, and `.mcp.json` in a watch's folder | Which local MCP servers exist and how to start them (command and settings), for watches that use one. A server in `.mcp.json` is started only if you approved it in Claude Code |
  | The folder a watch was started in | When no chat takes a change, Claude or Codex may read files there for the note, and Claude also reads that folder's `.claude` settings |
  | `~/.gemini/.env`, `~/.gemini/settings.json`, `~/.gemini/oauth_creds.json` | Only whether Gemini CLI is signed in, to offer its models |
  | `~/.config/opencode/opencode.json` | Which OpenRouter models you set up |
  | `~/.pi/agent/models.json` | Local model servers set up in Pi |
  | `~/.orca/bots/<bot>/bot.json` | The bot's id, to file its watches under the right bot. Only when a watch belongs to a bot |
  | `~/Library/Application Support/orca/orca-profile-index.json` and `profiles/*/profile-state.db` beside it | Bot folder names only, read-only, because Orca has no plugin call for them yet. Only when a watch belongs to a bot |
  | `~/Library/LaunchAgents/com.j-nack.orca-watches.plist`, and the older `com.orca.watches.plist` and `com.vaulta.watch.plist` | Its own background job. Written when you turn it on, deleted when you uninstall it |

- **The access it asks Orca for.** `storage:own` and `settings:own` keep its own data. Workspace read and write, agent read and launch, and history read let it list and open workspaces, open the session that owns a watch, start an agent for **Revise with agent** and **Guided setup**, and match watches to past sessions by their details. It does not read conversations.

## Uninstall

The background watcher is a macOS job of its own, so it keeps running after the plugin is disabled or removed. Remove it first:

1. In Watches settings → **Watcher**, click **Uninstall watcher**. This stops the job and deletes `~/Library/LaunchAgents/com.j-nack.orca-watches.plist`.
2. Remove the plugin in Orca's **Settings → Plugins**.
3. To delete your watches, cards, logs and settings backup too, delete `~/.watch` (or `~/.claude/watch` on an older install).
4. Saved keys are in Keychain Access under `orca-watches` (and `vaulta-watch` on an older install).

If the plugin is already gone, run this in Terminal:

```sh
launchctl unload ~/Library/LaunchAgents/com.j-nack.orca-watches.plist
rm ~/Library/LaunchAgents/com.j-nack.orca-watches.plist
```

## Upgrading from 0.12 or earlier

- **Update the background watcher.** Click **Update watcher** in the panel. This moves it to its new name, removes the old job (`com.orca.watches` or `com.vaulta.watch`), and replaces local changes to its code.
- **Save some keys again.** Keys now come only from Watches' own Keychain items or environment variables. A key kept in `~/.claude/secrets.env`, or a Slack token in the Keychain item `slack` / `alert-bot`, is no longer read.
- **Write-ups can be off.** If you chose **Off** for write-ups long ago, Watches now honors it: you get the notice without a note. Change it in **Models**.
- **Terminal sessions no longer reopen by themselves.** You get the write-up and the notice, and **Open session** brings the session back. Chats are still woken.

## More

[Reference](docs/reference.md): every setting, commands, restarts, how it works, developing · [Instructions for agents](INSTRUCTIONS.md) · [Report a problem](https://github.com/j-nack/orca-watches/issues) · [MIT license](LICENSE) © Josh Nackenson
