import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import type { BriefDto, ProfileDto, SubjectDto } from '@mystic/engine/api';
import { loadConfig } from '../src/config.js';
import { PG_POOL } from '../src/db/db.js';
import { createApp } from '../src/main.js';

/*
 * The loop that sends briefs to Sonic Hub, against a real Postgres and a stand-in for Sonic Hub: a change reaches
 * Sonic Hub, and then the loop rests, asking the database nothing more, so that Railway can let the service sleep
 * (it does after ten minutes in which the service sends nothing out). Needs TEST_DATABASE_URL, as e2e.test.ts.
 */
const adminUrl = process.env.TEST_DATABASE_URL;
const dbName = `mystic_sync_${process.pid}`;
const role = `mystic_sync_${process.pid}`;
const ADMIN = 'sync-admin-token';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('briefs to Sonic Hub', { skip: !adminUrl && 'TEST_DATABASE_URL not set' }, () => {
  const sent: { url: string; token: unknown; brief: BriefDto }[] = [];
  const hub = createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const json = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
      if (req.method === 'GET' && req.url === '/api/persons/p-1') return json(200, { id: 'p-1', name: 'Người thử', gender: 'FEMALE', dateOfBirth: '1962-04-15', birthTime: '12:30:00' });
      if (req.method === 'PUT' && req.url?.startsWith('/api/persons/p-1/mystic-briefs/')) {
        sent.push({ url: req.url, token: req.headers['x-sync-token'], brief: JSON.parse(body) });
        return json(200, {});
      }
      json(404, { message: 'not here' });
    });
  });
  let base = '';
  /** statements the service has sent to the database */
  let queries = 0;
  let close: () => Promise<void> = async () => {};

  async function api<T>(path: string, body?: unknown, method?: string): Promise<{ status: number; data: T }> {
    const res = await fetch(`${base}/api${path}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { 'content-type': 'application/json', 'x-admin-token': ADMIN },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, data: (text ? JSON.parse(text) : undefined) as T };
  }

  before(async () => {
    await new Promise<void>(r => hub.listen(0, '127.0.0.1', r));
    const env = {
      ...process.env, DATABASE_URL: '', DATABASE_ADMIN_URL: adminUrl, MYSTIC_DB_NAME: dbName, MYSTIC_DB_USER: role, MYSTIC_DB_PASSWORD: 'sync-pass',
      SONIC_HUB_API_URL: `http://127.0.0.1:${(hub.address() as AddressInfo).port}`, SYNC_TOKEN: 'sync-token', SYNC_WORKER: 'true',
      ANTHROPIC_API_KEY: '', ADMIN_TOKEN: ADMIN, NODE_ENV: 'test',
    };
    const app = await createApp(loadConfig(env));
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    app.get<pg.Pool>(PG_POOL).on('acquire', () => { queries++; });
    close = async () => {
      await app.close();
      hub.close();
      const admin = new pg.Client({ connectionString: adminUrl });
      await admin.connect();
      await admin.query(`drop database if exists "${dbName}" with (force)`);
      await admin.query(`drop role if exists "${role}"`);
      await admin.end();
    };
  });
  after(async () => { await close(); });

  test('a change reaches Sonic Hub, and then the loop rests', async () => {
    const s = await api<SubjectDto>('/links/sonic-hub/p-1', undefined, 'POST');
    assert.equal(s.status, 200);
    const p = await api<ProfileDto>('/profiles', { subjectId: s.data.id });
    assert.equal(p.status, 201);
    for (let i = 0; i < 40 && !sent.length; i++) await sleep(500);
    assert.equal(sent.length, 1, 'the brief went out within a round');
    assert.equal(sent[0].url, '/api/persons/p-1/mystic-briefs/tuvi');
    assert.equal(sent[0].token, 'sync-token');
    assert.ok(sent[0].brief.facts.some(f => f.label === 'Mệnh'));
    await sleep(1_000); // the round marks it sent and finds nothing more
    const before = queries;
    await sleep(12_000); // more than a round
    assert.equal(queries, before, 'nothing unsent: the loop asks the database nothing');
    const r = await api<{ sent: number; pending: number }>('/sync/run', undefined, 'POST');
    assert.deepEqual(r.data, { sent: 0, pending: 0 });
    assert.equal(sent.length, 1);
  });
});
