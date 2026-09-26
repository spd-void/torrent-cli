import { parseArgs } from 'node:util'
import { resolve } from 'node:path'

export const help = `Usage: torrent-cli [options] <file.torrent | magnet-link>

Download and verify all files, then exit. Run the same command to resume.
Quote magnet links so the shell does not interpret their & characters.

Options:
  -o, --output <directory>       Download directory (default: current directory)
  -c, --connections <number>     Maximum peer connections (default: 100)
      --download-limit <rate>   Download cap, e.g. 5MiB or 500KB (per second)
      --upload-limit <rate>     Upload cap (default: unlimited)
      --port <number>           Incoming TCP port (default: automatically assigned)
      --peer <host:port>        Add a peer directly; may be repeated
      --tracker <url>           Add a tracker; may be repeated
      --no-discovery            Disable trackers, DHT, LAN, PEX and web seeds
      --timeout <seconds>       Fail after no verified-piece progress (default: 300;
                                0 disables; also covers metadata discovery)
      --seed                    Keep seeding after completion until Ctrl+C
      --plain                   Plain progress lines instead of the dashboard
      --json                    Emit newline-delimited JSON events
      --quiet                   Only print errors
  -h, --help                    Show help
  -v, --version                 Show version

Exit codes: 0 complete, 1 download failure, 2 invalid input, 130 Ctrl+C, 143 SIGTERM
`

function integer(value, name, min, max) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`)
  }
  return Number(value)
}

export function rate(value) {
  const match = /^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|KiB|MiB|GiB)?(?:\/s)?$/i.exec(value)
  if (!match) throw new Error(`Invalid speed limit: ${value} (use e.g. 500KB or 5MiB)`)
  const unit = (match[2] || 'B').toLowerCase()
  const units = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3 }
  const result = Math.floor(Number(match[1]) * units[unit])
  if (!Number.isSafeInteger(result) || result < 1) throw new Error('Speed limits must be positive; omit the option for unlimited')
  return result
}

export function options(args) {
  const { values: v, positionals } = parseArgs({ args, allowPositionals: true, options: {
    output: { type: 'string', short: 'o', default: '.' },
    connections: { type: 'string', short: 'c', default: '100' },
    'download-limit': { type: 'string' }, 'upload-limit': { type: 'string' },
    port: { type: 'string', default: '0' }, timeout: { type: 'string', default: '300' },
    peer: { type: 'string', multiple: true, default: [] },
    tracker: { type: 'string', multiple: true, default: [] },
    'no-discovery': { type: 'boolean' }, seed: { type: 'boolean' },
    plain: { type: 'boolean' }, json: { type: 'boolean' }, quiet: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' }
  } })
  if (v.help || v.version) return { help: v.help, version: v.version }
  if (positionals.length !== 1) throw new Error('Provide exactly one .torrent file or magnet link. Use --help for usage.')
  if (v.json && v.quiet) throw new Error('--json and --quiet cannot be combined')
  for (const peer of v.peer) {
    if (!/^(?:\[[\da-f:]+\]|[^\s:]+):\d+$/i.test(peer)) throw new Error(`Invalid peer: ${peer}; use host:port or [IPv6]:port`)
    integer(peer.slice(peer.lastIndexOf(':') + 1), 'Peer port', 1, 65535)
  }
  for (const tracker of v.tracker) {
    let url
    try { url = new URL(tracker) } catch { throw new Error(`Invalid tracker URL: ${tracker}`) }
    if (!['udp:', 'http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) throw new Error(`Unsupported tracker protocol: ${url.protocol}`)
  }
  return {
    input: positionals[0], output: resolve(v.output), connections: integer(v.connections, 'Connections', 1, 10000),
    port: integer(v.port, 'Port', 0, 65535), timeout: integer(v.timeout, 'Timeout', 0, 2147483),
    downloadLimit: v['download-limit'] ? rate(v['download-limit']) : -1,
    uploadLimit: v['upload-limit'] ? rate(v['upload-limit']) : -1,
    peers: v.peer, trackers: v.tracker, discovery: !v['no-discovery'],
    seed: !!v.seed, plain: !!v.plain, json: !!v.json, quiet: !!v.quiet
  }
}
