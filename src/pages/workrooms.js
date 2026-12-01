import { html, raw, el } from '../lib/html.js';
import { routes } from '../lib/router.js';
import { WORKROOMS, findWorkroom, workroomAddress, canManageWorkroom } from '../data/workrooms.js';
import { lotsForWorkroom, cacheSavedLot, findLot } from '../data/lots.js';
import { cardMarkup } from '../components/lotCard.js';
import { hasLot } from '../lib/project.js';
import { renderNotFound } from './notFound.js';

function mapLink(workroom) {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${workroom.name}, ${workroomAddress(workroom)}`)}`;
}

function mapEmbed(workroom) {
  if (typeof workroom.mapUrl === 'string' && /^https:\/\/(www\.)?google\.com\/maps[/?]/.test(workroom.mapUrl)) return workroom.mapUrl;
  return `https://www.google.com/maps?q=${encodeURIComponent(`${workroom.name}, ${workroomAddress(workroom)}`)}&output=embed`;
}

function contactMarkup(workroom) {
  return html`
    <address class="workroom-address">${workroomAddress(workroom)}</address>
    <div class="workroom-links">
      <a href="tel:${String(workroom.phone || '').replace(/[^+\d]/g, '')}">${workroom.phone}</a>
      <a href="${workroom.website}" target="_blank" rel="noopener noreferrer">Official website</a>
      <a href="${mapLink(workroom)}" target="_blank" rel="noopener noreferrer">Directions</a>
    </div>`;
}

export function workroomCardMarkup(workroom) {
  const count = lotsForWorkroom(workroom.id).length;
  return html`
    <article class="card workroom-card" data-workroom-card="${workroom.id}">
      <p class="workroom-eyebrow">${workroom.city || 'Local workroom'}</p>
      <h2><a href="${routes.workroom(workroom.id)}">${workroom.name}</a></h2>
      <p class="workroom-description">${workroom.description}</p>
      ${contactMarkup(workroom)}
      <p class="workroom-stock">${count ? `${count} published ${count === 1 ? 'lot' : 'lots'}` : 'Inventory is being photographed'}</p>
      <a class="btn" href="${routes.workroom(workroom.id)}">Explore this workroom</a>
    </article>`;
}

export function renderWorkrooms() {
  const first = WORKROOMS[0];
  return el(html`
    <div class="wrap workrooms-page">
      <div class="page-head workrooms-intro">
        <p class="hero__kicker">Local workrooms. Available textiles.</p>
        <h1>Find a workroom nearby</h1>
        <p class="section__lede">Start with a local workroom, then explore the fabrics it has on hand.</p>
      </div>
      ${first ? html`
        <div class="workroom-discovery">
          <div class="workroom-directory" aria-label="Workroom directory">
            <p class="caption workroom-directory__label">${WORKROOMS.length === 1 ? 'Starting in Bellevue, Washington' : `${WORKROOMS.length} workrooms`}</p>
            ${WORKROOMS.map(workroomCardMarkup)}
          </div>
          <section class="workroom-map" aria-label="Public workroom location">
            <iframe title="${first.name} public business location" src="${mapEmbed(first)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" allowfullscreen></iframe>
            <p class="caption">Public business location. <a href="${mapLink(first)}" target="_blank" rel="noopener noreferrer">Open map and directions</a></p>
          </section>
        </div>` : html`<div class="empty"><p>No workrooms are published yet.</p></div>`}
      <section class="workroom-discovery-note"><h2>From a workroom to a material</h2><p>Browse its inventory, review a lot, then save it to a project or ask the workroom about it.</p><a href="${routes.textiles()}">Browse the textile catalog</a></section>
    </div>`);
}

function inventoryMarkup(workroom, lots, project, user) {
  const owned = lots.filter((lot) => lot.workroomId === workroom.id);
  return html`
    <div data-workroom-inventory>
      <div class="section-head"><h2>Available textiles</h2><p class="caption" role="status">${owned.length} published ${owned.length === 1 ? 'lot' : 'lots'}</p></div>
      ${owned.length ? html`<div class="lot-grid">${owned.map((lot) => raw(cardMarkup(lot, { inProject: hasLot(project, lot.id) })))}</div>` : html`
        <div class="empty workroom-empty">
          <h3>Inventory is being photographed</h3>
          <p>There are no published lots from ${workroom.name} yet. New fabrics will appear here after their photos and remaining quantities are checked.</p>
          ${canManageWorkroom(user, workroom.id) ? html`<a class="btn btn--auto" href="${routes.admin()}">Add the first fabric</a>` : html`<a href="${workroom.website}" target="_blank" rel="noopener noreferrer">Contact the workroom on its website</a>`}
        </div>`}
    </div>`;
}

export function renderWorkroom({ store, session, api, route }) {
  const workroom = findWorkroom(route.param);
  if (!workroom) return renderNotFound({ route });
  const user = session?.user?.() || null;
  const node = el(html`
    <article class="wrap workroom-page" data-workroom-page="${workroom.id}">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="${routes.workrooms()}">Workrooms</a><span aria-hidden="true">/</span><span>${workroom.name}</span></nav>
      <div class="workroom-profile">
        <div><p class="hero__kicker">${workroom.city || 'Local workroom'}</p><h1>${workroom.name}</h1><p class="section__lede">${workroom.description}</p>
          ${canManageWorkroom(user, workroom.id) ? html`<a class="btn btn--auto" href="${routes.admin()}">Add inventory</a>` : ''}
        </div>
        <div class="card workroom-contact"><h2>Visit or contact</h2>${contactMarkup(workroom)}<p class="caption">Business information from the <a href="${workroom.website}" target="_blank" rel="noopener noreferrer">official website</a>.</p></div>
      </div>
      <section class="section workroom-inventory-section">${inventoryMarkup(workroom, lotsForWorkroom(workroom.id), store.get(), user)}</section>
      <p class="caption" data-inventory-status role="status"></p>
      ${workroom.services?.length ? html`<section class="section workroom-services"><h2>About the workroom</h2><ul>${workroom.services.map((service) => html`<li class="chip">${service}</li>`)}</ul><p class="section__note">Confirm service availability and project requirements directly with the workroom.</p></section>` : ''}
    </article>`);

  if (api?.workroom) {
    api.workroom(workroom.id).then(({ lots }) => {
      const owned = (lots || []).filter((lot) => lot.workroomId === workroom.id);
      owned.forEach(cacheSavedLot);
      const records = owned.map((lot) => findLot(lot.id));
      node.querySelector('[data-workroom-inventory]').replaceWith(el(inventoryMarkup(workroom, records, store.get(), user)));
    }).catch(() => {
      node.querySelector('[data-inventory-status]').textContent = 'The latest inventory could not refresh. Showing the catalog already loaded; reload to try again.';
    });
  }
  return node;
}
