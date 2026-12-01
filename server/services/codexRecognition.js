import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Codex } from '@openai/codex-sdk';
import { HttpError } from '../lib/http.js';

const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const requireFromSdk = createRequire(import.meta.resolve?.('@openai/codex-sdk') ?? import.meta.url);
const TRANSPORT_ENV = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];

const SAFE_ERRORS = [
  /workspace routing discovery (?:failed|timed out)/i,
  /invalid schema for response_format|(?:unsupported|invalid) (?:output|response) schema/i,
  /(?:failed|unable) to (?:read|parse) (?:the )?output schema/i,
  /error (?:loading|parsing) config|failed to load config|unknown feature/i,
  /(?:untrusted|not a trusted) directory|unrecognized (?:option|argument)|unexpected argument/i,
  /could not resolve host|dns error|connection refused|error sending request/i,
  /permission denied|operation not permitted|sandbox initialization failed/i,
  /(?:invalid|unsupported) image|failed to (?:read|load|decode) image/i,
  /failed to parse item|did not complete a tool-free label extraction/i,
  /codex login was not found|not logged in|token refresh failed/i,
  /failed to (?:initialize|open) (?:session|state|database)|read-only file system/i,
  /unexpected status (?:401|403|404|429|5\d\d)\b/i,
];
const SAFE_CODES = new Set(['ABORT_ERR', 'EACCES', 'ENOENT', 'EPERM', 'EPIPE', 'ENOSPC', 'ECONNREFUSED', 'ETIMEDOUT', 'MODULE_NOT_FOUND']);
// Codex exec uses error items for CLI notices, including configuration warnings.
// A failed turn is separate and is thrown by thread.run().
const PASSIVE_ITEMS = new Set(['agent_message', 'reasoning', 'error']);
const TOOL_ITEMS = new Set(['command_execution', 'file_change', 'mcp_tool_call', 'web_search', 'todo_list']);

function safeSdkError(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  const exit = /^Codex Exec exited with (?:code (\d+)|signal (SIG[A-Z0-9]+)):/.exec(message);
  return {
    exceptionType: ['Error', 'HttpError', 'AbortError', 'TypeError', 'SyntaxError'].includes(error?.name) ? error.name : 'Error',
    exception: SAFE_ERRORS.flatMap((pattern) => message.match(pattern)?.[0].toLowerCase() ?? []),
    systemCode: SAFE_CODES.has(error?.code) ? error.code : null,
    exitCode: exit?.[1] ? Number(exit[1]) : null,
    exitSignal: exit?.[2] ?? null,
  };
}

export function readLabelWithCodex(options) {
  return runCodexTask({ ...options, webSearchMode: 'disabled' });
}

export function searchCatalogWithCodex({ prompt, signal, logger, webSearchMode }) {
  return runCodexTask({ prompt, signal, logger, webSearchMode });
}

async function runCodexTask({
  imageBytes, mimeType, prompt, outputSchema, signal, logger, attemptId = randomUUID(), standalone = false,
  webSearchMode = 'disabled',
}) {
  const searching = webSearchMode !== 'disabled';
  const activity = searching ? 'Codex catalog search' : 'Codex recognition';
  const startedAt = performance.now();
  const codexPathOverride = fileURLToPath(new URL('./runRecognitionCodex.sh', import.meta.url));
  const details = {
    attemptId, stage: 'temp-workspace', workingDirectory: null,
    executable: codexPathOverride, nodeExecutable: process.execPath, nodeVersion: process.version,
    sandbox: standalone ? 'read-only' : 'fabmatch_label', authHome: standalone ? 'inherited' : 'temporary-copy',
    webSearch: webSearchMode, schema: Boolean(outputSchema), approvalPolicy: 'never', skipGitRepoCheck: true,
    ignoresUserConfig: true, reasoningEffort: standalone ? 'sdk-default' : 'low',
  };
  const elapsed = () => Math.round(performance.now() - startedAt);
  let root;
  try {
    root = await mkdtemp(path.join(await realpath(tmpdir()), 'fabmatch-recognition-'));
    const workingDirectory = path.join(root, 'image');
    const codexHome = path.join(root, 'home', '.codex');
    details.workingDirectory = workingDirectory;
    await mkdir(workingDirectory, { mode: 0o700 });

    // Keep login data outside the model's read-only workspace. This copy keeps the
    // CLI from loading personal config, instructions, sessions, or integrations.
    details.stage = 'authentication';
    if (!standalone) {
      await mkdir(codexHome, { recursive: true, mode: 0o700 });
      const loginHome = process.env.CODEX_HOME || path.join(homedir(), '.codex');
      const auth = await readFile(path.join(loginHome, 'auth.json')).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        throw new HttpError(503, 'Codex login was not found. Sign in with ChatGPT using Codex CLI with file-based credential storage, or enter the fields manually.');
      });
      await writeFile(path.join(codexHome, 'auth.json'), auth, { mode: 0o600 });
    }
    const input = [{ type: 'text', text: prompt }];
    if (imageBytes) {
      details.stage = 'image-write';
      const imagePath = path.join(workingDirectory, `label.${EXTENSIONS[mimeType]}`);
      await writeFile(imagePath, imageBytes, { mode: 0o600 });
      input.push({ type: 'local_image', path: imagePath });
    }
    signal.throwIfAborted();

    details.stage = 'sdk-init';
    const transportEnv = Object.fromEntries(TRANSPORT_ENV.filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
    details.cliEntry = requireFromSdk.resolve('@openai/codex/bin/codex.js');
    details.transportOverrides = Object.keys(transportEnv);
    details.codexHomeOverride = Boolean(process.env.CODEX_HOME);
    const codex = new Codex({
      codexPathOverride,
      env: {
        ...transportEnv,
        HOME: standalone ? homedir() : path.dirname(codexHome),
        CODEX_HOME: standalone ? process.env.CODEX_HOME || path.join(homedir(), '.codex') : codexHome,
        TMPDIR: root,
        PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
        FABMATCH_NODE: process.execPath,
        FABMATCH_CODEX_CLI: details.cliEntry,
      },
      config: {
        ...(standalone ? {} : {
          default_permissions: 'fabmatch_label',
          permissions: { fabmatch_label: { network: { enabled: false } } },
          cli_auth_credentials_store: 'file',
        }),
        project_doc_max_bytes: 0,
        features: {
          shell_tool: false,
          unified_exec: false,
          view_image: false,
          apps: false,
          plugins: false,
          hooks: false,
          image_generation: false,
          memories: false,
          skip_host_skill_discovery: true,
        },
      },
      configOverrides: [
        ...(standalone ? [] : ['permissions.fabmatch_label.filesystem={":root"="deny",":workspace_roots"={"."="read"}}']),
        'mcp_servers={}',
      ],
    });
    const thread = codex.startThread({
      // The named profile above is read-only and restricts reads to this job.
      workingDirectory,
      skipGitRepoCheck: true,
      approvalPolicy: 'never',
      webSearchMode,
      ...(standalone ? { sandboxMode: 'read-only' } : { modelReasoningEffort: 'low' }),
    });
    details.stage = 'sdk-run';
    logger?.info(`${activity} started`, { ...details, elapsedMs: elapsed() });
    const result = await thread.run(input, { ...(outputSchema ? { outputSchema } : {}), signal });
    details.stage = 'turn-check';
    const itemTypes = new Set(result.items.map(({ type }) => type));
    details.itemTypes = [...itemTypes].map((type) => PASSIVE_ITEMS.has(type) || TOOL_ITEMS.has(type) ? type : 'unknown');
    details.turnCompleted = result.usage !== null && result.usage !== undefined;
    details.hasFinalResponse = typeof result.finalResponse === 'string' && Boolean(result.finalResponse.trim());
    if (!details.turnCompleted || [...itemTypes].some((type) => !PASSIVE_ITEMS.has(type) && !(searching && type === 'web_search'))) {
      throw new Error(searching ? 'Codex catalog search did not complete with only web search tools.' : 'Codex did not complete a tool-free label extraction.');
    }
    if (searching && !itemTypes.has('web_search')) {
      throw new HttpError(503, 'Codex web search did not run. Check local web search support. You can still save inventory.');
    }
    logger?.info(`${activity} completed`, { ...details, elapsedMs: elapsed(), exitCode: 0 });
    return result.finalResponse;
  } catch (error) {
    // SDK exceptions may embed child stderr, JSON events, and provider responses.
    // Only emit matched diagnostics and known codes. Never pass them to the logger.
    logger?.warn(`${activity} failed`, { ...details, elapsedMs: elapsed(), ...safeSdkError(error) });
    throw error;
  } finally {
    if (root) {
      try {
        await rm(root, { recursive: true, force: true });
      } catch (error) {
        logger?.warn(`${activity} cleanup failed`, { ...details, stage: 'cleanup', elapsedMs: elapsed(), ...safeSdkError(error) });
        throw error;
      }
    }
  }
}
