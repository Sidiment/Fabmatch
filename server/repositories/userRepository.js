/** Accounts. Emails are stored lowercase and are unique. */
import { randomUUID } from 'node:crypto';
import { openCollection } from '../lib/jsonStore.js';

export class DuplicateEmailError extends Error {
  constructor() {
    super('An account with that email address already exists.');
    this.name = 'DuplicateEmailError';
  }
}

/** The fields safe to send to the browser. Never includes the password hash. */
export function toPublicUser(user) {
  const isAdmin = user.role === 'admin';
  return Object.freeze({
    id: user.id, email: user.email, name: user.name, role: user.role, createdAt: user.createdAt,
    isAdmin, workroomIds: isAdmin ? [...(user.workroomIds || [])] : [],
  });
}

export async function createUserRepository({ dataDir }) {
  const users = await openCollection(dataDir, 'users');
  let createQueue = Promise.resolve();

  const findByEmail = (email) => users.find((u) => u.email === String(email).toLowerCase());

  return Object.freeze({
    findById: (id) => users.find((u) => u.id === id),
    findByEmail,
    create({ email, name, role, passwordHash, workroomIds = [] }) {
      const operation = createQueue.then(async () => {
        const normalized = String(email).toLowerCase();
        if (findByEmail(normalized)) throw new DuplicateEmailError();
        const scopes = role === 'admin'
          ? [...new Set(workroomIds.filter((id) => typeof id === 'string' && /^[a-z0-9-]{1,80}$/.test(id)))]
          : [];
        return users.insert({ id: randomUUID(), email: normalized, name, role, passwordHash, workroomIds: scopes, createdAt: new Date().toISOString() });
      });
      createQueue = operation.catch(() => {});
      return operation;
    },
    flush: async () => { await createQueue; await users.flush(); },
  });
}
