// Checks the bot's settings before it starts, so a missing one is reported
// in plain words (all of them at once) instead of as a crash on the first.
import { authStoreMode } from './auth-store.js';

function set(env, name) {
  return String(env[name] || '').trim();
}

function validEncryptionKey(raw) {
  if (/^[0-9a-f]{64}$/i.test(raw)) return true;
  try {
    return Buffer.from(raw, 'base64').length === 32;
  } catch {
    return false;
  }
}

/**
 * { problems, warnings }: problems stop the bot, warnings only limit it.
 * `env` defaults to process.env; tests pass their own.
 */
export function checkConfiguration(env = process.env) {
  const problems = [];
  const warnings = [];

  if (set(env, 'WHATSAPP_INGEST_SECRET').length < 16) {
    problems.push('WHATSAPP_INGEST_SECRET: the shared secret, at least 16 characters. Use the same value as the Supabase Edge Function secret of that name.');
  }

  const store = authStoreMode(env);
  if (store === 'supabase' && !validEncryptionKey(set(env, 'WHATSAPP_AUTH_ENCRYPTION_KEY'))) {
    problems.push('WHATSAPP_AUTH_ENCRYPTION_KEY: 64 hex characters (32 random bytes) that encrypt the WhatsApp session kept in Supabase. Generate once and never change it.');
  }
  if (store === 'file' && set(env, 'RENDER')) {
    warnings.push('WHATSAPP_AUTH_STORE=file on Render: the WhatsApp session is lost on every deploy and the bot must be linked again. Remove it (Supabase is the default on Render).');
  }

  if (!set(env, 'GROQ_API_KEY')) {
    warnings.push('GROQ_API_KEY is not set: captioned posts are read by built-in rules, and photo-only posts wait until it is set (free key at console.groq.com/keys).');
  }
  if (!set(env, 'PUBLIC_SITE_URL')) {
    warnings.push('PUBLIC_SITE_URL is not set: agents get no link to manage their listings. Set it to the DOMA website address.');
  }
  if (!set(env, 'PAIR_PAGE_PASSWORD')) {
    warnings.push('PAIR_PAGE_PASSWORD is not set: anyone who finds /pair can press its buttons (and a QR code is never shown). Set a password.');
  }
  const cloudinary = ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'].filter(name => set(env, name));
  if (cloudinary.length && cloudinary.length < 3) {
    warnings.push(`Only ${cloudinary.join(', ')} of the three Cloudinary settings is set: videos go to Supabase until CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET are all set.`);
  }
  return { problems, warnings };
}

/** Logs the result; returns false when the bot cannot start. */
export function reportConfiguration(result, log = console) {
  const where = process.env.RENDER ? 'in Render → your service → Environment' : 'in your .env file';
  for (const warning of result.warnings) log.warn(`[Settings] ${warning}`);
  if (!result.problems.length) return true;
  log.error('\n============================================================');
  log.error('DOMA bot cannot start. Please set:');
  for (const problem of result.problems) log.error(`  - ${problem}`);
  log.error(`Add them ${where}, save, and the bot restarts.`);
  log.error('============================================================\n');
  return false;
}
