import { createWorkerProtocol } from '../../src/shared/ipc.mjs';
import { ERROR_CODES, UnifiedError } from '../../src/shared/errors.mjs';

let count = 0;
let current;
const state = () => ({ count, runtime: process.pid });
const protocol = createWorkerProtocol(process.argv[2] ?? 'browser', {
  async onCall(message, hooks) {
    if (message.args.fail === 'native-stop') throw new UnifiedError('Computer Use has been stopped', { code: ERROR_CODES.CODEX_COMPUTER_USE_STOPPED });
    if (message.args.terminal !== undefined) return message.args.terminal;
    current = message.turnId;
    count++;
    hooks.feed({ type: 'status', ...state() });
    if (message.args.approval) return hooks.approveApp({ app: 'fixture-app', displayName: 'Fixture' });
    if (message.args.elicitation) return hooks.elicit(message.args.elicitation);
    if (message.args.wait) await new Promise(resolve => hooks.signal.addEventListener('abort', resolve, { once: true }));
    return state();
  },
  async onTurnEnded(message) {
    const ran = current === message.turnId ? 1 : 0;
    current = null;
    return { ran, errors: [] };
  },
  onShutdown() { current = null; },
});

process.on('SIGTERM', () => void protocol.shutdown());
