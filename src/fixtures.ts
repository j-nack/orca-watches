// Made-up watches for tests and `orca plugin check`. Names and addresses are invented.
import type { Workspace } from './logic'

const NOW = Math.round(Date.now() / 1000)
const H = 3600
const D = 86400

export const WORKSPACES: (Workspace & { kind: 'worktree'; branch: string })[] = [
  { id: 'ws-ops', name: 'main', project: 'ops', path: '/work/ops', hostId: 'local', kind: 'worktree' as const, branch: 'main' },
  { id: 'ws-leases', name: 'lease-updates', project: 'leases', path: '/work/leases/lease-updates', hostId: 'local', kind: 'worktree' as const, branch: 'main' },
]

const base = { opts: {}, waiter_alive: true, last_error: '', fails: 0, session: '' }

export const FIXTURE_ROWS = [
  { ...base, id: 'a1b2c3d4', label: 'Vendor quote for the gate repair', status: 'open', source: 'gmail', what: 'email thread 18f0 in ops@example.com',
    waiting_for: 'A reply from Sam at Gate Co with the price and a date.', next_step: 'Draft a reply for approval.', on_fire: 'Read the whole thread and draft a reply.',
    started: NOW - 2 * D, expires: NOW + 5 * D, last_checked: NOW - 4 * 60, fired: null, cwd: '/work/ops', card: '/nowhere/a1b2c3d4.md' },
  { ...base, id: 'b2c3d4e5', label: 'Alex moves the turnover task to Done, with photos attached so the unit can be listed again', status: 'open', source: 'clickup', what: 'ClickUp task 86abc',
    waiting_for: 'Alex marks the task Done.', next_step: 'List the unit.', on_fire: 'Check the photos, then list the unit.',
    started: NOW - 6 * H, expires: NOW + 20 * H, last_checked: NOW - 2 * 60, fired: null, cwd: '/work/leases/lease-updates', card: '/nowhere/b2c3d4e5.md' },
  { ...base, id: 'c3d4e5f6', label: 'Tenant texts back a mailing address', status: 'open', source: 'quo', what: 'Quo texts with +15555550100',
    waiting_for: 'Pat texts a new mailing address.', next_step: 'Update the lease record.', on_fire: 'Update the record and draft a thank-you.',
    started: NOW - 3 * D, expires: NOW + 11 * D, last_checked: NOW - 50 * 60, fired: null, cwd: '/elsewhere', card: '/nowhere/c3d4e5f6.md',
    fails: 7, last_error: 'Quo answered 401: the key was refused.' },
  { ...base, id: 'd4e5f6a7', label: 'Signed lease comes back', status: 'delivered', source: 'drive', what: 'Drive folder Leases',
    waiting_for: 'A signed PDF lands in the folder.', next_step: 'File it.', on_fire: 'File it and tell me.',
    started: NOW - 4 * D, expires: NOW + 3 * D, last_checked: NOW - 3 * H, fired: NOW - 3 * H, cwd: '/work/ops', card: '/nowhere/d4e5f6a7.md', waiter_alive: false },
  { ...base, id: 'e5f6a7b8', label: 'Sheet totals updated', status: 'picked_up', source: 'sheets', what: 'Sheet Budget!A1:F40',
    waiting_for: 'The totals row changes.', next_step: 'Recheck the forecast.', on_fire: 'Recheck the forecast.',
    started: NOW - 9 * D, expires: NOW - 2 * D, last_checked: NOW - 2 * D, fired: NOW - 2 * D, cwd: '/work/leases/lease-updates', card: '/nowhere/e5f6a7b8.md', waiter_alive: false },
  { ...base, id: 'f6a7b8c9', label: 'Answer in the support channel', status: 'stopped', source: 'slack', what: 'Slack thread in #support',
    waiting_for: 'Someone answers the question.', next_step: '', on_fire: '',
    started: NOW - 12 * D, expires: NOW - 5 * D, last_checked: NOW - 6 * D, fired: null, cwd: '/work/ops', card: '/nowhere/f6a7b8c9.md', waiter_alive: false },
  { ...base, id: 'a7b8c9d0', label: 'Build finishes', status: 'expired', source: 'command', what: 'a read-only command',
    waiting_for: 'The output changes.', next_step: '', on_fire: '',
    started: NOW - 20 * D, expires: NOW - 6 * D, last_checked: NOW - 6 * D, fired: null, cwd: '/work/ops', card: '', waiter_alive: false },
]
