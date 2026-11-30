import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ComputerController } from '../../src/computer/controller.mjs';
import { loadSky } from '../../src/computer/sky-loader.mjs';
import { startComputerWorker } from '../../src/computer/worker.mjs';

export const fixtureRoot = process.env.P6_FIXTURE_ROOT;
export const mode = process.env.P6_FIXTURE_MODE;
let descendantStarted = false;

export function record(event, data = {}) {
  appendFileSync(join(fixtureRoot, `${process.pid}.jsonl`), `${JSON.stringify({ event, ...data })}\n`);
}

export function instrumentTransport() {
  const transport = new EventEmitter();
  transport.send = process.send.bind(process);
  process.on('message', message => {
    record(message.type, { callId: message.callId });
    if (mode === 'ignore-shutdown' && descendantStarted && message.type === 'shutdown') return;
    transport.emit('message', message);
  });
  process.on('disconnect', () => transport.emit('disconnect'));
  return transport;
}

export function startDescendant() {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
    stdio: 'ignore', windowsHide: true,
  });
  record('descendant', { pid: child.pid });
  descendantStarted = true;
}

if (import.meta.main) {
  const transport = instrumentTransport();
  const run = Promise.withResolvers();
  const window = { id: 7, app: 'p6-fixture.exe', title: 'Offline fixture window' };
  let controller;
  const execute = ComputerController.prototype.execute;
  ComputerController.prototype.execute = function (...args) {
    controller = this;
    return execute.apply(this, args);
  };

  const unexpectedInput = () => {
    record('unexpected-input');
    throw new Error('The P6 sky fixture has no desktop input implementation');
  };
  const overlayHandle = () => join(process.env.CODEX_HOME, `${process.pid}.overlay-active`);
  const sky = {
    target: 'windows',
    async list_windows() { return [window]; },
    async get_window_state() { return { window, accessibility: { tree: '1: fixture' } }; },
    async list_apps() {
      if (mode === 'ignore-shutdown') startDescendant();
      record('busy');
      await run.promise;
      return [];
    },
    async close() {
      record('sky-close');
      unlinkSync(overlayHandle());
      run.resolve();
    },
    async launch_app({ app }) {
      // This synthetic sky method only sends the production app-approval message over IPC.
      const { action } = await globalThis.nodeRepl.createElicitation({
        meta: { connector_id: 'computer-use', tool_params: { app } },
      });
      record('approval-decision', { action });
    },
    click: unexpectedInput,
    press_key: unexpectedInput,
    type_text: unexpectedInput,
    scroll: unexpectedInput,
    set_value: unexpectedInput,
    drag: unexpectedInput,
    perform_secondary_action: unexpectedInput,
    activate_window: unexpectedInput,
  };

  startComputerWorker({
    transport,
    loadSky,
    loadOptions: {
      discoverSky: async () => ({ root: fixtureRoot, entry: import.meta.filename, version: 'p6-fixture' }),
      discoverCodexCli: async () => process.execPath,
      importModule: async () => {
        const codexHome = process.env.CODEX_HOME;
        const overlay = JSON.parse(readFileSync(join(codexHome, 'computer-use', 'config.json'), 'utf8'));
        writeFileSync(overlayHandle(), 'open');
        record('sky-open', { codexHome, overlay });
        return { sky };
      },
    },
    exit(code) {
      record('exit', {
        code, observation: controller?.observation?.id ?? null,
        nodeReplRemoved: globalThis.nodeRepl === undefined,
        overlayRemoved: !process.env.CODEX_HOME || !existsSync(overlayHandle()),
      });
      process.exit(code);
    },
  });
}
