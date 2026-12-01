import { CATALOG_SPECIFICATIONS, SOURCE_LABELS, catalogSourceUrl } from '../../shared/catalogEvidence.js';
import { html, el } from './html.js';
import { splitIdentifiers } from './intake.js';

const IDENTITY_LABELS = Object.freeze({
  brand: 'Brand', pattern: 'Pattern', color: 'Color', partNumber: 'Part number', catalogSku: 'Catalog SKU',
  productCode: 'Product code',
});
const SEARCH_FIELDS = Object.keys(IDENTITY_LABELS);

export function bindIntakeCatalog({ form, api, workroomId, getScanId, enabled }) {
  const section = form.querySelector('[data-catalog-lookup]');
  const button = section.querySelector('[data-find-manufacturer]');
  const message = section.querySelector('[data-catalog-status]');
  const results = section.querySelector('[data-catalog-results]');
  const selected = new Map();
  const named = (name) => form.elements.namedItem(name);
  let generation = 0;
  let pending = false;

  const update = () => {
    section.hidden = !enabled || !getScanId();
    button.disabled = pending;
  };
  const reset = () => {
    generation++;
    pending = false;
    selected.clear();
    results.replaceChildren();
    message.textContent = '';
    update();
  };

  function renderCandidates(candidates) {
    const fillControls = [];
    const specControls = [];
    for (const candidate of candidates) {
      const sourceUrl = catalogSourceUrl(candidate.sourceUrl);
      if (!sourceUrl || !Object.hasOwn(SOURCE_LABELS, candidate.sourceType)) continue;
      const card = el(html`<article class="card intake-candidate">
        <h3>${candidate.title}</h3>
        <p><a href="${sourceUrl}" target="_blank" rel="noopener noreferrer">${SOURCE_LABELS[candidate.sourceType]} · ${new URL(sourceUrl).hostname}</a></p>
        <p>Matching identifiers: ${candidate.matchingIdentifiers.join(', ') || 'None shown by this source'}</p>
        <dl data-candidate-identity></dl>
        <ul data-candidate-conflicts></ul>
        <ul data-candidate-specifications></ul>
      </article>`);
      for (const field of SEARCH_FIELDS) {
        if (!candidate[field]) continue;
        const row = el(html`<div><dt>${IDENTITY_LABELS[field]}</dt><dd>${candidate[field]}</dd></div>`);
        const input = named(field);
        if (!input.value.trim()) {
          const use = el(html`<button type="button" class="btn btn--secondary btn--auto">Use ${IDENTITY_LABELS[field].toLowerCase()}</button>`);
          use.addEventListener('click', () => {
            if (!input.value.trim()) input.value = candidate[field];
            fillControls.filter((control) => control.field === field).forEach((control) => { control.button.disabled = true; });
          });
          fillControls.push({ field, button: use });
          row.querySelector('dd').append(' ', use);
        }
        card.querySelector('[data-candidate-identity]').append(row);
      }
      if (candidate.otherIdentifiers.length) {
        card.querySelector('[data-candidate-identity]').append(el(html`<div><dt>Other source identifiers</dt><dd>${candidate.otherIdentifiers.join(', ')}</dd></div>`));
      }
      for (const conflict of candidate.conflictingFields) {
        card.querySelector('[data-candidate-conflicts]').append(el(html`<li>${IDENTITY_LABELS[conflict.field]} differs. Confirmed: ${conflict.confirmed}. Source: ${conflict.published}.</li>`));
      }
      for (const { field, value } of candidate.specifications) {
        if (!Object.hasOwn(CATALOG_SPECIFICATIONS, field)) continue;
        const evidence = { field, value, sourceUrl, sourceType: candidate.sourceType };
        const item = el(html`<li><strong>${CATALOG_SPECIFICATIONS[field]}</strong> ${value}
          <button type="button" class="btn btn--secondary btn--auto" aria-pressed="false">Use ${CATALOG_SPECIFICATIONS[field].toLowerCase()}</button></li>`);
        const use = item.querySelector('button');
        specControls.push({ button: use, evidence });
        use.addEventListener('click', () => {
          if (selected.get(field) === evidence) selected.delete(field);
          else selected.set(field, evidence);
          for (const control of specControls) {
            const accepted = selected.get(control.evidence.field) === control.evidence;
            control.button.setAttribute('aria-pressed', String(accepted));
            control.button.textContent = `${accepted ? 'Remove' : 'Use'} ${CATALOG_SPECIFICATIONS[control.evidence.field].toLowerCase()}`;
          }
        });
        card.querySelector('[data-candidate-specifications]').append(item);
      }
      results.append(card);
    }
  }

  [...SEARCH_FIELDS, 'otherIdentifiers'].forEach((name) => named(name).addEventListener('input', reset));
  button.addEventListener('click', async () => {
    if (pending || !getScanId()) return;
    reset();
    const request = generation;
    const values = Object.fromEntries(SEARCH_FIELDS.map((field) => [field, named(field).value.trim()]));
    const otherIdentifiers = splitIdentifiers(named('otherIdentifiers').value);
    if (![...Object.values(values), ...otherIdentifiers].some(Boolean)) {
      message.textContent = 'Review and confirm at least one fabric search field.';
      return;
    }
    pending = true;
    update();
    message.textContent = 'Searching manufacturer catalogs…';
    try {
      const { candidates } = await api.findManufacturerDetails({
        ...values, otherIdentifiers, workroomId, scanId: getScanId(), confirmed: true,
      });
      if (request !== generation) return;
      renderCandidates(candidates);
      message.textContent = candidates.length ? 'Review the sources and choose which details to use.' : 'No matching catalog evidence was found. You can still save inventory.';
    } catch (error) {
      if (request === generation) message.textContent = error.message;
    } finally {
      if (request === generation) {
        pending = false;
        update();
      }
    }
  });
  return { reset, specifications: () => [...selected.values()] };
}
