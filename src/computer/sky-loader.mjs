import { pathToFileURL } from 'node:url';
import { discoverSky, discoverCodexCli } from '../shared/discovery.mjs';
import { ERROR_CODES, UnifiedError } from '../shared/errors.mjs';
import { INPUT_ACTIONS, READ_ACTIONS } from './controller.mjs';
import { ensureWorkerCodexConfig, validateWorkerCodexHome } from './overlay-config.mjs';

const methods = ['close', ...READ_ACTIONS, ...INPUT_ACTIONS];

export async function loadSky(config = {}, {
  discoverSky: findSky = discoverSky, discoverCodexCli: findCli = discoverCodexCli,
  importModule = url => import(url), env = process.env, allowedRoot = env.DSH_CXU_COMPUTER_DATA_ROOT,
  homeDir, logger, requireCodexHome = allowedRoot !== undefined, ...discoveryOptions
} = {}) {
  const codexHome = config.codexHome !== undefined || requireCodexHome
    ? validateWorkerCodexHome(config.codexHome, { allowedRoot, homeDir }) : undefined;
  const options = { ...discoveryOptions, env, homeDir, skyDir: config.skyDir };
  try {
    const runtime = await findSky(options);
    const codexCliPath = await findCli({
      ...options, codexPath: config.codexPath, packageCodexPath: runtime.packageCodexPath,
      codexCliPathHint: config.codexCliPathHint,
    });
    if (codexHome) {
      await ensureWorkerCodexConfig(codexHome, { allowedRoot, homeDir, logger });
      env.CODEX_HOME = codexHome;
    }
    env.CODEX_CLI_PATH = codexCliPath;
    const { sky } = await importModule(pathToFileURL(runtime.entry).href);
    if (sky?.target !== 'windows' || methods.some(method => typeof sky[method] !== 'function')) {
      throw new UnifiedError(`@oai/sky ${runtime.version} 与所需 Windows API 不兼容。`, { code: ERROR_CODES.RUNTIME_DISCOVERY_FAILED });
    }
    return { runtime: { ...runtime, codexCliPath }, sky };
  } catch (cause) {
    if (cause instanceof UnifiedError) throw cause;
    throw new UnifiedError('无法加载本机 Codex Computer Use 运行时。', { code: ERROR_CODES.RUNTIME_DISCOVERY_FAILED, cause });
  }
}
