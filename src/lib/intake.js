export const PHOTO_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const INTAKE_TEXT_LIMITS = Object.freeze({ name: 160, brand: 200, supplier: 200, pattern: 200, color: 120, productCode: 160, partNumber: 160, catalogSku: 160, notes: 2000 });
export const splitIdentifiers = (text) => [...new Set(text.split(/\r?\n/).map((value) => value.trim()).filter(Boolean))];

export function validatePhoto(file) {
  if (!file) return 'Choose a photo.';
  if (!PHOTO_TYPES.includes(file.type)) return 'Use a JPG, PNG, or WebP photo.';
  if (!file.size) return 'This photo is empty. Choose another file.';
  if (file.size > MAX_PHOTO_BYTES) return 'Use a photo no larger than 10 MB.';
  return '';
}

export function readPhoto(file) {
  const problem = validatePhoto(file);
  if (problem) return Promise.reject(new Error(problem));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('The photo could not be read. Choose it again.'));
    reader.onabort = () => reject(new Error('Reading the photo was interrupted.'));
    reader.readAsDataURL(file);
  });
}

/** Extraction is label information only. Inventory measurements are never inferred here. */
export function normalizeExtraction(extraction = {}) {
  const text = (value) => typeof value === 'string' ? value.trim() : '';
  return {
    brand: text(extraction.brand), supplier: text(extraction.supplier), pattern: text(extraction.pattern),
    color: text(extraction.color), productCode: text(extraction.productCode), rawText: text(extraction.rawText),
    partNumber: text(extraction.partNumber), catalogSku: text(extraction.catalogSku),
    otherIdentifiers: Array.isArray(extraction.otherIdentifiers) ? extraction.otherIdentifiers.map(text).filter(Boolean).join('\n') : '',
    quantityNotes: text(extraction.quantityNotes),
    warnings: Array.isArray(extraction.warnings) ? extraction.warnings.filter((warning) => typeof warning === 'string') : [],
  };
}

/** Imports label fields only. Inventory amounts and ownership are not accepted from a draft. */
export function parseImportedExtraction(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Paste an extraction JSON object first.');
  if (text.length > 50000) throw new Error('Keep the imported extraction below 50,000 characters.');
  let value;
  try { value = JSON.parse(text); } catch { throw new Error('The extraction is not valid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Use one extraction JSON object.');
  const textKeys = ['brand', 'supplier', 'pattern', 'color', 'productCode', 'partNumber', 'catalogSku', 'rawText', 'quantityNotes'];
  const allowed = new Set([...textKeys, 'otherIdentifiers', 'warnings']);
  if (Object.keys(value).some((key) => !allowed.has(key))) throw new Error('Import only label fields. Enter inventory quantities and workroom ownership separately.');
  if (textKeys.some((key) => value[key] !== undefined && value[key] !== null && typeof value[key] !== 'string')) throw new Error('Each label field must be text or null.');
  if (value.warnings !== undefined && (!Array.isArray(value.warnings) || value.warnings.some((item) => typeof item !== 'string'))) throw new Error('Warnings must be a list of text strings.');
  if (value.otherIdentifiers !== undefined && (!Array.isArray(value.otherIdentifiers) || value.otherIdentifiers.some((item) => typeof item !== 'string'))) throw new Error('Other identifiers must be a list of text strings.');
  const result = normalizeExtraction(value);
  if (!result.otherIdentifiers && !textKeys.some((key) => result[key])) throw new Error('The imported object has no label information.');
  return result;
}

export function newIntakeRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function intakeValues(form, { requestId, workroomId, labelUploadId, fabricUploadId, scanId, catalogSpecifications = [] }) {
  const value = (name) => String(form.elements.namedItem(name)?.value || '').trim();
  const number = (name) => value(name) ? Number(value(name)) : undefined;
  const positive = (n) => Number.isFinite(n) && n > 0;
  const kind = value('kind');
  const payload = {
    requestId, workroomId, fabricUploadId, name: value('name'),
    brand: value('brand'), supplier: value('supplier'), pattern: value('pattern'), color: value('color'),
    productCode: value('productCode'), kind, notes: value('notes'),
    confirmedCurrentQuantity: Boolean(form.elements.namedItem('confirmedCurrentQuantity')?.checked),
  };
  if (labelUploadId) payload.labelUploadId = labelUploadId;
  if (scanId) payload.scanId = scanId;
  if (value('partNumber')) payload.partNumber = value('partNumber');
  if (value('catalogSku')) payload.catalogSku = value('catalogSku');
  const otherIdentifiers = splitIdentifiers(value('otherIdentifiers'));
  if (otherIdentifiers.length) payload.otherIdentifiers = otherIdentifiers;
  if (catalogSpecifications.length) payload.catalogSpecifications = catalogSpecifications;
  if (value('widthIn')) payload.widthIn = number('widthIn');
  if (kind === 'piece') {
    payload.heightIn = number('heightIn');
    payload.quantity = number('quantity');
  } else if (kind === 'yardage') payload.yardage = number('yardage');
  const errors = {};
  if (otherIdentifiers.length > 24 || otherIdentifiers.some((identifier) => identifier.length > 160)) {
    errors.otherIdentifiers = 'Use up to 24 identifiers of 160 characters each, one per line.';
  }
  for (const [name, limit] of Object.entries(INTAKE_TEXT_LIMITS)) {
    if (payload[name]?.length > limit) errors[name] = `Shorten ${name === 'productCode' ? 'the product code' : name} to ${limit} characters or fewer.`;
  }
  if (!payload.name) errors.name = 'Give this fabric a name.';
  if (!fabricUploadId) errors.fabricPhoto = 'Upload the fabric photo before saving.';
  if (!['piece', 'yardage'].includes(kind)) errors.kind = 'Choose yardage or pieces.';
  if (kind === 'yardage' && !positive(payload.yardage)) errors.yardage = 'Measure and enter the yards currently remaining.';
  if (kind === 'piece') {
    if (!positive(payload.widthIn)) errors.widthIn = 'Enter the width of each piece in inches.';
    if (!positive(payload.heightIn)) errors.heightIn = 'Enter the height of each piece in inches.';
    if (!positive(payload.quantity) || !Number.isInteger(payload.quantity)) errors.quantity = 'Enter the whole number of pieces currently on hand.';
  } else if (payload.widthIn !== undefined && !positive(payload.widthIn)) errors.widthIn = 'Enter a positive width or leave it blank.';
  if (!payload.confirmedCurrentQuantity) errors.confirmedCurrentQuantity = 'Confirm the current remaining quantity and inventory ownership.';
  return { payload, errors };
}
