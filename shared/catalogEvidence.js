export const CATALOG_SPECIFICATIONS = Object.freeze({
  fiberContent: 'Fiber content',
  nominalWidth: 'Catalog width',
  horizontalRepeat: 'Horizontal repeat',
  verticalRepeat: 'Vertical repeat',
  abrasion: 'Abrasion resistance',
  flammability: 'Flammability',
  care: 'Care',
  finish: 'Finish',
  construction: 'Construction',
  countryOfOrigin: 'Country of origin',
  intendedUse: 'Intended use',
  performance: 'Performance',
});

export const SOURCE_LABELS = Object.freeze({
  manufacturer: 'Manufacturer source',
  retailer: 'Retailer source',
  other: 'Other source',
});

export function catalogSourceUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && url.hostname.includes('.')) return url.href;
  } catch { /* Invalid source URL. */ }
  return null;
}
