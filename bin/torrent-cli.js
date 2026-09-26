#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { options, help } from '../src/options.js'
import { reporter } from '../src/reporter.js'

// Exiting a piped consumer (e.g. `head`) should not produce an EPIPE stack trace.
process.stdout.on('error', error => {
  if (error.code === 'EPIPE') process.kill(process.pid, 'SIGTERM')
  else throw error
})

let opts
try { opts = options(process.argv.slice(2)) } catch (error) {
  reporter({ json: process.argv.includes('--json') })('error', { message: error.message })
  process.exitCode = 2
}
if (opts?.help) process.stdout.write(help)
else if (opts?.version) {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  process.stdout.write(pkg.version + '\n')
} else if (opts) {
  const emit = reporter(opts)
  try {
    const { prepareInput, download } = await import('../src/download.js')
    let input
    try { input = await prepareInput(opts.input) } catch (error) {
      emit('error', { message: error.message }); process.exitCode = 2
    }
    if (input) {
      try { process.exitCode = await download(input, opts, emit) } catch (error) {
        emit('error', { message: error.message }); process.exitCode = 1
      }
    }
  } finally { emit.close() }
}
