import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const PACKAGE_ID = 'dsh-codex-computer-use-unified'
const root = fileURLToPath(new URL('../', import.meta.url))
const entryPoint = path.join(root, 'client/src/index.tsx')
const outfile = path.join(root, 'lib/client.js')
const watch = process.argv.slice(2).includes('--watch')

function wrapClientModule(code) {
  return `window.__ModuleLoader__.load({\n`
    + `id: ${JSON.stringify(PACKAGE_ID)},\n`
    + `factory(require) {\n`
    + `var module = { exports: {} };\n`
    + `var exports = module.exports;\n`
    + `${code}\n`
    + `return module.exports;\n`
    + `},\n`
    + `});\n`
}

async function emit(result) {
  if (result.errors.length > 0) return
  const output = result.outputFiles?.[0]
  if (!output) throw new Error('esbuild did not produce a client bundle')
  await mkdir(path.dirname(outfile), { recursive: true })
  await writeFile(outfile, wrapClientModule(output.text), 'utf8')
}

const options = {
  entryPoints: [entryPoint],
  outfile,
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'],
  loader: { '.css': 'text', '.png': 'dataurl' },
  minify: true,
  legalComments: 'none',
  charset: 'utf8',
  plugins: [{
    name: 'dsh-client-module-loader',
    setup(build) {
      build.onEnd(emit)
    },
  }],
}

if (watch) {
  const context = await esbuild.context(options)
  await context.rebuild()
  await context.watch()
  console.info(`[cxu] watching ${path.relative(root, entryPoint)}`)
} else {
  await esbuild.build(options)
}
