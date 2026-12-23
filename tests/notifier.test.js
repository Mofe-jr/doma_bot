import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogLink, commandFromText, rentLabel, sendAgentConfirmation, sendCatalogLink, sendCommandResult } from '../notifier.js';

const SITE = 'https://doma.example';
const catalog = { catalog_token: 'Ab-c_123456789012345678901234', catalog_url: 'https://elsewhere.example/manage.html?catalog=x', listing_count: 2 };

function fakeSock() {
  const sent = [];
  return {
    sent,
    sendPresenceUpdate: async () => {},
    sendMessage: async (jid, message) => { sent.push({ jid, text: message.text }); },
  };
}

const links = text => text.match(/https?:\/\/\S+/g) || [];
const entry = (id, title, price, extra = {}) => ({
  listing: { listing_id: id, title, price, price_formatted: `₦${price.toLocaleString('en-NG')}`, period: '/year', agent_verified: false, ...extra },
  manageToken: `token-${id}`,
});

test('one listing: title, rent with period, the catalog link and a verify nudge', async () => {
  const sock = fakeSock();
  await sendAgentConfirmation(sock, { senderJid: '2348012345678', listings: [entry('DOMA-WA-1', 'Self-contain near UNIBEN', 250000)], catalog, publicSiteUrl: SITE });
  const { jid, text } = sock.sent[0];
  assert.equal(jid, '2348012345678@s.whatsapp.net');
  assert.match(text, /DOMA received your listing/);
  assert.match(text, /\*Self-contain near UNIBEN\*/);
  assert.match(text, /₦250,000\/year/);
  assert.match(text, /after a quick review/);
  assert.deepEqual(links(text), [`${SITE}/manage.html?catalog=Ab-c_123456789012345678901234`, `${SITE}/agent-portal.html`]);
});

test('a verified DOMA agent is not asked to verify', async () => {
  const sock = fakeSock();
  await sendAgentConfirmation(sock, { senderJid: '1@lid', listings: [entry('DOMA-WA-1', 'Flat', 900000, { agent_verified: true })], catalog, publicSiteUrl: SITE });
  assert.equal(sock.sent[0].jid, '1@lid', 'private IDs are messaged as they are');
  assert.doesNotMatch(sock.sent[0].text, /agent-portal/);
});

test('several listings from one post: numbered, with one link for all', async () => {
  const sock = fakeSock();
  await sendAgentConfirmation(sock, {
    senderJid: '2348012345678',
    listings: [entry('A', 'Self-contain', 200000), entry('B', 'Room and parlour', 350000)],
    catalog,
    publicSiteUrl: SITE,
  });
  const { text } = sock.sent[0];
  assert.match(text, /received 2 of your listings/);
  assert.match(text, /1\. \*Self-contain\* — ₦200,000\/year/);
  assert.match(text, /2\. \*Room and parlour\* — ₦350,000\/year/);
  assert.equal(links(text).filter(link => link.includes('manage.html')).length, 1);
});

test('without a catalog link each listing gets its own manage link', async () => {
  const sock = fakeSock();
  await sendAgentConfirmation(sock, { senderJid: '2348012345678', listings: [entry('DOMA-WA-9', 'Shop', 400000)], catalog: null, publicSiteUrl: SITE });
  assert.ok(links(sock.sent[0].text).includes(`${SITE}/manage.html?listing=DOMA-WA-9&token=token-DOMA-WA-9`));
});

test('catalog link prefers the bot\'s site address', () => {
  const saved = process.env.PUBLIC_SITE_URL;
  delete process.env.PUBLIC_SITE_URL;
  try {
    assert.equal(catalogLink(catalog, SITE), `${SITE}/manage.html?catalog=Ab-c_123456789012345678901234`);
    assert.equal(catalogLink(catalog, ''), catalog.catalog_url);
    assert.equal(catalogLink(null, SITE), '');
  } finally {
    if (saved !== undefined) process.env.PUBLIC_SITE_URL = saved;
  }
  assert.equal(rentLabel(null, { price: 5000 }), '₦5,000');
});

test('direct-message commands', () => {
  assert.equal(commandFromText('RENTED'), 'rented');
  assert.equal(commandFromText(' taken! '), 'rented');
  assert.equal(commandFromText('Sold'), 'rented');
  assert.equal(commandFromText('delete'), 'delete');
  assert.equal(commandFromText('my listings'), 'link');
  assert.equal(commandFromText('help?'), 'help');
  assert.equal(commandFromText('Is the self con still available?'), null, 'ordinary chat gets no reply');
});

test('command replies', async () => {
  const sock = fakeSock();
  await sendCommandResult(sock, '2348012345678@s.whatsapp.net', 'rented', { found: true, listing: { title: 'Mini flat' } });
  await sendCommandResult(sock, '2348012345678@s.whatsapp.net', 'delete', { found: false });
  await sendCatalogLink(sock, '2348012345678@s.whatsapp.net', { ...catalog, listing_count: 0 }, SITE);
  assert.match(sock.sent[0].text, /Marked \*Mini flat\* as rented/);
  assert.match(sock.sent[1].text, /could not find an open DOMA listing/);
  assert.match(sock.sent[2].text, /no DOMA listings from this number yet/);
});
