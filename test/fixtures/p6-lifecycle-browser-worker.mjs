import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { startBrowserWorker } from '../../src/browser/worker.mjs';
import { normalizeRequestMeta } from '../../src/shared/ids.mjs';
import { encodeFrame, FrameDecoder } from '../../src/shared/frame-codec.mjs';
import { instrumentTransport, mode, record, startDescendant } from './p6-lifecycle-computer-worker.mjs';

export function requestAccess(socket, executorId, sessionId, turnId) {
  const ids = normalizeRequestMeta(sessionId, turnId);
  return new Promise((resolve, reject) => {
    const decoder = new FrameDecoder();
    const finish = (error, reply) => {
      clearTimeout(timer);
      socket.off('data', receive).off('error', onError).off('close', onClose);
      if (error) reject(error);
      else resolve(reply);
    };
    const onError = error => finish(error);
    const onClose = () => finish(new Error('Browser Access pipe closed before its reply'));
    const receive = chunk => {
      try {
        const [reply] = decoder.push(chunk);
        if (reply) finish(null, reply);
      } catch (error) { finish(error); }
    };
    const timer = setTimeout(() => finish(new Error('Browser Access test request timed out')), 2000);
    socket.on('data', receive).once('error', onError).once('close', onClose);
    socket.write(encodeFrame({
      jsonrpc: '2.0', id: 1, method: 'browser/access',
      params: { executorId, sessionId: ids.session_id, turnId: ids.turn_id, nonce: randomBytes(16).toString('hex') },
    }));
  });
}

if (import.meta.main) {
  let socket, adapterTemp;
  const running = Promise.withResolvers();
  const tabs = new Map(['temporary', 'deliverable'].map(id => [id, {
    id, title: `Fixture ${id}`, url: 'https://fixture.invalid/',
    async markDeliverable() { this.deliverable = true; },
  }]));
  const browser = { tabs: { list: async () => [...tabs.values()] } };

  startBrowserWorker({
    transport: instrumentTransport(),
    discover: async () => ({ version: 'p6-fixture', source: 'offline-fixture' }),
    load: async () => ({
      browserService: { handleRpc() { throw new Error('No native browser backend in the P6 fixture'); } },
      browserClient: {
        async setupBrowserRuntime({ decorateTab }) {
          const repl = globalThis.nodeRepl;
          adapterTemp = repl.tmpDir;
          socket = await repl.nativePipe.createConnection(repl.env.BROWSER_USE_ACCESS_PIPE_PATH);
          socket.on('error', () => {});
          const { session_id, turn_id } = JSON.parse(repl.requestMeta['x-codex-turn-metadata']);
          const reply = await requestAccess(socket, repl.env.BROWSER_USE_ACCESS_EXECUTOR_ID, session_id, turn_id);
          if (!reply.result?.signature) throw new Error(`Initial fixture Browser Access denied: ${reply.error?.message}`);
          record('adapter-open', { adapterTemp });
          repl.addTurnEndedHandler(async () => {
            record('turn-hook-start');
            if (mode === 'hang-turn-hook') await new Promise(() => {});
            for (const [id, tab] of tabs) {
              if (!tab.deliverable) {
                tabs.delete(id);
                record('tab-closed', { id });
              }
            }
            record('turn-hook-finish');
            running.resolve();
          });
          for (const tab of tabs.values()) decorateTab(tab);
          return {
            tabs: () => [...tabs.keys()],
            deliver: () => tabs.get('deliverable').markDeliverable(),
            browsers: { list: async () => [{ id: 'fixture' }], get: async () => browser },
            async hold() {
              if (mode === 'ignore-shutdown') startDescendant();
              record('busy');
              await running.promise;
            },
            async elicit() {
              const response = await repl.createElicitation({ message: 'Fixture approval' });
              record('elicitation-decision', { action: response.action });
            },
          };
        },
      },
    }),
    exit(code) {
      record('exit', {
        code, nodeReplRemoved: globalThis.nodeRepl === undefined,
        socketDestroyed: socket?.destroyed ?? true,
        adapterTempRemoved: !adapterTemp || !existsSync(adapterTemp),
      });
      process.exit(code);
    },
  });
}
