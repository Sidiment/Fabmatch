/**
 * Color families and lots. Families are reference data read from the seed file.
 * Lots are stored in the data directory, seeded on first start from the handoff sample lots
 * and the Redesign Collective sample pieces, so a later workroom portal can add and edit them.
 */
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { openCollection } from '../lib/jsonStore.js';
import { conflict } from '../lib/http.js';
import { buildLotRecords, buildSampleRecords } from '../../shared/catalog.js';

const PUBLIC_LOT_FIELDS = Object.freeze([
  'id', 'kind', 'name', 'title', 'mfr', 'mfrVerified', 'workroomId', 'supplier', 'color', 'productCode', 'notes',
  'partNumber', 'catalogSku', 'otherIdentifiers', 'catalogSpecifications',
  'source', 'sourceRow', 'photo', 'photoCard', 'qty', 'remnants', 'size', 'naics', 'inventoryCode', 'unitNote',
  'cat', 'fiber', 'width', 'yd', 'fam', 'shade', 'tex', 'pattern', 'directional', 'fire', 'rubs', 'nrc', 'docs',
  'region', 'status', 'lastConfirmed', 'createdAt', 'publishedAt',
]);

/** Raw label images, OCR, request IDs, and staff identity are never public catalog fields. */
export function publicLot(lot) {
  return Object.fromEntries(PUBLIC_LOT_FIELDS.filter((key) => Object.hasOwn(lot, key)).map((key) => [key, lot[key]]));
}

async function readSeed(seedDir, file) {
  return JSON.parse(await readFile(path.join(seedDir, file), 'utf8'));
}

/** The sample pieces file is optional, so a seed directory without it still starts. */
async function readOptionalSeed(seedDir, file, fallback) {
  try {
    return await readSeed(seedDir, file);
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

export async function createCatalogRepository({ dataDir, seedDir }) {
  const familiesJson = await readSeed(seedDir, 'color-families.json');
  const families = Object.freeze(familiesJson.families.map((f) => Object.freeze(f)));
  const lotsJson = await readSeed(seedDir, 'sample-lots.json');
  const samplesJson = await readOptionalSeed(seedDir, 'redesign-collective-samples.json', { samples: [] });
  const sampleRecords = buildSampleRecords(samplesJson.samples);
  const lots = await openCollection(dataDir, 'lots', {
    seed: () => [...buildLotRecords(lotsJson.lots, families), ...sampleRecords],
  });

  // A data directory seeded before the sample pieces were added gets the ones it lacks, by ID.
  // Pieces already stored are left as they are, so later edits are kept.
  const storedIds = new Set(lots.all().map((lot) => lot.id));
  const newSamples = sampleRecords.filter((record) => !storedIds.has(record.id));
  if (newSamples.length) await lots.insertMany(newSamples);
  let createQueue = Promise.resolve();

  function createReviewedLot({ requestId, requestHash, createdBy, record, labelUploadId = null, fabricUploadId, scanId = null }) {
    const operation = createQueue.then(async () => {
      const existing = lots.find((lot) => lot.workroomId === record.workroomId
        && lot._intake?.createdBy === createdBy && lot._intake?.requestId === requestId);
      if (existing) {
        if (existing._intake.requestHash !== requestHash) {
          throw conflict('This request ID was already used for different inventory details. Start a new entry.');
        }
        return { lot: existing, created: false };
      }
      const lot = await lots.insert({
        ...record,
        id: `LOT-${randomBytes(10).toString('hex')}`,
        _intake: { requestId, requestHash, createdBy, labelUploadId, fabricUploadId, scanId, confirmedCurrentQuantity: true },
      });
      return { lot, created: true };
    });
    createQueue = operation.catch(() => {});
    return operation;
  }

  return Object.freeze({
    families: () => families,
    findAllLots: () => lots.all(),
    findLotById: (id) => lots.find((lot) => lot.id === id),
    findLotsByWorkroom: (id) => lots.filter((lot) => lot.workroomId === id),
    isPublishedFabricUpload: (id) => Boolean(lots.find((lot) => lot._intake?.fabricUploadId === id && lot.publishedAt)),
    createReviewedLot,
    flush: async () => { await createQueue; await lots.flush(); },
  });
}
