import { execFileSync } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseSkillMarkdown } from '../src/host/skills.mjs';

const root = new URL('../', import.meta.url);
const path = relative => fileURLToPath(new URL(relative, root));
const assert = (condition, message) => { if (!condition) throw new Error(message); };

async function collect(directory, accept) {
  const files = [];
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return files; throw error; }
  for (const entry of entries) {
    const target = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
    if (entry.isDirectory()) files.push(...await collect(target, accept));
    else if (entry.isFile() && accept(entry.name)) files.push(fileURLToPath(target));
  }
  return files;
}

const collectMjs = directory => collect(directory, name => name.endsWith('.mjs'));
const collectText = directory => collect(directory, name => /\.(?:mjs|js|json|yml|md)$/u.test(name));

for (const directory of ['src', 'bin', 'scripts', 'test']) {
  for (const file of await collectMjs(new URL(`${directory}/`, root))) {
    execFileSync(process.execPath, ['--check', file], { windowsHide: true, stdio: 'inherit' });
  }
}
execFileSync(process.execPath, ['--check', path('lib/client.js')], { windowsHide: true, stdio: 'inherit' });

const manifest = JSON.parse(await readFile(path('package.json'), 'utf8'));
assert(manifest.name === 'dsh-codex-computer-use-unified', 'package.json name 不正确。');
assert(Array.isArray(manifest.os) && manifest.os.includes('win32'), 'package.json os 必须包含 win32。');
assert(!manifest.dependencies || Object.keys(manifest.dependencies).length === 0, '运行时不允许外部 dependencies。');
assert(Array.isArray(manifest.files) && manifest.files.includes('lib'), 'package.json files 必须包含 lib。');
assert(!manifest.files.some(entry => /^skills(?:\/|$)/u.test(entry)), 'package.json files 不得包含 skills（D23 无降级回退）。');
assert(!manifest.files.some(entry => /\.research|golden/u.test(entry)), 'package.json files 不得包含 .research 或 golden。');
assert(manifest.dsh?.bundle?.patch, 'package.json 缺少 dsh.bundle.patch。');
assert(manifest.dsh?.client?.platform === 'web', 'dsh.client.platform 必须为 web。');
for (const key of ['.', './client', './locale/*.json', './icon']) assert(manifest.exports?.[key], `package.json exports 缺少 ${key}。`);

// D23: skills are mirrored at runtime from the locally installed Codex Desktop, never packaged.
let skillsDirectoryExists = false;
try { skillsDirectoryExists = (await stat(path('skills'))).isDirectory(); } catch {}
assert(!skillsDirectoryExists, '仓库根下不得存在 skills/ 目录（D23：原生 Skill 由宿主运行时只读镜像）。');

// D26: slash commands were removed in favor of pure Skill entrypoints.
let commandsModuleExists = false;
try { commandsModuleExists = (await stat(path('src/host/commands.mjs'))).isFile(); } catch {}
assert(!commandsModuleExists, 'src/host/commands.mjs 不得残留（D26：已移除同名斜杠指令，改为纯 Skill 入口）。');

// D27: removed dual appearance / local Codex asset bridge / sprite generator files.
for (const retiredFile of [
  'src/shared/asar-reader.mjs',
  'assets/computer-sprite.png',
  'client/src/local-assets.ts',
  'scripts/generate-computer-sprite.mjs',
]) {
  let exists = false;
  try { await stat(path(retiredFile)); exists = true; } catch {}
  assert(!exists, `${retiredFile} 不得残留（D27：已统一为 DSH 原生风格并移除双外观与本机资源桥）。`);
}

const nativeSkills = await import(new URL('../src/host/native-skills.mjs', import.meta.url).href);
const skillsModule = await import(new URL('../src/host/skills.mjs', import.meta.url).href);
for (const name of ['NATIVE_SKILL_SPECS', 'syncNativeSkillsMirror', 'buildHostAdapterPreamble']) {
  assert(name in nativeSkills, `src/host/native-skills.mjs 缺少导出 ${name}。`);
}
for (const name of ['UNIFIED_SKILL_NAMES', 'BUNDLED_SKILL_RANK', 'parseSkillMarkdown', 'registerUnifiedSkills', 'createSkillActivationGate']) {
  assert(name in skillsModule, `src/host/skills.mjs 缺少导出 ${name}。`);
}
assert(typeof nativeSkills.syncNativeSkillsMirror === 'function', 'syncNativeSkillsMirror 必须是函数。');
assert(typeof nativeSkills.buildHostAdapterPreamble === 'function', 'buildHostAdapterPreamble 必须是函数。');
assert(skillsModule.UNIFIED_SKILL_NAMES.computer === 'codex-computer-use', 'UNIFIED_SKILL_NAMES.computer 必须为 codex-computer-use。');
assert(skillsModule.UNIFIED_SKILL_NAMES.browser === 'codex-browser-use', 'UNIFIED_SKILL_NAMES.browser 必须为 codex-browser-use。');

const specs = nativeSkills.NATIVE_SKILL_SPECS;
assert(specs.computer.registeredName === 'codex-computer-use', 'computer 侧注册名必须为 codex-computer-use。');
assert(specs.computer.nativeName === 'computer-use', 'computer 侧原生名必须为 computer-use。');
assert(specs.computer.pluginDir === 'computer-use', 'computer 侧原生插件目录必须为 computer-use。');
for (const relPath of ['skills/computer-use/SKILL.md', 'docs/guidance.md', 'docs/api.md', 'docs/confirmations.md']) {
  assert(specs.computer.mirrorFiles.includes(relPath), `computer 侧镜像清单缺少 ${relPath}。`);
}
assert(specs.browser.registeredName === 'codex-browser-use', 'browser 侧注册名必须为 codex-browser-use。');
assert(specs.browser.nativeName === 'control-chrome', 'browser 侧原生名必须为 control-chrome。');
assert(specs.browser.pluginDir === 'chrome', 'browser 侧原生插件目录必须为 chrome。');
assert(!Object.values(specs).some(spec => spec.pluginDir === 'browser'), 'D23 禁止镜像 plugins/browser（IAB）。');
assert(Array.isArray(specs.browser.stubFiles) && specs.browser.stubFiles.length === 1, 'browser 侧必须提供 browser-client.mjs 占位桩。');
const stub = specs.browser.stubFiles[0];
assert(stub.relPath === 'scripts/browser-client.mjs', '占位桩路径必须为 scripts/browser-client.mjs。');
assert(stub.content.split('\n').filter(Boolean).length === 2, '占位桩必须只有 2 行纯注释/空导出。');
assert(!/OpenAI|Copyright|SPDX/u.test(stub.content), '占位桩不得包含任何 OpenAI 源码或版权头。');

const computerPreamble = nativeSkills.buildHostAdapterPreamble('computer', {});
for (const token of ['codex_computer_js', 'codex_computer_status', 'codex_computer_stop', 'confirm: true', 'title']) {
  assert(computerPreamble.includes(token), `电脑侧适配头缺少 ${token}。`);
}
assert(nativeSkills.buildHostAdapterPreamble('computer', {}) === computerPreamble, '电脑侧适配头必须确定且稳定。');
const browserPreamble = nativeSkills.buildHostAdapterPreamble('browser', { pluginRoot: 'C:\\data\\native-skills\\1\\chrome' });
for (const token of ['codex_browser_js', 'reset_repl: true', 'max_output_tokens', 'codex_browser_status', 'confirm: true']) {
  assert(browserPreamble.includes(token), `浏览器侧适配头缺少 ${token}。`);
}
assert(browserPreamble.includes('C:/data/native-skills/1/chrome'), '浏览器侧适配头必须输出镜像插件根的绝对路径。');
assert(!browserPreamble.includes('\\'), '浏览器侧适配头中的绝对路径必须为 POSIX 形式。');

const proprietaryResidue = /SPDX-License-Identifier|Copyright\s*(?:\(c\)|©)?\s*OpenAI|©\s*OpenAI|OpenAI[^\r\n]*(?:all rights reserved|proprietary|confidential)/iu;
const shippedText = [
  ...await collectText(new URL('src/', root)),
  ...await collectText(new URL('bin/', root)),
  ...await collectText(new URL('test/', root)),
  path('package.json'),
  path('cordis.patch.yml'),
];
for (const file of shippedText) {
  const text = await readFile(file, 'utf8');
  assert(!proprietaryResidue.test(text), `${file} 含 OpenAI 专有内容残留（D23：禁止打包原生 Skill/文档）。`);
}
const nativeArtifact = /(?:^|[\\/])(?:browser-client\.mjs|extension-host\.exe|plugin\.json|extension-ids\.json)$/iu;
for (const directory of ['src', 'assets', 'bin', 'lib', 'locale']) {
  for (const file of await collect(new URL(`${directory}/`, root), () => true)) {
    assert(!nativeArtifact.test(file), `${file} 是不得打包的原生 OpenAI 资源（D23）。`);
  }
}

// Keep a zero-modification parse fixture so the frontmatter parser stays exercised.
const parsedFixture = parseSkillMarkdown('---\nname: codex-computer-use\ndescription: fixture\n---\n\nBody\n', 'fixture.md');
assert(parsedFixture.name === 'codex-computer-use' && parsedFixture.content === 'Body', 'parseSkillMarkdown 解析结果不正确。');

const patch = await readFile(path('cordis.patch.yml'), 'utf8');
assert(patch.includes(manifest.name), 'cordis.patch.yml 必须引用本包名。');
assert(!/\bappearance\s*:/u.test(patch), 'cordis.patch.yml 不得包含已废弃的 appearance: 配置（D27）。');
assert(!/\buseLocalCodexAssets\s*:/u.test(patch), 'cordis.patch.yml 不得包含已废弃的 useLocalCodexAssets: 配置（D27）。');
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

for (const docFile of ['README.md', 'LICENSE', 'docs/DETAIL.md', 'docs/DETAIL.zh.md', 'docs/preview.svg', 'docs/third-party-notices.md', 'docs/MIGRATION.md']) {
  assert((await stat(path(docFile))).isFile(), `缺少发布文档或资源：${docFile}。`);
}
const previewStats = await stat(path('docs/preview.svg'));
assert(previewStats.size > 0 && previewStats.size <= 5 * 1024 * 1024, `docs/preview.svg 大小超出限制：${previewStats.size} bytes。`);
const preview = await readFile(path('docs/preview.svg'), 'utf8');
assert(/<svg\b[^>]*width="640"[^>]*height="300"[^>]*viewBox="0 0 640 300"[^>]*>[\s\S]*<\/svg\s*>/i.test(preview), 'docs/preview.svg 尺寸或结构不符合 640×300 规范。');
assert(!/<(script|style|foreignObject|image|text)\b/i.test(preview), 'docs/preview.svg 包含不允许的标签。');
assert(!/<!DOCTYPE|<!ENTITY|(?:href|src)\s*=\s*["'](?:https?:)?\/\//i.test(preview), 'docs/preview.svg 必须自包含且不含外部资源。');
for (const detailFile of ['docs/DETAIL.md', 'docs/DETAIL.zh.md']) {
  const lines = (await readFile(path(detailFile), 'utf8')).trim().split(/\r?\n/);
  assert(lines.length === 1 && /^!\[[^\]]+\]\(preview\.svg\)$/.test(lines[0]), `${detailFile} 必须仅为单行 preview.svg 图片引用。`);
}

const clientStats = await stat(path('lib/client.js'));
assert(clientStats.size > 0, 'lib/client.js 为空。');
const client = await readFile(path('lib/client.js'), 'utf8');
assert(client.includes(manifest.name), 'lib/client.js 未包含本插件标识。');
assert(!client.includes('/cxu/local-asset/v1'), 'lib/client.js 不得包含已移除的 /cxu/local-asset/v1 路由（D27）。');
assert(!client.includes('data-appearance'), 'lib/client.js 不得包含已移除的 data-appearance 属性（D27）。');
console.log('JavaScript 语法、插件清单、原生 Skill 镜像契约（D23）、D27 防回归、本地化、图标与 Client 构建检查通过。');
