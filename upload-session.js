// Copies a WhatsApp session that was linked locally (SESSION_DIR) into the
// encrypted Supabase session store used when WHATSAPP_AUTH_STORE=supabase.
//
// Stop every running copy of the bot first: two processes sharing one session
// disconnect each other and corrupt its encryption state.
//
// Usage: npm run upload-session [-- --replace]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import 'dotenv/config';
import { authSessionId, chunkEntries, createAuthCipher } from './auth-store.js';
import { DomaListingsApi } from './doma-api.js';

const sessionDir = process.env.SESSION_DIR || './wa_doma_session';
const replace = process.argv.includes('--replace');
const api = new DomaListingsApi();
const sessionId = authSessionId();
const cipher = createAuthCipher(sessionId);

const entries = readdirSync(sessionDir)
  .filter(name => name.endsWith('.json'))
  .map(file => ({ key: file.slice(0, -'.json'.length), plaintext: readFileSync(join(sessionDir, file), 'utf8') }));

const creds = entries.find(entry => entry.key === 'creds');
if (!creds) throw new Error(`No creds.json in ${sessionDir}. Link the bot first with npm run pair-qr.`);
if (!JSON.parse(creds.plaintext).registered) throw new Error('The local session is not linked yet. Run npm run pair-qr first.');

const existing = await api.authStateGet({ sessionId, keys: ['creds'] });
if (existing?.values?.creds && !replace) {
  console.error(`Supabase already holds a session "${sessionId}". Run again with --replace to overwrite it.`);
  process.exit(1);
}

await api.authStateClear({ sessionId });
const encrypted = entries.map(({ key, plaintext }) => ({ key, value: cipher.encrypt(key, plaintext) }));
for (const part of chunkEntries(encrypted)) {
  await api.authStateSet({ sessionId, entries: part });
}
console.log(`Uploaded ${entries.length} session files from ${sessionDir} to Supabase session "${sessionId}".`);
