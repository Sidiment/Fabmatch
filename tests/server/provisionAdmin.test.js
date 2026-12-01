import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rm } from 'node:fs/promises';
import { makeTempDir } from './helpers.js';
import { createUserRepository } from '../../server/repositories/userRepository.js';
import { verifyPassword } from '../../server/auth/password.js';
import { provisionAdmin } from '../../server/admin/provisionAdmin.js';

let dataDir;
let users;
beforeEach(async () => {
  dataDir = await makeTempDir();
  users = await createUserRepository({ dataDir });
});
afterEach(async () => {
  await users.flush();
  await rm(dataDir, { recursive: true, force: true });
});

describe('operator account provisioning', () => {
  it('creates a scoped admin with a random password that survives a repository reopen', async () => {
    const result = await provisionAdmin(users);
    expect(result.created).toBe(true);
    expect(result.password.length).toBeGreaterThanOrEqual(24);
    expect(result.user).toMatchObject({ email: 'admin@fabmatch.local', isAdmin: true, workroomIds: ['cascade-upholstery'] });
    expect(result.user.passwordHash).toBeUndefined();
    const reopened = await createUserRepository({ dataDir });
    const stored = reopened.findByEmail(result.user.email);
    expect(await verifyPassword(result.password, stored.passwordHash)).toBe(true);
    expect(await verifyPassword('not-the-password', stored.passwordHash)).toBe(false);
  });

  it('does not reset an existing admin or promote a public account', async () => {
    const first = await provisionAdmin(users);
    const again = await provisionAdmin(users);
    expect(again).toMatchObject({ created: false, user: { id: first.user.id } });
    expect(again.password).toBeUndefined();
    expect(await verifyPassword(first.password, users.findByEmail(first.user.email).passwordHash)).toBe(true);
    await users.create({ email: 'visitor@example.com', name: 'Visitor', role: 'workroom', passwordHash: 'test-only' });
    await expect(provisionAdmin(users, { email: 'visitor@example.com' })).rejects.toThrow(/another account/);
    expect(users.findByEmail('visitor@example.com').role).toBe('workroom');
  });

  it('rejects unknown workroom scope before creating an account', async () => {
    await expect(provisionAdmin(users, { workroomId: 'unapproved-workroom' })).rejects.toThrow(/does not exist/);
    expect(users.findByEmail('admin@fabmatch.local')).toBeNull();
  });
});
