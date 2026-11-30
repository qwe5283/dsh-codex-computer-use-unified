import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { buildHarness } from './build-harness.mjs'

const bundle = new URL('../../.tmp/visual/', import.meta.url)
const files = new Map([
  ['/harness.html', [new URL('./harness.html', import.meta.url), 'text/html']],
  ['/harness.bundle.js', [new URL('harness.bundle.js', bundle), 'text/javascript']],
  ['/harness.bundle.css', [new URL('harness.bundle.css', bundle), 'text/css']],
])

export async function serveHarness() {
  await buildHarness()
  const server = createServer(async (request, response) => {
    if (request.url === '/favicon.ico') return response.writeHead(204).end()
    const file = files.get(request.url === '/' ? '/harness.html' : request.url)
    if (!file) return response.writeHead(404).end()
    const [path, type] = file
    try {
      const body = await readFile(path)
      response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' }).end(body)
    } catch {
      response.writeHead(500).end()
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    url: `http://127.0.0.1:${server.address().port}/harness.html`,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const harness = await serveHarness()
  console.log(harness.url)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void harness.close())
}
