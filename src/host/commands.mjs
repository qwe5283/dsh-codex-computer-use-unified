import { randomUUID } from 'node:crypto';
import { getBrowserStatus, getComputerStatus } from './status.mjs';

export function createSteerUserMessage({ content, source = { kind: 'user' } }) {
  return Object.freeze({
    id: randomUUID(), role: 'user', content: Object.freeze([...content]), source: Object.freeze({ ...source }),
  });
}

function conflictResult(conflict) {
  return { kind: 'error', text: conflict.message };
}

function registerComputerCommand(commandCtx, runtime) {
  commandCtx.commands.register({
    name: 'codex-computer-use',
    description: '使用 Codex Computer Use 操作 Windows 桌面（支持 status / stop 或输入任务）',
    input: { hint: '<任务描述 | status | stop>', attachments: true },
    handler: async ({ agent, rawInput = '', attachments = [], signal }) => {
      signal?.throwIfAborted();
      if (runtime.conflicts.computer.blocked) return conflictResult(runtime.conflicts.computer);
      const task = rawInput.trim();
      if ((task === 'stop' || task === 'status') && attachments.length) {
        return { kind: 'error', text: `/codex-computer-use ${task} 不支持附带附件。` };
      }
      if (task === 'stop') {
        await runtime.lifecycle.stopComputerSession(agent.session.id, '用户通过 /codex-computer-use stop 停止了本会话的 Computer Use。');
        return { kind: 'success', text: '本会话的 Computer Use 已停止，旧观察已失效。' };
      }
      if (task === 'status') {
        try {
          const status = await getComputerStatus({
            config: runtime.config, computerPool: runtime.computerPool,
            sessionId: agent.session.id, lifecycle: runtime.lifecycle,
          });
          const runtimeText = status.runtime_found
            ? `@oai/sky ${status.runtime_version}${status.codex_cli_path ? ' 与 codex.exe' : ''}`
            : `未找到运行时（${status.runtime_error ?? status.codex_cli_error ?? '未知错误'}）`;
          return { kind: status.runtime_found && status.codex_cli_path ? 'success' : 'error',
            text: `${runtimeText}；当前会话 worker ${status.worker.owner === agent.session.id && status.worker.running ? '运行中' : '未启动'}。` };
        } catch (error) {
          return { kind: 'error', text: error.message };
        }
      }
      if (!task && !attachments.length) return { kind: 'error', text: '请提供电脑操作任务，或使用 /codex-computer-use status / /codex-computer-use stop。' };
      runtime.skillGates?.computer?.activate?.(agent);
      agent.steer(createSteerUserMessage({
        content: [...attachments, { type: 'text', text: task
          ? `请使用 codex-computer-use Skill 的规程，并通过 codex_computer_js 完成以下电脑操作：\n${task}`
          : '请使用 codex-computer-use Skill 的规程，并通过 codex_computer_js 完成附件中的电脑操作。' }],
      }));
      return { kind: 'success', text: '已提交 Computer Use 任务。' };
    },
  });
}

function registerBrowserCommand(commandCtx, runtime) {
  commandCtx.commands.register({
    name: 'codex-browser-use',
    description: '使用 Codex 浏览器扩展控制外部浏览器（支持 status / stop 或输入任务）',
    input: { hint: '<任务描述 | status | stop>', attachments: true },
    handler: async ({ agent, rawInput = '', attachments = [], signal }) => {
      signal?.throwIfAborted();
      if (runtime.conflicts.browser.blocked) return conflictResult(runtime.conflicts.browser);
      const task = rawInput.trim();
      if ((task === 'stop' || task === 'status') && attachments.length) {
        return { kind: 'error', text: `/codex-browser-use ${task} 不支持附带附件。` };
      }
      if (task === 'stop') {
        await runtime.lifecycle.stopBrowserSession(agent.session.id, '用户通过 /codex-browser-use stop 停止了本会话的 Browser Use。');
        return { kind: 'success', text: '本会话的 Codex Browser Use 已停止，授权管道与工作进程已关闭。' };
      }
      if (task === 'status') {
        try {
          const env = await getBrowserStatus({
            config: runtime.config, browserPool: runtime.browserPool, sessionId: agent.session.id,
            inspect: runtime.inspectBrowserEnvironment,
          });
          const runtimeText = env.runtimeFound
            ? `@oai/browser-desktop ${env.runtime.version} (${env.runtime.source})`
            : `未找到运行时（${env.runtimeError}）`;
          const browserText = env.readyBrowsers.length
            ? `前置条件就绪：${env.readyBrowsers.join(', ')}`
            : '未检测到启用 ChatGPT 扩展的外部浏览器';
          return { kind: env.runtimeFound ? 'success' : 'error',
            text: `${runtimeText}；${browserText}；当前会话 worker ${env.worker.running ? '运行中' : '未启动'}。` };
        } catch (error) {
          return { kind: 'error', text: error.message };
        }
      }
      if (!task && !attachments.length) return { kind: 'error', text: '请提供浏览器操作任务，或使用 /codex-browser-use status / /codex-browser-use stop。' };
      runtime.skillGates?.browser?.activate?.(agent);
      agent.steer(createSteerUserMessage({
        content: [...attachments, { type: 'text', text: task
          ? `请使用 codex-browser-use Skill 的规程，并通过 codex_browser_js 完成以下浏览器任务；需要初始化时使用 codex_browser_setup：\n${task}`
          : '请使用 codex-browser-use Skill 的规程，并通过 codex_browser_js 完成附件中的浏览器任务。' }],
      }));
      return { kind: 'success', text: '已提交 Codex Browser Use 任务。' };
    },
  });
}

export function registerCommands(ctx, runtime) {
  ctx.inject?.(['commands'], commandCtx => {
    registerComputerCommand(commandCtx, runtime);
    registerBrowserCommand(commandCtx, runtime);
  });
}
