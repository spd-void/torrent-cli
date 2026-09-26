import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'
import stringWidth from 'string-width'
import xterm from '@xterm/headless'
import { createDashboard, createModel, fit, renderDashboard, updateModel } from '../src/tui.js'
import { reporter } from '../src/reporter.js'

function fixture() {
  const model = createModel()
  updateModel(model, 'start', { output: '/downloads/Planète Terre', connections: 100 })
  updateModel(model, 'metadata', { name: 'Planète Terre — 地球 🌍', total: 8388608,
    files: Array.from({ length: 30 }, (_, i) => ({ path: `Earth/episode-${String(i + 1).padStart(2, '0')}-地球.mkv`, length: 1048576, progress: i / 29 })) })
  for (let i = 0; i < 40; i++) updateModel(model, 'progress', { state: 'downloading', progress: 0.625,
    downloaded: 5242880, total: 8388608, downloadSpeed: (3 + Math.sin(i)) * 1048576,
    uploadSpeed: 327680, peers: 18, piecesComplete: 320, piecesTotal: 512,
    elapsed: i, eta: 28, pieceMap: Array.from({ length: 64 }, (_, j) => j % 4 === 0 ? 0 : j % 5 === 0 ? 0.4 : 1) })
  return model
}
function terminalHarness() {
  const stream = new EventEmitter()
  Object.assign(stream, { isTTY: true, columns: 100, rows: 30, writes: [], write(text) { this.writes.push(text) } })
  const input = new PassThrough()
  Object.assign(input, { isTTY: true, isRaw: false, setRawMode(value) { this.isRaw = value } })
  const lifecycle = new EventEmitter()
  let quits = 0
  const dashboard = createDashboard({ stream, input, lifecycle, onQuit: () => { quits++ } })
  return { stream, input, lifecycle, dashboard, get quits() { return quits } }
}
const flush = () => new Promise(resolve => setImmediate(resolve))

test('dashboard fits wide, narrow and tiny terminals without splitting Unicode or overflowing', () => {
  for (const columns of [10, 37, 40, 60, 80, 120]) {
    for (const rows of [4, 12, 19, 24, 40]) {
      for (const tab of ['files', 'activity']) {
        const model = fixture(); model.tab = tab
        const lines = renderDashboard(model, { columns, rows })
        assert.ok(lines.length <= rows - 1, `${columns}x${rows} height`)
        for (const line of lines) assert.ok(stringWidth(line) <= columns - 1, `${columns}x${rows}: ${line}`)
      }
    }
  }
  assert.equal(fit('地球🌍e\u0301', 5), '地球…')
  assert.equal(fit('abc', 0), '')
  const screen = renderDashboard(fixture(), { columns: 100, rows: 30, color: false }).join('\n')
  assert.match(screen, /Planète Terre — 地球 🌍/)
  assert.match(screen, /62.5%/)
  assert.match(screen, /320\/512 verified/)
  assert.match(screen, /last 60 samples/)
  assert.ok(!screen.includes('\x1b'))
})

test('discovery, seeding, help and errors have meaningful views; history stays bounded', () => {
  const model = createModel()
  assert.match(renderDashboard(model).join('\n'), /Finding peers/)
  updateModel(model, 'seeding', {})
  assert.match(renderDashboard(model).join('\n'), /Seeding/)
  for (let i = 0; i < 200; i++) updateModel(model, 'warning', { message: `tracker ${i}\x1b[2J\ncontrol` })
  assert.equal(model.activity.length, 100)
  assert.ok(!model.activity[0].message.includes('\x1b'))
  model.help = true
  assert.match(stripVTControlCharacters(renderDashboard(model).join('\n')), /Stop safely/)
  updateModel(model, 'error', { message: 'Disk is full' })
  assert.match(renderDashboard(model).join('\n'), /Failed/)
  assert.match(renderDashboard(model).join('\n'), /Disk is full/)
})

test('keyboard views, help, scrolling, resize and quit work and restore terminal state', async () => {
  const h = terminalHarness()
  h.dashboard.update('start', { output: '/downloads' })
  Object.assign(h.dashboard.model, fixture())
  assert.equal(h.input.isRaw, true)
  h.input.write('\t'); await flush()
  assert.equal(h.dashboard.model.tab, 'activity')
  h.input.write('f'); await flush()
  h.input.write('\x1b[F'); await flush()
  const bottom = h.dashboard.model.offset
  assert.ok(bottom > 0)
  h.input.write('\x1b[A'); await flush()
  assert.equal(h.dashboard.model.offset, bottom - 1, 'scroll up immediately from End')
  h.input.write('?'); await flush()
  assert.equal(h.dashboard.model.help, true)
  h.stream.columns = 45; h.stream.rows = 14; h.stream.emit('resize')
  assert.ok(h.stream.writes.at(-1).includes('TORRENT'))
  h.input.write('q'); await flush()
  assert.equal(h.quits, 1)
  h.dashboard.close(); h.dashboard.close()
  assert.equal(h.input.isRaw, false)
  assert.equal(h.input.isPaused(), true)
  assert.equal(h.stream.listenerCount('resize'), 0)
  assert.equal(h.input.listenerCount('keypress'), 0)
  assert.equal(h.lifecycle.listenerCount('exit'), 0)
  assert.match(h.stream.writes.at(-1), /\x1b\[\?25h\x1b\[\?1049l/)
  h.input.destroy()
})

test('xterm renders one stable dashboard and returns to original scrollback on close', async () => {
  const h = terminalHarness()
  const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true })
  const write = text => new Promise(resolve => terminal.write(text, resolve))
  await write('original shell output\r\n')
  h.dashboard.update('start', { output: '/downloads' })
  Object.assign(h.dashboard.model, fixture())
  h.dashboard.update('warning', { message: 'A tracker did not respond; other peers are connected.' })
  await write(h.stream.writes.join(''))
  const screen = Array.from({ length: 30 }, (_, i) => terminal.buffer.active.getLine(i).translateToString(true)).join('\n')
  assert.equal(terminal.buffer.active.type, 'alternate')
  assert.match(screen, /62.5%/)
  assert.match(screen, /PIECES · 320\/512 verified/)
  assert.match(screen, /episode-01-地球.mkv/)
  assert.match(screen, /Tab views/)
  assert.equal(screen.match(/TORRENT/g).length, 1)
  h.dashboard.close()
  await write(h.stream.writes.at(-1))
  assert.equal(terminal.buffer.active.type, 'normal')
  assert.match(terminal.buffer.active.getLine(0).translateToString(), /original shell output/)
  h.input.destroy(); terminal.dispose()
})

test('plain, JSON and quiet modes never enter an alternate screen even on a TTY', () => {
  for (const options of [{ plain: true }, { json: true }, { quiet: true }]) {
    let text = ''
    const stream = { isTTY: true, write(chunk) { text += chunk } }
    const emit = reporter(options, stream, stream)
    emit('start', { output: '/tmp' }); emit('error', { message: 'test failure' }); emit.close()
    assert.ok(!text.includes('\x1b'))
    assert.equal(emit.wantsDetails, false)
  }
})
