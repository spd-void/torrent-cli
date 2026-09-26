import { emitKeypressEvents } from 'node:readline'
import stringWidth from 'string-width'
import { bytes, clean, duration } from './format.js'

const ESC = '\x1b['
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const percent = value => `${(clamp(value || 0, 0, 1) * 100).toFixed(1)}%`
const palette = { blue: '94', cyan: '96', green: '92', amber: '93', red: '91', dim: '2', bold: '1' }

// Measure terminal cells, not UTF-16 code units. Only our own SGR styles survive.
export function fit(text, width, pad = false) {
  width = Math.max(0, width)
  const clipped = stringWidth(text) > width
  const limit = clipped ? Math.max(0, width - 1) : width
  let result = '', used = 0
  outer: for (const token of text.match(/\x1b\[[\d;]*m|[^\x1b]+/g) || []) {
    if (token.startsWith('\x1b')) { result += token; continue }
    for (const { segment } of segmenter.segment(token)) {
      const cells = stringWidth(segment)
      if (used + cells > limit) break outer
      result += segment; used += cells
    }
  }
  if (clipped && width > 0) { result += '…'; used++ }
  if (text.includes('\x1b')) result += `${ESC}0m`
  return result + (pad ? ' '.repeat(Math.max(0, width - used)) : '')
}

export function sparkline(history, width) {
  const values = history.slice(-Math.max(1, width))
  const peak = Math.max(1, ...values)
  return values.map(value => value > 0 ? '▁▂▃▄▅▆▇█'[Math.min(7, Math.floor(value / peak * 7))] : '·').join('').padStart(width, ' ')
}

export function createModel() {
  return { state: 'discovering', files: [], activity: [], history: [], progress: 0, downloaded: 0,
    total: 0, downloadSpeed: 0, uploadSpeed: 0, peers: 0, elapsed: 0, eta: null,
    piecesComplete: 0, piecesTotal: 0, uploaded: 0, tab: 'files', offset: 0, help: false }
}

export function updateModel(model, event, data, now = new Date()) {
  if (event === 'start') Object.assign(model, data)
  if (event === 'metadata') Object.assign(model, data, { state: 'verifying' })
  if (event === 'progress') {
    Object.assign(model, data)
    // One speed sample per elapsed second, independent of keypress/resize redraws.
    const second = Math.floor(data.elapsed || 0)
    if (second !== model.lastSample) {
      model.history.push(data.downloadSpeed || 0)
      model.history = model.history.slice(-60)
      model.lastSample = second
    }
  }
  const messages = {
    start: 'Looking for peers and torrent metadata',
    metadata: `Metadata received · ${data.files?.length || 0} files`,
    warning: data.message,
    complete: 'All files verified and saved',
    seeding: 'Sharing completed files with peers',
    stopped: 'Stopped · downloaded pieces saved',
    error: data.message
  }
  if (event === 'complete') Object.assign(model, data, { state: 'complete', progress: 1 })
  if (event === 'seeding') model.state = 'seeding'
  if (event === 'stopped') model.state = 'stopped'
  if (event === 'error') model.state = 'error'
  if (messages[event]) {
    model.activity.push({ time: now.toLocaleTimeString('en-GB', { hour12: false }), event, message: clean(messages[event]) })
    model.activity = model.activity.slice(-100)
  }
}

export function renderDashboard(model, { columns = 80, rows = 24, color = true, interactive = true } = {}) {
  const width = Math.max(1, columns - 1)
  const height = Math.max(1, rows - 1)
  const ink = (text, tone) => color ? `${ESC}${palette[tone]}m${text}${ESC}0m` : text
  const line = text => fit(text, width)
  const inset = text => line(`  ${text}`)
  const inner = Math.max(1, width - 4)
  const pair = (left, right) => left + ' '.repeat(Math.max(1, inner - stringWidth(left) - stringWidth(right))) + right
  const rule = label => inset(ink(`─ ${label} ${'─'.repeat(Math.max(0, inner - stringWidth(label) - 3))}`, 'dim'))
  const stateNames = { discovering: 'Finding peers', verifying: 'Checking existing files', downloading: 'Downloading', complete: 'Complete', seeding: 'Seeding', stopped: 'Stopped', error: 'Failed', stopping: 'Stopping' }
  const stateColor = ['complete', 'seeding'].includes(model.state) ? 'green' : model.state === 'error' ? 'red' : 'cyan'
  const status = stateNames[model.state] || model.state
  const title = clean(model.name || 'Waiting for torrent metadata…')
  const eta = model.eta == null ? '—' : duration(model.eta)
  const barWidth = Math.max(4, inner - 10)
  const filled = Math.round(clamp(model.progress || 0, 0, 1) * barWidth)
  const bar = ink('━'.repeat(filled), stateColor) + ink('─'.repeat(barWidth - filled), 'dim')
  const footer = model.help ? 'Esc close help · q quit' : interactive ? 'Tab views · ↑↓ scroll · ? help · q quit' : 'Ctrl+C stop · pieces saved automatically'
  if (width < 38 || height < 11) {
    const compact = [ink('TORRENT / ' + status, 'cyan'), title,
      `${percent(model.progress)} · ${bytes(model.downloaded)} / ${bytes(model.total)}`,
      `↓ ${bytes(model.downloadSpeed)}/s · ${model.peers} peers`,
      `ETA ${eta} · ${duration(model.elapsed)} elapsed`, footer]
    return compact.slice(0, height).map(line)
  }
  const lines = [
    inset(pair(ink('TORRENT', 'bold') + ink(' / transfer', 'dim'), ink(`● ${status}`, stateColor))),
    inset(ink(title, 'bold')),
    inset(ink(fit(clean(model.output || ''), inner), 'dim')),
    '', inset(`${bar}  ${ink(percent(model.progress).padStart(6), 'bold')}`),
    inset(pair(`${bytes(model.downloaded)} ${ink('/ ' + bytes(model.total), 'dim')}`, `ETA ${ink(eta, 'bold')}`)),
    '',
    inset(`↓ ${ink(bytes(model.downloadSpeed) + '/s', 'cyan')}    ↑ ${ink(bytes(model.uploadSpeed) + '/s', 'green')}    ${ink(String(model.peers), 'bold')} ${model.peers === 1 ? 'peer' : 'peers'}`)
  ]
  if (height >= 22) {
    const chartWidth = Math.min(60, Math.max(4, inner - 20))
    lines.push(inset(ink(sparkline(model.history, chartWidth), 'cyan') + ink('  last 60 samples', 'dim')))
    lines.push(inset(ink(`Elapsed ${duration(model.elapsed)}  ·  Uploaded ${bytes(model.uploaded)}  ·  ${model.connections || 100} peer limit`, 'dim')))
  }
  if (height >= 19) {
    lines.push(rule(`PIECES · ${model.piecesComplete}/${model.piecesTotal} verified`))
    const map = model.pieceMap || []
    const cells = Math.min(inner, map.length)
    let strip = ''
    for (let i = 0; i < cells; i++) {
      const bucket = map.slice(Math.floor(i * map.length / cells), Math.floor((i + 1) * map.length / cells))
      const value = bucket.reduce((sum, n) => sum + n, 0) / bucket.length
      strip += value === 1 ? ink('█', 'blue') : value > 0 ? ink('▒', 'cyan') : ink('░', 'dim')
    }
    lines.push(inset(strip || ink('Piece map appears when metadata arrives', 'dim')))
  }
  // Reserve the final two rows for the activity hint and keyboard controls.
  const bodyStart = lines.length + 1
  const capacity = Math.max(0, height - bodyStart - 2)
  if (capacity > 0) {
    const count = model.tab === 'files' ? model.files.length : model.activity.length
    const offset = clamp(model.offset, 0, Math.max(0, count - capacity))
    const tabs = `${model.tab === 'files' ? '▸ ' : ''}FILES (${model.files.length})   ${model.tab === 'activity' ? '▸ ' : ''}ACTIVITY (${model.activity.length})`
    lines.push(rule(model.help ? 'KEYBOARD' : tabs))
    if (model.help) {
      const help = ['Tab / f / a    Switch Files and Activity', '↑ ↓ / j k      Scroll the current view', 'PgUp / PgDn    Scroll a page', 'Home / End     Jump to first / last row', '? / Esc        Show / hide this help', 'q / Ctrl+C     Stop safely; keep downloaded pieces', 'Run the same command to resume.']
      lines.push(...help.slice(0, capacity).map(inset))
    } else if (count === 0) {
      lines.push(inset(ink('Waiting for metadata. Peer discovery is running.', 'dim')))
    } else if (model.tab === 'files') {
      for (const file of model.files.slice(offset, offset + capacity)) {
        const progress = file.progress || (model.state === 'complete' || model.state === 'seeding' ? 1 : 0)
        const right = `${bytes(file.length).padStart(10)}  ${percent(progress).padStart(6)}`
        const icon = progress >= 1 ? ink('✓', 'green') : ink('·', 'cyan')
        const name = fit(clean(file.path), Math.max(1, inner - stringWidth(right) - 4), true)
        lines.push(inset(`${icon} ${name}  ${right}`))
      }
    } else {
      for (const item of [...model.activity].reverse().slice(offset, offset + capacity)) {
        const tone = item.event === 'error' ? 'red' : item.event === 'warning' ? 'amber' : 'dim'
        lines.push(inset(ink(item.time, 'dim') + '  ' + ink(item.message, tone)))
      }
    }
    if (!model.help && count > capacity) {
      // Display the visible range in the section title without consuming a file row.
      lines[bodyStart - 1] = rule(`${tabs} · ${offset + 1}–${Math.min(count, offset + capacity)}/${count}`)
    }
  }
  while (lines.length < height - 2) lines.push('')
  const latest = model.activity.at(-1)
  lines.push(inset(latest ? ink(fit(latest.message, inner), latest.event === 'warning' ? 'amber' : latest.event === 'error' ? 'red' : 'dim') : ''))
  lines.push(inset(ink(footer, 'dim')))
  return lines.slice(0, height).map(line)
}

export function createDashboard({ stream = process.stdout, input = process.stdin, color = true,
  onQuit = () => process.kill(process.pid, 'SIGINT'), lifecycle = process } = {}) {
  const model = createModel()
  let active = false, closed = false, quitting = false
  const interactive = !!(input.isTTY && input.setRawMode)
  const wasRaw = input.isRaw
  const wasFlowing = input.readableFlowing
  const draw = () => {
    if (!active || closed) return
    const lines = renderDashboard(model, { columns: stream.columns, rows: stream.rows, color, interactive })
    const height = Math.max(1, (stream.rows || 24) - 1)
    // Rewrite complete lines in a single write to avoid flicker, leaving scrollback intact.
    stream.write(`${ESC}H` + Array.from({ length: height }, (_, i) => `${lines[i] || ''}${ESC}0m${ESC}K`).join('\r\n'))
  }
  const onResize = () => { if (active) { stream.write(`${ESC}2J`); draw() } }
  const onKey = (text, key = {}) => {
    if (quitting || closed) return
    if (text === 'q' || (key.ctrl && key.name === 'c')) {
      quitting = true; model.state = 'stopping'; draw(); onQuit(); return
    }
    if (key.name === 'tab') { model.tab = model.tab === 'files' ? 'activity' : 'files'; model.offset = 0 }
    if (text === 'f' || text === 'a') { model.tab = text === 'f' ? 'files' : 'activity'; model.offset = 0; model.help = false }
    if (text === '?') model.help = !model.help
    if (key.name === 'escape') model.help = false
    const count = model.tab === 'files' ? model.files.length : model.activity.length
    const height = (stream.rows || 24) - 1
    const page = Math.max(1, height - 11 - (height >= 22 ? 2 : 0) - (height >= 19 ? 2 : 0))
    const maxOffset = Math.max(0, count - page)
    model.offset = clamp(model.offset, 0, maxOffset)
    if (key.name === 'down' || text === 'j') model.offset++
    if (key.name === 'up' || text === 'k') model.offset--
    if (key.name === 'pagedown') model.offset += page
    if (key.name === 'pageup') model.offset -= page
    if (key.name === 'home') model.offset = 0
    if (key.name === 'end') model.offset = maxOffset
    model.offset = clamp(model.offset, 0, maxOffset)
    draw()
  }
  const close = () => {
    if (closed) return
    closed = true
    if (!active) return
    stream.off('resize', onResize)
    lifecycle.off('exit', close)
    if (interactive) {
      input.off('keypress', onKey)
      input.setRawMode(!!wasRaw)
      if (wasFlowing !== true) input.pause()
    }
    stream.write(`${ESC}0m${ESC}?25h${ESC}?1049l`)
    active = false
  }
  return {
    model, close,
    update(event, data) {
      if (closed) return
      if (event === 'start' && !active) {
        active = true
        lifecycle.once('exit', close)
        stream.on('resize', onResize)
        stream.write(`${ESC}?1049h${ESC}?25l${ESC}2J`)
        if (interactive) { emitKeypressEvents(input); input.setRawMode(true); input.on('keypress', onKey); input.resume() }
      }
      updateModel(model, event, data)
      draw()
    }
  }
}
