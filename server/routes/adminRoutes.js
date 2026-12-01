import { createHash } from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { HttpError, badRequest, notFound, parseBody, sendData } from '../lib/http.js';
import { requireAdmin, assertWorkroomScope } from '../middleware/auth.js';
import { publicUpload } from '../repositories/uploadRepository.js';
import { publicLot } from '../repositories/catalogRepository.js';
import { publicWorkroom } from '../../shared/workrooms.js';
import { reviewedLotRecord, validateCurrentStock } from '../../shared/intake.js';
import { extractFabricLabel } from '../services/fabricExtraction.js';
import { acceptedCatalogSpec, findManufacturerDetails, productIdentifier } from '../services/catalogLookup.js';

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const UPLOAD_JSON_LIMIT = Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 8192;
const workroomIdSchema = z.string().min(1).max(80).regex(/^[a-z0-9-]+$/);
const uploadIdSchema = z.string().min(1).max(64);
const optionalId = z.preprocess((value) => value === '' || value === null ? undefined : value, uploadIdSchema.optional());
const optionalText = (max) => z.preprocess((value) => value === null || value === undefined ? '' : value, z.string().trim().max(max));
const optionalNumber = z.preprocess((value) => {
  if (value === '' || value === null || value === undefined) return undefined;
  return typeof value === 'string' ? Number(value) : value;
}, z.number().finite().positive().optional());

const uploadSchema = z.object({
  workroomId: workroomIdSchema,
  purpose: z.enum(['label', 'fabric']),
  dataUrl: z.string().min(1),
}).strict();

const scanSchema = z.object({ workroomId: workroomIdSchema, labelUploadId: uploadIdSchema }).strict();
const otherIdentifiers = z.array(productIdentifier).max(24);
const lookupSchema = z.object({
  workroomId: workroomIdSchema,
  scanId: uploadIdSchema,
  confirmed: z.literal(true),
  brand: optionalText(200),
  pattern: optionalText(200),
  color: optionalText(120),
  partNumber: optionalText(160),
  catalogSku: optionalText(160),
  productCode: optionalText(160),
  otherIdentifiers,
}).strict();

const intakeSchema = z.object({
  requestId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/),
  workroomId: workroomIdSchema,
  labelUploadId: optionalId,
  fabricUploadId: uploadIdSchema,
  scanId: optionalId,
  name: z.string().trim().min(1, 'Enter a name for this fabric.').max(160),
  brand: optionalText(200),
  supplier: optionalText(200),
  pattern: optionalText(200),
  color: optionalText(120),
  productCode: optionalText(160),
  partNumber: z.string().trim().max(160).optional(),
  catalogSku: z.string().trim().max(160).optional(),
  otherIdentifiers: otherIdentifiers.optional(),
  catalogSpecifications: z.array(acceptedCatalogSpec).max(12).optional(),
  kind: z.enum(['yardage', 'piece']),
  yardage: optionalNumber,
  widthIn: optionalNumber,
  heightIn: optionalNumber,
  quantity: optionalNumber,
  notes: optionalText(2000),
  confirmedCurrentQuantity: z.literal(true, { error: 'Confirm that the amount entered is the fabric currently on hand.' }),
}).strict();

function scopedWorkroom(user, id, workrooms) {
  assertWorkroomScope(user, id);
  const workroom = workrooms.findById(id);
  if (!workroom) throw notFound('That workroom is not listed.');
  return workroom;
}

function scopedUpload(id, purpose, workroomId, uploads) {
  const upload = uploads.findById(id);
  if (!upload || upload.workroomId !== workroomId) throw notFound(`That ${purpose} image is not available for this workroom.`);
  if (upload.purpose !== purpose) throw badRequest(`Choose an image uploaded as a ${purpose} photograph.`, { [`${purpose}UploadId`]: `Choose a ${purpose} image.` });
  return upload;
}

/** Accept only raster data URLs whose bytes agree with the declared media type. */
function decodeImage(dataUrl) {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw badRequest('Choose a JPEG, PNG, or WebP image.', { dataUrl: 'Choose a JPEG, PNG, or WebP image.' });
  const [, mimeType, encoded] = match;
  if (encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) throw new HttpError(413, 'Each image must be 10 MB or smaller.');
  const buffer = Buffer.from(encoded, 'base64');
  if (buffer.length > MAX_IMAGE_BYTES) throw new HttpError(413, 'Each image must be 10 MB or smaller.');
  if (buffer.length === 0 || buffer.toString('base64') !== encoded) throw badRequest('The image data is not valid.');
  const signatures = {
    'image/jpeg': buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
    'image/png': buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    'image/webp': buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP',
  };
  if (!signatures[mimeType]) throw badRequest('The file does not match its image type. Choose a JPEG, PNG, or WebP image.');
  return { buffer, mimeType };
}

/** Mounted before the normal 32 KB parser; authenticate before parsing the larger upload. */
export function adminUploadRoutes({ uploads, workrooms }) {
  const router = Router();
  router.post('/', requireAdmin, express.json({ limit: UPLOAD_JSON_LIMIT }), async (req, res) => {
    const values = parseBody(req.body, uploadSchema);
    scopedWorkroom(req.user, values.workroomId, workrooms);
    const image = decodeImage(values.dataUrl);
    const upload = await uploads.create({ ...image, purpose: values.purpose, workroomId: values.workroomId, createdBy: req.user.id });
    res.set('Cache-Control', 'no-store');
    sendData(res, { upload: publicUpload(upload) }, 201);
  });
  return router;
}

export function adminRoutes({ config, logger, workrooms, catalog, uploads, scans, extractLabel = extractFabricLabel }) {
  const router = Router();
  const ai = config.ai ?? { provider: 'gemini', model: null };
  const aiConfigured = ai.provider === 'codex' || Boolean(ai.apiKey);
  const catalogSearch = ai.provider === 'codex' && ['live', 'cached'].includes(config.codexCatalogSearch);
  router.use(requireAdmin);
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  router.get('/status', (req, res) => {
    const workroomId = typeof req.query.workroomId === 'string' ? req.query.workroomId : req.user.workroomIds?.[0];
    const workroom = scopedWorkroom(req.user, workroomId, workrooms);
    const lots = catalog.findLotsByWorkroom(workroom.id).map(publicLot);
    sendData(res, {
      workroom: publicWorkroom(workroom, lots.length),
      ai: { configured: aiConfigured, provider: ai.provider, model: ai.model, catalogSearch },
      lots,
    });
  });

  router.post('/catalog-lookup', async (req, res) => {
    const { workroomId, scanId, confirmed, ...query } = parseBody(req.body, lookupSchema);
    scopedWorkroom(req.user, workroomId, workrooms);
    if (scans.findById(scanId)?.workroomId !== workroomId) throw notFound('That label reading is not available for this workroom.');
    if (!catalogSearch) throw new HttpError(503, 'Codex catalog search is disabled. You can still save inventory.');
    if (!Object.values(query).some((value) => value.length)) throw badRequest('Review and confirm at least one fabric search field.');
    sendData(res, { candidates: await findManufacturerDetails({ query, webSearchMode: config.codexCatalogSearch, logger }) });
  });

  router.post('/scan', async (req, res) => {
    const values = parseBody(req.body, scanSchema);
    scopedWorkroom(req.user, values.workroomId, workrooms);
    const label = scopedUpload(values.labelUploadId, 'label', values.workroomId, uploads);
    if (!aiConfigured) throw new HttpError(503, 'AI label reading is not configured. Enter the label details manually, or configure FABRIC_AI_PROVIDER and the selected provider on the server.');
    const codexScanMode = config.codexScanMode;
    const extraction = await extractLabel({ ...ai, image: await uploads.readImage(label), logger, codexScanMode });
    if (ai.provider === 'codex' && ['isolated-probe', 'standalone-probe'].includes(codexScanMode)) {
      return sendData(res, { probe: true, extraction: {}, scanId: null });
    }
    const scan = await scans.create({ workroomId: values.workroomId, labelUploadId: label.id, createdBy: req.user.id, provider: ai.provider, model: ai.model, extraction });
    sendData(res, { extraction, scanId: scan.id });
  });

  router.post('/lots', async (req, res) => {
    const values = parseBody(req.body, intakeSchema, validateCurrentStock);
    const workroom = scopedWorkroom(req.user, values.workroomId, workrooms);
    const fabric = scopedUpload(values.fabricUploadId, 'fabric', workroom.id, uploads);
    let labelUploadId = values.labelUploadId || null;
    if (values.scanId) {
      const scan = scans.findById(values.scanId);
      if (!scan || scan.workroomId !== workroom.id) throw notFound('That label reading is not available for this workroom.');
      if (labelUploadId && scan.labelUploadId !== labelUploadId) throw badRequest('The label photograph does not match the label reading.', { labelUploadId: 'Use the photograph that was read, or read this label again.' });
      labelUploadId = scan.labelUploadId;
    }
    if (labelUploadId) scopedUpload(labelUploadId, 'label', workroom.id, uploads);
    const timestamp = new Date().toISOString();
    const record = reviewedLotRecord({ values, workroom, photoUrl: publicUpload(fabric).url, timestamp });
    const requestHash = createHash('sha256').update(JSON.stringify({ ...values, labelUploadId })).digest('hex');
    const result = await catalog.createReviewedLot({
      requestId: values.requestId,
      requestHash,
      createdBy: req.user.id,
      record,
      labelUploadId,
      fabricUploadId: fabric.id,
      scanId: values.scanId || null,
    });
    sendData(res, { lot: publicLot(result.lot) }, 201);
  });
  return router;
}
