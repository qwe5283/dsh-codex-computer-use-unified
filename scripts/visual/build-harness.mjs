import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

export async function buildHarness() {
  await build({
    entryPoints: [fileURLToPath(new URL('./harness.tsx', import.meta.url))],
    outfile: fileURLToPath(new URL('../../.tmp/visual/harness.bundle.js', import.meta.url)),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    // Inline fixture assets so the isolated Chrome run needs only the harness JS and CSS routes.
    loader: { '.png': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"' },
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildHarness()
}
