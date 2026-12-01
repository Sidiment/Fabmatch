import { describe, it, expect, vi } from 'vitest';
import { DEFAULT_EXTRACTION_MODEL, extractFabricLabel } from '../../server/services/fabricExtraction.js';

const image = { mimeType: 'image/png', base64: 'iVBORw0KGgo=' };
const draft = {
  brand: 'United Fabrics', supplier: null, pattern: 'BLISS', color: 'REBBLE',
  productCode: '0048135-001', hasQuantityMarking: true,
};
const { hasQuantityMarking, ...fields } = draft;
const extracted = {
  ...fields, rawText: null,
  quantityNotes: 'The label has a quantity marking. Measure the fabric to confirm how much remains.',
  warnings: [],
};
function providerResponse(value = draft, extra = {}) {
  return new Response(JSON.stringify({ candidates: [{
    finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(value) }] }, ...extra,
  }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}
const request = (fetchImpl, overrides = {}) => extractFabricLabel({ image, apiKey: 'test-secret', fetchImpl, ...overrides });

describe('real-provider fabric extraction adapter (network mocked)', () => {
  it('posts the image and strict JSON schema to the documented endpoint, with server-only auth', async () => {
    const fetchImpl = vi.fn(async () => providerResponse());
    const result = await request(fetchImpl);
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_EXTRACTION_MODEL}:generateContent`);
    expect(url).not.toContain('test-secret');
    expect(options.headers['x-goog-api-key']).toBe('test-secret');
    expect(options.method).toBe('POST');
    const body = JSON.parse(options.body);
    expect(body.contents[0].parts[1].inlineData).toEqual({ mimeType: image.mimeType, data: image.base64 });
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseJsonSchema.additionalProperties).toBe(false);
    expect(body.generationConfig.responseJsonSchema.required).toEqual(Object.keys(draft));
    expect(body.systemInstruction.parts[0].text).toMatch(/untrusted source data/);
    expect(body.tools).toBeUndefined();
    expect(result).toEqual(extracted);
    expect(result.productCode).toBe('0048135-001');
    expect(result).not.toHaveProperty('yardage');
    expect(result).not.toHaveProperty('quantity');
  });

  it('does not make up defaults for unreadable fields or promote label quantity to stock', async () => {
    const unreadable = { ...draft, brand: 'Customer: Example Name', supplier: 'Phone: 555-555-5555', productCode: null };
    const result = await request(async () => providerResponse(unreadable));
    expect(result.brand).toBeNull();
    expect(result.productCode).toBeNull();
    expect(result.supplier).toBeNull();
    expect(result.quantityNotes).toBe(extracted.quantityNotes);
    expect(Object.keys(result)).toEqual(Object.keys(extracted));
  });

  it('ignores thought parts and returns only the reviewed draft fields', async () => {
    const response = providerResponse(draft, { content: { parts: [
      { thought: true, text: 'This is not the requested JSON.' },
      { text: JSON.stringify(draft) },
    ] } });
    expect(await request(async () => response)).toEqual(extracted);
  });

  it.each([
    [{ ...draft, productCode: 48135001 }, 'numeric product code'],
    [{ ...draft, yardage: 30 }, 'invented stock field'],
    [{ brand: 'Pindler' }, 'partial schema'],
    [null, 'null output'],
    [{ ...draft, hasQuantityMarking: 'yes' }, 'wrong quantity marker type'],
  ])('rejects invalid extraction output: %s (%s)', async (value) => {
    await expect(request(async () => providerResponse(value))).rejects.toMatchObject({ status: 502 });
  });

  it('rejects partial provider output even if the partial JSON happens to parse', async () => {
    await expect(request(async () => providerResponse(draft, { finishReason: 'MAX_TOKENS' }))).rejects.toMatchObject({ status: 502 });
  });

  it('does not pretend to scan when the key is absent', async () => {
    const fetchImpl = vi.fn();
    await expect(request(fetchImpl, { apiKey: '' })).rejects.toMatchObject({ status: 503, message: expect.stringContaining('not connected') });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    { mimeType: 'text/html', base64: 'aGVsbG8=' },
    { mimeType: 'image/png', base64: '@@@=' },
    { mimeType: 'image/jpeg', base64: '' },
    { mimeType: 'image/webp', base64: 'aGVsbG8=garbage' },
  ])('rejects malformed image input before calling a provider', async (badImage) => {
    const fetchImpl = vi.fn();
    await expect(request(fetchImpl, { image: badImage })).rejects.toMatchObject({ status: 400 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not interpolate arbitrary provider URLs or query strings from model configuration', async () => {
    const fetchImpl = vi.fn();
    await expect(request(fetchImpl, { model: '../untrusted?key=x' })).rejects.toMatchObject({ status: 503 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([[401, 503], [403, 503], [404, 503], [429, 429], [500, 502]])('maps provider %i into safe actionable status %i without disclosing its body', async (providerStatus, appStatus) => {
    const fetchImpl = async () => new Response('SECRET test-secret sensitive-label-content', { status: providerStatus });
    try {
      await request(fetchImpl);
      expect.fail('Expected provider error');
    } catch (error) {
      expect(error.status).toBe(appStatus);
      expect(error.message).not.toMatch(/SECRET|test-secret|sensitive-label-content/);
    }
  });

  it('sanitizes network exceptions instead of forwarding credential-bearing messages', async () => {
    await expect(request(async () => { throw new Error('https://example.test/?key=test-secret'); }))
      .rejects.toMatchObject({ status: 502, message: 'The recognition service is unreachable. Try again or enter the fields manually.' });
  });

  it('aborts a stalled request and returns an actionable timeout', async () => {
    let requestSignal;
    const fetchImpl = vi.fn((url, { signal }) => {
      requestSignal = signal;
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    });
    await expect(request(fetchImpl, { timeoutMs: 5 })).rejects.toMatchObject({ status: 504 });
    expect(requestSignal.aborted).toBe(true);
  });

  it('rejects malformed provider envelopes and invalid JSON', async () => {
    await expect(request(async () => new Response('{invalid'))).rejects.toMatchObject({ status: 502 });
    await expect(request(async () => new Response('{}'))).rejects.toMatchObject({ status: 502 });
    await expect(request(async () => providerResponse(draft, { content: { parts: [{ text: 'not json' }] } })))
      .rejects.toMatchObject({ status: 502 });
  });
});
