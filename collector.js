// DOMA WhatsApp listings bot.
//
// Reads property posts in the WhatsApp groups an admin has switched on
// (admin.html → WhatsApp), turns each rental into a DOMA listing waiting for
// review, and messages the agent a link to manage their listings.
//
// Built on BUYSELL's Bot 2 (whatsapp-vision-collector): the same intake
// queues, photo/price buffering, durable Supabase job queue, encrypted
// session store and Baileys fixes, with a property parser instead of a
// product parser.
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  extractMessageContent,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  normalizeMessageContent,
} from '@whiskeysockets/baileys';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import pino from 'pino';
import 'dotenv/config';
import {
  hasPriceInText,
  looksLikeListingPost,
  normalizeWhatsAppPhoneNumber,
  parseListing,
  stripPriceFromText,
  transcribeVideoAudio,
  videoHasListingDetails,
} from './parser.js';
import { compressImageBuffer, deleteCloudinaryMedia, maxMediaBytes, mediaBackends, uploadWhatsAppMedia, withPosterFrame } from './media.js';
import { DomaListingsApi } from './doma-api.js';
import { commandFromText, sendAgentConfirmation, sendCatalogLink, sendCommandResult, sendHelp } from './notifier.js';
import { KeyedTaskQueue } from './queue.js';
import { authStoreMode, openAuthState } from './auth-store.js';
import { SellerPhones, phoneFromJid, usablePhone } from './seller-phone.js';
import { pairPasswordMatches, qrSvg } from './pair-page.js';
import { acknowledgeStatusUpdates } from './status-acks.js';
import { checkConfiguration, reportConfiguration } from './config-check.js';

if (!reportConfiguration(checkConfiguration())) process.exit(1);

const api = new DomaListingsApi();
// Real numbers of agents WhatsApp names only by a private ID (see seller-phone.js).
const agentPhones = new SellerPhones();
const targetGroups = new Set();
const reportedUnapprovedGroups = new Set();
const groupRefreshMs = Math.max(60_000, Number(process.env.WHATSAPP_GROUP_REFRESH_MS || 120_000));
let lastGroupRefreshAt = 0;
let groupRefreshPromise = null;

const notifyAgents = String(process.env.WHATSAPP_NOTIFY_AGENTS || 'true').toLowerCase() !== 'false';
const mediaIntakeConcurrency = Math.max(1, Math.min(Number(process.env.WHATSAPP_MEDIA_INTAKE_CONCURRENCY || 2), 4));
const stagingConcurrency = Math.max(1, Math.min(Number(process.env.WHATSAPP_STAGING_CONCURRENCY || 2), 4));
const listingWorkerConcurrency = Math.max(1, Math.min(Number(process.env.WHATSAPP_LISTING_WORKER_CONCURRENCY || 1), 3));

// Job checks: every 4s while there is work, backing off to once a minute when
// idle. The bot queues its own jobs and checks straight away when it does, so
// the idle check only picks up retries. Every check is a logged Supabase call.
const activePollMs = Math.max(2_000, Number(process.env.WHATSAPP_QUEUE_POLL_MS || 4_000));
const idlePollMs = Math.max(10_000, Number(process.env.WHATSAPP_IDLE_POLL_MS || 60_000));
let currentPollIntervalMs = idlePollMs;

const priceFollowUpWindowMs = Math.max(60_000, Number(process.env.WHATSAPP_PRICE_FOLLOWUP_WINDOW_MS || 10 * 60_000));
const queueWorkerId = `doma-${randomBytes(10).toString('hex')}`;
// The bot's own WhatsApp number: DOMA's bot line, 0808 030 2256, unless
// WHATSAPP_PHONE_NUMBER names another. Link codes are issued for this number,
// and any other account that links is unlinked straight away.
const DEFAULT_BOT_PHONE = '2348080302256';
const botPhone = normalizeWhatsAppPhoneNumber(process.env.WHATSAPP_PHONE_NUMBER) || DEFAULT_BOT_PHONE;
const expectedPhone = botPhone;
const PAIRING_METHOD = String(process.env.WHATSAPP_PAIRING_METHOD || 'code').trim().toLowerCase() === 'qr' ? 'qr' : 'code';
const sessionDir = process.env.SESSION_DIR || './wa_doma_session';

const mediaIntakeQueue = new KeyedTaskQueue({
  name: 'whatsapp-media-intake',
  concurrency: mediaIntakeConcurrency,
  onError: (error, key) => console.error(`[Intake] ${key}:`, error?.message || error),
});
const listingStagingQueue = new KeyedTaskQueue({
  name: 'whatsapp-listing-staging',
  concurrency: stagingConcurrency,
  onError: (error, key) => console.error(`[Staging] ${key}:`, error?.message || error),
});
let listingWorkersActive = 0;
let listingClaimInFlight = false;
let listingQueuePollTimer = null;
let whatsappConnected = false;

// Retry counters survive a socket reconnect, so a transient reconnect does not
// retry the same encrypted message from scratch (Baileys keeps them per socket).
const messageRetryCounterEntries = new Map();
const messageRetryCounterCache = {
  get(key) {
    const entry = messageRetryCounterEntries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      messageRetryCounterEntries.delete(key);
      return undefined;
    }
    return entry.value;
  },
  set(key, value) {
    messageRetryCounterEntries.set(key, { value, expiresAt: Date.now() + 60 * 60 * 1000 });
    if (messageRetryCounterEntries.size > 1_000) {
      messageRetryCounterEntries.delete(messageRetryCounterEntries.keys().next().value);
    }
  },
  del(key) { messageRetryCounterEntries.delete(key); },
  flushAll() { messageRetryCounterEntries.clear(); },
};

let activeSocket = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let keepAliveTimer = null;
let collectorIsStarting = false;
let warnedAboutSessionStorage = false;
let activeAuth = null;

// Linking. "code" (the default): WhatsApp issues an 8-character code for the
// bot's number, shown on /pair and in the logs, which is typed on the bot's
// phone under Linked devices → Link a device → Link with phone number instead.
// "qr": scan a QR code on /pair. BUYSELL's Bot 2 found in November 2026 that
// WhatsApp sometimes refused phone-number codes ("Couldn't link device") while
// QR codes linked first time; if that happens, set WHATSAPP_PAIRING_METHOD=qr
// (or link from a computer with npm run pair-qr).
const QR_FRESH_MS = 60_000;
const PAIRING_CODE_LIFETIME_MS = 60_000;
const PAIRING_CODE_REUSE_WINDOW_MS = 55_000;
let latestQr = null;
let latestQrAt = null;
let latestPairingCode = null;
let activePairingCodeRaw = null;
let pairingCodeGeneratedAt = null;
let latestPairingError = null;
let pairingCodeRequestTimer = null;
let pairingCodeRequestSocket = null;
let pairingCodeRequestAttempts = 0;

function clearPairingCodeRequestTimer() {
  if (pairingCodeRequestTimer) {
    clearTimeout(pairingCodeRequestTimer);
    pairingCodeRequestTimer = null;
  }
}

function forgetPairingCode() {
  clearPairingCodeRequestTimer();
  latestPairingCode = null;
  activePairingCodeRaw = null;
  pairingCodeGeneratedAt = null;
}

// A code the agent may be typing right now survives a short reconnect: a new
// code (or new keys) would make WhatsApp answer "Couldn't link device".
function canReuseActivePairingCode() {
  const age = pairingCodeGeneratedAt ? Date.now() - pairingCodeGeneratedAt : Number.POSITIVE_INFINITY;
  return /^[A-Z0-9]{8}$/.test(activePairingCodeRaw || '') && age >= 0 && age < PAIRING_CODE_REUSE_WINDOW_MS;
}

function schedulePairingCodeRequest(sock, reason, delayMs = 0, codeToReuse = null) {
  clearPairingCodeRequestTimer();
  pairingCodeRequestTimer = setTimeout(() => {
    pairingCodeRequestTimer = null;
    void requestPairingCode(sock, reason, codeToReuse);
  }, delayMs);
}

async function requestPairingCode(sock, reason, codeToReuse = null) {
  if (sock !== activeSocket || whatsappConnected || pairingCodeRequestSocket === sock) return false;
  pairingCodeRequestSocket = sock;
  try {
    const code = await sock.requestPairingCode(botPhone, codeToReuse || undefined);
    // A reconnect can replace the socket while WhatsApp answers; a stale
    // request must never replace the new socket's code.
    if (sock !== activeSocket || whatsappConnected) return false;
    const raw = String(code || '').replace(/-/g, '').toUpperCase();
    activePairingCodeRaw = raw;
    latestPairingCode = raw.match(/.{1,4}/g)?.join('-') || String(code);
    pairingCodeGeneratedAt = Date.now();
    latestPairingError = null;
    pairingCodeRequestAttempts = 0;
    console.log('\n============================================================');
    console.log(`[DOMA bot] WHATSAPP LINK CODE FOR +${botPhone}: ${latestPairingCode}`);
    console.log('============================================================');
    console.log(`On the bot's phone (+${botPhone}): WhatsApp → Settings → Linked devices →`);
    console.log('Link a device → "Link with phone number instead", then type the code within 60s.\n');
    return true;
  } catch (error) {
    latestPairingError = error?.message || String(error);
    console.error(`[DOMA bot] Could not get a link code (${reason}):`, latestPairingError);
    // WhatsApp can take a while to accept the request on a fresh socket.
    if (sock === activeSocket && !whatsappConnected && pairingCodeRequestAttempts < 3) {
      const retryDelay = [5_000, 10_000, 20_000][pairingCodeRequestAttempts++];
      schedulePairingCodeRequest(sock, 'automatic retry', retryDelay, codeToReuse);
    }
    return false;
  } finally {
    if (pairingCodeRequestSocket === sock) pairingCodeRequestSocket = null;
  }
}

// libsignal writes whole session objects (private keys included) to the console
// when it recovers a stale session. Redact only those known events.
function installSignalLogRedaction() {
  const sensitiveSignalEvent = /^(?:Session error:|Closing session:|Removing old closed session:|Session already closed|Failed to decrypt message with any known session)/i;
  const recoveredSignalEvent = /^Decrypted message with closed session\.?$/i;
  let lastStaleNoticeAt = 0;
  let throttledStaleCount = 0;

  for (const method of ['error', 'warn', 'info']) {
    const original = console[method].bind(console);
    console[method] = (...args) => {
      const message = typeof args[0] === 'string' ? args[0] : '';
      if (sensitiveSignalEvent.test(message)) {
        throttledStaleCount++;
        const now = Date.now();
        if (now - lastStaleNoticeAt > 30_000) {
          lastStaleNoticeAt = now;
          const countInfo = throttledStaleCount > 1 ? ` (${throttledStaleCount} events throttled)` : '';
          throttledStaleCount = 0;
          original(`[WhatsApp Signal] Stale or desynced session for incoming message(s); re-negotiating in the background (details redacted${countInfo}).`);
        }
        return;
      }
      if (recoveredSignalEvent.test(message)) {
        original('[WhatsApp Signal] Recovered a message with a closed session.');
        return;
      }
      original(...args);
    };
  }
}

// WhatsApp refuses an outdated WhatsApp Web version (405 before any QR code),
// and the one bundled with Baileys goes stale. Use the first that answers:
// WhatsApp Web, Baileys' published version, WA_WEB_VERSION, or a pinned one.
const PINNED_WA_WEB_VERSION = [2, 3000, 1057237303];
let cachedWaWebVersion = null;
let loggedWaWebVersion = '';

function parseWaWebVersion(text) {
  const parts = String(text || '').trim().split('.').map(Number);
  return parts.length === 3 && parts.every(part => Number.isInteger(part) && part >= 0) ? parts : null;
}

async function resolveWaWebVersion() {
  const lookups = [
    ['WhatsApp Web', () => fetchLatestWaWebVersion({ timeout: 10_000 })],
    ['Baileys', () => fetchLatestBaileysVersion()],
  ];
  let version = null;
  let source = '';
  for (const [name, lookup] of lookups) {
    try {
      const result = await lookup();
      if (result?.isLatest && Array.isArray(result.version)) {
        version = result.version;
        source = name;
        break;
      }
      console.warn(`[DOMA bot] Could not get the WhatsApp Web version from ${name}: ${result?.error?.message || result?.error || 'no version returned'}.`);
    } catch (error) {
      console.warn(`[DOMA bot] Could not get the WhatsApp Web version from ${name}:`, error?.message || error);
    }
  }
  if (!version) {
    const fromEnv = parseWaWebVersion(process.env.WA_WEB_VERSION);
    version = fromEnv || cachedWaWebVersion || PINNED_WA_WEB_VERSION;
    source = fromEnv ? 'WA_WEB_VERSION' : cachedWaWebVersion ? 'the last lookup' : 'the pinned version';
  }
  cachedWaWebVersion = version;
  const label = `${version.join('.')} (${source})`;
  if (label !== loggedWaWebVersion) {
    loggedWaWebVersion = label;
    console.info(`[DOMA bot] Using WhatsApp Web version ${label}.`);
  }
  return version;
}

function safeCloseSocket(sock) {
  if (!sock) return;
  try { sock.ev.removeAllListeners(); } catch {}
  try {
    if (sock.ws) {
      sock.ws.removeAllListeners?.();
      sock.ws.close();
    }
  } catch {}
}

function stopKeepAlive() {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
}

function startKeepAlive(sock) {
  stopKeepAlive();
  // WhatsApp drops idle connections after 10-20 minutes; presence pings keep it open.
  keepAliveTimer = setInterval(async () => {
    if (activeSocket === sock && whatsappConnected) {
      try {
        await sock.sendPresenceUpdate('available');
      } catch (error) {
        console.warn('[KeepAlive] Presence ping failed:', error?.message || error);
      }
    }
  }, 30_000);
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function scheduleReconnect(immediate = false, delayMs = null) {
  if (reconnectTimer) return;
  const delays = [3_000, 5_000, 10_000, 20_000, 30_000, 60_000];
  const wait = delayMs ?? (immediate ? 1_000 : delays[Math.min(reconnectAttempts, delays.length - 1)]);
  console.info(`[DOMA bot] Reconnecting to WhatsApp in ${(wait / 1000).toFixed(0)}s (attempt #${reconnectAttempts + 1}).`);
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    try {
      await startCollector();
    } catch (error) {
      console.error('[DOMA bot] Reconnect failed:', error?.message || error);
      reconnectAttempts++;
      scheduleReconnect(false);
    }
  }, wait);
}

// A network or socket exception must never stop the bot.
process.on('uncaughtException', (error) => {
  console.error('[CrashGuard] Uncaught exception:', error?.message || error);
  if (error?.stack) console.error(error.stack);
  if (!whatsappConnected && !reconnectTimer) scheduleReconnect(false);
});
process.on('unhandledRejection', (reason) => {
  console.error('[CrashGuard] Unhandled rejection:', reason?.message || reason);
  if (reason?.stack) console.error(reason.stack);
});

// Session changes are saved to Supabase in the background; let the last ones
// finish before a deploy or restart stops the process.
function shutdown(signal) {
  console.info(`[DOMA bot] Received ${signal}. Shutting down...`);
  stopKeepAlive();
  safeCloseSocket(activeSocket);
  Promise.race([Promise.resolve(activeAuth?.flush?.()).catch(() => {}), delay(8_000)])
    .finally(() => process.exit(0));
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

installSignalLogRedaction();

// Recent messages, so Baileys can answer retry requests (avoids Bad MAC desyncs).
const messageStore = new Map();
function saveMessage(message) {
  const id = message?.key?.id;
  if (!id) return;
  messageStore.set(id, message);
  if (messageStore.size > 500) messageStore.delete(messageStore.keys().next().value);
}

// Photos and their follow-up rent/description, per agent and group.
const pendingBundles = new Map();
const recentUncaptionedMedia = new Map();
const recentPendingTexts = new Map();
const bundleWindowMs = 4_000;

async function refreshTargetGroups(force = false) {
  const now = Date.now();
  if (!force && now - lastGroupRefreshAt < groupRefreshMs) return targetGroups;
  if (groupRefreshPromise) return groupRefreshPromise;

  lastGroupRefreshAt = now;
  groupRefreshPromise = api.listTargetGroups()
    .then((result) => {
      const groups = Array.isArray(result?.groups) ? result.groups : [];
      const before = targetGroups.size;
      targetGroups.clear();
      for (const jid of groups) {
        const normalized = String(jid || '').trim();
        if (normalized) targetGroups.add(normalized);
      }
      if (force || before !== targetGroups.size) {
        console.info(`[Groups] Reading ${targetGroups.size} approved WhatsApp group${targetGroups.size === 1 ? '' : 's'}.`);
      }
      return targetGroups;
    })
    .catch((error) => {
      console.warn('[Groups] Could not load the approved groups; keeping the last list:', error?.message || error);
      return targetGroups;
    })
    .finally(() => { groupRefreshPromise = null; });
  return groupRefreshPromise;
}

// Tells DOMA which groups the bot is in, so they appear in admin.html → WhatsApp
// (new ones switched off) and an admin can switch them on.
async function reportGroups(sock) {
  try {
    const groups = await sock.groupFetchAllParticipating();
    const list = Object.values(groups || {})
      .map(group => ({ group_jid: group?.id, subject: String(group?.subject || '').slice(0, 120) }))
      .filter(group => /@g\.us$/.test(group.group_jid || ''));
    for (const group of Object.values(groups || {})) agentPhones.rememberMembers(group?.participants);
    if (!list.length) return;
    const result = await api.reportGroups(list.slice(0, 500));
    console.info(`[Groups] The bot is in ${list.length} group${list.length === 1 ? '' : 's'}; ${result?.added ?? 0} new one(s) added to admin.html (switched off until approved).`);
  } catch (error) {
    console.warn('[Groups] Could not report the bot\'s groups:', error?.message || error);
  }
}

function unwrapMessage(message) {
  let content = message?.message;
  if (!content) return {};
  try {
    content = normalizeMessageContent(content) || content;
    content = extractMessageContent(content) || content;
  } catch {}
  return content || {};
}

function messageText(message) {
  const content = unwrapMessage(message);
  return String(
    content.conversation
    || content.extendedTextMessage?.text
    || content.imageMessage?.caption
    || content.videoMessage?.caption
    || content.documentMessage?.caption
    || '',
  ).trim();
}

function mediaDetails(message) {
  const content = unwrapMessage(message);
  if (content.imageMessage) {
    const rawLen = content.imageMessage.fileLength;
    return { kind: 'image', media: content.imageMessage, fileLength: Number(rawLen?.low ?? rawLen ?? 0) };
  }
  if (content.videoMessage) {
    const rawLen = content.videoMessage.fileLength;
    const preview = content.videoMessage.jpegThumbnail;
    return {
      kind: 'video',
      media: content.videoMessage,
      fileLength: Number(rawLen?.low ?? rawLen ?? 0),
      previewBuffer: Buffer.isBuffer(preview) ? preview : preview ? Buffer.from(preview) : null,
    };
  }
  return null;
}

function sourceId(groupJid, senderJid, messageIds, index = 0) {
  const identifiers = [...new Set((messageIds || []).filter(Boolean))].sort().join('|');
  const digest = createHash('sha256').update(`${groupJid}|${senderJid}|${identifiers}`).digest('hex');
  return index > 0 ? `wa_doma_${digest}_${index}` : `wa_doma_${digest}`;
}

function bundleSourceKey(bundle) {
  return bundle.sourceKey || sourceId(bundle.groupJid, bundle.senderJid, bundle.messageIds, 0);
}

// DOMA only keeps media from its own storage or its own Cloudinary account. A
// video uploaded to a Cloudinary account the Edge Function does not know would
// vanish from the listing, so say so loudly.
let warnedAboutDroppedMedia = false;
function warnAboutDroppedMedia(response, what) {
  const dropped = Number(response?.media_dropped || 0);
  if (!dropped) return;
  console.warn(`[Media] DOMA refused ${dropped} photo/video link(s) on a ${what}.${warnedAboutDroppedMedia ? '' : ' Set the Supabase Edge Function secret CLOUDINARY_CLOUD_NAME to the same cloud name as this bot\'s CLOUDINARY_CLOUD_NAME.'}`);
  warnedAboutDroppedMedia = true;
}

function cleanSenderName(name) {
  return String(name || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

async function processListing(bundle, sock) {
  const media = Array.isArray(bundle?.media) ? bundle.media : [];
  const hasVisualMedia = media.some(item => item?.url && (item?.type === 'image' || item?.type === 'video'));
  if (!bundle || (!bundle.text && !hasVisualMedia)) return { state: 'completed', message: 'Empty post skipped.', itemCount: 0 };
  if (!looksLikeListingPost(bundle.text, hasVisualMedia)) return { state: 'completed', message: 'Not a listing post.', itemCount: 0 };

  console.info(`[Analysis] Reading post from ${bundle.senderJid} (media: ${media.length}, text: "${(bundle.text || '').slice(0, 50).replace(/\n/g, ' ')}")...`);
  const parsed = await parseListing({ text: bundle.text, media, audioTranscript: bundle.audioTranscript });
  // null: a photo-only post the AI could not read right now. Retry later
  // rather than lose the listing.
  if (!parsed) throw new Error('The post could not be read yet (AI unavailable).');
  if (parsed.kind !== 'rent') {
    console.info(`[Skipped] ${bundle.senderJid}: ${parsed.kind} post, not a rental.`);
    // Not a home to rent: nothing from this post stays on Cloudinary.
    const removed = await deleteCloudinaryMedia(media).catch(error => {
      console.warn('[Cloudinary cleanup]', error?.message || error);
      return 0;
    });
    if (removed) console.info(`[Cloudinary cleanup] Deleted ${removed} file${removed === 1 ? '' : 's'} from a ${parsed.kind} post.`);
    return { state: 'completed', message: `Not a rental (${parsed.kind}).`, itemCount: 0 };
  }

  const validItems = parsed.items.filter(item => Number.isFinite(Number(item?.price)) && Number(item.price) > 0);
  if (!validItems.length) {
    console.info(`[Needs rent] ${bundle.senderJid}: property found, but no rent was stated.`);
    return { state: 'needs_price', message: 'A property was found but no rent was stated.', itemCount: parsed.items.length };
  }

  // The agent's WhatsApp number (never their private ID's digits), else a number in the post.
  const whatsappPhone = usablePhone(bundle.senderPhone, bundle.senderJid)
    || await agentPhones.lookup(sock, bundle.groupJid, bundle.senderJid);
  const agentPhone = whatsappPhone || usablePhone(parsed.agent_phone, bundle.senderJid);

  const created = [];
  const importErrors = [];
  for (let i = 0; i < validItems.length; i++) {
    const item = validItems[i];
    const itemSourceId = i > 0 ? `${bundle.sourceKey}_${i}` : bundle.sourceKey;

    // With several properties and several photos, each gets its own photo.
    let itemMedia = media;
    if (validItems.length > 1 && media.length > 1) {
      const target = Number.isInteger(item.image_index) && item.image_index >= 0 && item.image_index < media.length
        ? item.image_index
        : (i < media.length ? i : 0);
      itemMedia = [media[target]].filter(Boolean);
    }

    const manageToken = randomBytes(32).toString('base64url');
    try {
      const listing = await api.ingest({
        source_message_id: itemSourceId,
        group_jid: bundle.groupJid,
        sender_jid: bundle.senderJid,
        sender_phone: agentPhone,
        sender_name: bundle.senderName || '',
        manage_token: manageToken,
        source_text: [bundle.text, bundle.audioTranscript].filter(Boolean).join('\n\n').slice(0, 4_000),
        title: stripPriceFromText(item.title) || item.unit || 'Property to let',
        type: item.type,
        price: Number(item.price),
        period: item.period,
        unit: item.unit,
        features: item.features,
        state: item.state,
        area: item.area,
        address: item.address,
        campus: item.campus,
        campus_distance: item.campus_distance,
        media: withPosterFrame(itemMedia),
      });
      warnAboutDroppedMedia(listing, 'listing');
      if (!listing?.created) {
        console.info(`[Not created] ${itemSourceId}${listing?.skipped ? ` (${listing.skipped})` : ' (already imported)'}`);
        continue;
      }
      console.info(`[Imported] ${i + 1}/${validItems.length} ${listing.listing_id}: ${listing.listing?.title} (${listing.listing?.price_formatted}${listing.listing?.period || ''}, ${listing.listing?.area}, ${listing.listing?.state})`);
      created.push({ listing: { ...listing.listing, listing_id: listing.listing_id, agent_verified: listing.agent_verified }, manageToken, item });
      if (i < validItems.length - 1) await delay(600);
    } catch (error) {
      console.error(`[Import failed] ${bundle.senderJid} (${item.title}):`, error?.message || error);
      importErrors.push(error);
    }
  }

  if (importErrors.length) throw new Error(`${importErrors.length} listing import${importErrors.length === 1 ? '' : 's'} failed.`);

  if (created.length && sock && notifyAgents) {
    const catalog = await api.agentCatalogLink({ senderJid: bundle.senderJid }).catch(error => {
      console.warn('[Catalog link]', error?.message || error);
      return null;
    });
    await sendAgentConfirmation(sock, {
      senderJid: bundle.senderJid,
      listings: created,
      catalog,
      publicSiteUrl: process.env.PUBLIC_SITE_URL,
    });
  }
  return { state: 'completed', message: 'Listing imported.', itemCount: validItems.length };
}

async function retryOperation(action, label, attempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        const pause = Math.min(15_000, 750 * (2 ** (attempt - 1)) + Math.floor(Math.random() * 300));
        console.warn(`[Retry] ${label} attempt ${attempt}/${attempts} failed; retrying in ${pause}ms.`);
        await delay(pause);
      }
    }
  }
  throw lastError || new Error(`${label} failed.`);
}

async function stageBundleMedia(bundle) {
  const sourceKey = bundleSourceKey(bundle);
  const uploadedMedia = [];
  const transcripts = [];
  for (let index = 0; index < (bundle.media || []).length; index += 1) {
    const item = bundle.media[index];
    if (!Buffer.isBuffer(item?.buffer) || item.buffer.length === 0) throw new Error(`Media ${index + 1} was empty before staging.`);
    if (item.kind === 'video') {
      // A written description makes the audio unnecessary; skip it to save bandwidth.
      const hasSufficientText = bundle.text && bundle.text.length > 20 && looksLikeListingPost(bundle.text, false);
      let transcript = '';
      if (!hasSufficientText) {
        transcript = await transcribeVideoAudio({ buffer: item.buffer, mimeType: item.mimeType }) || '';
        if (transcript) transcripts.push(transcript);
      }
      // Cloudinary closes accounts that hold prohibited content: a video is only
      // saved when its caption or its spoken words are about a property.
      if (!videoHasListingDetails(bundle.text, transcript)) {
        console.info(`[Media skip] Video ${index + 1} from ${bundle.senderJid} has no property details in its caption or audio, so it was not saved.`);
        continue;
      }
    }
    const upload = await retryOperation(
      () => uploadWhatsAppMedia(api, {
        buffer: item.buffer,
        kind: item.kind,
        mimeType: item.mimeType,
        previewBuffer: item.previewBuffer,
        sourceId: sourceKey,
        index,
      }),
      `Media upload ${index + 1}`,
    );
    uploadedMedia.push(upload);
  }
  return { uploadedMedia, audioTranscript: transcripts.join('\n\n') };
}

function queueBundleForStaging(bundle) {
  const key = `${bundle.groupJid}:${bundle.senderJid}`;
  void listingStagingQueue.enqueue(key, async () => {
    const sourceKey = bundleSourceKey(bundle);
    const { uploadedMedia, audioTranscript } = await stageBundleMedia(bundle);
    const queued = await api.queueListing({
      dedupe_key: sourceKey,
      group_jid: bundle.groupJid,
      sender_jid: bundle.senderJid,
      sender_phone: await agentPhones.lookup(activeSocket, bundle.groupJid, bundle.senderJid),
      message_ids: [...new Set(bundle.messageIds || [])],
      payload: {
        text: bundle.text || '',
        audio_transcript: audioTranscript,
        sender_name: bundle.senderName || '',
        media: uploadedMedia,
      },
    });
    warnAboutDroppedMedia(queued, 'queued post');
    console.info(`[Queue] ${queued?.duplicate ? 'Already done:' : queued?.updated ? 'Updated' : 'Queued'} ${sourceKey} (${uploadedMedia.length} media file${uploadedMedia.length === 1 ? '' : 's'}).`);
    wakeQueuePump();
  }).catch(error => {
    const attempt = Number(bundle.stagingAttempts || 0) + 1;
    if (attempt < 5 && !/not approved/i.test(error?.message || '')) {
      const pause = Math.min(60_000, 2_000 * (2 ** (attempt - 1)) + Math.floor(Math.random() * 500));
      console.warn(`[Staging] ${bundle.senderJid} failed; retrying in ${Math.ceil(pause / 1000)}s.`);
      setTimeout(() => queueBundleForStaging({ ...bundle, stagingAttempts: attempt }), pause);
      return;
    }
    console.error(`[Staging] ${bundle.senderJid} failed after ${attempt} attempt(s):`, error?.message || error);
  });
}

function listingRetryDelaySeconds(attempt) {
  return Math.min(3_600, 30 * (2 ** Math.max(0, attempt - 1))) + Math.floor(Math.random() * 15);
}

async function processClaimedListingJob(job) {
  const payload = job?.payload && typeof job.payload === 'object' ? job.payload : {};
  const bundle = {
    groupJid: job.group_jid,
    senderJid: job.sender_jid,
    senderPhone: job.sender_phone || null,
    senderName: cleanSenderName(payload.sender_name),
    messageIds: Array.isArray(job.message_ids) ? job.message_ids : [],
    sourceKey: job.dedupe_key,
    text: String(payload.text || ''),
    audioTranscript: String(payload.audio_transcript || ''),
    media: Array.isArray(payload.media) ? payload.media : [],
  };

  try {
    const outcome = await processListing(bundle, activeSocket);
    await api.finishListingJob({
      jobId: job.id,
      lockToken: job.lock_token,
      state: outcome?.state === 'needs_price' ? 'needs_price' : 'completed',
      result: { message: outcome?.message || 'Listing handled.', item_count: outcome?.itemCount || 0 },
    });
  } catch (error) {
    const attempts = Number(job.attempts || 1);
    const terminal = attempts >= Number(job.max_attempts || 5);
    await api.finishListingJob({
      jobId: job.id,
      lockToken: job.lock_token,
      state: terminal ? 'failed' : 'retry',
      error: error?.message || String(error),
      retryInSeconds: listingRetryDelaySeconds(attempts),
      result: { message: terminal ? 'Worker retry limit reached.' : 'Worker failed; retry scheduled.' },
    }).catch(finishError => {
      console.warn(`[Queue] Could not mark job ${job?.id || ''} as ${terminal ? 'failed' : 'retry'}:`, finishError?.message || finishError);
    });
    console.error(`[Queue] Job ${job?.id || ''} failed:`, error?.message || error);
  }
}

async function pumpListingJobs() {
  if (!whatsappConnected || !activeSocket || listingClaimInFlight) return false;
  listingClaimInFlight = true;
  let hadWork = false;
  try {
    while (listingWorkersActive < listingWorkerConcurrency) {
      const claimed = await api.claimListingJobs({ workerId: queueWorkerId, limit: 1, leaseSeconds: 900 });
      const job = Array.isArray(claimed?.jobs) ? claimed.jobs[0] : null;
      if (!job) break;
      hadWork = true;
      listingWorkersActive += 1;
      void processClaimedListingJob(job).finally(() => {
        listingWorkersActive -= 1;
        wakeQueuePump();
      });
    }
  } catch (error) {
    console.warn('[Queue] Could not claim listing jobs:', error?.message || error);
  } finally {
    listingClaimInFlight = false;
  }
  return hadWork;
}

// Only ever one job-check loop. A wake-up during a check asks for another check
// right after it instead of starting a second loop (BUYSELL's Bot 2 once ran
// ~85 checks a minute from stacked loops and blew its Supabase log allowance).
let listingPollRunning = false;
let listingPollRequested = false;

function scheduleQueuePoll(delayMs) {
  if (listingQueuePollTimer) clearTimeout(listingQueuePollTimer);
  listingQueuePollTimer = setTimeout(runQueuePollStep, delayMs);
}

function wakeQueuePump() {
  currentPollIntervalMs = activePollMs;
  if (listingPollRunning) {
    listingPollRequested = true;
    return;
  }
  scheduleQueuePoll(50);
}

async function runQueuePollStep() {
  listingQueuePollTimer = null;
  if (listingPollRunning) return;
  listingPollRunning = true;
  listingPollRequested = false;
  let hadWork = false;
  try {
    hadWork = await pumpListingJobs();
  } finally {
    listingPollRunning = false;
  }
  currentPollIntervalMs = hadWork || listingPollRequested
    ? activePollMs
    : Math.min(idlePollMs, Math.round(currentPollIntervalMs * 1.5));
  scheduleQueuePoll(listingPollRequested ? 50 : currentPollIntervalMs);
  listingPollRequested = false;
}

function startListingQueuePolling() {
  if (listingQueuePollTimer || listingPollRunning) return;
  scheduleQueuePoll(0);
}

function recentCandidates(key) {
  return recentUncaptionedMedia.get(key) || [];
}

function retainUncaptionedCandidate(key, bundle) {
  const candidate = {
    media: [...bundle.media],
    messageIds: [...bundle.messageIds],
    sourceKey: bundleSourceKey(bundle),
    expiresTimer: null,
  };
  const candidates = recentCandidates(key);
  candidates.push(candidate);
  recentUncaptionedMedia.set(key, candidates);
  candidate.expiresTimer = setTimeout(() => {
    const remaining = recentCandidates(key).filter(entry => entry !== candidate);
    if (remaining.length) recentUncaptionedMedia.set(key, remaining);
    else recentUncaptionedMedia.delete(key);
  }, priceFollowUpWindowMs);
  return candidate;
}

function takeLatestUncaptionedCandidate(key) {
  const candidates = recentCandidates(key);
  const candidate = candidates.pop() || null;
  if (candidates.length) recentUncaptionedMedia.set(key, candidates);
  else recentUncaptionedMedia.delete(key);
  if (candidate?.expiresTimer) clearTimeout(candidate.expiresTimer);
  return candidate;
}

function retainPendingTextCandidate(key, bundle) {
  const candidate = {
    bundle: { ...bundle, texts: [...bundle.texts], messageIds: [...bundle.messageIds] },
    expiresTimer: null,
  };
  recentPendingTexts.set(key, candidate);
  candidate.expiresTimer = setTimeout(() => {
    if (recentPendingTexts.get(key) === candidate) {
      recentPendingTexts.delete(key);
      console.info(`[Queue] Staging text-only post from ${bundle.senderJid} (no photos within 30s).`);
      queueBundleForStaging({ ...bundle, text: bundle.texts.join('\n').trim(), sourceKey: bundleSourceKey(bundle) });
    }
  }, 30_000);
  return candidate;
}

function takePendingTextCandidate(key) {
  const candidate = recentPendingTexts.get(key);
  if (!candidate) return null;
  recentPendingTexts.delete(key);
  if (candidate.expiresTimer) clearTimeout(candidate.expiresTimer);
  return candidate.bundle;
}

function flushBundle(bundle) {
  const key = `${bundle.groupJid}:${bundle.senderJid}`;
  const combinedText = bundle.texts.join('\n').trim();

  // Photos with no text: wait 45s for the rent/description. The album stays
  // available for a later description for WHATSAPP_PRICE_FOLLOWUP_WINDOW_MS,
  // which re-queues the same job (a "needs_price" job then gets its rent).
  if (!combinedText) {
    if (bundle.media.length > 0) {
      console.info(`[Buffer] ${bundle.senderJid} posted ${bundle.media.length} photo/video(s) with no text. Waiting 45s for the details...`);
      const candidate = retainUncaptionedCandidate(key, bundle);
      setTimeout(() => {
        if (!recentCandidates(key).includes(candidate)) return;
        console.info(`[Scan] Queueing photos from ${bundle.senderJid} for Vision.`);
        queueBundleForStaging({ ...bundle, text: '', sourceKey: bundleSourceKey(bundle) });
      }, 45_000);
    }
    return;
  }

  // Text with no photos: wait up to 30s for the agent to send them.
  if (bundle.media.length === 0) {
    console.info(`[Buffer] ${bundle.senderJid} posted listing text with no photos. Waiting 30s for them...`);
    retainPendingTextCandidate(key, bundle);
    return;
  }

  queueBundleForStaging({ ...bundle, text: combinedText, sourceKey: bundleSourceKey(bundle) });
}

function queueListingItem({ groupJid, senderJid, senderName, messageId, details, text }) {
  const key = `${groupJid}:${senderJid}`;
  const cleanText = String(text || '').trim();
  let bundle = pendingBundles.get(key);
  const latestCandidate = recentCandidates(key).at(-1);
  const mediaContext = Boolean(details || bundle?.media.length || latestCandidate?.media.length);
  const msgHasPrice = hasPriceInText(cleanText, { mediaContext });

  // A second priced message while a priced bundle is open is a new listing.
  const bundleHasPrice = bundle && bundle.texts.some(entry => hasPriceInText(entry, { mediaContext: Boolean(bundle.media.length) }));
  if (bundle && bundleHasPrice && msgHasPrice) {
    clearTimeout(bundle.timer);
    pendingBundles.delete(key);
    flushBundle(bundle);
    bundle = null;
  }

  if (!bundle) {
    bundle = { groupJid, senderJid, senderName: '', texts: [], media: [], messageIds: [], sourceKey: null, timer: null };
    pendingBundles.set(key, bundle);
  }
  if (senderName) bundle.senderName = senderName;

  // Photos arriving after a text: merge that waiting text in.
  if (details) {
    const pendingText = takePendingTextCandidate(key);
    if (pendingText) {
      for (const entry of pendingText.texts) if (!bundle.texts.includes(entry)) bundle.texts.push(entry);
      for (const id of pendingText.messageIds) if (!bundle.messageIds.includes(id)) bundle.messageIds.push(id);
      if (!bundle.sourceKey && pendingText.sourceKey) bundle.sourceKey = pendingText.sourceKey;
    }
  }

  // Text arriving after uncaptioned photos: merge that album in.
  if (cleanText && latestCandidate) {
    const cached = takeLatestUncaptionedCandidate(key);
    if (cached) {
      bundle.media.push(...cached.media);
      bundle.messageIds.push(...cached.messageIds);
      bundle.sourceKey = cached.sourceKey;
    }
  }

  if (messageId && !bundle.messageIds.includes(messageId)) bundle.messageIds.push(messageId);
  if (details) {
    bundle.media.push(details);
    if (!bundle.sourceKey && messageId) bundle.sourceKey = sourceId(groupJid, senderJid, [messageId], 0);
  }
  if (cleanText && !bundle.texts.includes(cleanText)) bundle.texts.push(cleanText);

  if (bundle.timer) clearTimeout(bundle.timer);
  const hasBoth = bundle.media.length > 0 && bundle.texts.length > 0;
  bundle.timer = setTimeout(() => {
    pendingBundles.delete(key);
    flushBundle(bundle);
  }, hasBoth && msgHasPrice ? 2_500 : bundleWindowMs);
}

// One reply per agent per 10 seconds for LINK/HELP, so a loop of messages
// cannot make the bot spam.
const lastReplyAt = new Map();

async function handleAgentCommand(sock, remoteJid, senderPhone, command) {
  const now = Date.now();
  if ((command === 'link' || command === 'help') && now - (lastReplyAt.get(remoteJid) || 0) < 10_000) return;
  lastReplyAt.set(remoteJid, now);
  try {
    if (command === 'help') {
      await sendHelp(sock, remoteJid, process.env.PUBLIC_SITE_URL);
    } else if (command === 'link') {
      const catalog = await api.agentCatalogLink({ senderJid: remoteJid, senderPhone });
      await sendCatalogLink(sock, remoteJid, catalog, process.env.PUBLIC_SITE_URL);
    } else {
      const result = await api.agentCommand({ senderJid: remoteJid, senderPhone, command });
      await sendCommandResult(sock, remoteJid, command, result);
    }
  } catch (error) {
    console.error('[Agent command]', error?.message || error);
    await sock.sendMessage(remoteJid, { text: 'I could not do that right now. Please try again shortly.' }).catch(() => {});
  }
}

async function downloadIncomingMedia(message) {
  return retryOperation(async () => {
    try {
      return await downloadMediaMessage({ message: unwrapMessage(message) }, 'buffer', {}, { logger: pino({ level: 'silent' }) });
    } catch {
      return downloadMediaMessage(message, 'buffer', {}, { logger: pino({ level: 'silent' }) });
    }
  }, 'WhatsApp media download');
}

async function processQueuedIncomingMessage({ sock, message, remoteJid, senderJid, senderName, details, text, intakeAttempts = 0 }) {
  await refreshTargetGroups();
  if (!targetGroups.has(remoteJid)) {
    if (!reportedUnapprovedGroups.has(remoteJid)) {
      reportedUnapprovedGroups.add(remoteJid);
      console.info(`[Groups] Ignoring ${remoteJid}: not switched on in admin.html → WhatsApp.`);
    }
    return;
  }

  let mediaBuffer = null;
  if (details) {
    const limit = maxMediaBytes(details.kind);
    const limitName = details.kind === 'video' && limit > maxMediaBytes('image') ? 'MAX_VIDEO_BYTES' : 'MAX_MEDIA_BYTES';
    if (details.fileLength && details.fileLength > limit) {
      console.warn(`[Media skip] ${senderJid} sent a ${details.kind} of ${(details.fileLength / 1024 / 1024).toFixed(2)}MB (over ${limitName}).`);
    } else {
      try {
        mediaBuffer = await downloadIncomingMedia(message);
        if (mediaBuffer && mediaBuffer.length > limit) {
          console.warn(`[Media skip] ${details.kind} from ${senderJid} is ${(mediaBuffer.length / 1024 / 1024).toFixed(2)}MB (over ${limitName}).`);
          mediaBuffer = null;
        } else if (mediaBuffer && details.kind === 'image') {
          mediaBuffer = await compressImageBuffer(mediaBuffer);
        }
      } catch (error) {
        console.error('[Media download]', error?.message || error);
        if (intakeAttempts < 4) {
          const pause = Math.min(60_000, 2_000 * (2 ** intakeAttempts) + Math.floor(Math.random() * 500));
          console.warn(`[Intake] Retrying the media download for ${senderJid} in ${Math.ceil(pause / 1000)}s.`);
          setTimeout(() => {
            void mediaIntakeQueue.enqueue(`${remoteJid}:${senderJid}`, () => processQueuedIncomingMessage({
              sock, message, remoteJid, senderJid, senderName, details, text, intakeAttempts: intakeAttempts + 1,
            })).catch(() => {});
          }, pause);
        }
        // The retry above brings the photo; carry on with the text only if it stands alone.
        if (!(text && looksLikeListingPost(text, false))) return;
        details = null;
      }
    }
  }

  const itemDetails = mediaBuffer ? {
    buffer: mediaBuffer,
    kind: details.kind,
    mimeType: details.media?.mimetype || '',
    previewBuffer: details.previewBuffer || null,
  } : null;

  // Ordinary chat never becomes a job. Media always may (flyers, videos), and
  // a plain follow-up is kept when photos or listing text are waiting for it.
  const key = `${remoteJid}:${senderJid}`;
  const hasRecentAlbum = recentCandidates(key).length > 0;
  const hasPendingText = recentPendingTexts.has(key);
  if (!itemDetails && !hasRecentAlbum && !hasPendingText && !looksLikeListingPost(text, false)) return;

  queueListingItem({ groupJid: remoteJid, senderJid, senderName, messageId: message.key?.id, details: itemDetails, text });
}

function onMessage(sock, message) {
  const remoteJid = message?.key?.remoteJid;
  if (!remoteJid) return;
  const isFromMe = Boolean(message?.key?.fromMe);
  const text = messageText(message);

  // Direct messages: only the agent commands get a reply.
  if (remoteJid.endsWith('@s.whatsapp.net') || remoteJid.endsWith('@lid')) {
    if (isFromMe) return;
    const command = commandFromText(text);
    if (!command) return;
    const senderPhone = phoneFromJid(remoteJid) || phoneFromJid(message?.key?.senderPn) || null;
    void mediaIntakeQueue.enqueue(`command:${remoteJid}`, () => handleAgentCommand(sock, remoteJid, senderPhone, command)).catch(() => {});
    return;
  }

  if (!remoteJid.endsWith('@g.us')) return;
  const myPhone = sock?.user?.id ? sock.user.id.split(':')[0] : '';
  const myJid = myPhone ? `${myPhone}@s.whatsapp.net` : '';
  const senderJid = isFromMe ? (myJid || message?.key?.participant || remoteJid) : (message?.key?.participant || remoteJid);
  agentPhones.rememberMessage(message, senderJid);
  const details = mediaDetails(message);
  const senderName = cleanSenderName(message?.pushName);

  void mediaIntakeQueue.enqueue(`${remoteJid}:${senderJid}`, () => processQueuedIncomingMessage({
    sock, message, remoteJid, senderJid, senderName, details, text,
  })).catch(() => {});
}

async function startCollector() {
  if (collectorIsStarting) return;
  if (activeSocket && whatsappConnected) return;
  collectorIsStarting = true;

  try {
    if (activeSocket) {
      safeCloseSocket(activeSocket);
      activeSocket = null;
    }
    await refreshTargetGroups(true);

    if (!existsSync(sessionDir)) mkdirSync(sessionDir, { recursive: true });
    if (!process.env.SESSION_DIR && authStoreMode() === 'file' && !warnedAboutSessionStorage) {
      warnedAboutSessionStorage = true;
      console.warn('[Session] Using a local session folder. On Render, set WHATSAPP_AUTH_STORE=supabase so restarts do not unlink the bot.');
    }

    let auth = await openAuthState({ api, sessionDir });
    // Phone-number linking needs clean keys: an unfinished earlier attempt is
    // cleared, unless its code was issued moments ago and may be being typed.
    if (PAIRING_METHOD === 'code' && !auth.state.creds.registered && (auth.state.creds.me || auth.state.creds.pairingCode)) {
      if (canReuseActivePairingCode()) {
        console.info('[Session] Keeping the active link code across a short reconnect.');
      } else {
        console.warn('[Session] Clearing an unfinished linking attempt so the new code uses fresh keys.');
        await auth.clear();
        auth = await openAuthState({ api, sessionDir });
      }
    }
    activeAuth = auth;
    console.info(`[Session] WhatsApp session stored in ${auth.description}.`);
    const { state, saveCreds } = auth;

    const waWebVersion = await resolveWaWebVersion();
    const sock = makeWASocket({
      version: waWebVersion,
      // BAILEYS_LOG_LEVEL=error shows connection/message errors while diagnosing.
      logger: pino({ level: process.env.BAILEYS_LOG_LEVEL || 'silent' }),
      auth: state,
      browser: Browsers.macOS('Chrome'),
      markOnlineOnConnect: true,
      syncFullHistory: false,
      // The bot only reads new posts. History sync also starts a full app state
      // sync that holds up every incoming message (scripts/patch-baileys-message-ack.js).
      shouldSyncHistoryMessage: () => false,
      connectTimeoutMs: 60_000,
      defaultQueryTimeoutMs: 60_000,
      keepAliveIntervalMs: 25_000,
      retryRequestDelayMs: 5_000,
      msgRetryCounterCache: messageRetryCounterCache,
      // Also called with no JID for "peer_msg" receipts; throwing there skipped
      // the acknowledgement and WhatsApp closed the stream ("Stream Errored (ack)").
      shouldIgnoreJid: (jid) => typeof jid === 'string' && (jid.endsWith('@broadcast') || jid.endsWith('@newsletter')),
      getMessage: async (key) => messageStore.get(key.id)?.message || undefined,
    });
    activeSocket = sock;
    acknowledgeStatusUpdates(sock, 'DOMA bot');
    let credsSavePromise = Promise.resolve();
    let pairingCodeRequestedOnSocket = false;
    const pairingCodeToReuse = canReuseActivePairingCode() ? activePairingCodeRaw : null;
    sock.ev.on('creds.update', () => {
      // The post-pairing restart can follow the credential update at once;
      // serialize saves so the next socket always sees the new keys.
      credsSavePromise = credsSavePromise
        .then(() => saveCreds())
        .catch(error => console.error('[Session] Could not save the WhatsApp credentials:', error?.message || error));
    });

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      // Baileys emits a QR reference even for phone-number linking; it means the
      // socket is ready. A code requested before that can show on the phone and
      // still be refused.
      if (qr && PAIRING_METHOD === 'code' && !state.creds.registered && !pairingCodeRequestedOnSocket) {
        pairingCodeRequestedOnSocket = true;
        pairingCodeRequestAttempts = 0;
        schedulePairingCodeRequest(sock, pairingCodeToReuse ? 'short reconnect' : 'new link', 0, pairingCodeToReuse);
      }
      if (qr && PAIRING_METHOD === 'qr') {
        if (!latestQr) console.log('[DOMA bot] Not linked yet. Open /pair on this service and scan the QR code from WhatsApp → Linked devices → Link a device.');
        latestQr = qr;
        latestQrAt = Date.now();
      }
      if (connection === 'open') {
        if (!state.creds.registered) {
          // A QR link. Baileys only marks phone-code links as registered, and an
          // unregistered session counts as unlinked, so mark it now. A QR code
          // links whoever scans it: refuse any account but WHATSAPP_PHONE_NUMBER.
          const linkedNumber = String(sock?.user?.id || '').split(':')[0];
          if (expectedPhone && linkedNumber && linkedNumber !== expectedPhone) {
            console.error(`[Session] The QR code was scanned by +${linkedNumber}, not the bot's number +${expectedPhone}. Unlinking that account.`);
            await sock.logout().catch(() => {});
            return;
          }
          state.creds.registered = true;
          credsSavePromise = credsSavePromise
            .then(() => saveCreds())
            .catch(error => console.error('[Session] Could not save the WhatsApp credentials:', error?.message || error));
          console.info(`[Session] Linked to +${linkedNumber}.`);
        }
        latestQr = null;
        latestQrAt = null;
        forgetPairingCode();
        latestPairingError = null;
        whatsappConnected = true;
        reconnectAttempts = 0;
        console.log(`DOMA WhatsApp bot is connected as +${sock?.user?.id?.split(':')[0] || '?'} (photos → ${mediaBackends().image}, videos → ${mediaBackends().video}).`);
        sock.sendPresenceUpdate('available').catch(() => {});
        startKeepAlive(sock);
        startListingQueuePolling();
        setTimeout(() => {
          if (activeSocket === sock && whatsappConnected) void reportGroups(sock).then(() => refreshTargetGroups(true));
        }, 10_000);
      }
      if (connection === 'close') {
        await credsSavePromise;
        whatsappConnected = false;
        clearPairingCodeRequestTimer();
        stopKeepAlive();
        const code = lastDisconnect?.error?.output?.statusCode;
        console.warn(`[DOMA bot] WhatsApp connection closed (code: ${code ?? 'unknown'}, reason: ${lastDisconnect?.error?.message || 'unknown'}).`);
        const streamError = lastDisconnect?.error?.data;
        if (streamError?.tag === 'stream:error') {
          const detail = (Array.isArray(streamError.content) ? streamError.content : [])
            .map(child => `<${child?.tag} ${JSON.stringify(child?.attrs || {})}>`)
            .join(' ');
          console.warn(`[DOMA bot] WhatsApp stream error detail: ${JSON.stringify(streamError.attrs || {})} ${detail}`.trim());
        }

        if (activeSocket === sock) activeSocket = null;
        safeCloseSocket(sock);

        if (code === DisconnectReason.loggedOut) {
          console.warn('[Session] The bot was unlinked. Clearing the stored session; open /pair to link it again.');
          forgetPairingCode();
          try { await auth.clear(); } catch (error) { console.error('[Session] Could not clear the stored session:', error?.message || error); }
          reconnectAttempts = 0;
          scheduleReconnect(false);
        } else if (code === DisconnectReason.restartRequired) {
          scheduleReconnect(true);
        } else if (code === DisconnectReason.connectionReplaced) {
          // Another copy took over this session (usually a deploy's new copy).
          // Reconnecting at once makes them fight until WhatsApp logs the device out.
          console.warn('[DOMA bot] Another copy of the bot took over the connection. Reconnecting in 3 minutes.');
          scheduleReconnect(false, 3 * 60_000);
        } else if (!state.creds.registered && code === DisconnectReason.timedOut) {
          // Still waiting to be linked: WhatsApp ends each pairing window after about a minute.
          reconnectAttempts = 0;
          scheduleReconnect(false, 3_000);
        } else {
          reconnectAttempts++;
          scheduleReconnect(false);
        }
      }
    });

    sock.ev.on('groups.upsert', () => {
      // The bot was added to a group: list it in admin.html straight away.
      if (activeSocket === sock && whatsappConnected) void reportGroups(sock);
    });

    sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return;
      for (const message of messages) {
        saveMessage(message);
        // Accept the event at once; downloads, AI and imports run in their own queues.
        onMessage(sock, message);
      }
    });
  } finally {
    collectorIsStarting = false;
  }
}

function sendJson(req, res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function pairPassword() {
  return String(process.env.PAIR_PAGE_PASSWORD || '').trim();
}

// With PAIR_PAGE_PASSWORD set, /pair and its buttons need it (any user name).
function pairAuthorized(req) {
  const password = pairPassword();
  return !password || pairPasswordMatches(req.headers.authorization, password);
}

function askForPairPassword(res) {
  res.writeHead(401, {
    'Content-Type': 'text/plain; charset=utf-8',
    'WWW-Authenticate': 'Basic realm="DOMA bot pairing", charset="UTF-8"',
    'Cache-Control': 'no-store',
  });
  res.end('Sign in with the PAIR_PAGE_PASSWORD set for this service (any user name).');
}

function pairCodeAgeSeconds() {
  return pairingCodeGeneratedAt ? Math.round((Date.now() - pairingCodeGeneratedAt) / 1000) : null;
}

function renderPairShell(res, body, refreshSeconds, script = '') {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
${refreshSeconds ? `<meta http-equiv="refresh" content="${refreshSeconds}">` : ''}<title>Link DOMA bot</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a0a;color:#f5f5f5;font-family:system-ui,sans-serif;text-align:center}main{max-width:520px;padding:24px}h1{color:#ffd000}svg{width:min(80vw,380px);height:auto;border-radius:12px}p{line-height:1.5}.small{color:#a3a3a3;font-size:14px}
.code{font:900 40px/1.2 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:6px;color:#ffd000;background:#141414;border:2px dashed #ffd000;border-radius:14px;padding:18px 12px;margin:18px 0 8px}
ol{text-align:left;line-height:1.7;background:#141414;border-radius:12px;padding:14px 18px 14px 36px}
button{font:600 14px system-ui,sans-serif;border:0;border-radius:8px;padding:10px 16px;cursor:pointer;background:#ffd000;color:#0a0a0a}button.ghost{background:#262626;color:#f5f5f5}
form{margin:10px 0}.warn{background:#3b0d0d;border:1px solid #7f1d1d;color:#fca5a5;border-radius:10px;padding:10px 14px;font-size:14px;text-align:left}</style>
</head><body><main>${body}</main>${script}</body></html>`);
}

function pairPage(req, res) {
  if (!pairAuthorized(req)) {
    askForPairPassword(res);
    return;
  }
  if (whatsappConnected) {
    renderPairShell(res, `<h1>DOMA bot is connected ✓</h1><p>Linked to +${String(activeSocket?.user?.id || botPhone).split(':')[0]}.</p><p class="small">Switch groups on in DOMA's admin page → WhatsApp.</p>`, 30);
    return;
  }

  if (PAIRING_METHOD === 'qr') {
    // A QR code links whichever account scans it, so it is only shown behind a password.
    if (!pairPassword()) {
      renderPairShell(res, '<h1>Link the DOMA bot to WhatsApp</h1><p>To show the QR code here, add a <b>PAIR_PAGE_PASSWORD</b> setting to this service, then open this page again and sign in with it (any user name).</p>', 0);
      return;
    }
    const qrFresh = Boolean(latestQr && Date.now() - latestQrAt < QR_FRESH_MS);
    renderPairShell(res, qrFresh
      ? `<h1>Link the DOMA bot to WhatsApp</h1>${qrSvg(latestQr)}
<p>On the bot's phone (+${botPhone}), go to <b>Settings → Linked devices → Link a device</b> and scan this code.</p>
<p class="small">The code changes every 20 seconds or so, and this page follows it. A scan from another account is refused.</p>`
      : '<h1>Link the DOMA bot to WhatsApp</h1><p>Getting a QR code from WhatsApp…</p>', 5);
    return;
  }

  // Phone-number code. A code only links the phone it was issued for, so it is
  // safe to show; the buttons still need the password when one is set.
  const age = pairCodeAgeSeconds();
  const expired = age !== null && age * 1000 >= PAIRING_CODE_LIFETIME_MS;
  const remaining = age === null ? 60 : Math.max(0, 60 - age);
  const code = latestPairingCode;
  const body = `<h1>Link the DOMA bot to WhatsApp</h1>
<p>Bot number: <b>+${botPhone}</b></p>
<div class="code" id="code">${code || '…'}</div>
<p class="small">${code ? (expired ? '<b style="color:#fca5a5">This code has expired.</b> Get a new one below.' : `Valid for about <b>${remaining}s</b>. This page follows the code as it changes.`) : 'Asking WhatsApp for a code…'}</p>
${code && !expired ? `<button type="button" class="ghost" onclick="navigator.clipboard.writeText('${activePairingCodeRaw}');this.textContent='Copied ✓'">Copy code</button>` : ''}
${latestPairingError ? `<p class="warn"><b>WhatsApp said:</b> ${String(latestPairingError).replace(/[<>&]/g, '')}</p>` : ''}
<ol>
  <li>On the phone with WhatsApp for <b>+${botPhone}</b>, open <b>Settings</b> (or ⋮) → <b>Linked devices</b>.</li>
  <li>Tap <b>Link a device</b>. If it says you have too many devices, unlink an old one first.</li>
  <li>Tap <b>Link with phone number instead</b> at the bottom.</li>
  <li>Type the code above.</li>
</ol>
<form method="post" action="/pair/new-code"><button type="submit">Get a new code</button></form>
<p class="small">Use it only when the code has expired or WhatsApp refused it.</p>
<form method="post" action="/pair/reset"><button type="submit" class="ghost">Start linking again with fresh keys</button></form>
<p class="small">Last resort, after several refused codes. If codes keep failing ("Couldn't link device"), set WHATSAPP_PAIRING_METHOD=qr and link by QR code instead.</p>`;
  const snapshot = JSON.stringify({ code: code || null, error: latestPairingError || null });
  renderPairShell(res, body, 15, `<script>
const shown = ${snapshot};
setInterval(() => fetch('/pair/status', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(s => {
  if (s && (s.connected || s.code !== shown.code || s.error !== shown.error)) location.reload();
}).catch(() => {}), 2500);
</script>`);
}

function redirectToPair(res) {
  res.writeHead(303, { Location: '/pair', 'Cache-Control': 'no-store' });
  res.end();
}

// "Get a new code": asks WhatsApp again on the current connection, keeping its keys.
async function handleNewPairingCode(req, res) {
  if (!pairAuthorized(req)) return askForPairPassword(res);
  if (PAIRING_METHOD === 'code' && !whatsappConnected && activeSocket) {
    pairingCodeRequestAttempts = 0;
    await requestPairingCode(activeSocket, 'requested on /pair');
  }
  redirectToPair(res);
}

// "Start again": wipes an unfinished link and reconnects with fresh keys.
// Never touches a linked session, even while it is briefly reconnecting.
async function handlePairingReset(req, res) {
  if (!pairAuthorized(req)) return askForPairPassword(res);
  if (whatsappConnected || activeAuth?.state?.creds?.registered) {
    renderPairShell(res, '<h1>The bot is already linked</h1><p>To link it again, unlink it from the phone first (Linked devices); the bot then starts over by itself.</p><p><a href="/pair" style="color:#ffd000">Back</a></p>', 0);
    return;
  }
  console.warn('[Pairing] Starting linking again with fresh keys (requested on /pair).');
  stopKeepAlive();
  forgetPairingCode();
  latestPairingError = null;
  pairingCodeRequestAttempts = 0;
  if (activeSocket) {
    safeCloseSocket(activeSocket);
    activeSocket = null;
  }
  try {
    const auth = activeAuth || await openAuthState({ api, sessionDir });
    await auth.clear();
  } catch (error) {
    console.error('[Pairing] Could not clear the unfinished session:', error?.message || error);
  }
  reconnectAttempts = 0;
  scheduleReconnect(true);
  redirectToPair(res);
}

const port = process.env.PORT || null;
if (port) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/pair' || (url.pathname === '/' && req.headers.accept?.includes('text/html'))) {
      pairPage(req, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/pair/new-code') {
      void handleNewPairingCode(req, res);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/pair/reset') {
      void handlePairingReset(req, res);
      return;
    }
    if (url.pathname === '/pair/status') {
      const authorized = pairAuthorized(req);
      const age = pairCodeAgeSeconds();
      sendJson(req, res, 200, {
        connected: whatsappConnected,
        method: PAIRING_METHOD,
        // The QR code itself is only on the password-protected /pair page.
        qr_ready: PAIRING_METHOD === 'qr' && Boolean(latestQr && Date.now() - latestQrAt < QR_FRESH_MS),
        code: authorized ? latestPairingCode : undefined,
        code_age_seconds: age,
        code_expired: age !== null && age * 1000 >= PAIRING_CODE_LIFETIME_MS,
        error: authorized ? latestPairingError : undefined,
      });
      return;
    }
    sendJson(req, res, 200, {
      status: 'ok',
      service: 'doma-whatsapp-bot',
      whatsapp_connected: whatsappConnected,
      bot_number: `+${botPhone}`,
      pairing_method: PAIRING_METHOD,
      reconnect_attempts: reconnectAttempts,
      groups_approved: targetGroups.size,
      media_backends: mediaBackends(),
      ai_enabled: Boolean(process.env.GROQ_API_KEY),
      poll_interval_ms: currentPollIntervalMs,
      max_media_bytes: { image: maxMediaBytes('image'), video: maxMediaBytes('video') },
      queue: {
        media_intake: mediaIntakeQueue.snapshot,
        listing_staging: listingStagingQueue.snapshot,
        listing_workers_active: listingWorkersActive,
        listing_worker_concurrency: listingWorkerConcurrency,
      },
      uptime: Math.round(process.uptime()),
    });
  });
  server.listen(port, () => console.info(`[HTTP] Health check on port ${port}; link WhatsApp at /pair.`));
}

// Keeps a free Render service awake (it sleeps after 15 idle minutes).
const selfPingUrl = process.env.SELF_PING_URL || process.env.RENDER_EXTERNAL_URL || null;
if (selfPingUrl) {
  console.info(`[SelfPing] Pinging ${selfPingUrl} every 12 minutes to stay awake.`);
  setInterval(() => { fetch(selfPingUrl).catch(() => {}); }, 12 * 60_000);
}

startCollector().catch(error => {
  console.error('[DOMA bot] First start failed:', error?.message || error);
  scheduleReconnect(false);
});
