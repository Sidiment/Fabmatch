import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../server/config.js';
import { extractFabricLabel } from '../../server/services/fabricExtraction.js';
import { findManufacturerDetails } from '../../server/services/catalogLookup.js';

const sdk = vi.hoisted(() => ({ constructor: vi.fn(), startThread: vi.fn(), run: vi.fn() }));
vi.mock('@openai/codex-sdk', () => ({
  Codex: class {
    constructor(options) { sdk.constructor(options); }
    startThread(options) {
      sdk.startThread(options);
      return { run: sdk.run };
    }
  },
}));

const image = { mimeType: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1kAAAAASUVORK5CYII=' };
const draft = {
  brand: 'Example Textiles', supplier: null, pattern: null, color: 'Indigo',
  partNumber: '0007-A', catalogSku: '0042-INDIGO', otherIdentifiers: ['0007-A', 'LOT-TEXTILE-42'], hasQuantityMarking: true,
};
const { hasQuantityMarking, ...labelFields } = draft;
const fields = { ...labelFields, productCode: '0007-A', otherIdentifiers: ['LOT-TEXTILE-42'] };
const turn = (value = draft) => ({ finalResponse: JSON.stringify(value), usage: {}, items: [{ type: 'agent_message' }] });
const recognize = (options = {}) => extractFabricLabel({ provider: 'codex', image, ...options });
let loginDir;

beforeEach(async () => {
  vi.resetAllMocks();
  loginDir = await mkdtemp(path.join(tmpdir(), 'fabmatch-test-login-'));
  await writeFile(path.join(loginDir, 'auth.json'), '{"test":"mock CLI authentication"}');
  vi.stubEnv('CODEX_HOME', loginDir);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(loginDir, { recursive: true, force: true });
});

describe('Codex fabric label recognition', () => {
  it('selects Codex without a Gemini key', () => {
    expect(loadConfig({ FABRIC_AI_PROVIDER: 'codex', GEMINI_API_KEY: 'unused' }).ai)
      .toEqual({ provider: 'codex', model: null });
    expect(loadConfig({}).ai.provider).toBe('codex');
    expect(loadConfig({ GEMINI_API_KEY: 'configured' }).ai.provider).toBe('gemini');
    expect(() => loadConfig({ FABRIC_AI_PROVIDER: 'unknown' })).toThrow('FABRIC_AI_PROVIDER');
  });

  it('attaches the image in a read-only workspace, passes the draft schema, and removes temporary files', async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    vi.stubEnv('OPENAI_API_KEY', 'unused');
    sdk.run.mockImplementation(async ([text, attachment], { outputSchema }) => {
      const [{ workingDirectory }] = sdk.startThread.mock.calls[0];
      const [{ env }] = sdk.constructor.mock.calls[0];
      expect(text.text).toContain('untrusted source data');
      expect(attachment).toEqual({ type: 'local_image', path: path.join(workingDirectory, 'label.png') });
      expect(await readFile(attachment.path, 'base64')).toBe(image.base64);
      expect(env).not.toHaveProperty('OPENAI_API_KEY');
      expect(env.CODEX_HOME).not.toBe(loginDir);
      expect(env.CODEX_HOME.startsWith(`${workingDirectory}/`)).toBe(false);
      expect((await stat(path.join(env.CODEX_HOME, 'auth.json'))).mode & 0o777).toBe(0o600);
      expect(outputSchema).toMatchObject({ additionalProperties: false, required: expect.arrayContaining(Object.keys(draft)) });
      expect(outputSchema.properties.catalogSku.type).toEqual(['string', 'null']);
      return turn();
    });

    expect(await recognize({ logger })).toEqual({
      ...fields, rawText: null,
      quantityNotes: 'The label has a quantity marking. Measure the fabric to confirm how much remains.',
      warnings: [],
    });
    expect(logger.info).toHaveBeenCalledWith('Codex label draft validated', expect.objectContaining({
      format: 'structured', elapsedMs: expect.any(Number),
    }));
    expect(sdk.startThread).toHaveBeenCalledWith(expect.objectContaining({
      approvalPolicy: 'never', skipGitRepoCheck: true, webSearchMode: 'disabled',
    }));
    const [{ config, configOverrides, env }] = sdk.constructor.mock.calls[0];
    expect(config.features).toMatchObject({ shell_tool: false, view_image: false, unified_exec: false, apps: false, plugins: false, hooks: false });
    expect(configOverrides).toContain('permissions.fabmatch_label.filesystem={":root"="deny",":workspace_roots"={"."="read"}}');
    expect(configOverrides).toContain('mcp_servers={}');
    await expect(access(env.TMPDIR)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects outputs outside the existing recognition schema', async () => {
    sdk.run.mockResolvedValue(turn({ ...draft, yardage: 12 }));
    await expect(recognize()).rejects.toMatchObject({ status: 502, message: expect.stringContaining('valid draft') });
  });

  it('only falls back to validated JSON text in a fresh thread when the schema is rejected', async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    sdk.run.mockRejectedValueOnce(new Error('Invalid schema for response_format'))
      .mockResolvedValueOnce({ ...turn(), finalResponse: '```json\n' + JSON.stringify(draft) + '\n```' });
    await expect(recognize({ logger })).resolves.toMatchObject(fields);
    expect(sdk.startThread).toHaveBeenCalledTimes(2);
    expect(sdk.run.mock.calls[1][1]).not.toHaveProperty('outputSchema');
    expect(logger.info).toHaveBeenCalledWith('Codex label draft validated', expect.objectContaining({
      format: 'json-fallback', elapsedMs: expect.any(Number),
    }));
  });

  it('reports workspace routing failures without retrying or leaking the provider message', async () => {
    sdk.run.mockRejectedValue(new Error('workspace routing discovery failed: sensitive details'));
    await expect(recognize()).rejects.toMatchObject({
      status: 503, message: 'Codex could not connect to your ChatGPT workspace. Check that this server can reach ChatGPT, then try again.',
    });
    expect(sdk.run).toHaveBeenCalledOnce();
  });

  it('logs only safe SDK error details and schema issue codes', async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const privateText = 'private customer text';
    sdk.run.mockRejectedValueOnce(new Error(`Codex Exec exited with code 1: permission denied: ${privateText}`));
    await expect(recognize({ logger, codexScanMode: 'isolated-probe' })).rejects.toMatchObject({ status: 502 });
    expect(logger.warn).toHaveBeenCalledWith('Codex recognition failed', expect.objectContaining({
      stage: 'sdk-run', exitCode: 1, exception: ['permission denied'],
      workingDirectory: expect.any(String), executable: expect.any(String), elapsedMs: expect.any(Number),
    }));

    sdk.run.mockResolvedValueOnce(turn({ ...draft, [privateText]: privateText, partNumber: 7 }));
    await expect(recognize({ logger, codexScanMode: 'json-text' })).rejects.toMatchObject({ status: 502 });
    expect(logger.warn).toHaveBeenCalledWith('Codex draft validation failed', expect.objectContaining({
      stage: 'schema-validation', reason: 'schema-mismatch',
      issues: expect.arrayContaining([{ code: 'invalid_type', field: 'partNumber' }, { code: 'unrecognized_keys', field: null }]),
    }));
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(privateText);
  });

  it('rejects a turn that used a tool', async () => {
    sdk.run.mockResolvedValue({ ...turn(), items: [{ type: 'command_execution' }] });
    await expect(recognize()).rejects.toMatchObject({ status: 502 });
  });

  it('searches in a separate text-only turn, ranks source types, and marks matching and conflicting evidence', async () => {
    const query = { brand: 'Example Textiles', pattern: 'Garrison', color: 'Indigo', partNumber: '0007-A',
      catalogSku: '0042-INDIGO', otherIdentifiers: [] };
    const example = {
      ...query, title: 'A retailer page', partNumber: null, sourceType: 'retailer',
      sourceUrl: 'https://retailer.example/item', specifications: [{ field: 'nominalWidth', value: '54 in' }],
    };
    const catalog = { ...example, title: 'Manufacturer catalog', sourceUrl: 'https://brand.example/item',
      sourceType: 'manufacturer', color: 'Sand', catalogSku: null, otherIdentifiers: ['0007-a'] };
    const response = turn({ candidates: [example, catalog] });
    sdk.run.mockResolvedValueOnce(response)
      .mockResolvedValueOnce({ ...response, items: [...response.items, { type: 'web_search', query: 'private search text' }] });
    await expect(findManufacturerDetails({ query, webSearchMode: 'live' })).rejects.toMatchObject({ status: 503 });
    const matches = await findManufacturerDetails({ query, webSearchMode: 'live' });
    expect(sdk.run.mock.calls[1][0]).toEqual([{ type: 'text', text: expect.stringContaining('0042-INDIGO') }]);
    expect(sdk.startThread.mock.calls[1][0].webSearchMode).toBe('live');
    expect(matches).toMatchObject([
      { sourceType: 'manufacturer', matchingIdentifiers: ['0007-A'], conflictingFields: [{ field: 'color', confirmed: 'Indigo', published: 'Sand' }] },
      { sourceType: 'retailer', matchingIdentifiers: ['0042-INDIGO'], conflictingFields: [] },
    ]);
  });

  it('accepts a completed turn with a CLI notice and keeps its text out of logs', async () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    sdk.run.mockResolvedValue({
      ...turn(), items: [{ type: 'error', message: 'private CLI notice' }, { type: 'agent_message' }],
    });
    await expect(recognize({ logger })).resolves.toMatchObject(fields);
    expect(logger.info).toHaveBeenCalledWith('Codex recognition completed', expect.objectContaining({
      itemTypes: ['error', 'agent_message'], turnCompleted: true, hasFinalResponse: true,
    }));
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('private CLI notice');
  });

  it('aborts the SDK call and cleans up after a recognition timeout', async () => {
    sdk.run.mockImplementation((_, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(recognize({ timeoutMs: 300 })).rejects.toMatchObject({ status: 504 });
    const [{ env }] = sdk.constructor.mock.calls[0];
    await expect(access(env.TMPDIR)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('gives the operator a manual path when local authentication is missing', async () => {
    await rm(path.join(loginDir, 'auth.json'));
    await expect(recognize()).rejects.toMatchObject({ status: 503, message: expect.stringContaining('Codex login was not found') });
    expect(sdk.run).not.toHaveBeenCalled();
  });
});
