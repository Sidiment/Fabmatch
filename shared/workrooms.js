/** Public business information. Inventory is associated explicitly through lot.workroomId. */
const cascadeAddress = '1407 132nd Ave NE, Suite 6, Bellevue, WA 98005';

export const WORKROOMS = Object.freeze([
  Object.freeze({
    id: 'cascade-upholstery',
    name: 'Cascade Upholstery & Furniture Co.',
    city: 'Bellevue, WA',
    address: cascadeAddress,
    phone: '(425) 747-5800',
    website: 'https://cascadeupholstery.com/',
    description: 'Browse the fabric inventory recorded for this workroom on Fabmatch.',
    services: Object.freeze([]),
    mapUrl: `https://www.google.com/maps?q=${encodeURIComponent(`Cascade Upholstery & Furniture Co., ${cascadeAddress}`)}&output=embed`,
  }),
]);

export const DEFAULT_WORKROOM_ID = 'cascade-upholstery';

/** Only published business fields belong in the public directory. */
export function publicWorkroom(workroom, lotCount = 0) {
  return {
    id: workroom.id,
    name: workroom.name,
    city: workroom.city,
    address: workroom.address,
    phone: workroom.phone,
    website: workroom.website,
    description: workroom.description,
    services: [...(workroom.services || [])],
    mapUrl: workroom.mapUrl,
    lotCount,
  };
}
