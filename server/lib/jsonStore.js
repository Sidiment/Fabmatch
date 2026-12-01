/**
 * A collection of records kept in one JSON file. Prototype storage in place of a database.
 *
 * - Reads expose only committed records: every change reaches disk before becoming visible.
 * - Writes go to a temporary file and are renamed into place, so a crash never leaves half a file.
 * - Writes run one at a time in call order.
 * - Records are frozen; changes replace them with new objects.
 *
 * It assumes a single server process owns the data directory.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const freeze = (record) => Object.freeze({ ...record });

async function readRecords(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error('expected a JSON array');
    return parsed;
  } catch (error) {
    // Refuse to start rather than overwrite a file that holds data we cannot read.
    throw new Error(`Data file ${file} is not valid: ${error.message}. Fix or move it, then restart.`);
  }
}

async function writeAtomic(file, text) {
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(temp, text, 'utf8');
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

export async function openCollection(dataDir, name, { seed = () => [] } = {}) {
  await mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, `${name}.json`);
  const existing = await readRecords(file);
  let records = Object.freeze((existing ?? seed()).map(freeze));
  let queue = Promise.resolve();

  // Compute each change inside the queue, against the latest successful commit.
  // Publishing only after rename prevents failed writes from appearing in reads
  // or satisfying an idempotency check on a later retry.
  const commit = (change) => {
    const operation = queue.then(async () => {
      const { next, value } = change(records);
      if (next !== records) {
        await writeAtomic(file, JSON.stringify(next, null, 2));
        records = next;
      }
      return value;
    });
    queue = operation.catch(() => {});
    return operation;
  };

  if (existing === null) await writeAtomic(file, JSON.stringify(records, null, 2));

  return Object.freeze({
    name,
    all: () => records,
    find: (predicate) => records.find(predicate) ?? null,
    filter: (predicate) => records.filter(predicate),

    async insert(record) {
      const stored = freeze(record);
      return commit((current) => ({ next: Object.freeze([...current, stored]), value: stored }));
    },

    /** Adds several records with one write. */
    async insertMany(list) {
      const stored = list.map(freeze);
      return commit((current) => ({ next: Object.freeze([...current, ...stored]), value: stored }));
    },

    /** Replaces the first matching record with change(record). Returns the new record or null. */
    async update(predicate, change) {
      return commit((current) => {
        const index = current.findIndex(predicate);
        if (index === -1) return { next: current, value: null };
        const updated = freeze(change(current[index]));
        return { next: Object.freeze(current.map((r, i) => (i === index ? updated : r))), value: updated };
      });
    },

    /** Removes every matching record. Returns how many were removed. */
    async remove(predicate) {
      return commit((current) => {
        const kept = current.filter((r) => !predicate(r));
        const removed = current.length - kept.length;
        return { next: removed ? Object.freeze(kept) : current, value: removed };
      });
    },

    /** Resolves once every queued write has reached disk. */
    flush: () => queue.catch(() => {}),
  });
}
