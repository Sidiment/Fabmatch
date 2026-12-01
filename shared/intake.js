/** Inventory amounts come from the review form, never from label OCR. */
export function validateCurrentStock(values) {
  const errors = {};
  if (values.confirmedCurrentQuantity !== true) {
    errors.confirmedCurrentQuantity = 'Confirm that the amount entered is the fabric currently on hand.';
  }
  if (values.kind === 'yardage' && !(values.yardage > 0)) errors.yardage = 'Enter the current yardage on hand.';
  if (values.kind === 'piece') {
    if (!Number.isSafeInteger(values.quantity) || values.quantity <= 0) errors.quantity = 'Enter a whole number of pieces currently on hand.';
    if (!(values.widthIn > 0)) errors.widthIn = 'Enter the piece width in inches.';
    if (!(values.heightIn > 0)) errors.heightIn = 'Enter the piece height in inches.';
  }
  return { errors, values };
}

/** Makes the shape consumed by existing cards, details, estimates, and project exports. */
export function reviewedLotRecord({ values, workroom, photoUrl, timestamp }) {
  const isPiece = values.kind === 'piece';
  return {
    workroomId: workroom.id,
    kind: values.kind,
    name: values.name,
    title: values.name,
    mfr: values.brand || null,
    mfrVerified: false,
    supplier: values.supplier || null,
    pattern: values.pattern || null,
    color: values.color || null,
    productCode: values.productCode || null,
    ...(values.partNumber ? { partNumber: values.partNumber } : {}),
    ...(values.catalogSku ? { catalogSku: values.catalogSku } : {}),
    ...(values.otherIdentifiers?.length ? { otherIdentifiers: [...new Set(values.otherIdentifiers)] } : {}),
    ...(values.catalogSpecifications?.length ? { catalogSpecifications: values.catalogSpecifications } : {}),
    notes: values.notes || null,
    source: workroom.name,
    sourceRow: null,
    photo: photoUrl,
    photoCard: photoUrl,
    qty: isPiece ? values.quantity : null,
    remnants: isPiece ? [{ w: values.widthIn, h: values.heightIn, qty: values.quantity }] : [],
    size: isPiece ? `${values.widthIn} x ${values.heightIn} in` : null,
    width: isPiece ? null : values.widthIn ?? null,
    yd: isPiece ? null : values.yardage,
    cat: null,
    fiber: null,
    fam: null,
    shade: null,
    tex: null,
    directional: null,
    fire: [],
    rubs: null,
    nrc: null,
    docs: [],
    region: workroom.city,
    status: 'In inventory',
    lastConfirmed: timestamp.slice(0, 10),
    createdAt: timestamp,
    publishedAt: timestamp,
  };
}
