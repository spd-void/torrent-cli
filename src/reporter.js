import { clearScreenDown, cursorTo, moveCursor } from 'node:readline'

// Torrent names and remote messages must never inject terminal control sequences.
export const clean = value => String(value).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
export function bytes(value) {
  let n = Math.max(0, value || 0)
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`
}
export function duration(seconds) {
  if (seconds === null || !Number.isFinite(seconds)) return 'unknown'
  const s = Math.max(0, Math.ceil(seconds))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`
}
export function reporter({ json, quiet }, stream = process.stdout, errors = process.stderr) {
  let active = 0
  let lastProgress = 0
  const clear = () => {
    if (active) { moveCursor(stream, 0, -(active - 1)); cursorTo(stream, 0); clearScreenDown(stream); active = 0 }
  }
  return (event, data = {}) => {
    if (quiet && event !== 'error') return
    if (json) { stream.write(`${JSON.stringify({ event, timestamp: new Date().toISOString(), ...data })}\n`); return }
    if (event === 'progress') {
      if (!stream.isTTY && Date.now() - lastProgress < 5000) return
      lastProgress = Date.now()
      const bar = '='.repeat(Math.floor(data.progress * 20)).padEnd(20, '-')
      const line = `${data.state} [${bar}] ${(data.progress * 100).toFixed(1)}% | ${bytes(data.downloaded)}/${bytes(data.total)} | down ${bytes(data.downloadSpeed)}/s up ${bytes(data.uploadSpeed)}/s | ${data.peers} peers | ${data.piecesComplete}/${data.piecesTotal} pieces | ETA ${duration(data.eta)}`
      clear()
      if (stream.isTTY) {
        const lines = [
          `${data.state} [${bar}] ${(data.progress * 100).toFixed(1)}% | ${bytes(data.downloaded)}/${bytes(data.total)}`,
          `Down ${bytes(data.downloadSpeed)}/s | Up ${bytes(data.uploadSpeed)}/s | ${data.peers} peers | ETA ${duration(data.eta)}`,
          `${data.piecesComplete}/${data.piecesTotal} pieces verified`
        ]
        stream.write(lines.map(text => text.slice(0, Math.max(1, (stream.columns || 120) - 1))).join('\n'))
        active = lines.length
      } else stream.write(line + '\n')
      return
    }
    clear()
    const messages = {
      start: () => `Output: ${clean(data.output)}\nDiscovering peers and metadata…`,
      metadata: () => `${clean(data.name)} — ${bytes(data.total)}, ${data.files.length} file(s)\n${data.files.map(f => `  ${clean(f.path)} (${bytes(f.length)})`).join('\n')}`,
      warning: () => `Warning: ${clean(data.message)}`,
      complete: () => `Complete: ${clean(data.name)} (${bytes(data.total)}) in ${duration(data.elapsed)}\nSaved to ${clean(data.output)}`,
      seeding: () => 'Seeding. Press Ctrl+C to stop.',
      stopped: () => 'Stopped. Downloaded pieces are saved; run the same command to resume.',
      error: () => `Error: ${clean(data.message)}`
    }
    const message = messages[event]?.()
    if (message) (event === 'error' ? errors : stream).write(message + '\n')
  }
}
