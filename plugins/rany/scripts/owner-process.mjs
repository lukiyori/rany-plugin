// Which Claude Code process a session's window is. The listener exits when it wakes the session and starts again at
// the turn's end, so "its listener runs" says nothing while the window works; and a tool-call stamp cannot tell a
// 25-minute build from a crashed terminal. The Claude Code process itself can: it lives exactly as long as the window.
// Found once per session by walking up from the hook's parent, remembered in the session's `.owner` file.
import { execFile, execFileSync } from 'node:child_process'

const isClaude = (name) => /(^|[\\/])claude(\.exe)?$/i.test(String(name ?? '').trim())

/** The outermost Claude Code process above `pid`, or null. `procs` maps pid → { ppid, name }. */
export function claudeAncestor(procs, pid) {
  let found = null
  const seen = new Set()
  for (let p = Number(pid); procs.has(p) && !seen.has(p); p = procs.get(p).ppid) {
    seen.add(p)
    if (isClaude(procs.get(p).name)) found = p
  }
  return found
}

/** Every process of this machine, or an empty map when they cannot be listed (about a second on Windows). */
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
  } catch { /* unknown: the session then lives by its listener and tool-call stamps, as before */ }
  return procs
}

/** listProcesses without blocking: resolves with the map (empty when they cannot be listed). */
export function listProcessesAsync() {
  return new Promise((resolve) => {
    const win = process.platform === 'win32'
    const [cmd, args] = win
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }']]
      : ['ps', ['-A', '-o', 'pid=,ppid=,comm=']]
    try {
      execFile(cmd, args, { encoding: 'utf8', timeout: 8000, windowsHide: true }, (err, out) => {
        const procs = new Map()
        if (!err) for (const line of String(out).split(/\r?\n/)) {
          const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/)
          if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), name: m[3] })
        }
        resolve(procs)
      })
    } catch { resolve(new Map()) }
  })
}

/**
 * Is a session's window open, from what its files say? `owner` the Claude Code pid (null when never found), `ownerAlive`
 * whether it runs, `listenerAlive`, and `busyAgeMs` (age of the last tool-call stamp, null when none).
 * - a known owner process decides alone: running = open (however long the current tool call), gone = closed;
 * - otherwise a running listener, or a tool call within `busyMs`.
 */
export function windowOpen({ owner = null, ownerAlive = false, listenerAlive = false, busyAgeMs = null }, busyMs = 20 * 60_000) {
  if (owner) return ownerAlive
  return listenerAlive || (busyAgeMs != null && busyAgeMs < busyMs)
}
