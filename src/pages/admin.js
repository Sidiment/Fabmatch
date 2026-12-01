import { html, raw, el } from '../lib/html.js';
import { routes, navigate } from '../lib/router.js';
import { hydrateCatalog, cacheSavedLot } from '../data/lots.js';
import { canManageWorkroom } from '../data/workrooms.js';
import { readPhoto, validatePhoto, normalizeExtraction, newIntakeRequestId, intakeValues, parseImportedExtraction, INTAKE_TEXT_LIMITS } from '../lib/intake.js';
import { DEMO_INVENTORY_OFF } from '../lib/staticApi.js';
import { bindIntakeCatalog } from '../lib/intakeCatalog.js';

const LABEL_FIELDS = ['brand', 'supplier', 'pattern', 'color', 'productCode', 'partNumber', 'catalogSku', 'otherIdentifiers'];

function field(name, label, { type = 'text', help = '', required = false, max = INTAKE_TEXT_LIMITS[name] || 200, step, min } = {}) {
  return html`<div class="field"><label for="intake-${name}">${label}${required ? ' *' : ''}</label>
    <input id="intake-${name}" name="${name}" type="${type}" ${raw(required ? 'required' : '')} ${raw(type === 'text' ? `maxlength="${max}"` : '')} ${raw(step ? `step="${step}"` : '')} ${raw(min ? `min="${min}"` : '')} ${raw(help ? `aria-describedby="intake-${name}-help"` : '')}>
    ${help ? html`<p class="field__help" id="intake-${name}-help">${help}</p>` : ''}</div>`;
}

function gateMarkup(title, copy, { signIn = false } = {}) {
  return html`<div class="wrap admin-page"><div class="page-head"><h1>${title}</h1><p class="section__lede">${copy}</p></div>
    ${signIn ? html`<a class="btn btn--auto" href="${routes.signIn({ next: 'admin' })}">Sign in to add inventory</a>` : html`<a href="${routes.workrooms()}">Browse workrooms</a>`}</div>`;
}

function uploadMarkup(purpose, title, help) {
  return html`<div class="intake-upload card"><label for="intake-${purpose}-photo">${title}</label><p class="caption">${help}</p>
    <input id="intake-${purpose}-photo" name="${purpose}Photo" type="file" accept="image/jpeg,image/png,image/webp" data-photo="${purpose}">
    <img class="intake-preview" data-preview="${purpose}" alt="${title} preview" hidden>
    <p class="field__help" data-upload-status="${purpose}" role="status">JPG, PNG, or WebP · up to 10 MB</p></div>`;
}

export function intakeMarkup(workroom, ai) {
  const providerStatus = ai.provider === 'codex'
    ? 'Codex is selected'
    : `${ai.provider || 'AI'} is connected${ai.model ? ` · ${ai.model}` : ''}`;
  const recognitionStatus = ai.configured
    ? `${providerStatus}. Upload a label to extract an editable draft.`
    : 'AI is not connected. Enter the label information manually below; photos and inventory can still be saved.';
  return html`
    <div class="page-head"><nav class="crumbs" aria-label="Breadcrumb"><a href="${routes.workroom(workroom.id)}">${workroom.name}</a><span aria-hidden="true">/</span><span>Add inventory</span></nav>
      <h1>Add a fabric to inventory</h1><p class="section__lede">Photograph it, check the label information, and measure what is on hand.</p></div>
    <div class="intake-workroom"><div><span class="caption">Inventory belongs to</span><p>${workroom.name}</p></div><a href="${routes.workroom(workroom.id)}">View workroom inventory</a></div>
    <form class="intake-form" data-intake-form novalidate>
      <section class="intake-section" aria-labelledby="intake-photo-heading"><div class="section-head"><h2 id="intake-photo-heading">1. Add photos</h2><span class="caption">Fabric photo required · label photo optional</span></div>
        <div class="intake-photos">${uploadMarkup('fabric', 'Fabric photo *', 'Shown publicly with this inventory lot.')}${uploadMarkup('label', 'Label photo', 'Crop to the fabric details before uploading. This photo stays private.')}</div>
        <div class="intake-extract"><button class="btn btn--secondary btn--auto" type="button" data-scan disabled>Extract label draft</button>
          <p class="caption" data-ai-status>${recognitionStatus}</p></div>
        <details class="intake-import"><summary>Import a previous extraction</summary><p class="caption">Optional: paste a previous label draft as JSON. Importing does not run AI or set the remaining inventory quantity.</p><label class="field" for="intake-import-json"><span>Extraction JSON</span><textarea id="intake-import-json" maxlength="50000" rows="5" placeholder='{"brand":"Brand on the label","pattern":"Pattern name"}'></textarea></label><p class="field__help">Label fields can include partNumber and catalogSku. Use a list of strings for otherIdentifiers or warnings.</p><button class="btn btn--secondary btn--auto" type="button" data-import-draft>Apply imported draft</button></details>
        <details class="intake-extraction card" data-extraction hidden><summary data-extraction-title>Review label extraction</summary><p class="caption" data-extraction-source>A draft from the label photo. Check each field against the original.</p><pre data-raw-text></pre><p class="intake-quantity-note" data-quantity-note></p><ul data-warnings></ul></details>
      </section>
      <fieldset class="intake-review" data-review-fields><legend class="visually-hidden">Review inventory information</legend>
        <section class="intake-section" aria-labelledby="intake-label-heading"><h2 id="intake-label-heading">2. Check the label information</h2><p class="section__lede">Correct the draft or type the information directly. Blank fields stay unrecorded.</p>
          <div class="intake-fields">${field('name', 'Fabric name', { required: true })}${field('brand', 'Brand')}${field('supplier', 'Supplier')}${field('pattern', 'Pattern / collection')}${field('color', 'Color name')}${field('partNumber', 'Part number')}${field('catalogSku', 'Catalog SKU')}${field('productCode', 'Product / pattern code')}
            <label class="field field--wide"><span>Other observed product identifiers</span><textarea name="otherIdentifiers" rows="2" aria-describedby="intake-identifiers-help"></textarea><span class="field__help" id="intake-identifiers-help">One identifier per line.</span></label>
          </div>
          <div class="intake-catalog" data-catalog-lookup hidden>
            <p class="caption">Check the brand, pattern, color, and product identifiers above. Searching confirms those fields for use in the lookup.</p>
            <button class="btn btn--secondary btn--auto" type="button" data-find-manufacturer>Find manufacturer details</button>
            <p class="caption" data-catalog-status role="status"></p>
            <div class="intake-candidates" data-catalog-results></div>
          </div>
        </section>
        <section class="intake-section" aria-labelledby="intake-quantity-heading"><h2 id="intake-quantity-heading">3. Measure the remaining material</h2><p class="section__lede">Label quantities may describe an original order. Enter the amount physically on hand now.</p>
          <div class="intake-fields"><div class="field"><label for="intake-kind">Inventory type *</label><select id="intake-kind" name="kind"><option value="yardage">Yardage / roll</option><option value="piece">Individual pieces</option></select></div>
            ${field('widthIn', 'Usable width (in)', { type: 'number', step: 'any', min: '0.01', help: 'For pieces, measure each piece. Optional for yardage if not yet measured.' })}
            <div data-yardage-fields>${field('yardage', 'Yards remaining', { type: 'number', required: true, step: 'any', min: '0.01' })}</div>
            <div data-piece-fields hidden>${field('heightIn', 'Piece height (in)', { type: 'number', step: 'any', min: '0.01' })}</div>
            <div data-piece-fields hidden>${field('quantity', 'Pieces on hand', { type: 'number', step: '1', min: '1' })}</div>
            <div class="field field--wide"><label for="intake-notes">Public notes</label><textarea id="intake-notes" name="notes" maxlength="2000" placeholder="Condition, flaws, or other details for people viewing this fabric"></textarea><p class="field__help">Published with the inventory lot. Keep internal staff notes out of this field.</p></div>
          </div>
          <label class="choice intake-confirm"><input type="checkbox" name="confirmedCurrentQuantity" id="intake-confirm" required><span>I checked the current remaining quantity and measurements, and this material belongs to ${workroom.name}.</span></label>
        </section>
      </fieldset>
      <p class="field__error intake-error" data-intake-error role="alert" hidden></p>
      <div class="intake-actions"><button class="btn btn--auto" type="submit" data-save-lot disabled>Save to ${workroom.name}</button><p class="form__status" data-intake-status role="status"></p></div>
      <p class="section__note">Saving publishes the fabric photo and reviewed inventory details on the workroom page. The label photo remains private.</p>
    </form>`;
}

export function renderAdmin({ api, session, toast }) {
  if (api?.isStatic) return el(gateMarkup('Read-only preview', DEMO_INVENTORY_OFF));
  const user = session?.user?.();
  if (!user) return el(gateMarkup('Sign in to manage inventory', 'Inventory intake is available to authorized workroom administrators.', { signIn: true }));
  if (!user.isAdmin) return el(gateMarkup('Inventory access required', 'This account does not have permission to manage workroom inventory. A Workroom owner registration role alone does not grant access.'));
  const node = el(html`<div class="wrap admin-page"><h1>Add inventory</h1><p class="section__lede" role="status">Loading workroom access…</p></div>`);
  const load = async () => {
    try {
      const { workroom, ai = {} } = await api.adminStatus();
      if (!workroom || !canManageWorkroom(user, workroom.id)) {
        node.replaceChildren(...el(gateMarkup('Inventory access required', 'This account is not assigned to this workroom.')).childNodes);
        return;
      }
      const template = document.createElement('template');
      template.innerHTML = String(intakeMarkup(workroom, ai));
      node.replaceChildren(template.content.cloneNode(true));
      bindIntake(node, { api, workroom, ai, toast });
    } catch (error) {
      const message = error.status === 401 ? 'The session ended. Sign in again to manage inventory.' : error.message;
      node.replaceChildren(...el(gateMarkup('Inventory could not load', message, { signIn: error.status === 401 })).childNodes);
      if (error.status !== 401 && error.status !== 403) {
        const retry = el(html`<button class="btn btn--secondary btn--auto" type="button">Try again</button>`);
        retry.addEventListener('click', load);
        node.append(retry);
      }
    }
  };
  load();
  return node;
}

function bindIntake(node, { api, workroom, ai, toast }) {
  const form = node.querySelector('[data-intake-form]');
  const get = (selector) => form.querySelector(selector);
  const named = (name) => form.elements.namedItem(name);
  const state = {
    uploads: { label: null, fabric: null }, uploading: { label: false, fabric: false }, versions: { label: 0, fabric: 0 },
    scanning: false, saving: false, saved: false, scanId: null, extractedValues: {}, requestId: newIntakeRequestId(),
  };
  const catalogLookup = bindIntakeCatalog({
    form, api, workroomId: workroom.id, getScanId: () => state.scanId, enabled: ai.catalogSearch,
  });
  const status = (text) => { get('[data-intake-status]').textContent = text; };
  const actions = () => {
    const pending = state.uploading.label || state.uploading.fabric || state.scanning || state.saving || state.saved;
    get('[data-save-lot]').disabled = pending || !state.uploads.fabric;
    get('[data-scan]').disabled = pending || !state.uploads.label || !ai.configured;
    get('[data-import-draft]').disabled = pending;
    get('[data-review-fields]').disabled = state.saving || state.saved;
    form.querySelectorAll('[data-photo]').forEach((input) => { input.disabled = state.saving || state.saved; });
  };
  const clearError = () => {
    get('[data-intake-error]').hidden = true;
    form.querySelectorAll('[aria-invalid]').forEach((input) => input.removeAttribute('aria-invalid'));
  };
  const showError = (message, fields = {}) => {
    get('[data-intake-error]').textContent = [message, ...Object.values(fields)].filter(Boolean).join(' ');
    get('[data-intake-error]').hidden = false;
    Object.keys(fields).forEach((key) => named(key)?.setAttribute?.('aria-invalid', 'true'));
    form.querySelector('[aria-invalid="true"]')?.focus();
  };
  const invalidateExtraction = () => {
    state.scanId = null;
    catalogLookup.reset();
    for (const [key, value] of Object.entries(state.extractedValues)) {
      if (named(key)?.value === value) named(key).value = '';
    }
    state.extractedValues = {};
    get('[data-extraction]').hidden = true;
  };
  const applyDraft = (draft, { scanId = null, imported = false, previous = {} } = {}) => {
    const extraction = normalizeExtraction(draft);
    state.scanId = scanId;
    LABEL_FIELDS.forEach((key) => {
      if ((previous[key] === undefined || named(key).value === previous[key]) && extraction[key]) {
        named(key).value = extraction[key];
        state.extractedValues[key] = extraction[key];
      }
    });
    catalogLookup.reset();
    if (!named('name').value) {
      named('name').value = [extraction.brand, extraction.pattern, extraction.color].filter(Boolean).join(' ');
      state.extractedValues.name = named('name').value;
    }
    get('[data-extraction-title]').textContent = imported ? 'Review imported draft' : 'Review label extraction';
    get('[data-extraction-source]').textContent = imported ? 'Imported from the pasted JSON. No live AI extraction was run; check against the original label.' : 'AI draft from the label photo. Check each field against the original.';
    get('[data-raw-text]').textContent = extraction.rawText;
    get('[data-raw-text]').hidden = !extraction.rawText;
    get('[data-quantity-note]').textContent = extraction.quantityNotes || 'Measure the fabric to confirm how much remains.';
    get('[data-warnings]').replaceChildren(...extraction.warnings.map((warning) => el(html`<li>${warning}</li>`)));
    get('[data-extraction]').hidden = false;
    get('[data-extraction]').open = true;
    named('confirmedCurrentQuantity').checked = false;
    const tooLong = Object.fromEntries(['name', ...LABEL_FIELDS].filter((key) => INTAKE_TEXT_LIMITS[key] && named(key).value.length > INTAKE_TEXT_LIMITS[key]).map((key) => [key, `Review and shorten ${key} to ${INTAKE_TEXT_LIMITS[key]} characters or fewer. The draft was not truncated.`]));
    if (Object.keys(tooLong).length) showError('Some draft fields exceed the inventory field limits.', tooLong);
    status(imported ? 'Imported draft applied. Check it against the label, then measure and confirm the remaining quantity.' : 'Label draft ready. Check the fields, then measure and confirm the remaining quantity.');
  };

  get('[data-import-draft]').addEventListener('click', () => {
    if (state.scanning || state.saving || state.saved || state.uploading.label || state.uploading.fabric) return;
    clearError();
    try {
      const draft = parseImportedExtraction(get('#intake-import-json').value);
      invalidateExtraction();
      applyDraft(draft, { imported: true });
    } catch (error) { showError(error.message); }
  });

  form.querySelectorAll('[data-photo]').forEach((input) => input.addEventListener('change', async () => {
    const purpose = input.dataset.photo;
    const file = input.files?.[0];
    if (!file) return;
    const problem = validatePhoto(file);
    if (problem) { showError(problem); input.value = ''; return; }
    clearError();
    const version = ++state.versions[purpose];
    state.uploads[purpose] = null;
    state.uploading[purpose] = true;
    named('confirmedCurrentQuantity').checked = false;
    if (purpose === 'label') invalidateExtraction();
    get(`[data-upload-status="${purpose}"]`).textContent = 'Uploading photo…';
    actions();
    try {
      const dataUrl = await readPhoto(file);
      if (version !== state.versions[purpose]) return;
      const preview = get(`[data-preview="${purpose}"]`);
      preview.src = dataUrl;
      preview.hidden = false;
      const upload = await api.uploadPhoto({ dataUrl, purpose, workroomId: workroom.id });
      if (version !== state.versions[purpose]) return;
      state.uploads[purpose] = upload;
      get(`[data-upload-status="${purpose}"]`).textContent = `${file.name} uploaded${purpose === 'label' ? ' · private' : ''}.`;
    } catch (error) {
      if (version !== state.versions[purpose]) return;
      get(`[data-upload-status="${purpose}"]`).textContent = 'Upload did not complete. Choose the photo again to retry.';
      showError(error.message);
    } finally {
      if (version === state.versions[purpose]) state.uploading[purpose] = false;
      actions();
    }
  }));

  get('[data-scan]').addEventListener('click', async () => {
    if (state.scanning || !ai.configured || !state.uploads.label) return;
    clearError();
    state.scanning = true;
    const labelUploadId = state.uploads.label.id;
    const previous = Object.fromEntries([...LABEL_FIELDS, 'name'].map((key) => [key, named(key).value]));
    status('Reading the label photo…');
    actions();
    try {
      const result = await api.scanLabel({ labelUploadId, workroomId: workroom.id });
      if (state.uploads.label?.id !== labelUploadId) return;
      if (result.probe) {
        status('Codex read the label in text-only diagnostic mode. No draft was saved.');
        return;
      }
      applyDraft(result.extraction, { scanId: result.scanId, previous });
    } catch (error) {
      showError(error.message);
      status('Extraction did not complete. The photos are still available; review and enter the fields manually.');
    } finally {
      state.scanning = false;
      actions();
    }
  });

  const changeKind = () => {
    const pieces = named('kind').value === 'piece';
    form.querySelectorAll('[data-piece-fields]').forEach((group) => { group.hidden = !pieces; group.querySelector('input').required = pieces; group.querySelector('input').disabled = !pieces; });
    get('[data-yardage-fields]').hidden = pieces;
    named('yardage').disabled = pieces;
    named('yardage').required = !pieces;
    named('widthIn').required = pieces;
    named('confirmedCurrentQuantity').checked = false;
  };
  named('kind').addEventListener('change', changeKind);
  ['yardage', 'widthIn', 'heightIn', 'quantity'].forEach((name) => named(name).addEventListener('input', () => { named('confirmedCurrentQuantity').checked = false; }));
  changeKind();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.saving || state.saved || state.scanning || state.uploading.label || state.uploading.fabric) return;
    clearError();
    const { payload, errors } = intakeValues(form, {
      requestId: state.requestId, workroomId: workroom.id,
      fabricUploadId: state.uploads.fabric?.id, labelUploadId: state.uploads.label?.id, scanId: state.scanId,
      catalogSpecifications: catalogLookup.specifications(),
    });
    if (Object.keys(errors).length) { showError('Review the highlighted information.', errors); return; }
    state.saving = true;
    actions();
    status('Saving the reviewed inventory…');
    let savedLot;
    try {
      savedLot = await api.createInventoryLot(payload);
      state.saved = true;
    } catch (error) {
      showError(error.message, error.fields);
      status('The save was not confirmed. The form is preserved; try again with the same inventory record.');
      state.saving = false;
      actions();
      return;
    }
    // The write succeeded. A refresh error must never turn it into a second inventory write.
    let refreshed = true;
    try { hydrateCatalog(await api.catalog()); }
    catch { refreshed = false; cacheSavedLot(savedLot); }
    status('Inventory saved. Opening the lot…');
    toast?.show(refreshed ? `Saved to ${workroom.name}.` : 'Inventory saved. The rest of the catalog could not refresh.');
    navigate(routes.lot(savedLot.id));
  });
  actions();
}
