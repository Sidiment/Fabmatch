import { randomBytes } from 'node:crypto';
import { openCollection } from '../lib/jsonStore.js';

/** OCR output stays here, never in the public catalog response. */
export async function createScanRepository({ dataDir }) {
  const scans = await openCollection(dataDir, 'scans');
  return Object.freeze({
    findById: (id) => scans.find((scan) => scan.id === id),
    create: (values) => scans.insert({ ...values, id: `SC-${randomBytes(12).toString('hex')}`, createdAt: new Date().toISOString() }),
    flush: scans.flush,
  });
}
