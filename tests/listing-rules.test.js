// The Edge Function is one file (supabase/functions/whatsapp-listing-action/index.ts)
// so it can be pasted into the Supabase dashboard. Its listing rules are plain
// JavaScript between "BEGIN LISTING RULES" and "END LISTING RULES"; this test
// runs exactly those lines under Node.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const functionSource = readFileSync(new URL('../supabase/functions/whatsapp-listing-action/index.ts', import.meta.url), 'utf8');
const block = functionSource.match(/\/\/ BEGIN LISTING RULES\r?\n([\s\S]*?)\/\/ END LISTING RULES/);
if (!block) throw new Error('index.ts lost its BEGIN/END LISTING RULES markers.');
const {
  buildListingRow,
  cleanListingText,
  coordinatesFor,
  findPlace,
  matchCampus,
  matchState,
  normalizePeriod,
  normalizeType,
  resolveLocation,
} = await import(`data:text/javascript;base64,${Buffer.from(block[1]).toString('base64')}`);

test('the Edge Function is a single file with no local imports (dashboard deploys upload only index.ts)', () => {
  const imports = [...functionSource.matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm)].map(match => match[1]);
  assert.deepEqual(imports.filter(path => path.startsWith('.')), []);
});

const still = () => 0.5; // no jitter

test('states from the ways people write them', () => {
  assert.equal(matchState('Edo'), 'Edo');
  assert.equal(matchState('edo state'), 'Edo');
  assert.equal(matchState('Benin City'), 'Edo');
  assert.equal(matchState('FCT'), 'Abuja');
  assert.equal(matchState('Port Harcourt'), 'Rivers');
  assert.equal(matchState('Atlantis'), null);
});

test('campuses from short names and labels', () => {
  assert.equal(matchCampus('Uniben').label, 'UNIBEN (Benin City)');
  assert.equal(matchCampus('UNIBEN (Benin City)').id, 'uniben');
  assert.equal(matchCampus('University of Lagos').short, 'UNILAG');
  assert.equal(matchCampus('none'), null);
});

test('places match whole words only', () => {
  assert.equal(findPlace('Near Ibadan ring road').key, 'ibadan', '"iba" does not match inside Ibadan');
  assert.equal(findPlace('Ovie street'), null, '"vi" does not match inside Ovie');
  assert.equal(findPlace('Akoka, near Yaba').key, 'akoka', 'earliest place wins');
  assert.equal(findPlace('Ikeja GRA').key, 'ikeja gra', 'at the same spot, the longer name wins');
});

test('the post wins over the group default, which wins over passing mentions', () => {
  const lekki = resolveLocation({ area: 'Lekki Phase 1' }, { groupState: 'Edo' }, still);
  assert.equal(lekki.state, 'Lagos');
  assert.equal(lekki.area, 'Lekki Phase 1');
  assert.deepEqual([lekki.lat, lekki.lng], [6.4474, 3.4723]);

  const groupDefault = resolveLocation({ area: 'Ekosodin' }, { groupState: 'Edo', groupArea: 'Ugbowo, Benin City' }, still);
  assert.equal(groupDefault.state, 'Edo');
  assert.equal(groupDefault.area, 'Ekosodin');

  const noArea = resolveLocation({}, { groupState: 'Edo', groupArea: 'Ugbowo, Benin City' }, still);
  assert.equal(noArea.area, 'Ugbowo, Benin City');
  assert.deepEqual([noArea.lat, noArea.lng], [6.3985, 5.612], 'pinned at Ugbowo');

  const campus = resolveLocation({ campus: 'UNIBEN', sourceText: 'Hostel 5 mins to Uniben' }, {}, still);
  assert.equal(campus.state, 'Edo');
  assert.equal(campus.campus, 'UNIBEN (Benin City)');

  const fallback = resolveLocation({ sourceText: 'Nice room, call me' }, { fallbackState: 'Edo' }, still);
  assert.equal(fallback.state, 'Edo');
  assert.equal(fallback.area, 'Benin City');
});

test('a campus in another state is not attached', () => {
  const location = resolveLocation({ state: 'Lagos', area: 'Yaba', campus: 'UNIBEN' }, {}, still);
  assert.equal(location.campus, 'none');
});

test('coordinates fall back from place to campus town to state city', () => {
  assert.deepEqual(coordinatesFor('Edo', 'Uselu', still), { lat: 6.376, lng: 5.615 });
  assert.deepEqual(coordinatesFor('Edo', 'Ekpoma', still), { lat: 6.742, lng: 6.139 });
  assert.deepEqual(coordinatesFor('Kano', 'Somewhere', still), { lat: 12.0022, lng: 8.592 });
});

test('periods and types map onto DOMA\'s values', () => {
  assert.equal(normalizePeriod('year'), '/year');
  assert.equal(normalizePeriod('2years'), ' (2 Yrs)');
  assert.equal(normalizePeriod('/semester'), '/semester');
  assert.equal(normalizePeriod('per annum'), '/year');
  assert.equal(normalizePeriod('???'), '/year');
  assert.equal(normalizeType('student'), 'student');
  assert.equal(normalizeType('', { unit: 'Shop' }), 'store');
  assert.equal(normalizeType('', { campus: 'UNIBEN (Benin City)' }), 'student');
});

test('money and phone numbers are cleaned out of text', () => {
  assert.equal(cleanListingText('Self contain 250k per annum', 250000), 'Self contain per annum');
  assert.equal(cleanListingText('Flat ₦1,200,000 call 08031234567', 1200000), 'Flat call');
  assert.equal(cleanListingText('Rent: 250000', 250000), '');
  assert.equal(cleanListingText('Self contain for rent', 250000), 'Self contain for rent', 'words alone are kept');
  assert.equal(cleanListingText('Mini flat at 450k', 450000), 'Mini flat');
});

test('a full listing row, hidden until approved', () => {
  const row = buildListingRow({
    title: 'Self-contain near UNIBEN 250k',
    type: 'student',
    price: 250000,
    period: 'year',
    unit: 'Self-contain',
    features: 'Borehole, prepaid meter',
    area: 'Ekosodin',
    campus: 'UNIBEN',
    campus_distance: '5 mins walk to main gate',
    sender_name: 'Osaro',
    sender_phone: '2348031234567',
    media: [{ url: 'https://x.supabase.co/a.jpg', type: 'image' }, { url: 'https://x.supabase.co/b.mp4', type: 'video' }],
  }, { listingId: 'DOMA-WA-abc', group: { default_state: 'Edo' }, random: still });

  assert.equal(row.id, 'DOMA-WA-abc');
  assert.equal(row.is_active, false);
  assert.equal(row.agent_id, null);
  assert.equal(row.agent_name, 'Osaro');
  assert.equal(row.agent_agency, 'Listed via WhatsApp');
  assert.equal(row.agent_phone, '+2348031234567');
  assert.equal(row.title, 'Self-contain near UNIBEN');
  assert.equal(row.price, 250000);
  assert.equal(row.price_formatted, '₦250,000');
  assert.equal(row.period, '/year');
  assert.equal(row.state, 'Edo');
  assert.equal(row.campus, 'UNIBEN (Benin City)');
  assert.equal(row.campus_dist, '5 mins walk to main gate');
  assert.equal(row.spec1, 'Self-contain');
  assert.equal(row.spec2, 'Borehole, prepaid meter');
  assert.deepEqual(row.media.map(m => m.name), ['whatsapp-1.jpg', 'whatsapp-2.mp4']);
  assert.match(row.id, /^[A-Za-z0-9_-]{1,64}$/, 'fits the listings_id_format constraint');

  const verified = buildListingRow({ title: 'Flat', price: 900000 }, { listingId: 'DOMA-WA-x', agentId: 'AG-1', random: still });
  assert.equal(verified.agent_id, 'AG-1');
  assert.equal(verified.agent_agency, null, 'the trigger fills it from the agent record');

  assert.throws(() => buildListingRow({ title: 'Flat', price: 0 }, { listingId: 'x' }), RangeError);
});
