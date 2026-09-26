import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import xterm from '@xterm/headless'

export function runPty(args, onScreen = () => {}) {
  return new Promise((resolve, reject) => {
    const terminal = new xterm.Terminal({ cols: 100, rows: 30, allowProposedApi: true })
    const bridge = spawn('python3', [fileURLToPath(new URL('./terminal_bridge.py', import.meta.url)), process.execPath, ...args])
    const screens = []
    let buffer = '', raw = '', stderr = '', result, chain = Promise.resolve()
    const timer = setTimeout(() => { bridge.stdin.end(); reject(new Error('PTY test timed out')) }, 45000)
    const controls = {
      type: text => bridge.stdin.write(JSON.stringify({ input: text }) + '\n'),
      resize: (cols, rows) => {
        terminal.resize(cols, rows)
        bridge.stdin.write(JSON.stringify({ resize: [cols, rows] }) + '\n')
      }
    }
    bridge.stdout.on('data', data => {
      buffer += data
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        const event = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1)
        chain = chain.then(async () => {
          if (event.data) {
            raw += event.data
            await new Promise(done => terminal.write(event.data, done))
            const screen = Array.from({ length: terminal.rows }, (_, i) => terminal.buffer.active.getLine(i)?.translateToString(true) || '').join('\n')
            screens.push(screen)
            await onScreen(screen, controls, terminal.buffer.active.type, terminal)
          } else result = event
        })
        chain.catch(() => bridge.stdin.end())
      }
    })
    bridge.stderr.on('data', data => { stderr += data })
    bridge.on('error', error => { clearTimeout(timer); terminal.dispose(); reject(error) })
    bridge.on('close', () => {
      clearTimeout(timer)
      chain.then(() => {
        const normal = terminal.buffer.active.type === 'normal'
        terminal.dispose()
        if (!result) reject(new Error(`PTY bridge failed: ${stderr}\n${raw.slice(-1000)}`))
        else resolve({ ...result, raw, screens, normal })
      }, error => { terminal.dispose(); reject(error) })
    })
  })
}
