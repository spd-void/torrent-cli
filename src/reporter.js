import { bytes, clean, duration } from './format.js'
import { createDashboard } from './tui.js'
export { bytes, clean, duration } from './format.js'

export function reporter(opts, stream = process.stdout, errors = process.stderr, input = process.stdin) {
  const { json, quiet, plain } = opts
  const useDashboard = stream.isTTY && !json && !quiet && !plain && process.env.TERM !== 'dumb'
  const dashboard = useDashboard ? createDashboard({ stream, input, color: process.env.NO_COLOR === undefined }) : null
  let lastProgress = 0, started = false, summary, closed = false
  const print = (event, data = {}) => {
    if (quiet && event !== 'error') return
    if (json) { stream.write(`${JSON.stringify({ event, timestamp: new Date().toISOString(), ...data })}\n`); return }
    if (event === 'progress') {
      if (Date.now() - lastProgress < 5000) return
      lastProgress = Date.now()
      const bar = '='.repeat(Math.floor(data.progress * 20)).padEnd(20, '-')
      stream.write(`${data.state} [${bar}] ${(data.progress * 100).toFixed(1)}% | ${bytes(data.downloaded)}/${bytes(data.total)} | down ${bytes(data.downloadSpeed)}/s up ${bytes(data.uploadSpeed)}/s | ${data.peers} peers | ${data.piecesComplete}/${data.piecesTotal} pieces | ETA ${duration(data.eta)}\n`)
      return
    }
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
  const emit = (event, data = {}) => {
    if (closed) return
    if (dashboard && (started || event === 'start')) {
      started = true
      dashboard.update(event, data)
      if (['complete', 'stopped', 'error'].includes(event)) summary = { event, data }
    } else print(event, data)
  }
  emit.wantsDetails = !!dashboard
  emit.close = () => {
    if (closed) return
    closed = true
    dashboard?.close()
    if (summary) print(summary.event, summary.data)
  }
  return emit
}
