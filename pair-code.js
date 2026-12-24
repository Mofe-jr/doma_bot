// Links the DOMA bot to WhatsApp with a phone-number code from this computer
// and saves the session in SESSION_DIR. Then copy it to Supabase for Render:
//   npm run upload-session -- --replace
// Stop every other copy of the bot first (suspend it on Render, and stop any
// local `npm start`): two copies on one session unlink each other.
//
// Usage: npm run pair-code   (prints the code for the bot's number)
// If WhatsApp refuses the code ("Couldn't link device"), use npm run pair-qr.
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestWaWebVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import pino from 'pino';
import 'dotenv/config';
import { normalizeWhatsAppPhoneNumber } from './parser.js';

const sessionDir = process.env.SESSION_DIR || './wa_doma_session';
const botPhone = normalizeWhatsAppPhoneNumber(process.env.WHATSAPP_PHONE_NUMBER) || '2348080302256';

// An earlier, unfinished attempt is set aside (not deleted) so the code uses fresh keys.
function setAsideUnlinkedSession() {
  const credsFile = join(sessionDir, 'creds.json');
  if (!existsSync(credsFile)) return;
  const creds = JSON.parse(readFileSync(credsFile, 'utf8'));
  if (creds.me && creds.registered) {
    console.log(`${sessionDir} already holds a linked session for +${String(creds.me.id).split(':')[0]}.`);
    console.log('Upload it with: npm run upload-session -- --replace');
    process.exit(0);
  }
  const aside = `${sessionDir}.unlinked-${Date.now()}`;
  renameSync(sessionDir, aside);
  console.log(`Moved an unfinished earlier attempt to ${aside}.`);
}

let codeRequested = false;

async function start() {
  mkdirSync(sessionDir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
  let version;
  try {
    const latest = await fetchLatestWaWebVersion({ timeout: 10_000 });
    if (latest.isLatest) version = latest.version;
  } catch {}

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    // The same identity the bot uses; WhatsApp refuses phone-number links for some others.
    browser: Browsers.macOS('Chrome'),
    logger: pino({ level: 'silent' }),
    syncFullHistory: false,
    markOnlineOnConnect: false,
  });
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    // The QR event means the socket is ready to register a code.
    if (qr && !state.creds.registered && !codeRequested) {
      codeRequested = true;
      try {
        const raw = String(await sock.requestPairingCode(botPhone)).replace(/-/g, '').toUpperCase();
        const code = raw.match(/.{1,4}/g)?.join('-') || raw;
        console.log('\n============================================================');
        console.log(`  LINK CODE FOR +${botPhone}:  ${code}`);
        console.log('============================================================');
        console.log(`On the phone with WhatsApp for +${botPhone}:`);
        console.log('  Settings → Linked devices → Link a device → "Link with phone number instead"');
        console.log('  then type the code within 60 seconds.\n');
      } catch (error) {
        console.error('WhatsApp would not give a code:', error?.message || error);
        process.exit(1);
      }
    }
    if (connection === 'open') {
      const number = String(sock.user?.id || '').split(':')[0];
      if (number && number !== botPhone) {
        console.error(`Linked to +${number}, not the bot's number +${botPhone}. Unlinking.`);
        await sock.logout().catch(() => {});
        process.exit(1);
      }
      state.creds.registered = true;
      await saveCreds();
      console.log(`The DOMA bot is linked to +${number}. Saving the session...`);
      setTimeout(async () => {
        await saveCreds();
        try { sock.end(undefined); } catch {}
        console.log('Session saved. Next: npm run upload-session -- --replace');
        process.exit(0);
      }, 15_000);
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.restartRequired) {
        // Normal right after the code is accepted: WhatsApp asks the new device to reconnect.
        await saveCreds();
        void start();
        return;
      }
      if (code === DisconnectReason.loggedOut) {
        console.log('WhatsApp refused the link. Run npm run pair-code again, or use npm run pair-qr.');
        process.exit(1);
      }
      if (!state.creds.registered) {
        console.log('The code expired before it was entered. Run npm run pair-code again for a new one.');
        process.exit(1);
      }
      console.log(`Connection closed (${code ?? 'unknown'}); reconnecting...`);
      setTimeout(() => void start(), 2_000);
    }
  });
}

setAsideUnlinkedSession();
start().catch(error => {
  console.error(error);
  process.exit(1);
});
