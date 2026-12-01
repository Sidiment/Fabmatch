import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from '../../server/app.js';
import { hashPassword } from '../../server/auth/password.js';
import { createLogger } from '../../server/lib/logger.js';
import { MAX_IMAGE_BYTES } from '../../server/routes/adminRoutes.js';
import { makeServer, ACCOUNT } from './helpers.js';

const WORKROOM = 'cascade-upholstery';
const PASSWORD = 'inventory test password';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1kAAAAASUVORK5CYII=';
const IMAGE = `data:image/png;base64,${PNG}`;
let server;
let passwordHash;
let sequence = 0;

beforeAll(async () => { passwordHash = await hashPassword(PASSWORD); });
beforeEach(async () => { server = await makeServer(); });
afterEach(async () => { await server.cleanup(); });

async function adminAgent(target = server, workroomIds = [WORKROOM]) {
  const email = `inventory-${++sequence}@example.com`;
  await target.repos.users.create({ name: 'Inventory operator', email, role: 'admin', workroomIds, passwordHash });
  const agent = request.agent(target.app);
  const response = await agent.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200);
  expect(response.body.data.user).toMatchObject({ isAdmin: true, workroomIds });
  return agent;
}

async function upload(agent, purpose = 'fabric', dataUrl = IMAGE) {
  const response = await agent.post('/api/admin/uploads').send({ workroomId: WORKROOM, purpose, dataUrl }).expect(201);
  return response.body.data.upload;
}

const entry = (fabricUploadId, changes = {}) => ({
  requestId: 'inventory-entry-1', workroomId: WORKROOM, fabricUploadId,
  name: 'Reviewed textile', brand: 'Example mill', kind: 'yardage', yardage: 7.5, widthIn: 54,
  confirmedCurrentQuantity: true, ...changes,
});

describe('workroom inventory discovery', () => {
  it('supports local HTTP maps without weakening production upgrade policy', async () => {
    const local = await request(server.app).get('/api/health').expect(200);
    expect(local.headers['content-security-policy']).toContain('frame-src');
    expect(local.headers['content-security-policy']).toContain('https://www.google.com');
    expect(local.headers['content-security-policy']).not.toContain('upgrade-insecure-requests');
    const production = await makeServer({ NODE_ENV: 'production' });
    try {
      const response = await request(production.app).get('/api/health').expect(200);
      expect(response.headers['content-security-policy']).toContain('upgrade-insecure-requests');
    } finally {
      await production.cleanup();
    }
  });

  it('starts Cascade empty without claiming any seed lots', async () => {
    const directory = (await request(server.app).get('/api/workrooms').expect(200)).body.data.workrooms;
    expect(directory).toHaveLength(1);
    expect(directory[0]).toMatchObject({ id: WORKROOM, name: 'Cascade Upholstery & Furniture Co.', lotCount: 0 });
    expect(directory[0].mapUrl).toMatch(/^https:\/\/www\.google\.com\/maps\?/);
    const detail = (await request(server.app).get(`/api/workrooms/${WORKROOM}`).expect(200)).body.data;
    expect(detail.lots).toEqual([]);
    const catalog = (await request(server.app).get('/api/catalog').expect(200)).body.data;
    expect(catalog.workrooms).toEqual(directory);
    expect(catalog.lots.length).toBeGreaterThan(90);
    expect(catalog.lots.every((lot) => lot.workroomId !== WORKROOM)).toBe(true);
    await request(server.app).get('/api/workrooms/not-listed').expect(404);
  });

  it('requires provisioned admin access and the correct workroom scope', async () => {
    await request(server.app).get('/api/admin/status').expect(401);
    await request(server.app).post('/api/auth/register').send({ ...ACCOUNT, role: 'admin', workroomIds: [WORKROOM] }).expect(400);
    const ordinary = request.agent(server.app);
    const registration = await ordinary.post('/api/auth/register').send({ ...ACCOUNT, role: 'workroom', workroomIds: [WORKROOM], isAdmin: true }).expect(201);
    expect(registration.body.data.user).toMatchObject({ isAdmin: false, workroomIds: [] });
    await ordinary.get('/api/admin/status').expect(403);
    await ordinary.post('/api/admin/uploads').send({ workroomId: WORKROOM, purpose: 'fabric', dataUrl: IMAGE }).expect(403);
    const unrelated = await adminAgent(server, ['different-workroom']);
    await unrelated.get(`/api/admin/status?workroomId=${WORKROOM}`).expect(403);
    await unrelated.post('/api/admin/uploads').send({ workroomId: WORKROOM, purpose: 'fabric', dataUrl: IMAGE }).expect(403);
    const admin = await adminAgent();
    const status = (await admin.get('/api/admin/status').expect(200)).body.data;
    expect(status.workroom.id).toBe(WORKROOM);
    expect(status.ai).toMatchObject({ configured: false, provider: 'gemini' });
    expect(status.ai.apiKey).toBeUndefined();
  });
});

describe('private image upload and reviewed publication', () => {
  it('uses the larger parser only for authorized image uploads', async () => {
    const admin = await adminAgent();
    const large = Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.alloc(40000)]).toString('base64');
    await upload(admin, 'fabric', `data:image/png;base64,${large}`);
    await admin.post('/api/admin/lots').send({ notes: 'x'.repeat(40000) }).expect(413);
    await request(server.app).post('/api/admin/uploads').send({ workroomId: WORKROOM, purpose: 'fabric', dataUrl: IMAGE }).expect(401);
    await admin.post('/api/admin/uploads').set('Origin', 'https://unrelated.example').send({ workroomId: WORKROOM, purpose: 'fabric', dataUrl: IMAGE }).expect(403);
    await admin.post('/api/admin/uploads').type('form').send({ purpose: 'fabric' }).expect(415);
    await admin.post('/api/admin/uploads').send({ workroomId: WORKROOM, purpose: 'fabric', dataUrl: 'data:image/png;base64,aGVsbG8=' }).expect(400);
    await admin.post('/api/admin/uploads').send({ workroomId: WORKROOM, purpose: 'fabric', dataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' }).expect(400);
    const tooLarge = Buffer.alloc(MAX_IMAGE_BYTES + 1);
    Buffer.from(PNG, 'base64').copy(tooLarge);
    const oversized = await admin.post('/api/admin/uploads').send({ workroomId: WORKROOM, purpose: 'fabric', dataUrl: `data:image/png;base64,${tooLarge.toString('base64')}` }).expect(413);
    expect(oversized.body.error.message).toMatch(/10 MB/);
  });

  it('keeps labels private and exposes fabric images only after publication', async () => {
    const admin = await adminAgent();
    const fabric = await upload(admin);
    const label = await upload(admin, 'label');
    await request(server.app).get(fabric.url).expect(404);
    await request(server.app).get(label.url).expect(404);
    expect((await admin.get(label.url).expect(200)).headers['cache-control']).toMatch(/no-store/);
    const other = await adminAgent(server, ['other-workroom']);
    await other.get(label.url).expect(404);

    const response = await admin.post('/api/admin/lots').send(entry(fabric.id, { labelUploadId: label.id })).expect(201);
    const lot = response.body.data.lot;
    expect(lot).toMatchObject({ workroomId: WORKROOM, yd: 7.5, width: 54, mfrVerified: false, fire: [], docs: [], fam: null, shade: null });
    expect(lot.id.length).toBeLessThanOrEqual(32);
    expect(lot.id).toMatch(/^LOT-/);
    expect(lot.photo).toBe(fabric.url);
    expect(lot._intake).toBeUndefined();
    await request(server.app).get(fabric.url).expect(200).expect('Content-Type', /image\/png/);
    await request(server.app).get(label.url).expect(404);
    const detail = (await request(server.app).get(`/api/workrooms/${WORKROOM}`).expect(200)).body.data;
    expect(detail.workroom.lotCount).toBe(1);
    expect(detail.lots).toEqual([lot]);
    const allPublic = (await request(server.app).get('/api/catalog').expect(200)).text;
    expect(allPublic).not.toContain(label.id);
    expect(allPublic).not.toContain('requestHash');
    await admin.put('/api/project').send({ name: 'New project', lotIds: [lot.id] }).expect(200);
  });

  it('requires explicit current-stock confirmation and validates both amount types', async () => {
    const admin = await adminAgent();
    const fabric = await upload(admin);
    const unconfirmed = await admin.post('/api/admin/lots').send(entry(fabric.id, { confirmedCurrentQuantity: false })).expect(400);
    expect(unconfirmed.body.error.fields.confirmedCurrentQuantity).toBeTruthy();
    await admin.post('/api/admin/lots').send(entry(fabric.id, { yardage: 0 })).expect(400);
    await admin.post('/api/admin/lots').send(entry(fabric.id, { yardage: null })).expect(400);
    await admin.post('/api/admin/lots').send(entry(fabric.id, { kind: 'piece', quantity: 1.5, heightIn: 27 })).expect(400);
    await admin.post('/api/admin/lots').send(entry(fabric.id, { kind: 'piece', quantity: 2, heightIn: null })).expect(400);
    expect(server.repos.catalog.findLotsByWorkroom(WORKROOM)).toHaveLength(0);
    const valid = await admin.post('/api/admin/lots').send(entry(fabric.id, { kind: 'piece', quantity: '2', widthIn: '18', heightIn: '27', yardage: '' })).expect(201);
    expect(valid.body.data.lot).toMatchObject({ kind: 'piece', qty: 2, size: '18 x 27 in', yd: null, width: null, remnants: [{ w: 18, h: 27, qty: 2 }] });
  });

  it('deduplicates concurrent retries, detects changed retries, and survives reopening storage', async () => {
    const admin = await adminAgent();
    const fabric = await upload(admin);
    const body = entry(fabric.id);
    const responses = await Promise.all([
      admin.post('/api/admin/lots').send(body).expect(201),
      admin.post('/api/admin/lots').send(body).expect(201),
    ]);
    const lot = responses[0].body.data.lot;
    expect(responses[1].body.data.lot.id).toBe(lot.id);
    expect(server.repos.catalog.findLotsByWorkroom(WORKROOM)).toHaveLength(1);
    await admin.post('/api/admin/lots').send({ ...body, yardage: 9 }).expect(409);
    await server.repos.flush();
    const disk = JSON.parse(await readFile(path.join(server.dataDir, 'lots.json'), 'utf8'));
    expect(disk.find((item) => item.id === lot.id)).toMatchObject({ workroomId: WORKROOM, _intake: { confirmedCurrentQuantity: true } });
    const restarted = await createServer({ config: server.config, logger: createLogger({ silent: true }) });
    try {
      expect((await request(restarted.app).get(`/api/lots/${lot.id}`).expect(200)).body.data.lot).toEqual(lot);
      expect((await request(restarted.app).get(`/api/workrooms/${WORKROOM}`).expect(200)).body.data.lots).toHaveLength(1);
      await request(restarted.app).get(fabric.url).expect(200);
    } finally {
      await restarted.repos.flush();
    }
  });
});

describe('label reading stays separate from confirmed inventory', () => {
  it('reports missing configuration and still permits manual entry', async () => {
    const unconfigured = await createServer({
      config: { ...server.config, ai: { provider: 'gemini', model: null } },
      repos: server.repos, logger: createLogger({ silent: true }),
    });
    const admin = await adminAgent(unconfigured);
    const label = await upload(admin, 'label');
    const scan = await admin.post('/api/admin/scan').send({ workroomId: WORKROOM, labelUploadId: label.id }).expect(503);
    expect(scan.body.error.message).toMatch(/manually/);
    const fabric = await upload(admin);
    await admin.post('/api/admin/lots').send(entry(fabric.id)).expect(201);
  });

  it('stores OCR privately, applies only reviewed fields, and checks the scan/image relationship', async () => {
    const extraction = { brand: 'OCR guess', supplier: null, pattern: 'Print', color: 'Blue', productCode: '00102', rawText: 'PRIVATE LABEL\nOLD 42 YD', quantityNotes: 'Old label says 42 yd; current stock unknown.', warnings: [] };
    const extractLabel = vi.fn().mockResolvedValue(extraction);
    const configured = await createServer({
      config: { ...server.config, ai: { provider: 'gemini', model: null, apiKey: 'unit-test-key' } },
      repos: server.repos, logger: createLogger({ silent: true }), extractLabel,
    });
    const admin = await adminAgent(configured);
    const label = await upload(admin, 'label');
    const fabric = await upload(admin);
    const scanResponse = await admin.post('/api/admin/scan').send({ workroomId: WORKROOM, labelUploadId: label.id }).expect(200);
    const { scanId } = scanResponse.body.data;
    expect(scanResponse.body.data.extraction).toEqual(extraction);
    expect(extractLabel).toHaveBeenCalledWith(expect.objectContaining({ image: { base64: PNG, mimeType: 'image/png' }, apiKey: 'unit-test-key' }));
    expect(server.repos.catalog.findLotsByWorkroom(WORKROOM)).toHaveLength(0);
    const differentLabel = await upload(admin, 'label');
    await admin.post('/api/admin/lots').send(entry(fabric.id, { scanId, labelUploadId: differentLabel.id })).expect(400);
    const created = await admin.post('/api/admin/lots').send(entry(fabric.id, { scanId, brand: 'Corrected mill', productCode: '00102' })).expect(201);
    expect(created.body.data.lot).toMatchObject({ mfr: 'Corrected mill', productCode: '00102', yd: 7.5, mfrVerified: false });
    const publicResponse = await request(configured.app).get('/api/catalog').expect(200);
    expect(publicResponse.text).not.toContain('PRIVATE LABEL');
    expect(publicResponse.text).not.toContain('unit-test-key');
    expect(publicResponse.text).not.toContain(label.id);
    expect(server.repos.scans.findById(scanId).extraction.rawText).toBe(extraction.rawText);
    const status = (await admin.get('/api/admin/status').expect(200)).body.data;
    expect(status.ai.configured).toBe(true);
    expect(JSON.stringify(status)).not.toContain('unit-test-key');
  });
});
