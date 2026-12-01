import { WORKROOMS as INITIAL_WORKROOMS } from '../../shared/workrooms.js';

export let WORKROOMS = Object.freeze([...INITIAL_WORKROOMS]);

export function hydrateWorkrooms(records = INITIAL_WORKROOMS) {
  if (!Array.isArray(records)) throw new TypeError('Workrooms must be a list.');
  WORKROOMS = Object.freeze(records.map((workroom) => Object.freeze({ ...workroom })));
  return WORKROOMS;
}

export const findWorkroom = (id) => WORKROOMS.find((workroom) => workroom.id === id) || null;

export function workroomAddress(workroom) {
  if (typeof workroom?.address === 'string') return workroom.address;
  const address = workroom?.address || {};
  return [address.street, address.suite, address.city, address.state, address.postalCode].filter(Boolean).join(', ');
}

export const canManageWorkroom = (user, id) => Boolean(user?.isAdmin && Array.isArray(user.workroomIds) && user.workroomIds.includes(id));
