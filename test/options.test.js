import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { options, rate } from '../src/options.js'
import { bytes, duration, clean, reporter } from '../src/reporter.js'
import { validatePaths, prepareInput } from '../src/download.js'

test('parses defaults, repeated peers, limits and output', () => {
  const parsed = options(['--peer', 'localhost:1234', '--peer', '[::1]:1235', '--download-limit', '2MiB', 'test.torrent'])
  assert.equal(parsed.connections, 100)
  assert.equal(parsed.downloadLimit, 2097152)
  assert.equal(parsed.peers.length, 2)
  assert.equal(rate('1.5MB/s'), 1500000)
  for (const args of [[], ['a', 'b'], ['--connections', '0', 'a'], ['--timeout', '-1', 'a'], ['--port', '65536', 'a'], ['--download-limit', '0', 'a'], ['--peer', 'x:0', 'a'], ['--wat', 'a'], ['--json', '--quiet', 'a']]) assert.throws(() => options(args))
})

test('formats status and strips terminal controls', () => {
  assert.equal(bytes(1024), '1.0 KiB')
  assert.equal(duration(65), '1m 5s')
  assert.equal(duration(null), 'unknown')
  assert.equal(clean('a\x1bb\nc'), 'a b c')
  let result = ''
  reporter({ json: true }, { write: text => { result += text } })('metadata', { name: 'test\nname' })
  assert.equal(result.split('\n').length, 2)
  assert.equal(JSON.parse(result).name, 'test\nname')
})

test('validates input before opening network sockets', async () => {
  await assert.rejects(prepareInput('magnet:?dn=no-hash'), /Invalid|info hash/)
  await assert.rejects(prepareInput('/does-not-exist.torrent'), /Cannot read/)
})

test('rejects paths escaping the output, duplicate paths, and symlinks', async t => {
  const root = await mkdtemp(join(tmpdir(), 'torrent-paths-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.throws(() => validatePaths(root, [{ path: '../escape' }]), /Unsafe/)
  for (const path of ['a:b', 'a\\b', 'folder/CON.txt', 'folder/trailing.']) {
    if (path === 'a\\b' && process.platform === 'win32') continue
    assert.throws(() => validatePaths(root, [{ path }]), /Unsafe/)
  }
  assert.throws(() => validatePaths(root, [{ path: 'same' }, { path: 'same' }]), /Duplicate/)
  await mkdir(join(root, 'target'))
  await symlink(join(root, 'target'), join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => validatePaths(root, [{ path: 'link/file' }]), /symbolic/)
  validatePaths(root, [{ path: 'valid/file' }])
})
