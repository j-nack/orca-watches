# Watches reference

Details you may want to look up. Start with the [README](../README.md).

**Watches settings** means the gear in the Watches panel. The watch folder is `~/.watch`, or `~/.claude/watch` on an older install.

## Settings, tab by tab

Changes save by themselves. If something can't be saved, the bar at the bottom names the field; click it to go there.

| Tab | What is there |
| --- | --- |
| **Sources** | What agents may use for new watches, inboxes, API keys, your own connectors, and icons. Unticking a source does not stop watches already running. **Hide** only tidies the list. |
| **Alerts** | How you hear about changes, desktop notifications, Slack, text messages, a warning if checking stops, and which email addresses are yours. |
| **Models** | The models for summaries and write-ups, and the agent that opens for **Revise with agent** and **Guided setup**. |
| **Display** | The status bar item, and abbreviations for long names. |
| **Watcher** | Turn the background watcher on, update or uninstall it, and check your sources. |

<p align="center">
  <img src="watches-settings.png" width="45%" alt="Sources settings showing built-in sources and connectors found in Orca" />
  <img src="watches-alerts.png" width="45%" alt="Alerts settings with the usual level and each way to be told" />
</p>

## The list

- **Pin** watches to keep them on top in your own order. Drag them, or use the arrow keys on the handle.
- **Group** by bot or repo, or bots by folder, under **Sort and filter**. Headings fold.
- **Rename** a watch with the pencil. Later summaries learn from your titles.
- **Customize list** (the sliders button) sets density and which details show.
- Pins, folding, sorting and display choices follow you between Orca windows. They are backed up to `panel-settings.json` in the watch folder, so a reinstall starts where you left off. Nothing syncs between Macs.

## How you hear about a change

| Level | You hear |
| --- | --- |
| **When needed** (default) | When the chat needs you, stops without finishing, or can't be reached |
| **Every change** | Every change, even when the chat is handling it. Never a text |
| **Panel only** | Nothing, unless a watch stops working |
| **Text when it fires** | A text for that one watch. Only on a watch, never as a default |

Texts go through Messages on this Mac, or a script of your own under **Advanced alerts**. Follow-ups, reports and endings never text. A text is at most three short plain lines: what happened, where things stand, and what you need to do.

## Commands

Agents run these for you. Written out in full so they also work in Terminal:

```sh
/usr/bin/python3 ~/.watch/bin/watch.py list
/usr/bin/python3 ~/.watch/bin/watch.py stop <id>
/usr/bin/python3 ~/.watch/bin/watch.py start --source github --repo OWNER/NAME --issue 42 --rule review --card <card-file>
/usr/bin/python3 ~/.watch/bin/watch.py start --source gmail --account you@example.com --from ann@vendor.com --card <card-file>
```

- **GitHub:** `--issue` takes an issue or pull request number. `--rule` is `any`, `status`, `comment`, `review` or `checks`. The token is never copied.
- **Email:** `--message <Message-ID>` waits for a reply in a thread. `--from` waits for new mail from a person, or from a company with `@vendor.com`.
- [INSTRUCTIONS.md](../INSTRUCTIONS.md) has the rest. A copy is in the watch folder's `bin`.

## Your own connector or key

In Watches settings → **Sources**, click **Add custom connector or key**. Give an HTTPS address and a key to watch any read-only JSON address. Watches sends the key itself and never hands it to an agent. Leave the address empty to save a key only.

MCP servers are watched only if they run on this Mac and are set up in Claude Code (`~/.claude.json`, or an approved `.mcp.json`). Each check starts the server, calls one read-only tool, and stops it.

## Restarts and downtime

- The background watcher starts when you log in. A Mac with FileVault waits at its unlock screen after a restart, and nothing runs until you log in. Turning off automatic macOS updates avoids surprise restarts.
- Changes made while nobody was checking are still found, because each watch compares against what it saw last. The notice says how long nobody was checking.
- If a source can't be read when a watch is due to end, Watches keeps trying for another 24 hours before it ends the watch as "Ended, not checked".
- To wake a chat when Orca is closed, Watches opens Orca in the background and waits up to 20 minutes.
- **Tell me if checking stops** uses a check address from [Healthchecks.io](https://healthchecks.io). To have the check made for you, save a Healthchecks.io key named `HEALTHCHECKS_IO_API_KEY` under **Add custom connector or key**, then run `/usr/bin/python3 ~/.watch/bin/watch.py setup-health --grace 600`. You then hear within about 25 minutes.

These go in `config.json` in the watch folder:

| Setting | What it does |
| --- | --- |
| `"orca_autostart": false` | Don't open Orca to wake a chat |
| `"pickup_model": "custom"`, `"pickup_command": ["my-command"]` | Your own command for write-ups. It gets the text on its input and prints the note. Also `pickup_backup_model` and `pickup_backup_command` |
| `"orca_wait_minutes": 20` | How long to wait for Orca before making a write-up |
| `"phone_translators": [{"match": "text in the command", "cmd": ["/path/to/script"]}]` | For script watches: your script reads the change as JSON and prints the text to send |
| `"gap_minutes": 20` | How long a silence counts as downtime. It can only be raised above 20 |

## How it works

```text
Agent → watch.py start → ~/.watch/watches/<id>.json
                              │
                 background watcher, every 5 minutes
                              │
                 changed? → wake the chat, or write it up
                              │
Orca plugin ── panel, status bar, summaries, settings
```

| Path | Purpose |
| --- | --- |
| [`engine/`](../engine) | The background watcher in Python, standard library only: sources, waking, write-ups |
| [`src/`](../src) | The plugin's worker: panel data, status bar, settings, installing and removing the watcher |
| [`panel/`](../panel) | The sidebar panel |
| [`INSTRUCTIONS.md`](../INSTRUCTIONS.md) | What an agent needs to know to use Watches |
| [`tests/`](../tests) | Engine tests, panel checks in a real browser, and the screenshot script |

When no chat takes a change, Claude can also look things up with the read-only connector tools listed in `pickup_tools.json`. Every other model uses only the card and the change. How each agent is kept from acting is in `TEXT_AGENTS` in [`engine/watch.py`](../engine/watch.py).

## Developing

```sh
orca plugin test .                                      # worker and logic tests
python3 -m unittest discover -s tests -p 'test_*.py'    # engine tests
node tests/panel-smoke.mjs                              # the real panel in headless Chrome
node tests/panel-layout.mjs                             # nothing cut off at any panel width
node tests/readme-shots.mjs                             # redraw the pictures in docs/
npx -p typescript@5 tsc -p . --noEmit
orca plugin validate .
orca plugin dev load .                                  # needs --approve <fingerprint> the first time
```

For a release, the version appears in `orca-plugin.json` and in the README's install address, badge and caption. Orca's plugin docs are at [orca.dev/docs/plugins](https://orca.dev/docs/plugins/overview).
