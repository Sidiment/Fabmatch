import { openCollection } from '../lib/jsonStore.js';
import { WORKROOMS } from '../../shared/workrooms.js';

export async function createWorkroomRepository({ dataDir }) {
  const workrooms = await openCollection(dataDir, 'workrooms', { seed: () => WORKROOMS });
  const missing = WORKROOMS.filter((item) => !workrooms.find((existing) => existing.id === item.id));
  if (missing.length) await workrooms.insertMany(missing);
  return Object.freeze({
    findAll: () => workrooms.all(),
    findById: (id) => workrooms.find((workroom) => workroom.id === id),
    flush: workrooms.flush,
  });
}
