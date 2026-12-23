// Prints the WhatsApp groups a locally linked session is in, with their IDs.
// Run it only while no other copy of the bot uses the same session.
// (The running bot also reports its groups to admin.html → WhatsApp by itself.)
import makeWASocket, { Browsers, useMultiFileAuthState } from '@whiskeysockets/baileys';
import pino from 'pino';
import 'dotenv/config';

const sessionDir = process.env.SESSION_DIR || './wa_doma_session';
const { state } = await useMultiFileAuthState(sessionDir);
const sock = makeWASocket({ logger: pino({ level: 'silent' }), auth: state, browser: Browsers.macOS('Chrome') });

sock.ev.on('connection.update', async ({ connection }) => {
  if (connection !== 'open') return;
  const groups = await sock.groupFetchAllParticipating();
  console.log(`Found ${Object.keys(groups).length} groups:`);
  for (const [id, meta] of Object.entries(groups)) console.log(`- ${meta.subject} (${id})`);
  process.exit(0);
});
