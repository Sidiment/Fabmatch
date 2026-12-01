import { randomBytes } from 'node:crypto';
import { hashPassword } from '../auth/password.js';
import { toPublicUser } from '../repositories/userRepository.js';
import { WORKROOMS } from '../../shared/workrooms.js';

export const DEFAULT_ADMIN_EMAIL = 'admin@fabmatch.local';
export const DEFAULT_ADMIN_WORKROOM = 'cascade-upholstery';

/** Provision a scoped operator account locally; never available through public registration. */
export async function provisionAdmin(users, {
  email = DEFAULT_ADMIN_EMAIL,
  name = 'Fabmatch Pilot Admin',
  workroomId = DEFAULT_ADMIN_WORKROOM,
} = {}) {
  const normalizedEmail = String(email).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) throw new Error('Supply a valid admin email address.');
  if (!WORKROOMS.some((workroom) => workroom.id === workroomId)) throw new Error('The requested workroom does not exist.');
  const displayName = String(name).trim();
  if (!displayName || displayName.length > 80) throw new Error('The admin name must contain 1–80 characters.');

  const existing = users.findByEmail(normalizedEmail);
  if (existing) {
    if (existing.role !== 'admin' || !existing.workroomIds?.includes(workroomId)) {
      throw new Error('This email belongs to another account. Choose an unused internal admin email.');
    }
    return { created: false, user: toPublicUser(existing) };
  }

  const password = randomBytes(18).toString('base64url');
  const user = await users.create({
    email: normalizedEmail,
    name: displayName,
    role: 'admin',
    workroomIds: [workroomId],
    passwordHash: await hashPassword(password),
  });
  await users.flush();
  return { created: true, user: toPublicUser(user), password };
}
