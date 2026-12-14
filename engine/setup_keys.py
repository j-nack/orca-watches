"""watch setup: save the keys watches need into this Mac's login Keychain, show what is
saved, list the inboxes the Composio key opens, and record the user's own details.
Nothing here ever prints a key. A key goes in through the hidden-answer box and out to
the Keychain on the standard input of `security -i`, never in a command line."""
import json
import os
import subprocess
import sys
import urllib.request

import sources as S

COMPOSIO_TOOLKITS = (
    ("gmail", "Gmail"), ("slack", "Slack"), ("clickup", "ClickUp"),
    ("googlecalendar", "Google Calendar"), ("googledrive", "Google Drive"),
    ("googlesheets", "Google Sheets"), ("googledocs", "Google Docs"),
    ("googlecontacts", "Google Contacts"), ("googlemeet", "Google Meet"),
    ("github", "GitHub"), ("gitlab", "GitLab"), ("bitbucket", "Bitbucket"),
    ("linear", "Linear"), ("jira", "Jira"), ("confluence", "Confluence"),
    ("notion", "Notion"), ("asana", "Asana"), ("trello", "Trello"),
    ("monday", "Monday"), ("todoist", "Todoist"),
    ("hubspot", "HubSpot"), ("salesforce", "Salesforce"), ("pipedrive", "Pipedrive"),
    ("zoho", "Zoho"), ("zendesk", "Zendesk"), ("intercom", "Intercom"),
    ("freshdesk", "Freshdesk"), ("helpscout", "Help Scout"),
    ("stripe", "Stripe"), ("quickbooks", "QuickBooks"), ("xero", "Xero"),
    ("square", "Square"), ("paypal", "PayPal"), ("shopify", "Shopify"),
    ("docusign", "DocuSign"), ("pandadoc", "PandaDoc"),
    ("airtable", "Airtable"), ("dropbox", "Dropbox"), ("box", "Box"),
    ("onedrive", "OneDrive"), ("sharepoint", "SharePoint"),
    ("discord", "Discord"), ("outlook", "Outlook"), ("microsoft_teams", "Microsoft Teams"),
    ("zoom", "Zoom"), ("loom", "Loom"), ("calendly", "Calendly"), ("cal", "Cal.com"),
    ("fathom", "Fathom"), ("fireflies", "Fireflies"), ("otter", "Otter"), ("gong", "Gong"), ("granola", "Granola"),
    ("openphone", "OpenPhone"), ("ringcentral", "RingCentral"), ("dialpad", "Dialpad"), ("aircall", "Aircall"),
    ("twilio", "Twilio"), ("whatsapp", "WhatsApp"), ("telegram", "Telegram"),
    ("sendgrid", "SendGrid"), ("postmark", "Postmark"), ("resend", "Resend"),
    ("mailchimp", "Mailchimp"), ("brevo", "Brevo"), ("klaviyo", "Klaviyo"), ("activecampaign", "ActiveCampaign"),
    ("attio", "Attio"), ("copper", "Copper"), ("close", "Close"), ("front", "Front"),
    ("basecamp", "Basecamp"), ("coda", "Coda"), ("jotform", "Jotform"), ("tally", "Tally"), ("googleforms", "Google Forms"),
    ("dropbox_sign", "Dropbox Sign"), ("bill", "Bill.com"), ("brex", "Brex"), ("ramp", "Ramp"), ("mercury", "Mercury"),
    ("freshbooks", "FreshBooks"), ("chargebee", "Chargebee"), ("paddle", "Paddle"), ("shipstation", "ShipStation"), ("lob", "Lob"),
    ("greenhouse", "Greenhouse"), ("lever", "Lever"), ("ashby", "Ashby"), ("gusto", "Gusto"), ("rippling", "Rippling"), ("deel", "Deel"),
    ("pagerduty", "PagerDuty"), ("datadog", "Datadog"), ("posthog", "PostHog"), ("cloudflare", "Cloudflare"),
    ("render", "Render"), ("railway", "Railway"), ("firebase", "Firebase"), ("snowflake", "Snowflake"), ("bigquery", "BigQuery"),
    ("mongodb", "MongoDB"), ("postgres", "Postgres"),
    ("sentry", "Sentry"), ("vercel", "Vercel"), ("supabase", "Supabase"), ("figma", "Figma"),
    ("typeform", "Typeform"), ("webflow", "Webflow"), ("wordpress", "WordPress"), ("youtube", "YouTube"),
    ("linkedin", "LinkedIn"), ("twitter", "X / Twitter"), ("reddit", "Reddit"),
)

KNOWN_KEYS = {
    "CLICKUP_API_TOKEN": ("ClickUp key", "ClickUp: avatar > Settings > Apps > API Token"),
    "QUO_API_KEY": ("Quo key (only for Quo admins)", "Quo: Settings > Integrations > API (admins only)"),
    "CUBBY_READONLY_API_KEY": ("Cubby read-only key", "Cubby: Settings > API keys (a read-only one)"),
    "COMPOSIO_CONSUMER_KEY": ("Composio key", "Composio: dashboard > Connect > your consumer key"),
    "ALERT_BOT_TOKEN": ("Slack Alert Bot token (xoxb-...)", "Slack API: Your App > OAuth & Permissions > Bot User OAuth Token (chat:write)"),
    "WATCH_SLACK_READ_TOKEN": ("Slack Watch Reader token (xoxp-...)", "Slack API: Your App > OAuth & Permissions > User OAuth Token (channels:history, groups:history, im:history)"),
}

DIALOG_SECONDS = 300


def plain(name):
    return KNOWN_KEYS[name][0]


def ask_hidden(prompt):
    """Show a box with a hidden answer; the pasted text, or None on cancel or timeout.
    Note: bare osascript dialogs have no Edit menu so Cmd+V does not work in their text
    field; the 'Use Clipboard' button reads the macOS clipboard directly instead."""
    p = prompt.replace("\\", "\\\\").replace('"', '\\"')
    lines = [f'set r to display dialog "{p}" default answer "" with hidden answer '
             f'buttons {{"Cancel", "Use Clipboard", "Save"}} default button "Save" giving up after {DIALOG_SECONDS}',
             "if gave up of r then error number -128",
             'if button returned of r is "Use Clipboard" then',
             "try",
             "return (the clipboard as text)",
             "on error",
             'return ""',
             "end try",
             "end if",
             "return text returned of r"]
    cmd = [os.environ.get("WATCH_OSASCRIPT_BIN") or "/usr/bin/osascript"]
    for ln in lines:
        cmd += ["-e", ln]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=DIALOG_SECONDS + 10,
                           stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return None
    return r.stdout.strip() if r.returncode == 0 else None


def _q(s):
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def save_key(name, value):
    """Write the key to the Keychain (Watches service, account name). The value travels only
    on the standard input of `security -i`, so no process list ever shows it. Success means the
    command exited 0 AND the same value reads back from the Keychain."""
    if any(ch in value for ch in '\n\r"'):
        raise S.SourceError("the pasted text has a line break or a double quote in it, which a key never "
                            "has; copy the key again without extra characters")
    line = f"add-generic-password -U -s {S.KEYCHAIN_SERVICE} -a {name} -w {_q(value)}"
    if os.environ.get("WATCH_KEYCHAIN"):
        line += " " + _q(os.environ["WATCH_KEYCHAIN"])
    try:
        r = subprocess.run([os.environ.get("WATCH_SECURITY_BIN") or "/usr/bin/security", "-i"],
                           input=line + "\n", capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError) as e:
        raise S.SourceError(f"the Keychain could not be reached ({type(e).__name__})")
    if r.returncode != 0:
        raise S.SourceError("the Keychain refused to save the key (it may be locked)")
    if S.keychain_get(name) != value:
        raise S.SourceError("the Keychain did not keep the new key; the old one may also be gone — run setup ask again.")


def cmd_ask(a):
    name = a.key_name
    if name not in KNOWN_KEYS:
        print("NOT SAVED  unknown key name. Known keys: " + ", ".join(KNOWN_KEYS))
        return 1
    label, where = KNOWN_KEYS[name]
    value = ask_hidden(f"Copy your {label} to the clipboard and click Use Clipboard, or type it below and click Save.\n"
                       f"It is saved in macOS Keychain on this Mac only; agents never see it.\n\n"
                       f"Where to make it: {where}")
    if value is None:
        print("NOT SAVED  the box was closed without saving")
        return 1
    value = value.strip()
    if not value:
        print("NOT SAVED  nothing was pasted")
        return 1
    try:
        save_key(name, value)
    except S.SourceError as e:
        print(f"NOT SAVED  {e}")
        return 1
    print(f"SAVED  {label} ({name}), {len(value)} characters")
    return 0


def cmd_status(a, config):
    for name, (label, where) in KNOWN_KEYS.items():
        v = S.alert_bot_token() if name == "ALERT_BOT_TOKEN" else S.read_env_value(name)    # also its own Keychain item
        if not v and name in ("CUBBY_READONLY_API_KEY", "QUO_API_KEY"):
            continue    # listed only for someone who uses it
        print(f"SAVED  {label} ({name}), {len(v)} characters" if v
              else f"MISSING  {label}. Make it: {where}. Then run: watch setup ask {name}")
    def listed(service=None):
        return ", ".join(sorted(S.google_logins(service))) or "none"
    print(f"Google sign-ins found: {listed()}")
    for service, label in (("gmail", "Gmail"), ("drive", "Sheets and Drive"), ("chat", "Chat")):
        print(f"Google sign-ins for {label}: {listed(service)}")
    c = config()
    own = c.get("own_emails") or []
    print(f"Own email addresses: {', '.join(own) if own else 'not set'}")
    print(f"Default Google sign-in: {c.get('default_google') or 'not set'}")
    print(f"Slack user for direct messages: {c.get('slack_dm_user') or 'not set'}")
    return 0


def cmd_inboxes(a):
    key = S.read_env_value("COMPOSIO_CONSUMER_KEY")
    if not key:
        print("NOT SAVED  no Composio key yet. Run: watch setup ask COMPOSIO_CONSUMER_KEY")
        return 1
    box = S.ComposioGmail.__new__(S.ComposioGmail)
    box.key = key
    accts = sorted(box._account_ids())
    if not accts:
        print("NO INBOXES  the Composio key opens no connected inbox")
        return 1
    print(f"{len(accts)} inboxes this Composio key opens:")
    for e in accts:
        print(f"  {e}")
    return 0


def cmd_me(a, config, save_config):
    c = config()
    c["own_emails"] = [e.strip().lower() for e in a.email]
    c["default_google"] = a.default_google.strip().lower()
    if (a.slack_user or "").strip():
        c["slack_dm_user"] = a.slack_user.strip()
    save_config(c)
    print(f"SAVED  own details: {', '.join(c['own_emails'])}; default Google sign-in {c['default_google']}; "
          f"Slack user {c.get('slack_dm_user') or 'not set'}")
    return 0


def _account_label(acct):
    info = acct.get("user_info") or {}
    if isinstance(info, dict):
        for k in ("email", "team", "workspace", "name", "username"):
            v = info.get(k)
            if isinstance(v, str) and v.strip():
                return v.strip()
        user = info.get("user")
        if isinstance(user, dict):
            for k in ("email", "username", "name"):
                v = user.get(k)
                if isinstance(v, str) and v.strip():
                    return v.strip()
        elif isinstance(user, str) and user.strip():
            return user.strip()
    return str(acct.get("id") or "Connected")


def _composio_call(key, name, arguments):
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}}
    req = urllib.request.Request(S.COMPOSIO_MCP, json.dumps(body).encode(), {
        "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
        "x-consumer-api-key": key,
    })
    with urllib.request.urlopen(req, timeout=30) as r:
        return S.unwrap_mcp(r.read().decode(errors="replace"))


def _github_logins(key, account_ids):
    """Current GitHub login per connection. Composio's stored one goes stale after a rename.
    Any failure returns what it has; the caller falls back to the stored login."""
    if not account_ids:
        return {}
    try:
        res = _composio_call(key, "COMPOSIO_MULTI_EXECUTE_TOOL", {
            "tools": [{"tool_slug": "GITHUB_GET_THE_AUTHENTICATED_USER", "account": i, "arguments": {}}
                      for i in account_ids],
            "sync_response_to_workbench": False})
        out = {}
        # results come back in the order the tools were sent
        for i, item in zip(account_ids, (res.get("data") or {}).get("results") or []):
            response = item.get("response") if isinstance(item, dict) else None
            data = response.get("data") if isinstance(response, dict) else None
            login = data.get("login") if isinstance(data, dict) else None
            if login:
                out[i] = login
        return out
    except Exception:
        return {}


def _account_display(acct, github_logins):
    """The name to show. _account_label stays as it was: saved ticks are keyed on it."""
    info = acct.get("user_info") if isinstance(acct.get("user_info"), dict) else {}
    user = info.get("user") if isinstance(info.get("user"), dict) else {}
    return (github_logins.get(acct.get("id")) or user.get("emailAddress")
            or info.get("login") or _account_label(acct))


def cmd_connections(a):
    key = S.read_env_value("COMPOSIO_CONSUMER_KEY")
    if not key:
        if getattr(a, "as_json", False):
            print("[]")
            return 0
        print("NOT SAVED  no Composio key yet. Run: watch setup ask COMPOSIO_CONSUMER_KEY")
        return 1
    res = _composio_call(key, "COMPOSIO_MANAGE_CONNECTIONS",
                         {"toolkits": [{"name": slug, "action": "list"} for slug, _ in COMPOSIO_TOOLKITS]})
    results = (res.get("data") or {}).get("results") or {}
    names = dict(COMPOSIO_TOOLKITS)
    github = ((results.get("github") or {}).get("accounts") or [])
    logins = _github_logins(key, [x["id"] for x in github if x.get("id") and str(x.get("status", "")).upper() == "ACTIVE"])
    items = []
    for slug, info in sorted(results.items()):
        accts = (info or {}).get("accounts") or []
        for acct in accts:
            if str(acct.get("status", "")).upper() != "ACTIVE":
                continue
            items.append({
                "id": f"{slug}:{acct.get('id') or _account_label(acct)}",
                "toolkit": slug,
                "name": names.get(slug, slug.replace("_", " ").title()),
                "account": _account_label(acct),
                "display": _account_display(acct, logins),
            })
    items.sort(key=lambda x: (x["name"].lower(), x["account"].lower()))
    if getattr(a, "as_json", False):
        print(json.dumps(items))
        return 0
    if not items:
        print("NO CONNECTIONS  the Composio key has no active connected apps")
        return 1
    print(f"{len(items)} active Composio connections:")
    for it in items:
        print(f"  {it['name']}: {it['display']}")
    return 0


def cmd_mail_test(a):
    """Try an inbox before anything is saved: --host reads an app password on stdin."""
    import mailboxes
    address = a.address.strip().lower()
    try:
        if a.host:
            box = mailboxes.ImapMailbox(address, a.host, 993, sys.stdin.read().strip())
        elif a.apple_mail:
            box = mailboxes.AppleMail(address)
        else:
            box = S.mailbox(address)
        box.probe()
    except S.SourceError as e:
        print(f"FAIL  {e}")
        return 1
    print(f"PASS  {a.address}")
    return 0


def cmd_mail_accounts():
    import mailboxes
    try:
        for address in mailboxes.AppleMail("").accounts():
            print(address)
    except S.SourceError as e:
        print(f"FAIL  {e}")
        return 1
    return 0


def run(a, config, save_config):
    if a.setup_action == "mail-test":
        return cmd_mail_test(a)
    if a.setup_action == "mail-accounts":
        return cmd_mail_accounts()
    if a.setup_action == "ask":
        return cmd_ask(a)
    if a.setup_action == "status":
        return cmd_status(a, config)
    if a.setup_action == "inboxes":
        return cmd_inboxes(a)
    if a.setup_action == "connections":
        return cmd_connections(a)
    return cmd_me(a, config, save_config)
