/**
 * The browser's client for the Fabmatch API. Unwraps the { success, data, error } envelope
 * and throws ApiError with the server's message (and per-field messages) on failure.
 */

export const CONNECTION_LOST = 'The connection was lost. Check the connection and try again.';

export class ApiError extends Error {
  constructor(message, { status = 0, fields = {} } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.fields = fields;
  }
}

async function readPayload(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function createApi({ fetchImpl = (...args) => globalThis.fetch(...args), base = '/api', staticMode = import.meta.env?.VITE_STATIC_DEMO === '1' } = {}) {
  async function request(method, path, body) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers,
        credentials: 'same-origin',
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(CONNECTION_LOST);
    }
    const payload = await readPayload(response);
    if (!response.ok || !payload?.success) {
      const message = payload?.error?.message || `The server could not complete the request (${response.status}).`;
      throw new ApiError(message, { status: response.status, fields: payload?.error?.fields || {} });
    }
    return payload.data;
  }

  return Object.freeze({
    isStatic: staticMode,
    catalog: () => request('GET', '/catalog'),
    workrooms: () => request('GET', '/workrooms'),
    workroom: (id) => request('GET', `/workrooms/${encodeURIComponent(id)}`),
    adminStatus: () => request('GET', '/admin/status'),
    uploadPhoto: (values) => request('POST', '/admin/uploads', values).then((d) => d.upload),
    scanLabel: (values) => request('POST', '/admin/scan', values),
    findManufacturerDetails: (values) => request('POST', '/admin/catalog-lookup', values),
    createInventoryLot: (values) => request('POST', '/admin/lots', values).then((d) => d.lot),
    currentUser: () => request('GET', '/auth/me').then((d) => d.user),
    register: (values) => request('POST', '/auth/register', values).then((d) => d.user),
    signIn: (values) => request('POST', '/auth/login', values).then((d) => d.user),
    signOut: () => request('POST', '/auth/logout', {}),
    getProject: () => request('GET', '/project').then((d) => d.project),
    saveProject: ({ name, lotIds }) => request('PUT', '/project', { name, lotIds }).then((d) => d.project),
    sendMessage: (message) => request('POST', '/project/messages', message).then((d) => d.project),
    sendContact: (values) => request('POST', '/contact', values),
  });
}
