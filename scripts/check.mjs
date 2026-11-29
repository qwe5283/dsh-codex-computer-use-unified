import { execFileSync } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const path = relative => fileURLToPath(new URL(relative, root));

async function collectMjs(directory) {
  const files = [];
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return files; throw error; }
  for (const entry of entries) {
    const target = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
    if (entry.isDirectory()) files.push(...await collectMjs(target));
    else if (entry.isFile() && entry.name.endsWith('.mjs')) files.push(fileURLToPath(target));
  }
  return files;
}

for (const directory of ['src', 'bin', 'scripts', 'test']) {
  for (const file of await collectMjs(new URL(`${directory}/`, root))) {
    execFileSync(process.execPath, ['--check', file], { windowsHide: true, stdio: 'inherit' });
  }
}
execFileSync(process.execPath, ['--check', path('lib/client.js')], { windowsHide: true, stdio: 'inherit' });

const manifest = JSON.parse(await readFile(path('package.json'), 'utf8'));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
assert(manifest.name === 'dsh-codex-computer-use-unified', 'package.json name 不正确。');
assert(Array.isArray(manifest.os) && manifest.os.includes('win32'), 'package.json os 必须包含 win32。');
assert(!manifest.dependencies || Object.keys(manifest.dependencies).length === 0, '运行时不允许外部 dependencies。');
assert(Array.isArray(manifest.files) && manifest.files.includes('lib'), 'package.json files 必须包含 lib。');
assert(!manifest.files.some(entry => /\.research|golden/.test(entry)), 'package.json files 不得包含 .research 或 golden。');
assert(manifest.dsh?.bundle?.patch, 'package.json 缺少 dsh.bundle.patch。');
assert(manifest.dsh?.client?.platform === 'web', 'dsh.client.platform 必须为 web。');
for (const key of ['.', './client', './locale/*.json', './icon']) assert(manifest.exports?.[key], `package.json exports 缺少 ${key}。`);

const patch = await readFile(path('cordis.patch.yml'), 'utf8');
assert(patch.includes(manifest.name), 'cordis.patch.yml 必须引用本包名。');
for (const localeFile of ['locale/en.json', 'locale/zh.json']) {
  const locale = JSON.parse(await readFile(path(localeFile), 'utf8'));
  assert(typeof locale?.meta?.title === 'string' && locale.meta.title.trim(), `${localeFile} 缺少 meta.title。`);
  assert(typeof locale?.meta?.description === 'string' && locale.meta.description.trim(), `${localeFile} 缺少 meta.description。`);
  if (locale.meta.detail !== undefined) {
    assert(typeof locale.meta.detail === 'string' && locale.meta.detail.trim(), `${localeFile} meta.detail 无效。`);
    assert((await stat(path(locale.meta.detail))).isFile(), `${localeFile} 的 meta.detail 目标不存在。`);
  }
}

const iconStats = await stat(path('icon.svg'));
assert(iconStats.size > 0 && iconStats.size <= 256 * 1024, `icon.svg 大小超出限制：${iconStats.size} bytes。`);
const icon = await readFile(path('icon.svg'), 'utf8');
assert(/<svg\b[^>]*>[\s\S]*<\/svg\s*>/i.test(icon), 'icon.svg 不是有效 SVG。');
assert(!/<(script|style|foreignObject|image|text)\b/i.test(icon), 'icon.svg 包含不允许的标签。');
assert(!/<!DOCTYPE|<!ENTITY|(?:href|src)\s*=\s*["'](?:https?:)?\/\//i.test(icon), 'icon.svg 必须自包含且不含外部资源。');

const clientStats = await stat(path('lib/client.js'));
assert(clientStats.size > 0, 'lib/client.js 为空。');
const client = await readFile(path('lib/client.js'), 'utf8');
assert(client.includes(manifest.name), 'lib/client.js 未包含本插件标识。');
console.log('JavaScript 语法、插件清单、本地化、图标与 Client 构建检查通过。');
