import WebTorrent from 'webtorrent'
import parseTorrent from 'parse-torrent'
import { readFile, mkdir, access, realpath, open } from 'node:fs/promises'
import { lstatSync, constants } from 'node:fs'
import { resolve, relative, isAbsolute, sep, dirname } from 'node:path'

export async function prepareInput(input) {
  let source
  if (/^magnet:/i.test(input)) source = input
  else {
    try { source = await readFile(resolve(input)) } catch (error) {
      throw new Error(`Cannot read torrent file: ${error.message}`)
    }
  }
  let parsed
  try { parsed = await parseTorrent(source) } catch (error) {
    throw new Error(`Invalid torrent or magnet link: ${error.message}`)
  }
  if (!/^[a-f0-9]{40}$/i.test(parsed.infoHash || '')) throw new Error('A BitTorrent v1 info hash is required (v2-only torrents are not supported)')
  // Always download all files, even if a magnet contains a select-only parameter.
  delete parsed.so
  return parsed
}

export function validatePaths(root, files) {
  const seen = new Set()
  for (const file of files) {
    // The underlying store strips reserved filename characters. Reject them so
    // its on-disk path cannot differ from the path checked here.
    const parts = file.path.split(/[\\/]/)
    if ((sep === '/' && file.path.includes('\\')) || parts.some(part => !part || /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) {
      throw new Error(`Unsafe or unsupported torrent path: ${file.path}`)
    }
    const target = resolve(root, file.path)
    const rel = relative(root, target)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`Unsafe torrent path: ${file.path}`)
    if (seen.has(target)) throw new Error(`Duplicate torrent path: ${file.path}`)
    seen.add(target)
    let current = root
    for (const part of rel.split(sep)) {
      current = resolve(current, part)
      try {
        const stat = lstatSync(current)
        if (stat.isSymbolicLink()) throw new Error(`Refusing to write through a symbolic link: ${current}`)
        if (current === target ? !stat.isFile() : !stat.isDirectory()) throw new Error(`Incompatible existing path: ${current}`)
      } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
  }
}

export async function download(input, opts, emit, signals = process) {
  await mkdir(opts.output, { recursive: true })
  await access(opts.output, constants.W_OK)
  const root = await realpath(opts.output)
  return new Promise((resolveResult, reject) => {
    let client, torrent, timer, closing = false, completed = false
    let state = 'discovering'
    let lastActivity = Date.now()
    let piecesComplete = 0
    let pieceBuckets = [], pieceBucketSizes = []
    const started = Date.now()
    const finish = (error, code = 0) => {
      if (closing) return
      closing = true
      clearInterval(timer)
      const closed = closeError => {
        signals.removeListener('SIGINT', onInterrupt)
        signals.removeListener('SIGTERM', onTerminate)
        if (error || closeError) reject(error || closeError)
        else resolveResult(code)
      }
      if (client && !client.destroyed) client.destroy(closed)
      else closed()
    }
    const stop = code => { if (!closing) { emit('stopped', { code }); finish(null, code) } }
    const onInterrupt = () => stop(130)
    const onTerminate = () => stop(143)
    const snapshot = () => {
      if (!torrent || closing) return
      const total = torrent.length || 0
      const downloaded = torrent.downloaded || 0
      const speed = torrent.downloadSpeed || 0
      emit('progress', {
        state, name: torrent.name || null, infoHash: torrent.infoHash || null,
        progress: total ? Math.min(1, downloaded / total) : completed ? 1 : 0,
        downloaded, total, received: torrent.received || 0, downloadSpeed: speed, uploadSpeed: torrent.uploadSpeed || 0,
        uploaded: torrent.uploaded || 0, peers: torrent.numPeers || 0,
        piecesComplete, piecesTotal: torrent.pieces?.length || 0,
        eta: speed > 0 ? Math.max(0, total - downloaded) / speed : null,
        elapsed: (Date.now() - started) / 1000,
        ...(emit.wantsDetails ? {
          pieceMap: pieceBuckets.map((count, i) => count / pieceBucketSizes[i]),
          files: torrent.files.map(file => ({ path: file.path, length: file.length, progress: file.progress }))
        } : {})
      })
    }
    signals.on('SIGINT', onInterrupt)
    signals.on('SIGTERM', onTerminate)
    try {
      client = new WebTorrent({
        maxConns: opts.connections, torrentPort: opts.port,
        downloadLimit: opts.downloadLimit, uploadLimit: opts.uploadLimit,
        dht: opts.discovery, tracker: opts.discovery, lsd: opts.discovery, utPex: opts.discovery,
        webSeeds: opts.discovery, natUpnp: opts.discovery, natPmp: opts.discovery,
        // TCP works on all supported platforms without a native uTP addon.
        utp: false
      })
      client.on('error', error => finish(error))
      emit('start', { output: root, connections: opts.connections })
      torrent = client.add(input, {
        path: root, strategy: 'rarest', announce: opts.trackers,
        destroyStoreOnDestroy: false, skipVerify: false
      })
      torrent.on('error', error => finish(error))
      const warnings = new Set()
      torrent.on('warning', error => {
        if (!closing && !warnings.has(error.message)) {
          if (warnings.size >= 100) warnings.clear()
          warnings.add(error.message)
          emit('warning', { message: error.message })
        }
      })
      torrent.once('infoHash', () => { for (const peer of opts.peers) torrent.addPeer(peer) })
      torrent.once('metadata', () => {
        if (closing) return
        try { validatePaths(root, torrent.files) } catch (error) { finish(error); return }
        const count = Math.min(64, torrent.pieces.length)
        pieceBuckets = Array(count).fill(0)
        pieceBucketSizes = pieceBuckets.map((_, i) => Math.ceil((i + 1) * torrent.pieces.length / count) - Math.ceil(i * torrent.pieces.length / count))
        lastActivity = Date.now()
        state = 'verifying'
        emit('metadata', { name: torrent.name, infoHash: torrent.infoHash, total: torrent.length,
          files: torrent.files.map(file => ({ path: file.path, length: file.length })) })
        snapshot()
      })
      torrent.on('verified', index => {
        piecesComplete++
        if (pieceBuckets.length) pieceBuckets[Math.floor(index * pieceBuckets.length / torrent.pieces.length)]++
        lastActivity = Date.now()
      })
      torrent.once('ready', () => { state = 'downloading'; lastActivity = Date.now(); snapshot() })
      torrent.once('done', async () => {
        if (closing) return
        completed = true
        state = opts.seed ? 'seeding' : 'complete'
        try {
          // Materialize empty files and remove stale trailing bytes from resumed files.
          for (const file of torrent.files) {
            const target = resolve(root, file.path)
            await mkdir(dirname(target), { recursive: true })
            const handle = await open(target, file.length === 0 ? 'w' : 'r+')
            try { await handle.truncate(file.length) } finally { await handle.close() }
          }
          if (closing) return
          snapshot()
          emit('complete', { name: torrent.name, total: torrent.length, output: root, elapsed: (Date.now() - started) / 1000 })
          if (opts.seed) emit('seeding', { infoHash: torrent.infoHash })
          else finish()
        } catch (error) { finish(error) }
      })
      timer = setInterval(() => {
        if (!completed && opts.timeout && Date.now() - lastActivity >= opts.timeout * 1000) {
          finish(new Error(`No verified-piece progress for ${opts.timeout}s. Check peer availability or increase --timeout; saved pieces can be resumed.`))
        } else snapshot()
      }, 1000)
    } catch (error) { finish(error) }
  })
}
