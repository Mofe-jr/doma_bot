// Links the DOMA bot to WhatsApp by QR code from this computer and saves the
// session in SESSION_DIR. Then copy it to Supabase for Render with:
//   npm run upload-session -- --replace
// Stop every other copy of the bot first (suspend it on Render, and stop any
// local `npm start`): two copies on one session unlink each other.
//
// Usage: npm run pair-qr   (a page with the QR code opens in your browser)
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestWaWebVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import { exec } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import pino from 'pino';
import 'dotenv/config';
import { qrSvg } from './pair-page.js';

const sessionDir = process.env.SESSION_DIR || './wa_doma_session';
const pageFile = resolve('./pairing-qr.html');

function writePage(body, refreshSeconds = 3) {
  writeFileSync(pageFile, `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="${refreshSeconds}">
<title>Link DOMA bot</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a0a;color:#f5f5f5;font-family:system-ui,sans-serif;text-align:center}main{max-width:520px;padding:24px}h1{color:#ffd000}svg{width:min(80vw,380px);height:auto;border-radius:12px}p{line-height:1.5}small{color:#a3a3a3}</style>
</head><body><main>${body}</main></body></html>`);
}

function openInBrowser(file) {
  const command = process.platform === 'win32' ? `start "" "${file}"` : process.platform === 'darwin' ? `open "${file}"` : `xdg-open "${file}"`;
  exec(command);
}

let pageOpened = false;
function showQr(qr) {
  writePage(`<h1>Link the DOMA bot to WhatsApp</h1>${qrSvg(qr)}
<p>On the phone, open the WhatsApp account the bot should use, then <b>Settings → Linked devices → Link a device</b> and scan this code.</p>
<small>The code changes every few seconds and this page follows it.</small>`);
  if (!pageOpened) {
    pageOpened = true;
    openInBrowser(pageFile);
    console.log(`Opened ${pageFile}. Scan the QR code from WhatsApp → Linked devices → Link a device.`);
  }
}

// An earlier, unfinished attempt is set aside (not deleted) so the QR starts from fresh keys.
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
  console.log(`Moved an unlinked earlier attempt to ${aside}.`);
}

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
    // The same identity the bot uses, so the linked device matches it.
    browser: Browsers.macOS('Chrome'),
    logger: pino({ level: 'silent' }),
    syncFullHistory: false,
    markOnlineOnConnect: false,
  });
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) showQr(qr);
    if (connection === 'open') {
      const number = String(sock.user?.id || '').split(':')[0];
      // Baileys only marks phone-code links as registered; the bot treats an
      // unregistered session as unlinked, so mark it here.
      state.creds.registered = true;
      await saveCreds();
      console.log(`The DOMA bot is linked to +${number}. Saving the session...`);
      writePage(`<h1>DOMA bot is linked ✓</h1><p>Linked to +${number}. You can close this page.</p>`, 3600);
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
        // Normal right after scanning: WhatsApp asks the new device to reconnect.
        await saveCreds();
        void start();
        return;
      }
      if (code === DisconnectReason.loggedOut) {
        console.log('WhatsApp refused the link. Run npm run pair-qr again for a new QR code.');
        process.exit(1);
      }
      console.log(`Connection closed (${code ?? 'unknown'}); getting a new QR code...`);
      setTimeout(() => void start(), 2_000);
    }
  });
}

setAsideUnlinkedSession();
start().catch(error => {
  console.error(error);
  process.exit(1);
});
