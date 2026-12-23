import assert from 'node:assert/strict';
import test from 'node:test';
import { authStoreMode } from '../auth-store.js';
import { checkConfiguration, reportConfiguration } from '../config-check.js';

const KEY = 'a'.repeat(64);
const SECRET = 'b'.repeat(64);

test('on Render the WhatsApp session is kept in Supabase unless told otherwise', () => {
  assert.equal(authStoreMode({ RENDER: 'true' }), 'supabase');
  assert.equal(authStoreMode({}), 'file');
  assert.equal(authStoreMode({ RENDER: 'true', WHATSAPP_AUTH_STORE: 'file' }), 'file');
  assert.equal(authStoreMode({ WHATSAPP_AUTH_STORE: 'Supabase' }), 'supabase');
});

test('a fresh Render service lists every setting it still needs, all at once', () => {
  const { problems, warnings } = checkConfiguration({ RENDER: 'true' });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^WHATSAPP_INGEST_SECRET/);
  assert.match(problems[1], /^WHATSAPP_AUTH_ENCRYPTION_KEY/);
  assert.ok(warnings.some(w => w.startsWith('GROQ_API_KEY')));
  assert.ok(warnings.some(w => w.startsWith('PUBLIC_SITE_URL')));
  assert.ok(warnings.some(w => w.startsWith('PAIR_PAGE_PASSWORD')));
  assert.ok(!problems.concat(warnings).some(text => /SUPABASE_URL|SUPABASE_ANON_KEY/.test(text)), 'DOMA\'s Supabase address and key are built in');
});

test('with the two secrets set, the bot starts', () => {
  const { problems } = checkConfiguration({ RENDER: 'true', WHATSAPP_INGEST_SECRET: SECRET, WHATSAPP_AUTH_ENCRYPTION_KEY: KEY });
  assert.deepEqual(problems, []);
  assert.deepEqual(checkConfiguration({ WHATSAPP_INGEST_SECRET: SECRET }).problems, [], 'a local file session needs no encryption key');
});

test('a malformed encryption key or a short secret is caught', () => {
  const { problems } = checkConfiguration({ RENDER: 'true', WHATSAPP_INGEST_SECRET: 'short', WHATSAPP_AUTH_ENCRYPTION_KEY: 'not-a-key' });
  assert.equal(problems.length, 2);
  const base64Key = Buffer.alloc(32, 7).toString('base64');
  assert.deepEqual(checkConfiguration({ RENDER: '1', WHATSAPP_INGEST_SECRET: SECRET, WHATSAPP_AUTH_ENCRYPTION_KEY: base64Key }).problems, []);
});

test('warns about a file session on Render and half-set Cloudinary', () => {
  const { warnings } = checkConfiguration({ RENDER: 'true', WHATSAPP_AUTH_STORE: 'file', WHATSAPP_INGEST_SECRET: SECRET, CLOUDINARY_CLOUD_NAME: 'x' });
  assert.ok(warnings.some(w => /lost on every deploy/.test(w)));
  assert.ok(warnings.some(w => /Only CLOUDINARY_CLOUD_NAME of the three Cloudinary settings/.test(w)));
});

test('the report says what to set and returns whether the bot can start', () => {
  const lines = [];
  const log = { warn: line => lines.push(['warn', line]), error: line => lines.push(['error', line]) };
  assert.equal(reportConfiguration({ problems: ['WHATSAPP_INGEST_SECRET: needed'], warnings: ['GROQ_API_KEY is not set'] }, log), false);
  assert.ok(lines.some(([level, line]) => level === 'error' && line.includes('DOMA bot cannot start')));
  assert.ok(lines.some(([level, line]) => level === 'error' && line.includes('WHATSAPP_INGEST_SECRET: needed')));
  assert.equal(reportConfiguration({ problems: [], warnings: [] }, log), true);
});
