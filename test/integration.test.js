import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readFile, rm, open, symlink, appendFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import WebTorrent from 'webtorrent'

const cli = fileURLToPath(new URL('../bin/torrent-cli.js', import.meta.url))
const network = { dht: false, tracker: false, lsd: false, utPex: false, natUpnp: false, natPmp: false, utp: false }
let root, source, torrentPath, magnet, clients, peers
const payload = randomBytes(4 * 1024 * 1024 + 321)
const other = randomBytes(32777)

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'torrent-cli-test-'))
  source = join(root, 'source', 'fixture')
  await mkdir(join(source, 'nested'), { recursive: true })
  await writeFile(join(source, 'payload.bin'), payload)
  await writeFile(join(source, 'nested', 'other.bin'), other)
  await writeFile(join(source, 'empty.txt'), '')
  clients = [new WebTorrent(network), new WebTorrent(network)]
  const torrents = await Promise.all(clients.map(client => new Promise((resolve, reject) => {
    client.on('error', reject)
    client.seed(source, { announce: [], pieceLength: 16384 }, resolve)
  })))
  assert.equal(torrents[0].infoHash, torrents[1].infoHash)
  torrentPath = join(root, 'fixture.torrent')
  await writeFile(torrentPath, torrents[0].torrentFile)
  magnet = `magnet:?xt=urn:btih:${torrents[0].infoHash}`
  peers = clients.flatMap(client => ['--peer', `127.0.0.1:${client.torrentPort}`])
})
after(async () => {
  await Promise.all((clients || []).map(client => new Promise(resolve => client.destroy(resolve))))
  if (root) await rm(root, { recursive: true, force: true })
})

function run(args, onEvent) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = '', buffer = ''
    const events = []
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`CLI hung: ${stdout}\n${stderr}`)) }, 45000)
    child.stdout.on('data', chunk => {
      stdout += chunk
      buffer += chunk
      let index
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1)
        try { const event = JSON.parse(line); events.push(event); onEvent?.(event, child) } catch (error) {
          if (!(error instanceof SyntaxError)) { child.kill(); reject(error) }
        }
      }
    })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr, events }) })
  })
}
async function verify(output) {
  assert.deepEqual(await readFile(join(output, 'fixture', 'payload.bin')), payload)
  assert.deepEqual(await readFile(join(output, 'fixture', 'nested', 'other.bin')), other)
  assert.equal((await readFile(join(output, 'fixture', 'empty.txt'))).length, 0)
}
function argumentsFor(input, output, withPeers = true) {
  return [input, '--output', output, '--no-discovery', '--timeout', '20', '--json', ...(withPeers ? peers : [])]
}

test('torrent file: verified multifile download from concurrent peers and offline resume', { timeout: 45000 }, async () => {
  const output = join(root, 'file-download')
  const uploadsBefore = clients.map(client => client.torrents[0].uploaded)
  const result = await run([...argumentsFor(torrentPath, output), '--download-limit', '1MiB'])
  assert.equal(result.code, 0, result.stdout + result.stderr)
  assert.ok(result.events.some(e => e.event === 'complete'))
  assert.ok(result.events.some(e => e.event === 'progress' && e.peers >= 2), 'should connect to multiple peers')
  assert.ok(clients.every((client, index) => client.torrents[0].uploaded > uploadsBefore[index]), 'both seeders must transfer data')
  await verify(output)
  await appendFile(join(output, 'fixture', 'payload.bin'), 'stale trailing bytes')
  await writeFile(join(output, 'fixture', 'empty.txt'), 'stale empty-file content')
  const resumed = await run(argumentsFor(torrentPath, output, false))
  assert.equal(resumed.code, 0, resumed.stdout + resumed.stderr)
  assert.ok(resumed.events.some(e => e.event === 'complete'))
  assert.ok(resumed.events.filter(e => e.event === 'progress').every(e => e.received === 0), 'verified resume should use no network data')
  await verify(output)
  // Corrupt one piece: re-verification must detect and repair it.
  const handle = await open(join(output, 'fixture', 'payload.bin'), 'r+')
  await handle.write(Buffer.alloc(16384), 0, 16384, 0)
  await handle.close()
  const repaired = await run(argumentsFor(torrentPath, output))
  assert.equal(repaired.code, 0, repaired.stdout + repaired.stderr)
  const repairProgress = repaired.events.filter(e => e.event === 'progress').at(-1)
  assert.ok(repairProgress.received > 0 && repairProgress.received < payload.length, 'only corrupt pieces should be downloaded')
  await verify(output)
})

test('magnet: obtains metadata from peers and downloads all files', { timeout: 45000 }, async () => {
  const output = join(root, 'magnet-download')
  const result = await run(argumentsFor(magnet + '&so=0', output))
  assert.equal(result.code, 0, result.stdout + result.stderr)
  assert.ok(result.events.some(e => e.event === 'metadata' && e.files.length === 3))
  await verify(output)
})

test('interrupt preserves pieces and subsequent command resumes', { timeout: 45000, skip: process.platform === 'win32' }, async () => {
  const output = join(root, 'interrupted')
  let interrupted = false
  const result = await run([...argumentsFor(torrentPath, output), '--download-limit', '256KiB'], (event, child) => {
    if (!interrupted && event.event === 'progress' && event.piecesComplete > 0 && event.progress < 1) {
      interrupted = true; child.kill('SIGINT')
    }
  })
  assert.ok(interrupted)
  assert.equal(result.code, 130, result.stdout + result.stderr)
  assert.ok(result.events.some(e => e.event === 'stopped'))
  const resumed = await run(argumentsFor(torrentPath, output))
  assert.equal(resumed.code, 0, resumed.stdout + resumed.stderr)
  assert.ok(resumed.events.some(e => e.event === 'progress' && e.state === 'downloading' && e.piecesComplete > 0))
  await verify(output)
})

test('stalled metadata discovery times out with a useful error', async () => {
  const result = await run([magnet, '--output', join(root, 'timeout'), '--no-discovery', '--timeout', '1', '--json'])
  assert.equal(result.code, 1)
  assert.match(result.events.find(e => e.event === 'error').message, /No verified-piece progress/)
})

test('seed mode stays alive until SIGTERM', { skip: process.platform === 'win32' }, async () => {
  const result = await run([...argumentsFor(torrentPath, dirname(source), false), '--seed'], (event, child) => {
    if (event.event === 'seeding') child.kill('SIGTERM')
  })
  assert.equal(result.code, 143, result.stdout + result.stderr)
  assert.ok(result.events.some(e => e.event === 'complete'))
  assert.ok(result.events.some(e => e.event === 'seeding'))
})

test('CLI reports invalid inputs and supports help/version without network', async () => {
  assert.equal((await run(['--help'])).code, 0)
  assert.match((await run(['--version'])).stdout, /^1\.0\.0/)
  const invalid = await run(['magnet:?dn=bad', '--json'])
  assert.equal(invalid.code, 2)
  assert.equal(invalid.events[0].event, 'error')
  const missing = await run([join(root, 'missing.torrent'), '--quiet'])
  assert.equal(missing.code, 2)
  assert.equal(missing.stdout, '')
  assert.match(missing.stderr, /Cannot read/)
})


test('rejects unsafe destination symlinks before writing data', async () => {
  const output = join(root, 'unsafe-output')
  const elsewhere = join(root, 'elsewhere')
  await mkdir(output)
  await mkdir(elsewhere)
  await symlink(elsewhere, join(output, 'fixture'), process.platform === 'win32' ? 'junction' : 'dir')
  const result = await run(argumentsFor(torrentPath, output))
  assert.equal(result.code, 1, result.stdout + result.stderr)
  assert.match(result.events.find(e => e.event === 'error').message, /symbolic link/)
  await assert.rejects(readFile(join(elsewhere, 'payload.bin')), { code: 'ENOENT' })
})

test('plain and quiet output complete without terminal escape sequences', async () => {
  const args = [torrentPath, '--output', dirname(source), '--no-discovery']
  const plain = await run(args)
  assert.equal(plain.code, 0, plain.stdout + plain.stderr)
  assert.match(plain.stdout, /Complete:/)
  assert.ok(!plain.stdout.includes('\x1b'))
  const quiet = await run([...args, '--quiet'])
  assert.equal(quiet.code, 0, quiet.stderr)
  assert.equal(quiet.stdout, '')
  assert.equal(quiet.stderr, '')
})

test('real TTY: live download, keyboard views, resize, completion and terminal restoration', { skip: process.platform === 'win32', timeout: 45000 }, async () => {
  const { runPty } = await import('./helpers/pty.js')
  const output = join(root, 'tui-download')
  let stage = 0
  const result = await runPty([cli, torrentPath, '-o', output, '--no-discovery', ...peers, '--download-limit', '1MiB'], (screen, keys) => {
    if (stage === 0 && screen.includes('Downloading') && /PIECES · [1-9]\d*\//.test(screen)) {
      stage++; keys.type('\t')
    } else if (stage === 1 && screen.includes('▸ ACTIVITY')) {
      stage++; keys.resize(45, 16)
    } else if (stage === 2 && screen.includes('TORRENT')) {
      stage++; keys.type('f'); keys.resize(100, 30)
    } else if (stage === 3 && screen.includes('▸ FILES') && screen.split('\n')[0].indexOf('Downloading') > 60) {
      stage++
    }
  })
  assert.equal(result.exit, 0, result.raw)
  assert.equal(stage, 4)
  assert.ok(result.screens.some(screen => screen.includes('payload.bin')))
  assert.ok(result.screens.some(screen => /PIECES · [1-9]\d*\//.test(screen)))
  assert.ok(result.screens.some(screen => screen.includes('last 60 samples')))
  assert.ok(!result.raw.includes('\ufffd'), 'PTY transport must preserve split UTF-8 characters')
  assert.ok(result.restored, 'raw input mode must be restored')
  assert.ok(result.normal, 'alternate screen must be closed')
  assert.match(result.screens.at(-1), /Complete: fixture/)
  await verify(output)
})

test('real TTY: q exits discovery safely and restores the cursor and input mode', { skip: process.platform === 'win32' }, async () => {
  const { runPty } = await import('./helpers/pty.js')
  let sent = false
  const result = await runPty([cli, magnet, '-o', join(root, 'tui-quit'), '--no-discovery'], (screen, keys) => {
    if (!sent && screen.includes('Finding peers')) { sent = true; keys.type('q') }
  })
  assert.equal(result.exit, 130, result.raw)
  assert.ok(result.restored && result.normal)
  assert.match(result.raw, /\x1b\[\?25h/)
  assert.match(result.screens.at(-1), /Stopped/)
})

test('real TTY: timeout restores terminal and leaves a readable error', { skip: process.platform === 'win32' }, async () => {
  const { runPty } = await import('./helpers/pty.js')
  const result = await runPty([cli, magnet, '-o', join(root, 'tui-timeout'), '--no-discovery', '--timeout', '1'])
  assert.equal(result.exit, 1, result.raw)
  assert.ok(result.restored && result.normal)
  assert.match(result.screens.at(-1), /No verified-piece progress/)
})


test('real TTY: completed seed dashboard stays open and Ctrl+C stops it', { skip: process.platform === 'win32' }, async () => {
  const { runPty } = await import('./helpers/pty.js')
  let sent = false
  const result = await runPty([cli, torrentPath, '-o', dirname(source), '--no-discovery', '--seed'], (screen, keys) => {
    if (!sent && screen.includes('Seeding')) { sent = true; keys.type('\x03') }
  })
  assert.ok(sent)
  assert.equal(result.exit, 130, result.raw)
  assert.ok(result.restored && result.normal)
  assert.match(result.screens.at(-1), /Stopped/)
})
