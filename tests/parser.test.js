import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectArea,
  detectCampus,
  detectFeatures,
  detectKind,
  detectPeriod,
  detectType,
  detectUnit,
  hasPriceInText,
  looksLikeListingPost,
  normalizeParsedResult,
  normalizeWhatsAppPhoneNumber,
  parseNairaAmount,
  parseTextLocally,
  pickRentPrice,
  splitTravelTime,
  stripPriceFromText,
  videoHasListingDetails,
} from '../parser.js';
import { KeyedTaskQueue } from '../queue.js';

test('reads Nigerian rent figures', () => {
  const cases = [
    ['₦250,000', 250_000],
    ['N350k', 350_000],
    ['#180k', 180_000],
    ['1.5m', 1_500_000],
    ['2.5 million', 2_500_000],
    ['250 000', 250_000],
    ['two hundred thousand naira', 200_000],
  ];
  for (const [input, expected] of cases) assert.equal(parseNairaAmount(input), expected, input);
  assert.equal(hasPriceInText('Call 08035501234', { mediaContext: true }), false, 'phone numbers are not rent');
  assert.equal(hasPriceInText('Built 2019', { mediaContext: true }), false, 'years are not rent');
});

test('the rent wins over agency, agreement, caution and the total', () => {
  const post = 'Self contain at Ugbowo\nRent: 250k\nAgreement: 25k\nAgency: 25k\nCaution: 20k\nTotal package: 320k';
  assert.equal(pickRentPrice(post).amount, 250_000);

  const oneLine = 'Self con for rent, agreement 25k, agency 25k, rent 200k per annum';
  assert.equal(pickRentPrice(oneLine).amount, 200_000, 'works on a single line too');

  assert.equal(pickRentPrice('Room and parlour 450k yearly, agency 10%').amount, 450_000);
  assert.equal(pickRentPrice('Mini flat. Total package 600k').amount, 600_000, 'a total is used when it is all there is');
  assert.equal(pickRentPrice('Agreement and commission: 50k'), null, 'a fee alone is never the rent');
});

test('billing period', () => {
  assert.equal(detectPeriod('250k per annum'), 'year');
  assert.equal(detectPeriod('₦250,000 p.a.'), 'year');
  assert.equal(detectPeriod('180k yearly'), 'year');
  assert.equal(detectPeriod('60k per month'), 'month');
  assert.equal(detectPeriod('90k per semester'), 'semester');
  assert.equal(detectPeriod('2 years upfront payment'), '2years');
  assert.equal(detectPeriod('25k per night'), 'night');
  assert.equal(detectPeriod('Self contain 250k'), null);
});

test('tells rentals from requests, sales and shortlets', () => {
  assert.equal(detectKind('Self contain available at Ekosodin, 200k'), 'rent');
  assert.equal(detectKind('3 bedroom flat to let in GRA'), 'rent');
  assert.equal(detectKind('Please I need a self con around Ugbowo, budget 150k'), 'request');
  assert.equal(detectKind('Who has a room and parlour in Uselu?'), 'request');
  assert.equal(detectKind('We need serious tenants for our new self-contains, 250k'), 'rent', 'an agent seeking tenants is a listing');
  assert.equal(detectKind('Plot of land for sale with C of O, 5m'), 'sale');
  assert.equal(detectKind('Lovely shortlet apartment 35k per night'), 'shortlet');
});

test('which posts are worth queueing', () => {
  assert.equal(looksLikeListingPost('', true), true, 'any photo may be a flyer');
  assert.equal(looksLikeListingPost('Self con available 200k', false), true);
  assert.equal(looksLikeListingPost('Good morning house', false), false);
  assert.equal(looksLikeListingPost('Still available?', false), false);
  assert.equal(looksLikeListingPost('I need a self con please', false), false);
  assert.equal(looksLikeListingPost('I need a self con, budget 150k', false), true, 'requests with a figure go to the AI to judge');
});

test('type, unit, features, campus and area', () => {
  assert.equal(detectType('Shop to let at Ring Road'), 'store');
  assert.equal(detectType('Hostel rooms near UNIBEN main gate'), 'student');
  assert.equal(detectType('Self contain at Ekosodin, close to Uniben'), 'student');
  assert.equal(detectType('3 bedroom flat in GRA'), 'house');

  assert.equal(detectUnit('Newly built 3 bedroom flat'), '3-bedroom flat');
  assert.equal(detectUnit('Two bedroom duplex'), '2-bedroom duplex');
  assert.equal(detectUnit('Room and parlour self contain'), 'Room and parlour');
  assert.equal(detectUnit('Selfcon with POP'), 'Self-contain');
  assert.equal(detectUnit('Office space'), 'Office space');

  assert.equal(detectFeatures('Tiled floor, POP, borehole and prepaid meter'), 'Borehole, prepaid meter, POP ceiling, tiled');
  assert.ok(detectFeatures('borehole prepaid meter steady power solar POP tiled ensuite wardrobe fenced security').length <= 60);

  assert.equal(detectCampus('5 mins walk to Uniben main gate'), 'UNIBEN');
  assert.equal(detectCampus('Call Abu on 0803...'), null, 'a name is not ABU');
  assert.equal(detectCampus('near ABU Zaria'), 'ABU');

  assert.equal(detectArea('Self con\nLocation: Ekosodin, Benin City\nRent 200k'), 'Ekosodin, Benin City');
  assert.equal(detectArea('📍 Ugbowo'), 'Ugbowo');
  assert.equal(detectArea('Mini flat at Affordable price in Uselu'), 'Uselu', 'skips words that are not places');
});

test('reads a captioned post without the AI', () => {
  const parsed = parseTextLocally('🏠 SELF CONTAIN AVAILABLE\n📍 Location: Ekosodin, Benin City\nRent: 250k per annum\nAgreement: 25k\nAgency: 25k\nBorehole, prepaid meter, tiled\n5 mins walk to Uniben school gate\nCall 08031234567');
  assert.equal(parsed.kind, 'rent');
  assert.equal(parsed.agent_phone, '2348031234567');
  const [item] = parsed.items;
  assert.equal(item.price, 250_000);
  assert.equal(item.period, 'year');
  assert.equal(item.type, 'student');
  assert.equal(item.unit, 'Self-contain');
  assert.equal(item.campus, 'UNIBEN');
  assert.equal(item.area, 'Ekosodin, Benin City');
  assert.match(item.features, /^Borehole, prepaid meter/);
  assert.match(item.campus_distance, /^5 mins walk/);
  assert.equal(item.title, 'Self-contain near UNIBEN');

  assert.deepEqual(parseTextLocally('I need a self con in Ugbowo, budget 150k').items, []);
});

test('normalizes what the AI returns and drops non-rentals', () => {
  const parsed = normalizeParsedResult({
    kind: 'rent',
    agent_phone: '0803 123 4567',
    items: [{ title: '3 bedroom flat ₦2,500,000', type: 'house', price: '2.5m', period: 'yearly?', unit: '3-bedroom flat', area: 'GRA, Benin City', image_index: 1 }],
  }, { mediaIndexMap: [4, 7], sourceText: 'per annum' });
  const [item] = parsed.items;
  assert.equal(parsed.agent_phone, '2348031234567');
  assert.equal(item.price, 2_500_000);
  assert.equal(item.title.includes('2,500,000'), false, 'no price in the title');
  assert.equal(item.period, 'year');
  assert.equal(item.image_index, 7, 'visual input index maps back to the media index');

  const request = normalizeParsedResult({ kind: 'request', items: [{ title: 'Self con', price: 150000 }] });
  assert.deepEqual(request.items, [], 'only rentals keep items');
  assert.equal(normalizeParsedResult({ kind: 'rent', items: [{ title: 'Shop', type: 'warehouse??' }] }).items[0].type, 'store');
});

test('prices never stay in titles', () => {
  assert.equal(stripPriceFromText('Self contain 250k per annum').includes('250'), false);
  assert.equal(stripPriceFromText('Flat at ₦1,200,000').includes('1,200,000'), false);
});

test('Nigerian phone numbers become international', () => {
  assert.equal(normalizeWhatsAppPhoneNumber('08031234567'), '2348031234567');
  assert.equal(normalizeWhatsAppPhoneNumber('+234 803 123 4567'), '2348031234567');
  assert.equal(normalizeWhatsAppPhoneNumber(''), '');
});

test('keyed queue keeps one agent in order while another runs', async () => {
  const seen = [];
  const queue = new KeyedTaskQueue({ concurrency: 2 });
  await Promise.all([
    queue.enqueue('agent-a', async () => { await new Promise(resolve => setTimeout(resolve, 20)); seen.push('a1'); }),
    queue.enqueue('agent-a', async () => seen.push('a2')),
    queue.enqueue('agent-b', async () => seen.push('b1')),
  ]);
  assert.ok(seen.indexOf('a1') < seen.indexOf('a2'));
  assert.ok(seen.indexOf('b1') < seen.indexOf('a1'), 'agent b did not wait for agent a');
  assert.equal(queue.snapshot.pending, 0);
});

test('travel times are split out of places', () => {
  assert.deepEqual(splitTravelTime('Edo Street, 5 mins walk to back gate'), { rest: 'Edo Street', distance: '5 mins walk to back gate' });
  assert.deepEqual(splitTravelTime('5 minutes walk to back gate'), { rest: '', distance: '5 minutes walk to back gate' });
  assert.deepEqual(splitTravelTime('Off Ugbowo Road (2 mins to UNIBEN main gate)'), { rest: 'Off Ugbowo Road', distance: '2 mins to UNIBEN main gate' });
  assert.deepEqual(splitTravelTime('Ekosodin - 10 minutes away from school'), { rest: 'Ekosodin', distance: '10 minutes away from school' });
  assert.deepEqual(splitTravelTime('Walking distance to campus; BDPA'), { rest: 'BDPA', distance: 'Walking distance to campus' });
  assert.deepEqual(splitTravelTime('Estate with 24 hours light, GRA'), { rest: 'Estate with 24 hours light, GRA', distance: '' }, '"24 hours light" is not a travel time');
  assert.deepEqual(splitTravelTime(null), { rest: '', distance: '' });
});

test('a walking time the AI put in the address goes to the distance (the Edo Street listing)', () => {
  const [item] = normalizeParsedResult({
    kind: 'rent',
    items: [{ title: 'Sharp tiled single room near Edo Street back gate', type: 'student', price: 240000, area: 'Edo Street', address: '5 minutes walk to back gate', campus_distance: null }],
  }).items;
  assert.equal(item.address, null);
  assert.equal(item.area, 'Edo Street');
  assert.equal(item.campus_distance, '5 minutes walk to back gate');

  const [kept] = normalizeParsedResult({
    kind: 'rent',
    items: [{ title: 'Self con', price: 200000, area: 'Ugbowo, 3 mins to school', address: 'Off Lagos Road', campus_distance: '2 mins walk to main gate' }],
  }).items;
  assert.equal(kept.campus_distance, '2 mins walk to main gate', 'a distance the AI gave is kept');
  assert.equal(kept.area, 'Ugbowo');
  assert.equal(kept.address, 'Off Lagos Road');
});

test('the built-in rules keep walking times out of the area too', () => {
  const [item] = parseTextLocally('Single room available\nLocation: Edo Street, 5 mins walk to back gate\nRent 240k yearly').items;
  assert.equal(item.area, 'Edo Street');
  assert.match(item.campus_distance, /^5 mins walk to back gate/);
});

test('a video is only saved when its caption or audio is about a property', () => {
  assert.equal(videoHasListingDetails('Self contain at Ekosodin, 250k per year. Call 08031234567'), true);
  assert.equal(videoHasListingDetails('', 'This is a two bedroom flat in Ugbowo, the rent is six hundred thousand'), true, 'spoken tour');
  assert.equal(videoHasListingDetails('3 bedroom flat'), true, 'short caption');
  assert.equal(videoHasListingDetails('', ''), false, 'no caption, no speech');
  assert.equal(videoHasListingDetails('lol 😂😂'), false);
  assert.equal(videoHasListingDetails('Watch till the end'), false);
  assert.equal(videoHasListingDetails('Good morning'), false);
  assert.equal(videoHasListingDetails('', 'music only, nothing said'), false);
});
