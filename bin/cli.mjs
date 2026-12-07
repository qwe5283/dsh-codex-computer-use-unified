#!/usr/bin/env node
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserAccessBroker } from '../src/browser/access-broker.mjs';
import { validateWorkerCodexHome } from '../src/computer/overlay-config.mjs';
import { inspectUnifiedEnvironment } from '../src/shared/discovery.mjs';
import { PerSessionPool, SingleOwnerPool } from '../src/shared/pools.mjs';

const usage = '用法：dsh-codex-computer-use-unified doctor [--no-probe] [--sky-dir <path>] [--browser-desktop-dir <path>] [--codex-path <path>]';

function parseArgs(argv) {
  const args = [...argv];
  const command = args[0] && !args[0].startsWith('--') ? args.shift() : 'doctor';
  if (command !== 'doctor') throw new Error(usage);
  const options = { probe: true };
  const flags = { '--sky-dir': 'skyDir', '--browser-desktop-dir': 'browserDesktopDir', '--codex-path': 'codexPath' };
  while (args.length) {
    const flag = args.shift();
    if (flag === '--no-probe') { options.probe = false; continue; }
    const key = flags[flag];
    if (!key || !args.length || args[0].startsWith('--')) throw new Error(usage);
    options[key] = args.shift();
  }
  return options;
}

async function browserProbe(options) {
  const pool = new PerSessionPool({
    workerPath: fileURLToPath(new URL('../src/browser/worker.mjs', import.meta.url)),
    baseEnv: { ...process.env }, createBroker: () => new BrowserAccessBroker(),
  });
  const sessionId = 'doctor-browser-probe';
  const turnId = 'doctor-browser-turn';
  try {
    const setup = await pool.call(sessionId, 'setup', { include_docs: false }, {
      turnId, callId: 'doctor-browser-call', grantAccess: true,
      config: {
        timeoutMs: 25_000, approvalTimeoutMs: 120_000, availableBackends: '',
        ...(options.browserDesktopDir ? { browserDesktopDir: options.browserDesktopDir } : {}),
      },
    });
    const worker = pool.getSessionStatus(sessionId);
    await pool.endTurn(sessionId, turnId);
    await pool.stopSession(sessionId, 'doctor browser probe complete');
    return {
      ok: setup.initialized === true && setup.available_backends === '',
      browsers: setup.browsers, brokerStats: worker.brokerStats,
      note: '空 backend 探针未连接或读取任何真实浏览器标签页。',
    };
  } finally {
    await pool.dispose();
  }
}

async function computerProbe(options) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'cxu-doctor-'));
  const pool = new SingleOwnerPool({
    workerPath: fileURLToPath(new URL('../src/computer/worker.mjs', import.meta.url)),
    baseEnv: { ...process.env, DSH_CXU_COMPUTER_DATA_ROOT: dataRoot },
  });
  const sessionId = 'doctor-computer-probe';
  const turnId = 'doctor-computer-turn';
  try {
    const codexHome = validateWorkerCodexHome(join(dataRoot, 'computer-home'), { allowedRoot: dataRoot });
    await mkdir(codexHome, { recursive: true });
    const config = {
      timeoutMs: 25_000, approvalTimeoutMs: 120_000, allowedApps: [], observationTtlMs: 120_000,
      codexHome,
      ...(options.skyDir ? { skyDir: options.skyDir } : {}),
      ...(options.codexPath ? { codexPath: options.codexPath } : {}),
    };
    const status = await pool.call(sessionId, 'status', {}, { turnId, callId: 'doctor-computer-status', config });
    const js = await pool.call(sessionId, 'js', {
      code: 'const { sky } = await import("@oai/sky"); const windows = await sky.list_windows(); windows.length',
    }, { turnId, callId: 'doctor-computer-js', config });
    await pool.endTurn(sessionId, turnId);
    return {
      ok: js.ok === true && Number.isInteger(js.result),
      runtime_version: status.runtime_version,
      window_count: js.result,
      capabilities: js.capabilities,
      note: '只读 status 与 codex_computer_js(sky.list_windows) 已完成；未点击、输入或激活窗口，临时私有 CODEX_HOME 已清理。',
    };
  } finally {
    await pool.dispose().catch(() => {});
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  }
}

export async function runDoctor(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  const report = await inspectUnifiedEnvironment(options);
  const probes = { browser: null, computer: null };
  let exitCode = !report.browser.runtimeFound || !report.computer.runtimeFound ? 1 : 0;
  if (options.probe && report.browser.runtimeFound) {
    try { probes.browser = await browserProbe(options); }
    catch (error) { probes.browser = { ok: false, stage: error.stage ?? null, code: error.code ?? null, error: error.message }; exitCode = 1; }
  }
  if (options.probe && report.computer.runtimeFound) {
    try { probes.computer = await computerProbe(options); }
    catch (error) { probes.computer = { ok: false, stage: error.stage ?? null, code: error.code ?? null, error: error.message }; exitCode = 1; }
  }
  return { report: { command: 'doctor', probed: options.probe, ...report, probes }, exitCode };
}

if (import.meta.main) {
  try {
    const { report, exitCode } = await runDoctor();
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = exitCode;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
