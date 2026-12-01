/** Browser intake through the real API and repositories, with no mocked inventory endpoints. */
import { afterEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { makeServer } from './server/helpers.js';
import { provisionAdmin } from '../server/admin/provisionAdmin.js';
import { createApi } from '../src/lib/api.js';
import { hydrateCatalog, findLot } from '../src/data/lots.js';
import { renderAdmin } from '../src/pages/admin.js';
import { renderWorkroom } from '../src/pages/workrooms.js';

let server;
afterEach(async () => {
  document.body.replaceChildren();
  window.location.hash = '';
  if (server) await server.cleanup();
});

it('publishes a manually reviewed photo from the intake form into its workroom through the real API', async () => {
  server = await makeServer();
  const credentials = await provisionAdmin(server.repos.users);
  const transport = request.agent(server.app);
  const api = createApi({
    staticMode: false,
    fetchImpl: async (url, options) => {
      let operation = transport[options.method.toLowerCase()](url).set(options.headers);
      if (options.body !== undefined) operation = operation.send(JSON.parse(options.body));
      const response = await operation;
      return { ok: response.status >= 200 && response.status < 300, status: response.status, json: async () => response.body };
    },
  });
  const user = await api.signIn({ email: credentials.user.email, password: credentials.password });
  hydrateCatalog(await api.catalog());
  const session = { user: () => user };
  const node = renderAdmin({ api, session, toast: { show: vi.fn() } });
  document.body.append(node);
  await vi.waitFor(() => expect(node.querySelector('[data-intake-form]')).not.toBeNull());
  expect(node.querySelector('[data-ai-status]').textContent).toMatch(/not connected/i);

  // A real JPEG exercises FileReader and the server's binary upload path. This is a
  // disposable test fixture, never a claim that the underlying RC sample belongs to Cascade.
  const photoBytes = await readFile(path.join(process.cwd(), 'public/samples/rc-0001.jpg'));
  const input = node.querySelector('[data-photo="fabric"]');
  Object.defineProperty(input, 'files', { value: [new File([photoBytes], 'integration-photo.jpg', { type: 'image/jpeg' })] });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(node.querySelector('[data-save-lot]').disabled).toBe(false));

  const form = node.querySelector('[data-intake-form]');
  form.elements.namedItem('name').value = 'Integration test only';
  form.elements.namedItem('brand').value = 'Reviewed label brand';
  form.elements.namedItem('productCode').value = '00123-AB';
  form.elements.namedItem('yardage').value = '4.5';
  form.elements.namedItem('widthIn').value = '54';
  form.elements.namedItem('confirmedCurrentQuantity').checked = true;
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(window.location.hash).toMatch(/^#\/lots\/LOT-/));

  const id = window.location.hash.split('/').at(-1);
  expect(findLot(id)).toMatchObject({ workroomId: 'cascade-upholstery', productCode: '00123-AB', yd: 4.5 });
  const response = await api.workroom('cascade-upholstery');
  expect(response.workroom.lotCount).toBe(1);
  expect(response.lots[0].id).toBe(id);
  const publicPhoto = await request(server.app).get(response.lots[0].photo).expect(200);
  expect(publicPhoto.headers['content-type']).toMatch(/image\/jpeg/);
  expect(Buffer.compare(publicPhoto.body, photoBytes)).toBe(0);

  const profile = renderWorkroom({ api, session, store: { get: () => ({ lotIds: [] }) }, route: { param: 'cascade-upholstery' } });
  document.body.append(profile);
  await vi.waitFor(() => expect(profile.querySelector(`a[href="#/lots/${id}"]`)).not.toBeNull());
  expect(profile.textContent).toContain('1 published lot');
  const persisted = JSON.parse(await readFile(`${server.dataDir}/lots.json`, 'utf8'));
  expect(persisted.find((lot) => lot.id === id)).toMatchObject({ workroomId: 'cascade-upholstery', yd: 4.5 });
}, 10_000);
