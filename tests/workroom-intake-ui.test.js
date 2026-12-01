import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WORKROOMS as BUSINESS_WORKROOMS } from '../shared/workrooms.js';
import { SEED_FAMILIES, SEED_LOTS } from './setup.js';
import { hydrateCatalog, findLot } from '../src/data/lots.js';
import { createStore } from '../src/lib/store.js';
import { emptyProject } from '../src/lib/project.js';
import { parseHash } from '../src/lib/router.js';
import { nextHash } from '../src/pages/signin.js';
import { renderWorkrooms, renderWorkroom } from '../src/pages/workrooms.js';
import { renderAdmin } from '../src/pages/admin.js';
import { renderLot } from '../src/pages/lot.js';
import { resultsCountText } from '../src/pages/textiles.js';
import { validatePhoto, MAX_PHOTO_BYTES, parseImportedExtraction } from '../src/lib/intake.js';
import { renderHeader, syncHeader } from '../src/components/header.js';

const workroom = BUSINESS_WORKROOMS[0];
const admin = { id: 'admin-test', name: 'Inventory admin', isAdmin: true, workroomIds: [workroom.id] };
const savedLot = () => ({ ...SEED_LOTS[0], id: 'LOT-TEST-001', title: 'Checked fabric', name: 'Checked fabric', workroomId: workroom.id, mfrVerified: false, supplier: 'Label supplier', productCode: 'P-123', color: 'Sand', notes: 'Public condition note' });
const makeStore = () => createStore(emptyProject(), () => {});

beforeEach(() => {
  document.body.innerHTML = '';
  window.location.hash = '';
  hydrateCatalog({ families: SEED_FAMILIES, lots: SEED_LOTS, workrooms: BUSINESS_WORKROOMS });
});

async function intakePage({ configured = false, apiOverrides = {}, user = admin } = {}) {
  const api = {
    adminStatus: vi.fn().mockResolvedValue({ workroom, ai: { configured, provider: 'gemini', model: 'test-model' } }),
    uploadPhoto: vi.fn().mockImplementation(async ({ purpose }) => ({ id: `${purpose}-upload`, purpose, url: `/api/media/${purpose}-upload` })),
    scanLabel: vi.fn().mockResolvedValue({ scanId: 'scan-live', extraction: { brand: 'Label brand', pattern: 'Pattern', productCode: 'P-10', rawText: '125 yards on an old label', quantityNotes: '125 yd', warnings: ['Check against the photo.'] } }),
    createInventoryLot: vi.fn().mockResolvedValue(savedLot()),
    catalog: vi.fn().mockResolvedValue({ families: SEED_FAMILIES, lots: [...SEED_LOTS, savedLot()], workrooms: BUSINESS_WORKROOMS }),
    ...apiOverrides,
  };
  const page = renderAdmin({ api, session: { user: () => user }, toast: { show: vi.fn() } });
  document.body.append(page);
  await vi.waitFor(() => expect(page.querySelector('[data-intake-form]')).not.toBeNull());
  return { page, api, form: page.querySelector('form') };
}

async function upload(page, purpose) {
  const input = page.querySelector(`[data-photo="${purpose}"]`);
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['test photo'], `${purpose}.jpg`, { type: 'image/jpeg' })] });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(page.querySelector(`[data-upload-status="${purpose}"]`).textContent).toContain('uploaded'));
}

function fillRemaining(form, { kind = 'yardage' } = {}) {
  form.elements.namedItem('name').value = 'Checked fabric';
  form.elements.namedItem('kind').value = kind;
  form.elements.namedItem('kind').dispatchEvent(new Event('change', { bubbles: true }));
  form.elements.namedItem('widthIn').value = '54';
  if (kind === 'yardage') form.elements.namedItem('yardage').value = '8.5';
  else { form.elements.namedItem('heightIn').value = '27'; form.elements.namedItem('quantity').value = '2'; }
  form.elements.namedItem('confirmedCurrentQuantity').checked = true;
}

const submit = (form) => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

it('looks up reviewed identifiers and saves only selected specifications after manual stock confirmation', async () => {
  const sourceUrl = 'https://retailer.example/item';
  const { page, api, form } = await intakePage({ apiOverrides: {
    adminStatus: vi.fn().mockResolvedValue({ workroom, ai: { configured: true, provider: 'codex', catalogSearch: true } }),
    scanLabel: vi.fn().mockResolvedValue({ scanId: 'scan-live', extraction: {
      brand: 'Label brand', pattern: 'Garrison', color: 'Calypso', partNumber: '0007-A', catalogSku: '0042-CALYPSO',
      otherIdentifiers: ['ALT-7'], quantityNotes: 'A quantity is printed on the label.',
    } }),
    findManufacturerDetails: vi.fn().mockResolvedValue({ candidates: [{
      title: 'Garrison textile', sourceUrl, sourceType: 'retailer', brand: 'Label brand',
      color: 'Blue', matchingIdentifiers: ['0042-CALYPSO'], otherIdentifiers: [],
      conflictingFields: [{ field: 'color', confirmed: 'Calypso', published: 'Blue' }],
      specifications: [{ field: 'nominalWidth', value: '54 in' }, { field: 'fiberContent', value: '100% cotton' }],
    }] }),
  } });
  await upload(page, 'fabric');
  await upload(page, 'label');
  page.querySelector('[data-scan]').click();
  await vi.waitFor(() => expect(page.querySelector('[data-catalog-lookup]').hidden).toBe(false));
  page.querySelector('[data-find-manufacturer]').click();
  await vi.waitFor(() => expect(page.querySelector('[data-catalog-results]').textContent).toContain('Retailer source'));
  expect(api.findManufacturerDetails).toHaveBeenCalledWith({
    workroomId: workroom.id, scanId: 'scan-live', confirmed: true, brand: 'Label brand', pattern: 'Garrison',
    color: 'Calypso', partNumber: '0007-A', catalogSku: '0042-CALYPSO', otherIdentifiers: ['ALT-7'], productCode: '',
  });
  const buttons = [...page.querySelectorAll('[data-candidate-specifications] button')];
  buttons.find((button) => button.textContent === 'Use catalog width').click();
  expect(form.elements.namedItem('color').value).toBe('Calypso');
  expect(form.elements.namedItem('widthIn').value).toBe('');
  expect(form.elements.namedItem('yardage').value).toBe('');
  submit(form);
  expect(api.createInventoryLot).not.toHaveBeenCalled();
  fillRemaining(form);
  submit(form);
  await vi.waitFor(() => expect(api.createInventoryLot).toHaveBeenCalledOnce());
  expect(api.createInventoryLot.mock.calls[0][0]).toMatchObject({
    partNumber: '0007-A', catalogSku: '0042-CALYPSO', otherIdentifiers: ['ALT-7'], yardage: 8.5,
    catalogSpecifications: [{ field: 'nominalWidth', value: '54 in', sourceUrl, sourceType: 'retailer' }],
  });
});

describe('workroom discovery and ownership', () => {
  it('starts with the public business and shows no legacy fixtures as its inventory', () => {
    const discovery = renderWorkrooms();
    expect(discovery.querySelector('[data-workroom-card]').textContent).toContain(workroom.name);
    expect(discovery.querySelector('iframe').src).toMatch(/^https:\/\/www\.google\.com\/maps/);
    expect(discovery.textContent).toContain('Inventory is being photographed');
    const page = renderWorkroom({ store: makeStore(), route: { param: workroom.id } });
    expect(page.querySelectorAll('[data-lot-card]')).toHaveLength(0);
    expect(page.textContent).toContain('0 published lots');
    expect(page.textContent).not.toContain('FM-0101');
  });

  it('shows only explicitly owned lots and links a lot back to its workroom', () => {
    hydrateCatalog({ families: SEED_FAMILIES, lots: [...SEED_LOTS, savedLot()], workrooms: BUSINESS_WORKROOMS });
    const page = renderWorkroom({ store: makeStore(), route: { param: workroom.id } });
    expect(page.querySelectorAll('[data-lot-card]')).toHaveLength(1);
    expect(page.querySelector('[data-lot-card]').dataset.lotCard).toBe('LOT-TEST-001');
    const lot = renderLot({ store: makeStore(), route: { param: 'LOT-TEST-001', query: '' }, toast: { show: vi.fn() } });
    expect(lot.querySelector('.lot__owner a').getAttribute('href')).toBe(`#/workrooms/${workroom.id}`);
    expect(lot.textContent).toContain('P-123');
    expect(lot.textContent).toContain('Label supplier');
    expect(lot.textContent).toContain('Public condition note');
    const summary = resultsCountText([{ ...savedLot(), kind: 'piece', mfrVerified: false }]);
    expect(summary).toContain('from 1 workroom');
    expect(summary).not.toContain('Redesign Collective');
    expect(summary).not.toContain('verified manufacturer');
  });

  it('routes workrooms and admin, and exposes Admin only to an authorized account', () => {
    expect(parseHash('#/workrooms').name).toBe('workrooms');
    expect(parseHash(`#/workrooms/${workroom.id}`).param).toBe(workroom.id);
    expect(parseHash('#/workrooms/%E0%A4%A').name).toBe('notFound');
    expect(nextHash('admin')).toBe('#/admin');
    const header = renderHeader({ project: emptyProject(), user: { role: 'workroom', name: 'Owner' } });
    expect(header.querySelector('[data-admin-link]').hidden).toBe(true);
    syncHeader(header, { routeName: 'workroom', project: emptyProject(), user: admin, query: '' });
    expect(header.querySelector('[data-admin-link]').hidden).toBe(false);
    expect(header.querySelector('[data-nav="workrooms"]').getAttribute('aria-current')).toBe('page');
  });
});

describe('inventory intake', () => {
  it('separates static preview, signed-out, and unprivileged workroom accounts', () => {
    const api = { adminStatus: vi.fn() };
    expect(renderAdmin({ api: { ...api, isStatic: true } }).textContent).toContain('read-only');
    expect(renderAdmin({ api, session: { user: () => null } }).querySelector('a').getAttribute('href')).toBe('#/signin?next=admin');
    expect(renderAdmin({ api, session: { user: () => ({ role: 'workroom' }) } }).textContent).toContain('does not have permission');
    expect(api.adminStatus).not.toHaveBeenCalled();
  });

  it('uploads a real selected photo, requires measured quantity confirmation, and saves manually without AI', async () => {
    const { page, api, form } = await intakePage();
    expect(page.textContent).toContain('AI is not connected');
    expect(page.querySelector('[data-scan]').disabled).toBe(true);
    await upload(page, 'fabric');
    expect(api.uploadPhoto.mock.calls[0][0]).toMatchObject({ purpose: 'fabric', workroomId: workroom.id });
    expect(api.uploadPhoto.mock.calls[0][0].dataUrl).toMatch(/^data:image\/jpeg;base64,/);
    fillRemaining(form);
    form.elements.namedItem('confirmedCurrentQuantity').checked = false;
    submit(form);
    expect(api.createInventoryLot).not.toHaveBeenCalled();
    expect(page.querySelector('[data-intake-error]').textContent).toContain('Confirm the current remaining quantity');
    form.elements.namedItem('confirmedCurrentQuantity').checked = true;
    submit(form);
    await vi.waitFor(() => expect(window.location.hash).toBe('#/lots/LOT-TEST-001'));
    expect(api.createInventoryLot.mock.calls[0][0]).toMatchObject({ workroomId: workroom.id, fabricUploadId: 'fabric-upload', yardage: 8.5, widthIn: 54, confirmedCurrentQuantity: true });
    expect(api.createInventoryLot.mock.calls[0][0]).not.toHaveProperty('scanId');
    expect(findLot('LOT-TEST-001').workroomId).toBe(workroom.id);
  });

  it('never turns label quantity text into current inventory and supports an explicitly imported draft', async () => {
    const { page, api, form } = await intakePage({ configured: true });
    await upload(page, 'fabric');
    await upload(page, 'label');
    page.querySelector('[data-scan]').click();
    await vi.waitFor(() => expect(form.elements.namedItem('brand').value).toBe('Label brand'));
    expect(form.elements.namedItem('yardage').value).toBe('');
    expect(form.elements.namedItem('quantity').value).toBe('');
    expect(form.elements.namedItem('widthIn').value).toBe('');
    expect(page.querySelector('[data-quantity-note]').textContent).toContain('125 yd');
    page.querySelector('#intake-import-json').value = JSON.stringify({ brand: 'Imported brand', quantityNotes: '30 yd' });
    page.querySelector('[data-import-draft]').click();
    expect(form.elements.namedItem('brand').value).toBe('Imported brand');
    expect(page.querySelector('[data-extraction-source]').textContent).toContain('No live AI extraction');
    fillRemaining(form, { kind: 'piece' });
    submit(form);
    await vi.waitFor(() => expect(api.createInventoryLot).toHaveBeenCalledOnce());
    const payload = api.createInventoryLot.mock.calls[0][0];
    expect(payload).toMatchObject({ kind: 'piece', quantity: 2, widthIn: 54, heightIn: 27, labelUploadId: 'label-upload' });
    expect(payload).not.toHaveProperty('yardage');
    expect(payload).not.toHaveProperty('scanId');
  });

  it('preserves the exact overlong product code and asks for review instead of truncating or saving it', async () => {
    const { page, api, form } = await intakePage();
    await upload(page, 'fabric');
    const productCode = 'X'.repeat(161);
    page.querySelector('#intake-import-json').value = JSON.stringify({ productCode });
    page.querySelector('[data-import-draft]').click();
    expect(form.elements.namedItem('productCode').value).toBe(productCode);
    expect(page.querySelector('[data-intake-error]').textContent).toContain('not truncated');
    fillRemaining(form);
    submit(form);
    expect(api.createInventoryLot).not.toHaveBeenCalled();
    expect(form.elements.namedItem('color').maxLength).toBe(120);
    expect(form.elements.namedItem('name').maxLength).toBe(160);
  });

  it('keeps one request ID across a failed save and retains the saved lot if catalog refresh fails', async () => {
    const create = vi.fn().mockRejectedValueOnce(new Error('Connection interrupted')).mockResolvedValueOnce(savedLot());
    const { page, api, form } = await intakePage({ apiOverrides: { createInventoryLot: create, catalog: vi.fn().mockRejectedValue(new Error('Refresh failed')) } });
    await upload(page, 'fabric');
    fillRemaining(form);
    submit(form);
    await vi.waitFor(() => expect(page.querySelector('[data-intake-status]').textContent).toContain('not confirmed'));
    submit(form);
    await vi.waitFor(() => expect(window.location.hash).toBe('#/lots/LOT-TEST-001'));
    expect(create.mock.calls[0][0].requestId).toBe(create.mock.calls[1][0].requestId);
    expect(api.catalog).toHaveBeenCalledOnce();
    expect(findLot('LOT-TEST-001').title).toBe('Checked fabric');
    submit(form);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('rejects unsupported or oversized photos and imports containing inventory or ownership', () => {
    expect(validatePhoto({ type: 'image/heic', size: 10 })).toContain('JPG');
    expect(validatePhoto({ type: 'image/png', size: MAX_PHOTO_BYTES + 1 })).toContain('10 MB');
    expect(() => parseImportedExtraction('{"quantity":30}')).toThrow(/separately/);
    expect(() => parseImportedExtraction('{"workroomId":"other"}')).toThrow(/separately/);
    expect(() => parseImportedExtraction('{"brand":33}')).toThrow(/text or null/);
    expect(() => parseImportedExtraction('{"brand":"A","warnings":"bad"}')).toThrow(/list/);
    expect(parseImportedExtraction('{"brand":"A","color":null}').color).toBe('');
  });
});
