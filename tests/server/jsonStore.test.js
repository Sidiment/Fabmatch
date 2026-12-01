import { describe, it, expect, afterEach } from 'vitest';
import { mkdir, readFile, rename, writeFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { openCollection } from '../../server/lib/jsonStore.js';
import { makeTempDir } from './helpers.js';

let dir;
afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

describe('json store', () => {
  it('seeds a new file, then inserts, updates, and removes records on disk', async () => {
    dir = await makeTempDir();
    const things = await openCollection(dir, 'things', { seed: () => [{ id: 'a', n: 1 }] });
    const file = path.join(dir, 'things.json');
    expect(await readJson(file)).toEqual([{ id: 'a', n: 1 }]);

    const before = things.all();
    await things.insert({ id: 'b', n: 2 });
    expect(before).toHaveLength(1);
    expect(Object.isFrozen(things.find((t) => t.id === 'b'))).toBe(true);

    const updated = await things.update((t) => t.id === 'a', (t) => ({ ...t, n: 10 }));
    expect(updated.n).toBe(10);
    expect(await things.update((t) => t.id === 'zzz', (t) => t)).toBeNull();
    expect(await things.remove((t) => t.id === 'b')).toBe(1);
    expect(await things.remove((t) => t.id === 'b')).toBe(0);
    expect(things.filter((t) => t.n > 5)).toHaveLength(1);
    await things.flush();
    expect(await readJson(file)).toEqual([{ id: 'a', n: 10 }]);
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('reloads what was written and keeps call order under concurrent writes', async () => {
    dir = await makeTempDir();
    const first = await openCollection(dir, 'items');
    await Promise.all(Array.from({ length: 20 }, (_, i) => first.insert({ id: String(i) })));
    const again = await openCollection(dir, 'items', { seed: () => [{ id: 'ignored' }] });
    expect(again.all().map((r) => r.id)).toEqual(Array.from({ length: 20 }, (_, i) => String(i)));
  });

  it('does not publish failed mutations and can persist a retry after storage recovers', async () => {
    dir = await makeTempDir();
    const initial = [{ id: 'a', n: 1 }];
    const things = await openCollection(dir, 'things', { seed: () => initial });
    const file = path.join(dir, 'things.json');
    const backup = path.join(dir, 'original.json');
    await rename(file, backup);
    // Deterministic write failure even when the test process has root privileges.
    await mkdir(file);
    const attempts = await Promise.allSettled([
      things.insert({ id: 'b', n: 2 }),
      things.update((r) => r.id === 'a', (r) => ({ ...r, n: 99 })),
      things.remove((r) => r.id === 'a'),
      things.insertMany([{ id: 'c', n: 3 }]),
    ]);
    expect(attempts.every((attempt) => attempt.status === 'rejected')).toBe(true);
    expect(things.all()).toEqual(initial);
    expect(await readJson(backup)).toEqual(initial);
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);

    await rm(file, { recursive: true });
    await rename(backup, file);
    await things.insert({ id: 'b', n: 2 });
    expect(things.all()).toEqual([...initial, { id: 'b', n: 2 }]);
    const reopened = await openCollection(dir, 'things');
    expect(reopened.all()).toEqual(things.all());
  });

  it('evaluates concurrent dependent mutations against each previous committed result', async () => {
    dir = await makeTempDir();
    const things = await openCollection(dir, 'things');
    const writes = [things.insert({ id: 'counter', n: 0 })];
    for (let i = 0; i < 25; i += 1) {
      writes.push(things.update((r) => r.id === 'counter', (r) => ({ ...r, n: r.n + 1 })));
    }
    writes.push(things.insertMany([{ id: 'temporary', n: 1 }, { id: 'kept', n: 2 }]));
    writes.push(things.remove((r) => r.id === 'temporary'));
    // Unawaited work must not be visible through the synchronous read interface.
    expect(things.all()).toEqual([]);
    await Promise.all(writes);
    const expected = [{ id: 'counter', n: 25 }, { id: 'kept', n: 2 }];
    expect(things.all()).toEqual(expected);
    expect(await readJson(path.join(dir, 'things.json'))).toEqual(expected);
  });

  it('refuses to start on a corrupt file instead of overwriting it', async () => {
    dir = await makeTempDir();
    await writeFile(path.join(dir, 'broken.json'), '{ not json', 'utf8');
    await expect(openCollection(dir, 'broken')).rejects.toThrow(/is not valid/);
    await writeFile(path.join(dir, 'object.json'), '{"a":1}', 'utf8');
    await expect(openCollection(dir, 'object')).rejects.toThrow(/expected a JSON array/);
  });
});
