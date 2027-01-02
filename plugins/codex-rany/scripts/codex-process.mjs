// Is the terminal a Codex thread runs in still open? A hook only fires while a thread works, so a terminal left idle
// looked closed after 20 minutes and the hosted model answered for it (owner, 2027-01-02). The hook remembers the
// Codex process it was started from; the daemon keeps the thread live while that process exists.
import { execFileSync } from 'node:child_process'
import { uptime } from 'node:os'

const isCodex = (name) => /(^|[\\/])codex(\.exe)?$/i.test(String(name ?? '').trim())

/** The outermost Codex process above `pid`. Outermost, because Codex may run hooks from an app-server it shares with
 *  other windows. `procs` maps pid → { ppid, name }. */
export function codexAncestor(procs, pid) {
  let found = null
  const seen = new Set()
  for (let p = Number(pid); procs.has(p) && !seen.has(p); p = procs.get(p).ppid) {
    seen.add(p)
    if (isCodex(procs.get(p).name)) found = p
  }
  return found
}

/** Every process of this machine, or an empty map when they cannot be listed. Takes about a second on Windows. */
export function listProcesses() {
  const procs = new Map()
  try {
    const win = process.platform === 'win32'
    const out = win
      ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }'],
      { encoding: 'utf8', timeout: 6000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
      : execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] })
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/)
      if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), name: m[3] })
    }
  } catch { /* unknown: the thread then lives by its heartbeat, as before */ }
  return procs
}

export function processAlive(pid) {
  try { process.kill(pid, 0); return true } catch (e) { return e?.code === 'EPERM' }
}

/** Does a session row still count as open? By its last hook, else by its Codex process. A row older than the last boot
 *  names a process of an earlier run, whose number may belong to something else by now. */
export function sessionOpen(row, staleMs, { now = Date.now(), alive = processAlive, bootedAt = now - uptime() * 1000 } = {}) {
  const ts = Number(row?.ts) || 0
  if (now - ts < staleMs) return true
  return Number(row?.pid) > 0 && ts > bootedAt && alive(Number(row.pid))
}
