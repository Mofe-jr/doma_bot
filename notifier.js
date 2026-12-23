// WhatsApp messages the bot sends to agents: a confirmation after their post
// becomes a DOMA listing, and replies to RENTED / DELETE / LINK / HELP.

function agentJid(senderJid) {
  return String(senderJid || '').includes('@') ? senderJid : `${senderJid}@s.whatsapp.net`;
}

function siteUrlFrom(publicSiteUrl) {
  return String(publicSiteUrl || process.env.PUBLIC_SITE_URL || '').replace(/\/+$/, '');
}

export function money(value) {
  return `₦${Number(value || 0).toLocaleString('en-NG')}`;
}

/** "₦250,000/year" from what the Edge Function returned (or the parsed item). */
export function rentLabel(listing, item) {
  const formatted = listing?.price_formatted || money(listing?.price ?? item?.price);
  return `${formatted}${listing?.period ?? ''}`;
}

// The agent's one link: every listing DOMA took from them, where they can
// edit, mark rented or remove each one.
export function catalogLink(catalog, siteUrl) {
  const token = String(catalog?.catalog_token || '');
  if (token && siteUrl) return `${siteUrl}/manage.html?catalog=${encodeURIComponent(token)}`;
  return String(catalog?.catalog_url || '');
}

function manageLink(siteUrl, entry) {
  const id = entry?.listing?.listing_id;
  return siteUrl && id && entry?.manageToken
    ? `${siteUrl}/manage.html?listing=${encodeURIComponent(id)}&token=${encodeURIComponent(entry.manageToken)}`
    : '';
}

function catalogLines(url) {
  return [
    '🗂️ *See and manage all your DOMA listings (edit, mark rented, remove):*',
    url,
    '_It is the same link every time, so you can save it._',
  ];
}

const COMMAND_HINT = 'Reply *RENTED* when your latest listing is taken, *DELETE* to remove it, or *LINK* for your listings link.';

async function deliver(sock, target, text, pauseMs, label) {
  try {
    await sock.sendPresenceUpdate('composing', target);
    await new Promise(resolve => setTimeout(resolve, pauseMs));
    await sock.sendPresenceUpdate('paused', target);
    await sock.sendMessage(target, { text });
  } catch (error) {
    console.error(`[${label}]`, error?.message || error);
  }
}

function verifyLine(entries, siteUrl) {
  if (!siteUrl || entries.some(entry => entry.listing?.agent_verified)) return [];
  return ['', `✅ Get a *Verified agent* badge on your listings: ${siteUrl}/agent-portal.html`];
}

/** One message for everything taken from one post (one or several properties). */
export async function sendAgentConfirmation(sock, { senderJid, listings, catalog, publicSiteUrl }) {
  if (!listings?.length) return;
  const siteUrl = siteUrlFrom(publicSiteUrl);
  const catalogUrl = catalogLink(catalog, siteUrl);
  const single = listings.length === 1;

  const lines = single
    ? [
      '🏠 *DOMA received your listing*',
      '',
      `📍 *${listings[0].listing?.title || listings[0].title || 'Your property'}*`,
      `💰 ${rentLabel(listings[0].listing, listings[0].item)}`,
    ]
    : [
      `🏠 *DOMA received ${listings.length} of your listings*`,
      '',
      ...listings.map((entry, index) => {
        const own = catalogUrl ? '' : manageLink(siteUrl, entry);
        return `${index + 1}. *${entry.listing?.title || entry.title || `Property ${index + 1}`}* — ${rentLabel(entry.listing, entry.item)}${own ? `\n   ⚙️ ${own}` : ''}`;
      }),
    ];

  lines.push('', single
    ? 'It will appear on DOMA after a quick review by our team.'
    : 'They will appear on DOMA after a quick review by our team.');

  if (catalogUrl) {
    lines.push('', ...catalogLines(catalogUrl));
  } else if (single) {
    const own = manageLink(siteUrl, listings[0]);
    if (own) lines.push('', `⚙️ *Manage it (edit, mark rented, remove):*\n${own}`);
  }
  lines.push(...verifyLine(listings, siteUrl), '', COMMAND_HINT);
  await deliver(sock, agentJid(senderJid), lines.join('\n'), single ? 800 : 1000, 'Agent notification');
}

export async function sendCommandResult(sock, senderJid, command, result) {
  const title = result?.listing?.title ? `*${result.listing.title}*` : 'your latest listing';
  const text = !result?.found
    ? 'I could not find an open DOMA listing from this WhatsApp number.'
    : command === 'rented'
      ? `✅ Marked ${title} as rented and took it off DOMA. Congratulations!`
      : `✅ Removed ${title} from DOMA.`;
  await sock.sendMessage(agentJid(senderJid), { text }).catch(error => console.error('[Command reply]', error?.message || error));
}

export async function sendCatalogLink(sock, senderJid, catalog, publicSiteUrl) {
  const url = catalogLink(catalog, siteUrlFrom(publicSiteUrl));
  const text = !url || !Number(catalog?.listing_count)
    ? 'You have no DOMA listings from this number yet. Post your property (photos, rent and location) in a DOMA WhatsApp group and I will list it for you.'
    : [...catalogLines(url), '', COMMAND_HINT].join('\n');
  await sock.sendMessage(agentJid(senderJid), { text }).catch(error => console.error('[Catalog link reply]', error?.message || error));
}

export async function sendHelp(sock, senderJid, publicSiteUrl) {
  const siteUrl = siteUrlFrom(publicSiteUrl);
  const text = [
    '👋 *DOMA listings bot*',
    '',
    'Post a property in a DOMA WhatsApp group with photos, the rent and the location, and I will list it on DOMA for you.',
    '',
    '*RENTED* — mark your latest listing as taken',
    '*DELETE* — remove your latest listing',
    '*LINK* — get the link to manage all your listings',
    ...(siteUrl ? ['', `🌐 ${siteUrl}`] : []),
  ].join('\n');
  await sock.sendMessage(agentJid(senderJid), { text }).catch(error => console.error('[Help reply]', error?.message || error));
}

const COMMANDS = new Map([
  ['RENTED', 'rented'], ['TAKEN', 'rented'], ['LET', 'rented'], ['SOLD', 'rented'], ['OCCUPIED', 'rented'],
  ['DELETE', 'delete'], ['REMOVE', 'delete'],
  ['LINK', 'link'], ['LISTINGS', 'link'], ['MY LISTINGS', 'link'],
  ['HELP', 'help'],
]);

/** The command in a direct message ("Rented!", " link "), or null for anything else. */
export function commandFromText(text) {
  const word = String(text || '').trim().toUpperCase().replace(/[^A-Z ]/g, '').replace(/\s+/g, ' ').trim();
  return COMMANDS.get(word) || null;
}
