import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { makeServer, ACCOUNT } from './helpers.js';

let server;
beforeEach(async () => { server = await makeServer(); });
afterEach(async () => { await server.cleanup(); });

describe('repository uniqueness while HTTP writes are pending', () => {
  it('returns one 201 and one 409 for concurrent registration of the same email', async () => {
    const responses = await Promise.all([
      request(server.app).post('/api/auth/register').send(ACCOUNT),
      request(server.app).post('/api/auth/register').send({ ...ACCOUNT, email: ACCOUNT.email.toUpperCase() }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(responses.find((response) => response.status === 409).body.error.fields.email).toBeTruthy();
    await server.repos.flush();
    expect(JSON.parse(await readFile(path.join(server.dataDir, 'users.json'), 'utf8'))).toHaveLength(1);
    // A rejected duplicate must not poison the next valid registration.
    await request(server.app).post('/api/auth/register').send({ ...ACCOUNT, email: 'second@example.com' }).expect(201);
  });

  it('keeps one project and every message during concurrent first writes', async () => {
    const agent = request.agent(server.app);
    await agent.post('/api/auth/register').send(ACCOUNT).expect(201);
    await Promise.all([
      agent.put('/api/project').send({ name: 'Reviewed inventory', lotIds: ['FM-0101'] }).expect(200),
      agent.post('/api/project/messages').send({ lotId: 'FM-0101', project: 'Reviewed inventory', note: 'First note' }).expect(201),
      agent.post('/api/project/messages').send({ lotId: 'FM-0101', project: 'Reviewed inventory', note: 'Second note' }).expect(201),
    ]);
    const reads = await Promise.all([agent.get('/api/project').expect(200), agent.get('/api/project').expect(200)]);
    for (const response of reads) {
      expect(response.body.data.project).toMatchObject({ name: 'Reviewed inventory', lotIds: ['FM-0101'] });
      expect(response.body.data.project.messages.map((message) => message.note).sort()).toEqual(['First note', 'Second note']);
    }
    await server.repos.flush();
    expect(JSON.parse(await readFile(path.join(server.dataDir, 'projects.json'), 'utf8'))).toHaveLength(1);
  });
});
