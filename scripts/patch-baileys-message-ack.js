import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// Baileys 6.7.20+ omitted the required stream acknowledgement after a message
// was decrypted successfully. WhatsApp later terminates the connection with
// `Stream Errored (ack)`, then replays the same message on reconnect. Keep this
// small compatibility patch until the project can move to a verified 7.x fix.
//
// The second patch acknowledges a message whose handling throws (for example a
// stale Signal session or a failed receipt). Baileys only logs that error, so
// the message was never acknowledged and WhatsApp closed the stream the same way.
//
// The third patch stops `server_sync` notices from rebuilding WhatsApp's app
// state (archived/muted/pinned chats, contact names), which the DOMA bot never uses.
// Baileys rebuilds the whole collection inside the lock that every incoming
// message waits on, and acknowledges the notice only when it is done. On 10 Nov
// 2026 the large collections never finished on Render's small instance:
// WhatsApp closed the stream for the missing ack, resent the notice on reconnect,
// and BUYSELL's Bot 2 read no messages for six hours. The notice is now acknowledged at once.
const here = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(here, '..', 'node_modules', '@whiskeysockets', 'baileys');
const target = resolve(packageDir, 'lib', 'Socket', 'messages-recv.js');
const marker = resolve(packageDir, '.doma-message-ack-patched');

const patches = [
  {
    name: 'acknowledge decrypted messages',
    before: "cleanMessage(msg, authState.creds.me.id);\n                    await upsertMessage(msg, node.attrs.offline ? 'append' : 'notify');",
    after: "cleanMessage(msg, authState.creds.me.id);\n                    await sendMessageAck(node);\n                    node.buysellAcked = true;\n                    await upsertMessage(msg, node.attrs.offline ? 'append' : 'notify');",
    // Installs patched by the first version of this script lack only the flag.
    upgradeFrom: "cleanMessage(msg, authState.creds.me.id);\n                    await sendMessageAck(node);\n                    await upsertMessage(msg, node.attrs.offline ? 'append' : 'notify');",
  },
  {
    name: 'acknowledge messages whose handling failed',
    before: "        catch (error) {\n            logger.error({ error, node }, 'error in handling message');\n        }",
    after: "        catch (error) {\n            logger.error({ error, node }, 'error in handling message');\n            if (!node.buysellAcked) {\n                await sendMessageAck(node).catch(() => { });\n            }\n        }",
  },
  {
    name: 'skip app state resyncs on server_sync notices',
    before: "                if (update) {\n                    const name = update.attrs.name;\n                    await resyncAppState([name], false);\n                }",
    after: "                if (update) {\n                    logger.debug({ name: update.attrs.name }, 'buysell: app state resync skipped');\n                }",
  },
  {
    // One item that throws used to end the loop that works through the messages
    // and receipts WhatsApp delivers after a reconnect; everything behind it then
    // went unprocessed and unacknowledged until the next disconnect.
    name: 'keep processing offline items after one fails',
    before: "                    await nodeProcessor(node);\n                }\n                isProcessing = false;",
    after: "                    await nodeProcessor(node).catch(error => onUnexpectedError(error, 'processing offline node'));\n                }\n                isProcessing = false;",
  },
];

if (!existsSync(target)) {
  console.warn('[postinstall] Baileys acknowledgement patch skipped: messages-recv.js was not found.');
  process.exit(0);
}

let source = readFileSync(target, 'utf8');
for (const patch of patches) {
  if (source.includes(patch.after)) continue;
  if (patch.upgradeFrom && source.includes(patch.upgradeFrom)) {
    source = source.replace(patch.upgradeFrom, () => patch.after);
    continue;
  }
  if (!source.includes(patch.before)) {
    console.error(`[postinstall] Baileys patch "${patch.name}" could not be applied: installed source does not match the supported release.`);
    process.exit(1);
  }
  source = source.replace(patch.before, () => patch.after);
}

writeFileSync(target, source, 'utf8');
writeFileSync(marker, 'DOMA Baileys message acknowledgement patch applied\n', 'utf8');
console.info('[postinstall] Patched Baileys: acknowledge decrypted and failed messages; skip app state resyncs; keep offline processing going.');
