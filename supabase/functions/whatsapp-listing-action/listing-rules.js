// How a parsed WhatsApp post becomes a row in public.listings.
//
// Plain JavaScript with no Deno or Node APIs, so the Edge Function imports it
// and `node --test` checks it. The places below copy ui.js (NIGERIAN_STATES,
// NIGERIAN_CAMPUSES) and app.js (NIGERIAN_GEO_DIRECTORY,
// matchCoordinatesForArea): keep them in step when you add places there, so
// WhatsApp listings land on the map where agent-portal listings would.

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
