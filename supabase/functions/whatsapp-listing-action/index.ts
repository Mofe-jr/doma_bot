// @ts-nocheck -- one self-contained file, so it can be pasted into the Supabase
// dashboard editor as well as deployed with the CLI.
// DOMA whatsapp-listing-action Edge Function.
//
// The one server endpoint for the WhatsApp listings bot (services/whatsapp-bot),
// the agents' manage.html page and the WhatsApp tab of admin.html. Ported from
// BUYSELL's Bot 2 function of the same name, writing DOMA listings instead of
// marketplace products.
//
// Deploy as "whatsapp-listing-action" without Supabase's JWT check, because the
// bot and agents use their own credentials (the ingest secret, management
// tokens) and admin actions verify the caller's session themselves:
//   supabase functions deploy whatsapp-listing-action --no-verify-jwt
// or, in the dashboard editor, paste this file and switch off "Enforce JWT
// Verification". It has no other files to upload.
//
// Secrets: WHATSAPP_INGEST_SECRET (same as the bot), PUBLIC_SITE_URL, and
// optionally WHATSAPP_DEFAULT_STATE, WHATSAPP_MIN_RENT, CLOUDINARY_CLOUD_NAME,
// CLOUDINARY_ALLOWED_CLOUD_NAMES. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
// are provided by Supabase.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
// ---- Listing rules ---------------------------------------------------------------
// How a parsed WhatsApp post becomes a row in public.listings. Plain JavaScript
// on purpose: tests/listing-rules.test.js loads exactly the lines between the
// BEGIN/END markers and runs them under Node, so keep TypeScript syntax out.
// The places copy DOMA's ui.js (NIGERIAN_STATES, NIGERIAN_CAMPUSES) and app.js
// (NIGERIAN_GEO_DIRECTORY, matchCoordinatesForArea): keep them in step when you
// add places there, so WhatsApp listings land on the map where agent-portal
// listings would.
// BEGIN LISTING RULES
export const STATES = [
  { value: 'Lagos', label: 'Lagos', city: 'Lagos', lat: 6.5244, lng: 3.3792 },
  { value: 'Abuja', label: 'Abuja (FCT)', city: 'Abuja', lat: 9.0765, lng: 7.3986 },
  { value: 'Rivers', label: 'Rivers', city: 'Port Harcourt', lat: 4.8156, lng: 7.0498 },
  { value: 'Oyo', label: 'Oyo', city: 'Ibadan', lat: 7.3775, lng: 3.9470 },
  { value: 'Edo', label: 'Edo', city: 'Benin City', lat: 6.3350, lng: 5.6037 },
  { value: 'Ogun', label: 'Ogun', city: 'Abeokuta', lat: 7.1475, lng: 3.3619 },
  { value: 'Osun', label: 'Osun', city: 'Ile-Ife', lat: 7.4905, lng: 4.5521 },
  { value: 'Ondo', label: 'Ondo', city: 'Akure', lat: 7.2571, lng: 5.2058 },
  { value: 'Enugu', label: 'Enugu', city: 'Enugu', lat: 6.4584, lng: 7.5464 },
  { value: 'Anambra', label: 'Anambra', city: 'Awka', lat: 6.2104, lng: 7.0741 },
  { value: 'Delta', label: 'Delta', city: 'Asaba', lat: 6.2059, lng: 6.6959 },
  { value: 'Kano', label: 'Kano', city: 'Kano', lat: 12.0022, lng: 8.5920 },
  { value: 'Kaduna', label: 'Kaduna', city: 'Kaduna', lat: 10.5105, lng: 7.4165 },
];

export const CAMPUSES = [
  { id: 'unilag', short: 'UNILAG', name: 'University of Lagos', town: 'Akoka', state: 'Lagos', lat: 6.5158, lng: 3.3896, label: 'UNILAG (Akoka)' },
  { id: 'lasu', short: 'LASU', name: 'Lagos State University', town: 'Ojo', state: 'Lagos', lat: 6.4667, lng: 3.2000, label: 'LASU (Ojo)' },
  { id: 'yabatech', short: 'YabaTech', name: 'Yaba College of Technology', town: 'Yaba', state: 'Lagos', lat: 6.5180, lng: 3.3746, label: 'YabaTech' },
  { id: 'uniabuja', short: 'UniAbuja', name: 'University of Abuja', town: 'Gwagwalada', state: 'Abuja', lat: 8.9806, lng: 7.1782, label: 'UniAbuja (Gwagwalada)' },
  { id: 'uniport', short: 'UNIPORT', name: 'University of Port Harcourt', town: 'Choba', state: 'Rivers', lat: 4.9032, lng: 6.9234, label: 'UNIPORT (Choba)' },
  { id: 'rsu', short: 'RSU', name: 'Rivers State University', town: 'Nkpolu, Port Harcourt', state: 'Rivers', lat: 4.8076, lng: 6.9840, label: 'RSU (Port Harcourt)' },
  { id: 'ui', short: 'UI', name: 'University of Ibadan', town: 'Agbowo, Ibadan', state: 'Oyo', lat: 7.4443, lng: 3.9003, label: 'UI (Ibadan)' },
  { id: 'lautech', short: 'LAUTECH', name: 'Ladoke Akintola University of Technology', town: 'Ogbomoso', state: 'Oyo', lat: 8.1650, lng: 4.2660, label: 'LAUTECH (Ogbomoso)' },
  { id: 'uniben', short: 'UNIBEN', name: 'University of Benin', town: 'Ugbowo, Benin City', state: 'Edo', lat: 6.4010, lng: 5.6110, label: 'UNIBEN (Benin City)' },
  { id: 'aau', short: 'AAU', name: 'Ambrose Alli University', town: 'Ekpoma', state: 'Edo', lat: 6.7400, lng: 6.1150, label: 'AAU (Ekpoma)' },
  { id: 'edsu', short: 'EDSU', name: 'Edo State University Uzairue', town: 'Uzairue', state: 'Edo', lat: 7.1530, lng: 6.3160, label: 'EDSU (Uzairue)' },
  { id: 'auchipoly', short: 'Auchi Poly', name: 'Auchi Polytechnic', town: 'Auchi', state: 'Edo', lat: 7.0590, lng: 6.2630, label: 'Auchi Poly (Auchi)' },
  { id: 'funaab', short: 'FUNAAB', name: 'Federal University of Agriculture, Abeokuta', town: 'Abeokuta', state: 'Ogun', lat: 7.2290, lng: 3.4400, label: 'FUNAAB (Abeokuta)' },
  { id: 'oou', short: 'OOU', name: 'Olabisi Onabanjo University', town: 'Ago-Iwoye', state: 'Ogun', lat: 6.9440, lng: 3.9150, label: 'OOU (Ago-Iwoye)' },
  { id: 'oau', short: 'OAU', name: 'Obafemi Awolowo University', town: 'Ile-Ife', state: 'Osun', lat: 7.5186, lng: 4.5220, label: 'OAU (Ile-Ife)' },
  { id: 'futa', short: 'FUTA', name: 'Federal University of Technology, Akure', town: 'Akure', state: 'Ondo', lat: 7.3020, lng: 5.1370, label: 'FUTA (Akure)' },
  { id: 'unn', short: 'UNN', name: 'University of Nigeria', town: 'Nsukka', state: 'Enugu', lat: 6.8670, lng: 7.4080, label: 'UNN (Nsukka)' },
  { id: 'esut', short: 'ESUT', name: 'Enugu State University of Science & Technology', town: 'Agbani', state: 'Enugu', lat: 6.3080, lng: 7.5520, label: 'ESUT (Agbani)' },
  { id: 'unizik', short: 'UNIZIK', name: 'Nnamdi Azikiwe University', town: 'Awka', state: 'Anambra', lat: 6.2450, lng: 7.1160, label: 'UNIZIK (Awka)' },
  { id: 'delsu', short: 'DELSU', name: 'Delta State University', town: 'Abraka', state: 'Delta', lat: 5.7870, lng: 6.1000, label: 'DELSU (Abraka)' },
  { id: 'buk', short: 'BUK', name: 'Bayero University', town: 'Kano', state: 'Kano', lat: 11.9790, lng: 8.4770, label: 'BUK (Kano)' },
  { id: 'abu', short: 'ABU', name: 'Ahmadu Bello University', town: 'Zaria', state: 'Kaduna', lat: 11.1530, lng: 7.6540, label: 'ABU (Zaria)' },
];

export const PLACES = {
  'lekki': { lat: 6.4474, lng: 3.4723, state: 'Lagos' },
  'victoria island': { lat: 6.4281, lng: 3.4219, state: 'Lagos' },
  'vi': { lat: 6.4281, lng: 3.4219, state: 'Lagos' },
  'ikoyi': { lat: 6.4549, lng: 3.4357, state: 'Lagos' },
  'banana island': { lat: 6.4632, lng: 3.4545, state: 'Lagos' },
  'ikeja': { lat: 6.5912, lng: 3.3515, state: 'Lagos' },
  'ikeja gra': { lat: 6.5912, lng: 3.3515, state: 'Lagos' },
  'yaba': { lat: 6.5095, lng: 3.3711, state: 'Lagos' },
  'sabo': { lat: 6.5050, lng: 3.3760, state: 'Lagos' },
  'akoka': { lat: 6.5173, lng: 3.3934, state: 'Lagos' },
  'unilag': { lat: 6.5173, lng: 3.3934, state: 'Lagos' },
  'yabatech': { lat: 6.5126, lng: 3.3752, state: 'Lagos' },
  'lasu': { lat: 6.4678, lng: 3.1994, state: 'Lagos' },
  'ojo': { lat: 6.4678, lng: 3.1994, state: 'Lagos' },
  'iba': { lat: 6.4950, lng: 3.2080, state: 'Lagos' },
  'surulere': { lat: 6.4969, lng: 3.3533, state: 'Lagos' },
  'gbagada': { lat: 6.5542, lng: 3.3886, state: 'Lagos' },
  'magodo': { lat: 6.6212, lng: 3.3802, state: 'Lagos' },
  'maryland': { lat: 6.5700, lng: 3.3660, state: 'Lagos' },
  'festac': { lat: 6.4698, lng: 3.2833, state: 'Lagos' },
  'ajah': { lat: 6.4674, lng: 3.5678, state: 'Lagos' },
  'maitama': { lat: 9.0882, lng: 7.4934, state: 'Abuja' },
  'wuse': { lat: 9.0722, lng: 7.4716, state: 'Abuja' },
  'garki': { lat: 9.0345, lng: 7.4877, state: 'Abuja' },
  'jabi': { lat: 9.0728, lng: 7.4258, state: 'Abuja' },
  'gwarinpa': { lat: 9.1090, lng: 7.4110, state: 'Abuja' },
  'guzape': { lat: 9.0272, lng: 7.5186, state: 'Abuja' },
  'asokoro': { lat: 9.0435, lng: 7.5255, state: 'Abuja' },
  'port harcourt': { lat: 4.8156, lng: 7.0498, state: 'Rivers' },
  'uniport': { lat: 4.9032, lng: 6.9234, state: 'Rivers' },
  'choba': { lat: 4.8970, lng: 6.9180, state: 'Rivers' },
  'alakahia': { lat: 4.8920, lng: 6.9250, state: 'Rivers' },
  'ibadan': { lat: 7.4345, lng: 3.9065, state: 'Oyo' },
  'ui': { lat: 7.4443, lng: 3.9003, state: 'Oyo' },
  'agbowo': { lat: 7.4410, lng: 3.9030, state: 'Oyo' },
  'bodija': { lat: 7.4350, lng: 3.9100, state: 'Oyo' },
  'benin city': { lat: 6.3350, lng: 5.6037, state: 'Edo' },
  'benin': { lat: 6.3350, lng: 5.6037, state: 'Edo' },
  'ugbowo': { lat: 6.3985, lng: 5.6120, state: 'Edo' },
  'uniben': { lat: 6.4010, lng: 5.6110, state: 'Edo' },
  'uselu': { lat: 6.3760, lng: 5.6150, state: 'Edo' },
  'ekenwan': { lat: 6.3290, lng: 5.5850, state: 'Edo' },
  'gra': { lat: 6.3170, lng: 5.6150, state: 'Edo' },
  'ikpoba hill': { lat: 6.3290, lng: 5.6540, state: 'Edo' },
  'sapele road': { lat: 6.3090, lng: 5.6200, state: 'Edo' },
  'ekpoma': { lat: 6.7420, lng: 6.1390, state: 'Edo' },
  'auchi': { lat: 7.0670, lng: 6.2670, state: 'Edo' },
};

// Names people write for a state that are not its DOMA value.
const STATE_ALIASES = {
  fct: 'Abuja', 'federal capital territory': 'Abuja', 'port harcourt': 'Rivers', ph: 'Rivers',
  ibadan: 'Oyo', 'benin city': 'Edo', benin: 'Edo', abeokuta: 'Ogun', 'ile-ife': 'Osun', ife: 'Osun',
  akure: 'Ondo', awka: 'Anambra', asaba: 'Delta', zaria: 'Kaduna',
};

export const PERIODS = { year: '/year', month: '/month', semester: '/semester', '2years': ' (2 Yrs)' };
const DOMA_PERIODS = new Set(Object.values(PERIODS));
export const TYPES = new Set(['house', 'student', 'store']);

export const MIN_RENT = 5_000;
export const MAX_RENT = 1_000_000_000;

function text(value, max = 0) {
  const result = typeof value === 'string' ? value.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return max ? result.slice(0, max) : result;
}

// Whole-word match, so "iba" does not match "Ibadan" and "vi" does not match "Ovie" (app.js placeIndex).
export function placeIndex(haystack, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(^|[^a-z])${escaped}([^a-z]|$)`).exec(haystack.toLowerCase());
  return match ? match.index : -1;
}

/** The earliest known place in some text (longer names win ties), optionally within one state. */
export function findPlace(haystack, state = '') {
  const lower = String(haystack || '').toLowerCase();
  if (!lower.trim()) return null;
  const hit = Object.keys(PLACES)
    .filter(key => !state || PLACES[key].state === state)
    .map(key => ({ key, at: placeIndex(lower, key) }))
    .filter(entry => entry.at >= 0)
    .sort((a, b) => a.at - b.at || b.key.length - a.key.length)[0];
  return hit ? { key: hit.key, ...PLACES[hit.key] } : null;
}

/** A DOMA state value from "Edo", "edo state", "FCT", "Port Harcourt"…, or null. */
export function matchState(value) {
  const raw = text(value, 60).toLowerCase().replace(/\bstate\b/g, '').trim();
  if (!raw) return null;
  const direct = STATES.find(state => state.value.toLowerCase() === raw || state.label.toLowerCase() === raw || state.city.toLowerCase() === raw);
  if (direct) return direct.value;
  return STATE_ALIASES[raw] || null;
}

/** A state named anywhere in some text ("…, Benin City" → Edo), or null. */
export function stateNamedIn(haystack) {
  const lower = String(haystack || '').toLowerCase();
  for (const state of STATES) {
    for (const name of [state.value, state.city]) {
      if (placeIndex(lower, name.toLowerCase()) >= 0) return state.value;
    }
  }
  for (const [alias, value] of Object.entries(STATE_ALIASES)) {
    if (alias.length > 3 && placeIndex(lower, alias) >= 0) return value;
  }
  return null;
}

/** A DOMA campus from a short name, id, label or full name ("Uniben", "UNIBEN (Benin City)"). */
export function matchCampus(value) {
  const raw = text(value, 80).toLowerCase();
  if (!raw || raw === 'none') return null;
  return CAMPUSES.find(campus => campus.id === raw
    || campus.short.toLowerCase() === raw
    || campus.label.toLowerCase() === raw
    || campus.name.toLowerCase() === raw
    || raw.startsWith(`${campus.short.toLowerCase()} `)
    || raw.includes(campus.name.toLowerCase())) || null;
}

// Short codes (UI, ABU, OAU…) are also names and words, so in free text they
// only count in capitals; longer ones (Uniben, Unilag) in any case.
export function campusNamedIn(haystack, state = '') {
  const source = String(haystack || '');
  for (const campus of CAMPUSES) {
    if (state && campus.state !== state) continue;
    const escaped = campus.short.replace(/\s+/g, '\\s*');
    const flags = campus.short.length >= 5 ? 'i' : '';
    if (new RegExp(`(^|[^A-Za-z])${escaped}([^A-Za-z]|$)`, flags).test(source)) return campus;
    if (placeIndex(source, campus.name.toLowerCase()) >= 0) return campus;
  }
  return null;
}

/**
 * Coordinates for a listing, as app.js matchCoordinatesForArea does for agent
 * uploads: a known place in the state, else a campus or campus town there,
 * else the state's main city. The jitter keeps pins in one area apart.
 */
export function coordinatesFor(state, area, random = Math.random) {
  const jitter = spread => (random() - 0.5) * spread;
  const lower = String(area || '').toLowerCase();
  const place = findPlace(lower, state);
  if (place) return { lat: place.lat + jitter(0.008), lng: place.lng + jitter(0.008) };
  const campus = CAMPUSES.find(c => c.state === state && (
    placeIndex(lower, c.short.toLowerCase()) >= 0
    || c.town.toLowerCase().split(/,\s*/).some(town => placeIndex(lower, town) >= 0)
  ));
  if (campus) return { lat: campus.lat + jitter(0.012), lng: campus.lng + jitter(0.012) };
  const st = STATES.find(x => x.value === state) || STATES[0];
  return { lat: st.lat + jitter(0.03), lng: st.lng + jitter(0.03) };
}

function titleCase(value) {
  return value.replace(/\b([a-z])/g, letter => letter.toUpperCase());
}

/**
 * State, area, campus and coordinates for a post. The post itself wins over
 * the group's defaults; the group's defaults win over places merely mentioned
 * somewhere in the text (GRA, VI and Benin are ambiguous out of context).
 */
export function resolveLocation({ state, area, address, campus, sourceText = '' } = {}, { groupState, groupArea, fallbackState } = {}, random = Math.random) {
  const cleanArea = text(area, 80);
  const cleanAddress = text(address, 200);
  const placeText = `${cleanArea} ${cleanAddress}`.trim();
  const namedCampus = matchCampus(campus);
  const groupStateValue = matchState(groupState);

  const resolvedState = matchState(state)
    || findPlace(placeText)?.state
    || namedCampus?.state
    || stateNamedIn(placeText)
    || groupStateValue
    || stateNamedIn(sourceText)
    || findPlace(sourceText)?.state
    || campusNamedIn(sourceText)?.state
    || matchState(fallbackState)
    || 'Lagos';

  const resolvedCampus = (namedCampus && namedCampus.state === resolvedState ? namedCampus : null)
    || campusNamedIn(`${placeText} ${sourceText}`, resolvedState);

  const stateInfo = STATES.find(s => s.value === resolvedState) || STATES[0];
  const textPlace = findPlace(sourceText, resolvedState);
  const resolvedArea = cleanArea
    || (groupStateValue === resolvedState ? text(groupArea, 80) : '')
    || (textPlace ? `${titleCase(textPlace.key)}${textPlace.key.includes(stateInfo.city.toLowerCase()) ? '' : `, ${stateInfo.city}`}` : '')
    || (resolvedCampus ? resolvedCampus.town : '')
    || stateInfo.city;

  const coords = coordinatesFor(resolvedState, `${resolvedArea} ${cleanAddress} ${resolvedCampus ? resolvedCampus.short : ''}`, random);
  return {
    state: resolvedState,
    area: resolvedArea,
    address: cleanAddress || resolvedArea,
    campus: resolvedCampus ? resolvedCampus.label : 'none',
    lat: Math.round(coords.lat * 1e6) / 1e6,
    lng: Math.round(coords.lng * 1e6) / 1e6,
  };
}

export function normalizePeriod(value) {
  const raw = text(value, 20).toLowerCase();
  if (DOMA_PERIODS.has(value)) return value;
  if (PERIODS[raw]) return PERIODS[raw];
  if (/^(?:annual|annum|yearly|per\s*annum|session|p\.?a)/.test(raw)) return '/year';
  if (/^(?:monthly|mo)/.test(raw)) return '/month';
  if (/^(?:2|two)\s*y/.test(raw)) return ' (2 Yrs)';
  return '/year';
}

export function normalizeType(value, { campus = 'none', unit = '', title = '' } = {}) {
  const raw = text(value, 20).toLowerCase();
  if (TYPES.has(raw)) return raw;
  const words = `${unit} ${title}`.toLowerCase();
  if (/\b(?:shop|store|office|warehouse|plaza|kiosk|showroom)\b/.test(words)) return 'store';
  if (campus !== 'none' || /\b(?:hostel|lodge|student|bed\s?space)\b/.test(words)) return 'student';
  return 'house';
}

export function formatNaira(amount) {
  return `₦${Math.round(Number(amount) || 0).toLocaleString('en-NG')}`;
}

/** Removes money figures and phone numbers from listing text ("Self con 250k" → "Self con"). */
export function cleanListingText(value, price = null) {
  let result = text(value, 2_000);
  if (!result) return '';
  const digits = Number.isFinite(Number(price)) && Number(price) > 0 ? String(Math.round(Number(price))) : '';
  result = result
    .replace(/(?:\+?234|0)[789][01]\d{8}/g, '')
    .replace(/(?:₦|\bngn\b|\bnaira\b|\bN(?=\s*\d)|#(?=\s*\d))\s*\d[\d,. ]*(?:\s*(?:k|m|mil|million|thousand)\b)?/gi, '')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:k|m|mil)\b/gi, '')
    .replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, '');
  if (digits) result = result.replace(new RegExp(`\\b${digits}\\b`, 'g'), '');
  return result
    // A label left without its figure ("Rent:" / "going for") goes too.
    .replace(/\b(?:rent|price|amount)\s*[:=]\s*(?=$|[,.;!|])/gi, '')
    .replace(/\s+(?:for|at|@|going\s+for)\s*(?=$|[,.;!|])/gi, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,.;:!?-])\1+/g, '$1')
    .replace(/^[\s,.;:!?-]+|[\s,;:-]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const DEFAULT_SPEC1 = { student: 'Student room', house: 'Residential unit', store: 'Commercial space' };

/**
 * The public.listings row for one parsed property. Throws a RangeError with a
 * message for the caller when the rent is unusable.
 */
export function buildListingRow(input, { listingId, agentId = null, group = {}, fallbackState = '', random = Math.random } = {}) {
  const price = Math.round(Number(input?.price));
  if (!Number.isFinite(price) || price <= 0) throw new RangeError('A rent above ₦0 is required.');
  if (price > MAX_RENT) throw new RangeError('The rent is too high to be real.');

  const location = resolveLocation({
    state: input.state,
    area: cleanListingText(input.area, price),
    address: cleanListingText(input.address, price),
    campus: input.campus,
    sourceText: text(input.source_text, 4_000),
  }, { groupState: group.default_state, groupArea: group.default_area, fallbackState }, random);

  const unit = cleanListingText(input.unit, price).slice(0, 60);
  const title = (cleanListingText(input.title, price) || unit || 'Property to let').slice(0, 140);
  const type = normalizeType(input.type, { campus: location.campus, unit, title });
  const campusDistance = cleanListingText(input.campus_distance, price).slice(0, 60);
  const features = cleanListingText(input.features, price).slice(0, 60);
  const phoneDigits = text(input.sender_phone, 30).replace(/\D/g, '');

  const media = (Array.isArray(input.media) ? input.media : []).slice(0, 20).map((item, index) => ({
    type: item.type === 'video' ? 'video' : 'image',
    url: item.url,
    name: `whatsapp-${index + 1}.${item.type === 'video' ? 'mp4' : 'jpg'}`,
  }));

  return {
    id: listingId,
    agent_id: agentId,
    // With agent_id set, the fill_listing_agent trigger replaces these with the agent's record.
    agent_name: text(input.sender_name, 80) || 'WhatsApp agent',
    agent_agency: agentId ? null : 'Listed via WhatsApp',
    agent_phone: phoneDigits.length >= 8 ? `+${phoneDigits}` : null,
    type,
    title,
    price,
    price_formatted: formatNaira(price),
    period: normalizePeriod(input.period),
    state: location.state,
    area: location.area,
    address: location.address,
    spec1: unit || DEFAULT_SPEC1[type],
    spec2: features || (type === 'student' && campusDistance ? campusDistance : 'Ask the agent for details'),
    campus: location.campus,
    campus_dist: location.campus !== 'none' ? (campusDistance || 'Near campus') : (campusDistance || ''),
    lat: location.lat,
    lng: location.lng,
    media,
    // WhatsApp listings wait for an admin (admin.html → WhatsApp) before going live.
    is_active: false,
  };
}
// END LISTING RULES

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-whatsapp-ingest-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MEDIA_BUCKET = "whatsapp-media";
const LISTING_COLUMNS = "id,agent_id,agent_name,agent_agency,agent_phone,type,title,price,price_formatted,period,state,area,address,spec1,spec2,campus,campus_dist,media,is_active,created_at";
const META_COLUMNS = "listing_id,group_jid,sender_jid,sender_phone,sender_name,source_text,reviewed_at,rented_at,deleted_at,created_at";

type Admin = SupabaseClient;
type Row = Record<string, any>;

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

function value(input: unknown, max = 0) {
  const text = typeof input === "string" ? input.trim() : "";
  return max ? text.slice(0, max) : text;
}

function finiteNumber(input: unknown) {
  const number = typeof input === "number" ? input : Number(input);
  return Number.isFinite(number) ? number : null;
}

function validGroupJid(input: unknown) {
  return /^[0-9-]{10,80}@g\.us$/.test(value(input, 100));
}

// WhatsApp names many members by a private ID (…@lid); those digits are not a
// phone number, so they are never stored as one.
function privateIdDigits(senderJid: string) {
  return senderJid.endsWith("@lid") ? senderJid.split("@")[0].replace(/\D/g, "") : "";
}

function cleanPhone(senderJid: string, phone: unknown) {
  const digits = value(phone, 30).replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  return digits === privateIdDigits(senderJid) ? null : digits;
}

async function sha256(input: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function newListingId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `DOMA-WA-${Array.from(bytes).map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 12)}`;
}

function siteUrl() {
  return value(Deno.env.get("PUBLIC_SITE_URL"), 500).replace(/\/+$/, "");
}

function requireCollectorSecret(req: Request) {
  const secret = Deno.env.get("WHATSAPP_INGEST_SECRET") || "";
  if (!secret || req.headers.get("x-whatsapp-ingest-secret") !== secret) {
    throw new HttpError(401, "Unauthorized bot request.");
  }
}

// Media must come from DOMA's own bucket or an allowed Cloudinary account.
function allowedMediaUrl(input: unknown) {
  const text = value(input, 2_000);
  try {
    const url = new URL(text);
    if (url.protocol !== "https:") return "";
    const storagePrefix = `${(Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "")}/storage/v1/object/public/${MEDIA_BUCKET}/`;
    if (text.startsWith(storagePrefix)) return url.toString();
    const clouds = [Deno.env.get("CLOUDINARY_CLOUD_NAME") || "", ...(Deno.env.get("CLOUDINARY_ALLOWED_CLOUD_NAMES") || "").split(",")]
      .map((name) => name.trim())
      .filter(Boolean);
    if (url.hostname === "res.cloudinary.com" && clouds.some((cloud) => url.pathname.startsWith(`/${cloud}/`))) return url.toString();
    return "";
  } catch {
    return "";
  }
}

// Media from anywhere else is dropped. Say so, because a bot uploading videos
// to a Cloudinary account not named here would otherwise lose them silently.
function reportDroppedMedia(offered: number, kept: number) {
  const dropped = Math.max(0, offered - kept);
  if (dropped) {
    console.warn(`Dropped ${dropped} media link(s) not from DOMA's storage or an allowed Cloudinary account. Set the CLOUDINARY_CLOUD_NAME secret to the bot's Cloudinary cloud name.`);
  }
  return dropped;
}

function minRent() {
  return Math.max(1, finiteNumber(Deno.env.get("WHATSAPP_MIN_RENT")) ?? MIN_RENT);
}

// ---- Groups --------------------------------------------------------------------

async function groupSettings(admin: Admin, groupJid: string) {
  const { data, error } = await admin
    .from("whatsapp_group_settings")
    .select("group_jid,is_active,default_state,default_area")
    .eq("group_jid", groupJid)
    .maybeSingle();
  if (error) throw new Error("Could not check the WhatsApp group.");
  return data as Row | null;
}

async function collectorGroups(admin: Admin) {
  const { data, error } = await admin.from("whatsapp_group_settings").select("group_jid").eq("is_active", true);
  if (error) throw new Error("Could not load the approved WhatsApp groups.");
  return json({ groups: (data || []).map((row: Row) => row.group_jid) });
}

// The bot lists the groups it is in. New ones are added switched off, for an
// admin to approve; known ones only get a name if they had none.
async function reportGroups(admin: Admin, body: Row) {
  const groups = (Array.isArray(body.groups) ? body.groups : []).slice(0, 500)
    .map((group: Row) => ({ group_jid: value(group?.group_jid, 100), subject: value(group?.subject, 120) }))
    .filter((group: Row) => validGroupJid(group.group_jid));
  if (!groups.length) return json({ added: 0, total: 0 });

  const { data: existing, error } = await admin
    .from("whatsapp_group_settings")
    .select("id,group_jid,display_name")
    .in("group_jid", groups.map((group: Row) => group.group_jid));
  if (error) throw new Error("Could not read the WhatsApp groups.");
  const known = new Map((existing || []).map((row: Row) => [row.group_jid, row]));

  const fresh = groups.filter((group: Row) => !known.has(group.group_jid));
  if (fresh.length) {
    const { error: insertError } = await admin.from("whatsapp_group_settings").insert(
      fresh.map((group: Row) => ({ group_jid: group.group_jid, display_name: group.subject, is_active: false, discovered_by_bot: true })),
    );
    if (insertError && insertError.code !== "23505") throw new Error("Could not save the WhatsApp groups.");
  }
  for (const group of groups) {
    const row = known.get(group.group_jid);
    if (row && !row.display_name && group.subject) {
      await admin.from("whatsapp_group_settings").update({ display_name: group.subject }).eq("id", row.id);
    }
  }
  return json({ added: fresh.length, total: groups.length });
}

// ---- Media ---------------------------------------------------------------------

const MEDIA_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime"]);

async function mediaUpload(admin: Admin, body: Row) {
  const path = value(body.path, 120);
  const contentType = value(body.content_type, 40);
  const data = typeof body.data_base64 === "string" ? body.data_base64 : "";
  if (!/^\d{4}-\d{2}\/[a-f0-9]{24}_\d{1,3}(?:_poster)?\.(?:jpg|png|webp|mp4|mov)$/.test(path)) {
    return json({ error: "Invalid media path." }, 400);
  }
  if (!MEDIA_TYPES.has(contentType)) return json({ error: "Unsupported media type." }, 400);
  if (!data || data.length > 14_000_000) return json({ error: "Media must be between 1 byte and 10MB." }, 400);

  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  const { error } = await admin.storage.from(MEDIA_BUCKET).upload(path, bytes, { contentType, upsert: true });
  if (error) throw new Error(`Could not store the media: ${error.message}`);
  const { data: urlData } = admin.storage.from(MEDIA_BUCKET).getPublicUrl(path);
  return json({ url: urlData.publicUrl });
}

// ---- Queue ---------------------------------------------------------------------

function queuePayload(input: unknown) {
  const raw = input && typeof input === "object" ? input as Row : {};
  const media = (Array.isArray(raw.media) ? raw.media : []).slice(0, 30).map((item: Row) => ({
    url: allowedMediaUrl(item?.url),
    type: value(item?.type, 10) === "video" ? "video" : "image",
    vision_urls: (Array.isArray(item?.vision_urls) ? item.vision_urls : []).slice(0, 6).map(allowedMediaUrl).filter(Boolean),
  })).filter((item: Row) => item.url);
  return {
    text: value(raw.text, 12_000),
    audio_transcript: value(raw.audio_transcript, 12_000),
    sender_name: value(raw.sender_name, 80),
    media,
  };
}

async function queueEnqueue(admin: Admin, body: Row) {
  const groupJid = value(body.group_jid, 200);
  const senderJid = value(body.sender_jid, 200);
  const dedupeKey = value(body.dedupe_key, 300);
  const messageIds = [...new Set((Array.isArray(body.message_ids) ? body.message_ids : []).map((id: unknown) => value(id, 300)).filter(Boolean))].slice(0, 100);
  if (!validGroupJid(groupJid) || !senderJid || dedupeKey.length < 16 || !messageIds.length) {
    return json({ error: "Queue source, sender, group and message identifiers are required." }, 400);
  }
  const group = await groupSettings(admin, groupJid);
  if (!group?.is_active) return json({ error: "This WhatsApp group is not approved for DOMA imports." }, 403);

  const { data: existing, error: existingError } = await admin
    .from("whatsapp_ingestion_jobs").select("id,state").eq("dedupe_key", dedupeKey).maybeSingle();
  if (existingError) throw new Error("Could not check the queue.");

  const payload = queuePayload(body.payload);
  const offered = Array.isArray(body.payload?.media) ? Math.min(body.payload.media.length, 30) : 0;
  const mediaDropped = reportDroppedMedia(offered, payload.media.length);

  const write = {
    group_jid: groupJid,
    sender_jid: senderJid,
    sender_phone: cleanPhone(senderJid, body.sender_phone),
    message_ids: messageIds,
    payload,
    state: "queued",
    available_at: new Date().toISOString(),
    lease_until: null,
    lock_token: null,
    locked_by: null,
    last_error: null,
  };
  if (existing) {
    if (existing.state === "completed") return json({ queued: false, duplicate: true, job_id: existing.id, media_dropped: mediaDropped });
    // A later description or rent for the same photos re-queues the same job.
    const { data, error } = await admin.from("whatsapp_ingestion_jobs").update(write).eq("id", existing.id).select("id,state").single();
    if (error || !data) throw new Error(error?.message || "Could not refresh the queued post.");
    return json({ queued: true, updated: true, job_id: data.id, media_dropped: mediaDropped });
  }
  const { data, error } = await admin.from("whatsapp_ingestion_jobs").insert({ ...write, dedupe_key: dedupeKey }).select("id,state").single();
  if (error || !data) throw new Error(error?.message || "Could not queue the post.");
  return json({ queued: true, job_id: data.id, media_dropped: mediaDropped });
}

async function queueClaim(admin: Admin, body: Row) {
  const { data, error } = await admin.rpc("claim_whatsapp_ingestion_jobs", {
    p_worker_id: value(body.worker_id, 120),
    p_limit: Math.max(1, Math.min(Math.floor(finiteNumber(body.limit) || 1), 5)),
    p_lease_seconds: Math.max(60, Math.min(Math.floor(finiteNumber(body.lease_seconds) || 900), 3600)),
  });
  if (error) throw new Error(error.message || "Could not claim queue jobs.");
  const jobs = (Array.isArray(data) ? data : []).map((job: Row) => ({
    id: job.id,
    dedupe_key: job.dedupe_key,
    group_jid: job.group_jid,
    sender_jid: job.sender_jid,
    sender_phone: job.sender_phone ?? null,
    message_ids: job.message_ids,
    payload: job.payload,
    lock_token: job.lock_token,
    attempts: job.attempts,
    max_attempts: job.max_attempts,
  }));
  return json({ jobs });
}

async function queueFinish(admin: Admin, body: Row) {
  const jobId = value(body.job_id, 80);
  const lockToken = value(body.lock_token, 80);
  const state = value(body.state, 30);
  if (!jobId || !lockToken || !["completed", "needs_price", "retry", "failed"].includes(state)) {
    return json({ error: "A claimed job and a valid state are required." }, 400);
  }
  const raw = body.result && typeof body.result === "object" ? body.result as Row : {};
  const update: Row = {
    state,
    lease_until: null,
    lock_token: null,
    locked_by: null,
    last_error: state === "retry" || state === "failed" ? value(body.error, 2_000) || "The worker could not finish this job." : null,
    result: { message: value(raw.message, 1_000), item_count: Math.max(0, Math.min(Math.floor(finiteNumber(raw.item_count) || 0), 100)) },
  };
  if (state === "retry") {
    const seconds = Math.max(30, Math.min(Math.floor(finiteNumber(body.retry_in_seconds) || 60), 86_400));
    update.available_at = new Date(Date.now() + seconds * 1_000).toISOString();
  }
  const { data, error } = await admin
    .from("whatsapp_ingestion_jobs").update(update)
    .eq("id", jobId).eq("lock_token", lockToken).eq("state", "processing")
    .select("id,state").maybeSingle();
  if (error) throw new Error(error.message || "Could not finish the job.");
  if (!data) return json({ error: "This job's lease expired or a newer post replaced it." }, 409);
  return json({ job: data });
}

// ---- Session store (values arrive encrypted by the bot) --------------------------

function authSessionId(input: unknown) {
  const id = value(input, 64);
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : "";
}

function authKey(input: unknown) {
  const key = typeof input === "string" ? input : "";
  return key.length >= 1 && key.length <= 400 && !/[\u0000-\u001f]/.test(key) ? key : "";
}

async function authState(admin: Admin, body: Row, action: string) {
  const sessionId = authSessionId(body.session_id);
  if (!sessionId) return json({ error: "A valid session_id is required." }, 400);

  if (action === "auth_state_list") {
    let query = admin.from("whatsapp_auth_state").select("key,value").eq("session_id", sessionId).order("key").limit(500);
    if (typeof body.after === "string" && body.after) query = query.gt("key", body.after);
    const { data, error } = await query;
    if (error) throw new Error("Could not load the WhatsApp session.");
    const rows = data || [];
    return json({ values: Object.fromEntries(rows.map((row: Row) => [row.key, row.value])), next: rows.length === 500 ? rows[rows.length - 1].key : null });
  }
  if (action === "auth_state_get") {
    const rawKeys = Array.isArray(body.keys) ? body.keys : [];
    const keys = [...new Set(rawKeys.map(authKey).filter(Boolean))];
    if (!keys.length || keys.length > 200 || keys.length !== rawKeys.length) return json({ error: "Between 1 and 200 valid keys are required." }, 400);
    const { data, error } = await admin.from("whatsapp_auth_state").select("key,value").eq("session_id", sessionId).in("key", keys);
    if (error) throw new Error("Could not load the WhatsApp session.");
    return json({ values: Object.fromEntries((data || []).map((row: Row) => [row.key, row.value])) });
  }
  if (action === "auth_state_set") {
    const entries = Array.isArray(body.entries) ? body.entries : [];
    if (!entries.length || entries.length > 100) return json({ error: "Between 1 and 100 entries are required." }, 400);
    const upserts = new Map<string, string>();
    const deletes = new Set<string>();
    for (const entry of entries) {
      const key = authKey(entry?.key);
      if (!key) return json({ error: "Every entry needs a valid key." }, 400);
      if (entry.value === null) {
        upserts.delete(key);
        deletes.add(key);
      } else if (typeof entry.value === "string" && entry.value.length > 0 && entry.value.length <= 1_048_576) {
        deletes.delete(key);
        upserts.set(key, entry.value);
      } else {
        return json({ error: "Entry values must be encrypted strings or null." }, 400);
      }
    }
    if (upserts.size) {
      const now = new Date().toISOString();
      const { error } = await admin.from("whatsapp_auth_state").upsert(
        [...upserts].map(([key, stored]) => ({ session_id: sessionId, key, value: stored, updated_at: now })),
        { onConflict: "session_id,key" },
      );
      if (error) throw new Error("Could not save the WhatsApp session.");
    }
    if (deletes.size) {
      const { error } = await admin.from("whatsapp_auth_state").delete().eq("session_id", sessionId).in("key", [...deletes]);
      if (error) throw new Error("Could not update the WhatsApp session.");
    }
    return json({ saved: upserts.size, removed: deletes.size });
  }
  const { error } = await admin.from("whatsapp_auth_state").delete().eq("session_id", sessionId);
  if (error) throw new Error("Could not clear the WhatsApp session.");
  return json({ cleared: true });
}

// ---- Ingest --------------------------------------------------------------------

async function verifiedAgentFor(admin: Admin, phone: string | null) {
  if (!phone) return null;
  const { data, error } = await admin.rpc("whatsapp_verified_agent_for_phone", { p_phone: phone });
  if (error) {
    console.warn("Agent match failed:", error.message);
    return null;
  }
  return typeof data === "string" && data ? data : null;
}

async function ingest(admin: Admin, body: Row) {
  const sourceMessageId = value(body.source_message_id, 300);
  const manageToken = value(body.manage_token, 200);
  const groupJid = value(body.group_jid, 200);
  const senderJid = value(body.sender_jid, 200);
  const price = finiteNumber(body.price);
  if (sourceMessageId.length < 8 || manageToken.length < 20 || !senderJid || value(body.title, 300).length < 3) {
    return json({ error: "Listing source, sender, management token and title are required." }, 400);
  }
  if (price === null || price <= 0 || price > MAX_RENT) return json({ error: "A rent between ₦1 and ₦1,000,000,000 is required." }, 400);
  if (price < minRent()) {
    // "Not created" rather than an error: the bot would otherwise retry the post
    // and never confirm its other properties to the agent.
    return json({ created: false, listing_id: null, skipped: "rent_below_minimum", minimum_rent: minRent() });
  }

  const { data: existing, error: existingError } = await admin
    .from("whatsapp_listing_meta").select("listing_id").eq("source_message_id", sourceMessageId).maybeSingle();
  if (existingError) throw new Error("Could not check the incoming post.");
  if (existing) return json({ created: false, listing_id: existing.listing_id });

  if (!validGroupJid(groupJid)) return json({ error: "The WhatsApp group ID is invalid." }, 400);
  const group = await groupSettings(admin, groupJid);
  if (!group?.is_active) return json({ error: "This WhatsApp group is not approved for DOMA imports." }, 403);

  const senderPhone = cleanPhone(senderJid, body.sender_phone);
  const agentId = await verifiedAgentFor(admin, senderPhone);
  const offeredMedia = Array.isArray(body.media) ? body.media : [];
  const media = offeredMedia
    .map((item: Row) => ({ url: allowedMediaUrl(item?.url), type: value(item?.type, 10) === "video" ? "video" : "image" }))
    .filter((item: Row) => item.url);

  let row;
  try {
    row = buildListingRow({ ...body, price, sender_phone: senderPhone, media }, {
      listingId: newListingId(),
      agentId,
      group: group || {},
      fallbackState: Deno.env.get("WHATSAPP_DEFAULT_STATE") || "",
    });
  } catch (error) {
    if (error instanceof RangeError) return json({ error: error.message }, 400);
    throw error;
  }

  const { data: listing, error: listingError } = await admin.from("listings").insert(row).select(LISTING_COLUMNS).single();
  if (listingError || !listing) throw new Error(listingError?.message || "Could not create the listing.");

  const { error: metaError } = await admin.from("whatsapp_listing_meta").insert({
    listing_id: listing.id,
    source_message_id: sourceMessageId,
    group_jid: groupJid,
    sender_jid: senderJid,
    sender_phone: senderPhone,
    sender_name: value(body.sender_name, 80) || null,
    source_text: value(body.source_text, 4_000) || null,
    manage_token_hash: await sha256(manageToken),
  });
  if (metaError) {
    // The unique source index handles replay races; never leave an orphan listing.
    await admin.from("listings").delete().eq("id", listing.id);
    if (metaError.code === "23505") {
      const { data: duplicate } = await admin.from("whatsapp_listing_meta").select("listing_id").eq("source_message_id", sourceMessageId).maybeSingle();
      return json({ created: false, listing_id: duplicate?.listing_id || null });
    }
    throw new Error(metaError.message || "Could not save the listing's source.");
  }

  return json({
    created: true,
    listing_id: listing.id,
    agent_verified: Boolean(agentId),
    media_dropped: reportDroppedMedia(offeredMedia.length, media.length),
    listing: {
      title: listing.title,
      price: listing.price,
      price_formatted: listing.price_formatted,
      period: listing.period,
      type: listing.type,
      area: listing.area,
      state: listing.state,
      campus: listing.campus,
      is_active: listing.is_active,
    },
  });
}

// ---- Agents: commands, catalog and per-listing links ------------------------------

function listingState(meta: Row, listing: Row) {
  if (meta.deleted_at) return "removed";
  if (meta.rented_at) return "rented";
  if (listing.is_active) return "live";
  return meta.reviewed_at ? "paused" : "pending";
}

function agentItem(listing: Row, meta: Row) {
  const media = Array.isArray(listing.media) ? listing.media : [];
  const image = media.find((item: Row) => item?.type !== "video" && typeof item?.url === "string");
  return {
    id: listing.id,
    title: listing.title,
    type: listing.type,
    price: listing.price,
    price_formatted: listing.price_formatted,
    period: listing.period,
    state: listing.state,
    area: listing.area,
    address: listing.address,
    spec1: listing.spec1,
    spec2: listing.spec2,
    campus: listing.campus,
    image: image?.url || null,
    media_count: media.length,
    listing_state: listingState(meta, listing),
    created_at: meta.created_at,
  };
}

// The agent's newest open listing, by the ID they posted under or their number.
async function latestOpenListing(admin: Admin, senderJid: string, phone: string | null) {
  const lookups = [admin.from("whatsapp_listing_meta").select("listing_id,created_at").eq("sender_jid", senderJid)];
  if (phone) lookups.push(admin.from("whatsapp_listing_meta").select("listing_id,created_at").eq("sender_phone", phone));
  const rows: Row[] = [];
  for (const query of lookups) {
    const { data, error } = await query.is("rented_at", null).is("deleted_at", null).order("created_at", { ascending: false }).limit(1);
    if (error) throw new Error("Could not find the agent's listing.");
    rows.push(...(data || []));
  }
  rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return rows[0]?.listing_id || null;
}

async function agentCommand(admin: Admin, body: Row) {
  const senderJid = value(body.sender_jid, 200);
  const command = value(body.command, 20).toLowerCase();
  if (!senderJid || !["rented", "delete"].includes(command)) return json({ error: "Unsupported command." }, 400);
  const listingId = await latestOpenListing(admin, senderJid, cleanPhone(senderJid, body.sender_phone));
  if (!listingId) return json({ found: false });

  const { data: listing } = await admin.from("listings").select("id,title").eq("id", listingId).maybeSingle();
  if (!listing) return json({ found: false });
  const { error } = await admin.from("listings").update({ is_active: false }).eq("id", listingId);
  if (error) throw new Error("Could not update the listing.");
  const stamp = new Date().toISOString();
  const { error: metaError } = await admin.from("whatsapp_listing_meta")
    .update(command === "rented" ? { rented_at: stamp } : { deleted_at: stamp }).eq("listing_id", listingId);
  if (metaError) throw new Error("Could not record the change.");
  return json({ found: true, listing: { id: listing.id, title: listing.title }, command });
}

// An HMAC of the agent's WhatsApp ID: the bot sends the same link every time,
// while whatsapp_agent_catalogs keeps only its hash.
async function catalogToken(senderJid: string) {
  const secret = Deno.env.get("WHATSAPP_INGEST_SECRET") || "";
  if (!secret) throw new Error("WHATSAPP_INGEST_SECRET is not configured.");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`agent-catalog:v1:${senderJid}`));
  return base64url(new Uint8Array(signature).slice(0, 24));
}

async function agentCatalogLink(admin: Admin, body: Row) {
  let senderJid = value(body.sender_jid, 200);
  if (!senderJid) return json({ error: "The agent's WhatsApp ID is required." }, 400);

  const countFor = async (jid: string) => {
    const { count, error } = await admin.from("whatsapp_listing_meta").select("listing_id", { count: "exact", head: true }).eq("sender_jid", jid);
    if (error) throw new Error("Could not count the agent's listings.");
    return count || 0;
  };
  let listingCount = await countFor(senderJid);
  // A direct message from the agent's number, for listings posted under a private ID.
  const phone = cleanPhone(senderJid, body.sender_phone);
  if (!listingCount && phone) {
    const { data } = await admin.from("whatsapp_listing_meta").select("sender_jid").eq("sender_phone", phone).order("created_at", { ascending: false }).limit(1);
    if (data?.[0]?.sender_jid) {
      senderJid = data[0].sender_jid;
      listingCount = await countFor(senderJid);
    }
  }

  const token = await catalogToken(senderJid);
  const { error } = await admin.from("whatsapp_agent_catalogs").upsert(
    { sender_jid: senderJid, token_hash: await sha256(token), updated_at: new Date().toISOString() },
    { onConflict: "sender_jid" },
  );
  if (error) throw new Error("Could not save the agent's link.");
  const site = siteUrl();
  return json({
    catalog_token: token,
    catalog_url: site ? `${site}/manage.html?catalog=${encodeURIComponent(token)}` : "",
    listing_count: listingCount,
  });
}

async function catalogSender(admin: Admin, body: Row) {
  const token = value(body.catalog_token, 200);
  if (token.length < 20) return "";
  const { data, error } = await admin.from("whatsapp_agent_catalogs").select("sender_jid").eq("token_hash", await sha256(token)).maybeSingle();
  if (error) throw new Error("Could not open this link.");
  return value(data?.sender_jid, 200);
}

async function catalogGet(admin: Admin, body: Row) {
  const senderJid = await catalogSender(admin, body);
  if (!senderJid) return json({ error: "This link is wrong or no longer works." }, 404);
  const { data, error } = await admin
    .from("whatsapp_listing_meta")
    .select(`${META_COLUMNS},listings(${LISTING_COLUMNS})`)
    .eq("sender_jid", senderJid)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) throw new Error("Could not load your listings.");
  const items = (data || []).flatMap((row: Row) => {
    const listing = Array.isArray(row.listings) ? row.listings[0] : row.listings;
    return listing ? [agentItem(listing, row)] : [];
  });
  return json({ items, agent_name: (data || []).map((row: Row) => row.sender_name).find(Boolean) || "" });
}

async function loadAgentListing(admin: Admin, listingId: string, match: { senderJid?: string; tokenHash?: string }) {
  if (!listingId) return null;
  let query = admin.from("whatsapp_listing_meta").select(META_COLUMNS).eq("listing_id", listingId);
  if (match.senderJid) query = query.eq("sender_jid", match.senderJid);
  if (match.tokenHash) query = query.eq("manage_token_hash", match.tokenHash);
  const { data: meta, error } = await query.maybeSingle();
  if (error) throw new Error("Could not find this listing.");
  if (!meta) return null;
  const { data: listing, error: listingError } = await admin.from("listings").select(LISTING_COLUMNS).eq("id", listingId).maybeSingle();
  if (listingError) throw new Error("Could not load this listing.");
  return listing ? { meta: meta as Row, listing: listing as Row } : null;
}

// An agent's edit, "rented" or "remove" from manage.html. Rent changes stay
// live; text changes on a live listing go back to review, so an approved
// listing cannot be turned into something else unseen. Returns an error
// response, or null when saved.
async function changeListing(admin: Admin, current: { meta: Row; listing: Row }, body: Row) {
  const { meta, listing } = current;
  if (meta.deleted_at) return json({ error: "This listing has already been removed." }, 410);
  const mode = value(body.mode, 20);
  const stamp = new Date().toISOString();

  if (mode === "rented" || mode === "remove") {
    const { error } = await admin.from("listings").update({ is_active: false }).eq("id", listing.id);
    if (error) throw new Error("Could not update this listing.");
    const { error: metaError } = await admin.from("whatsapp_listing_meta")
      .update(mode === "rented" ? { rented_at: stamp } : { deleted_at: stamp }).eq("listing_id", listing.id);
    if (metaError) throw new Error("Could not update this listing.");
    return null;
  }
  if (mode === "relist") {
    if (!meta.rented_at) return json({ error: "Only a rented listing can be listed again." }, 409);
    const { error } = await admin.from("whatsapp_listing_meta").update({ rented_at: null, reviewed_at: null }).eq("listing_id", listing.id);
    if (error) throw new Error("Could not list this property again.");
    return null;
  }
  if (meta.rented_at) return json({ error: "Rented listings cannot be edited. List it again first." }, 409);

  const updates = body.updates && typeof body.updates === "object" ? body.updates as Row : {};
  const patch: Row = {};
  let textChanged = false;
  const price = "price" in updates ? finiteNumber(updates.price) : null;
  if ("price" in updates) {
    if (price === null || price < minRent() || price > MAX_RENT) return json({ error: `Enter a rent between ${formatNaira(minRent())} and ${formatNaira(MAX_RENT)}.` }, 400);
    patch.price = Math.round(price);
    patch.price_formatted = formatNaira(price);
  }
  if ("period" in updates) patch.period = normalizePeriod(updates.period);
  const textField = (key: string, column: string, max: number, required = false) => {
    if (!(key in updates)) return null;
    const cleaned = cleanListingText(value(updates[key], max * 2), price ?? listing.price).slice(0, max);
    if (required && cleaned.length < 3) return `The ${key} must be at least 3 characters, not counting the rent.`;
    if (cleaned !== (listing[column] || "")) {
      patch[column] = cleaned || null;
      textChanged = true;
    }
    return null;
  };
  const problem = textField("title", "title", 140, true) || textField("area", "area", 80, true)
    || textField("address", "address", 200) || textField("spec1", "spec1", 60) || textField("spec2", "spec2", 60);
  if (problem) return json({ error: problem }, 400);
  if (patch.area) {
    const coords = coordinatesFor(listing.state, `${patch.area} ${patch.address || listing.address || ""}`);
    patch.lat = Math.round(coords.lat * 1e6) / 1e6;
    patch.lng = Math.round(coords.lng * 1e6) / 1e6;
  }
  if (!Object.keys(patch).length) return json({ error: "Nothing was changed." }, 400);
  if (textChanged && listing.is_active) patch.is_active = false;

  const { error } = await admin.from("listings").update(patch).eq("id", listing.id);
  if (error) throw new Error("Could not save your changes.");
  if (textChanged) await admin.from("whatsapp_listing_meta").update({ reviewed_at: null }).eq("listing_id", listing.id);
  return null;
}

async function catalogUpdate(admin: Admin, body: Row) {
  const senderJid = await catalogSender(admin, body);
  if (!senderJid) return json({ error: "This link is wrong or no longer works." }, 404);
  const listingId = value(body.listing_id, 80);
  const current = await loadAgentListing(admin, listingId, { senderJid });
  if (!current) return json({ error: "This listing is not one of yours." }, 404);
  const failure = await changeListing(admin, current, body);
  if (failure) return failure;
  const refreshed = await loadAgentListing(admin, listingId, { senderJid });
  if (!refreshed) throw new Error("Could not reload this listing.");
  return json({ item: agentItem(refreshed.listing, refreshed.meta) });
}

async function manageGet(admin: Admin, body: Row) {
  const token = value(body.manage_token, 200);
  if (token.length < 20) return json({ error: "This link is incomplete." }, 400);
  const current = await loadAgentListing(admin, value(body.listing_id, 80), { tokenHash: await sha256(token) });
  return current ? json({ item: agentItem(current.listing, current.meta) }) : json({ error: "This link is wrong or no longer works." }, 404);
}

async function manageUpdate(admin: Admin, body: Row) {
  const token = value(body.manage_token, 200);
  if (token.length < 20) return json({ error: "This link is incomplete." }, 400);
  const tokenHash = await sha256(token);
  const listingId = value(body.listing_id, 80);
  const current = await loadAgentListing(admin, listingId, { tokenHash });
  if (!current) return json({ error: "This link is wrong or no longer works." }, 404);
  const failure = await changeListing(admin, current, body);
  if (failure) return failure;
  const refreshed = await loadAgentListing(admin, listingId, { tokenHash });
  if (!refreshed) throw new Error("Could not reload this listing.");
  return json({ item: agentItem(refreshed.listing, refreshed.meta) });
}

// ---- Admin (admin.html → WhatsApp) -----------------------------------------------

async function requireAdmin(admin: Admin, req: Request) {
  const authorization = req.headers.get("authorization") || "";
  const accessToken = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (!accessToken) throw new HttpError(403, "Administrator access is required.");
  const { data: authData, error: authError } = await admin.auth.getUser(accessToken);
  if (authError || !authData?.user) throw new HttpError(403, "Administrator access is required.");
  const { data: profile, error } = await admin.from("profiles").select("role").eq("id", authData.user.id).maybeSingle();
  if (error) throw new Error("Could not verify the administrator account.");
  if (profile?.role !== "admin") throw new HttpError(403, "Administrator access is required.");
  return authData.user.id;
}

const GROUP_COLUMNS = "id,group_jid,display_name,is_active,default_state,default_area,discovered_by_bot,created_at,updated_at";

async function pendingListingIds(admin: Admin) {
  const ids: string[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin
      .from("whatsapp_listing_meta")
      .select("listing_id,listings!inner(is_active)")
      .is("rented_at", null).is("deleted_at", null).is("reviewed_at", null)
      .eq("listings.is_active", false)
      .order("created_at", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error("Could not list the listings waiting for review.");
    (data || []).forEach((row: Row) => ids.push(String(row.listing_id)));
    if (!data || data.length < 1000) break;
  }
  return ids;
}

async function adminAction(admin: Admin, req: Request, body: Row) {
  const adminId = await requireAdmin(admin, req);
  const command = value(body.command, 40);

  if (command === "list_groups") {
    const { data, error } = await admin.from("whatsapp_group_settings").select(GROUP_COLUMNS)
      .order("is_active", { ascending: false }).order("created_at", { ascending: false });
    if (error) throw new Error("Could not load the WhatsApp groups.");
    return json({ groups: data || [] });
  }

  if (command === "add_group") {
    const groupJid = value(body.group_jid, 100);
    if (!validGroupJid(groupJid)) return json({ error: "Enter a WhatsApp group ID ending in @g.us." }, 400);
    const { data, error } = await admin.from("whatsapp_group_settings")
      .insert({ group_jid: groupJid, display_name: value(body.display_name, 120), is_active: true, created_by: adminId })
      .select(GROUP_COLUMNS).single();
    if (error?.code === "23505") return json({ error: "This group is already in the list." }, 409);
    if (error) throw new Error(error.message || "Could not save this group.");
    return json({ group: data }, 201);
  }

  if (command === "update_group") {
    const groupId = value(body.group_id, 80);
    if (!groupId) return json({ error: "A group is required." }, 400);
    const patch: Row = {};
    if ("is_active" in body) patch.is_active = body.is_active === true;
    if ("display_name" in body) patch.display_name = value(body.display_name, 120);
    if ("default_state" in body) {
      const state = value(body.default_state, 40);
      if (state && !matchState(state)) return json({ error: "Choose one of DOMA's states." }, 400);
      patch.default_state = state ? matchState(state) : null;
    }
    if ("default_area" in body) patch.default_area = value(body.default_area, 80) || null;
    if (!Object.keys(patch).length) return json({ error: "Nothing to change." }, 400);
    const { data, error } = await admin.from("whatsapp_group_settings").update(patch).eq("id", groupId).select(GROUP_COLUMNS).maybeSingle();
    if (error) throw new Error("Could not update this group.");
    if (!data) return json({ error: "Group not found." }, 404);
    return json({ group: data });
  }

  if (command === "delete_group") {
    const groupId = value(body.group_id, 80);
    if (!groupId) return json({ error: "A group is required." }, 400);
    const { error } = await admin.from("whatsapp_group_settings").delete().eq("id", groupId);
    if (error) throw new Error("Could not remove this group.");
    return json({ removed: true });
  }

  if (command === "list_listings") {
    const { data, error } = await admin
      .from("whatsapp_listing_meta")
      .select(`${META_COLUMNS},listings(${LISTING_COLUMNS})`)
      .order("created_at", { ascending: false })
      .limit(300);
    if (error) throw new Error("Could not load the WhatsApp listings.");
    const groupJids = [...new Set((data || []).map((row: Row) => row.group_jid))];
    const { data: groups } = groupJids.length
      ? await admin.from("whatsapp_group_settings").select("group_jid,display_name").in("group_jid", groupJids)
      : { data: [] };
    const groupNames = new Map((groups || []).map((group: Row) => [group.group_jid, group.display_name]));
    const listings = (data || []).flatMap((row: Row) => {
      const listing = Array.isArray(row.listings) ? row.listings[0] : row.listings;
      if (!listing) return [];
      return [{
        ...listing,
        listing_state: listingState(row, listing),
        group_name: groupNames.get(row.group_jid) || "WhatsApp group",
        sender_name: row.sender_name,
        sender_phone: row.sender_phone,
        source_text: row.source_text,
        imported_at: row.created_at,
        verified_agent: Boolean(listing.agent_id),
      }];
    });
    const pending = await pendingListingIds(admin).catch(() => null);
    return json({ listings, pending_count: pending ? pending.length : null });
  }

  if (command === "update_listing") {
    const listingId = value(body.listing_id, 80);
    const mode = value(body.mode, 20);
    if (!listingId || !["activate", "pause", "remove"].includes(mode)) return json({ error: "A valid listing action is required." }, 400);
    const { data: meta, error } = await admin.from("whatsapp_listing_meta").select("listing_id,rented_at,deleted_at").eq("listing_id", listingId).maybeSingle();
    if (error) throw new Error("Could not find this listing.");
    if (!meta) return json({ error: "WhatsApp listing not found." }, 404);
    if (mode === "activate" && (meta.rented_at || meta.deleted_at)) return json({ error: "Rented or removed listings cannot be put live." }, 409);
    const { error: listingError } = await admin.from("listings").update({ is_active: mode === "activate" }).eq("id", listingId);
    if (listingError) throw new Error("Could not update the listing.");
    const stamp = new Date().toISOString();
    const metaPatch: Row = { reviewed_at: stamp };
    if (mode === "remove") metaPatch.deleted_at = stamp;
    await admin.from("whatsapp_listing_meta").update(metaPatch).eq("listing_id", listingId);
    return json({ updated: true, mode });
  }

  if (command === "activate_all") {
    const ids = await pendingListingIds(admin);
    let activated = 0;
    const stamp = new Date().toISOString();
    for (let start = 0; start < ids.length; start += 200) {
      const part = ids.slice(start, start + 200);
      const { data, error } = await admin.from("listings").update({ is_active: true }).in("id", part).select("id");
      if (error) throw new Error(activated ? `Put ${activated} live, then stopped: ${error.message}` : "Could not put the listings live.");
      await admin.from("whatsapp_listing_meta").update({ reviewed_at: stamp }).in("listing_id", part);
      activated += (data || []).length;
    }
    return json({ activated, pending: ids.length });
  }

  return json({ error: "Unknown administrator action." }, 400);
}

// ---- Router ---------------------------------------------------------------------

const BOT_ACTIONS: Record<string, (admin: Admin, body: Row) => Promise<Response>> = {
  ingest,
  queue_enqueue: queueEnqueue,
  queue_claim: queueClaim,
  queue_finish: queueFinish,
  agent_command: agentCommand,
  agent_catalog_link: agentCatalogLink,
  collector_groups: (admin) => collectorGroups(admin),
  report_groups: reportGroups,
  media_upload: mediaUpload,
  auth_state_list: (admin, body) => authState(admin, body, "auth_state_list"),
  auth_state_get: (admin, body) => authState(admin, body, "auth_state_get"),
  auth_state_set: (admin, body) => authState(admin, body, "auth_state_set"),
  auth_state_clear: (admin, body) => authState(admin, body, "auth_state_clear"),
};

const PUBLIC_ACTIONS: Record<string, (admin: Admin, body: Row) => Promise<Response>> = {
  catalog_get: catalogGet,
  catalog_update: catalogUpdate,
  manage_get: manageGet,
  manage_update: manageUpdate,
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!supabaseUrl || !serviceKey) throw new Error("Supabase service configuration is missing.");
    const body = await req.json().catch(() => ({})) as Row;
    const action = value(body.action, 40);
    const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    if (BOT_ACTIONS[action]) {
      requireCollectorSecret(req);
      return await BOT_ACTIONS[action](admin, body);
    }
    if (PUBLIC_ACTIONS[action]) return await PUBLIC_ACTIONS[action](admin, body);
    if (action === "admin") return await adminAction(admin, req, body);
    return json({ error: "Unknown action." }, 400);
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    console.error("whatsapp-listing-action error:", error);
    return json({ error: error instanceof Error ? error.message : "Could not process the request." }, 500);
  }
});
