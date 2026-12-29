// Reads WhatsApp property posts into DOMA rental listings.
//
// The price engine (Naira formats, words, phone/year rejection) comes from
// BUYSELL's Bot 2. On top of it this file knows about rent: which figure in a
// post is the rent and which are agency/agreement/caution fees, how often the
// rent is paid, and whether the post offers a property at all (people also post
// requests, land for sale and shortlets, which DOMA does not list).
import Groq, { toFile } from 'groq-sdk';
import 'dotenv/config';

const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY || 'not_configured',
  defaultHeaders: { 'Accept-Encoding': 'gzip, deflate, br' },
});

const PRICE_WORDS = new Map([
  ['zero', 0], ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5],
  ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10],
  ['eleven', 11], ['twelve', 12], ['thirteen', 13], ['fourteen', 14], ['fifteen', 15],
  ['sixteen', 16], ['seventeen', 17], ['eighteen', 18], ['nineteen', 19],
  ['twenty', 20], ['thirty', 30], ['forty', 40], ['fifty', 50], ['sixty', 60],
  ['seventy', 70], ['eighty', 80], ['ninety', 90],
]);

// Words that put a number next to them in a price role. Fee words are included
// so their figures are found; pickRentPrice then tells rent from fees.
const PRICE_CONTEXT = '(?:price|cost|amount|rent(?:\\s+fee)?|annual\\s+rent|rate|asking(?:\\s+price)?|going\\s+for|for|at|only|fixed|firm|nego(?:tiable)?|total(?:\\s+package)?|package|caution(?:\\s+fee)?|agreement(?:\\s+fee)?|agency(?:\\s+fee)?|agent\\s+fee|commission|legal(?:\\s+fee)?|service\\s+charge|inspection(?:\\s+fee)?)';
const NUMERIC_PRICE = '(?:\\d{1,3}(?:[ ,]\\d{3})+(?:\\.\\d+)?|\\d+(?:[.,]\\d+)?)';
const SCALE = '(?:k|m|mil|thousand|million)';
const MAX_AMOUNT = 1_000_000_000;
const MAX_VISION_IMAGES_PER_REQUEST = 3;
const MAX_INLINE_IMAGE_BYTES = 1_500_000;

// Groq's on-demand tier limits output tokens per minute; keep each response small.
function outputTokenLimit(envName, fallback) {
  const requested = Number(process.env[envName]);
  const value = Number.isFinite(requested) ? requested : fallback;
  return Math.max(160, Math.min(value, 800));
}
const GROQ_VISION_MAX_TOKENS = outputTokenLimit('GROQ_VISION_MAX_TOKENS', 600);
const GROQ_TEXT_MAX_TOKENS = outputTokenLimit('GROQ_TEXT_MAX_TOKENS', 520);

function normalisePriceText(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/[–—]/g, '-')
    .trim();
}

function parseNumberWords(value) {
  const tokens = normalisePriceText(value).toLowerCase()
    .replace(/\b(?:naira|ngn|only|and)\b/g, ' ')
    .replace(/[^a-z\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter(Boolean);
  if (!tokens.some(token => PRICE_WORDS.has(token) || token === 'hundred' || token === 'thousand' || token === 'million')) return null;

  let total = 0;
  let current = 0;
  for (const token of tokens) {
    if (PRICE_WORDS.has(token)) {
      current += PRICE_WORDS.get(token);
    } else if (token === 'hundred') {
      current = Math.max(1, current) * 100;
    } else if (token === 'thousand' || token === 'million') {
      current = Math.max(1, current) * (token === 'thousand' ? 1_000 : 1_000_000);
      total += current;
      current = 0;
    } else {
      return null;
    }
  }
  const amount = total + current;
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

/** Converts common Nigerian price formats to a whole-naira amount. */
export function parseNairaAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 && value <= MAX_AMOUNT ? Math.round(value) : null;
  let source = normalisePriceText(value);
  if (!source) return null;

  const wordAmount = parseNumberWords(source);
  if (wordAmount !== null && /[a-z]/i.test(source) && !/\d/.test(source)) return wordAmount;

  source = source
    .toLowerCase()
    .replace(/(?:₦|\bngn\b|\bnaira\b|\bn(?=\s*\d)|#(?=\s*\d))/gi, '')
    .trim();
  const match = source.match(new RegExp(`(${NUMERIC_PRICE})\\s*(${SCALE})?`, 'i'));
  if (!match) return null;
  let numericText = match[1].replace(/\s/g, '');
  const scale = String(match[2] || '').toLowerCase();

  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(numericText)) {
    numericText = numericText.replace(/,/g, '');
  } else if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(numericText)) {
    numericText = numericText.replace(/\./g, '').replace(',', '.');
  } else if (numericText.includes(',') && !numericText.includes('.')) {
    numericText = numericText.replace(',', '.');
  }

  const numeric = Number(numericText);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  const multiplier = /^(?:k|thousand)$/i.test(scale) ? 1_000 : /^(?:m|mil|million)$/i.test(scale) ? 1_000_000 : 1;
  const amount = Math.round(numeric * multiplier);
  return amount > 0 && amount <= MAX_AMOUNT ? amount : null;
}

function isLikelyPhoneOrYear(raw, amount) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length >= 10) return true;
  return digits.length === 4 && amount >= 1900 && amount <= 2100;
}

/** Extracts Nigerian price candidates without treating dates and phone numbers as prices. */
export function extractNairaPriceCandidates(text, { mediaContext = false } = {}) {
  const source = normalisePriceText(text);
  if (!source) return [];
  const candidates = [];
  const addMatches = (pattern, confidence) => {
    for (const match of source.matchAll(pattern)) {
      const raw = match[0];
      const amount = parseNairaAmount(raw);
      if (amount === null || isLikelyPhoneOrYear(raw, amount)) continue;
      candidates.push({ raw, amount, index: match.index ?? 0, confidence });
    }
  };

  addMatches(new RegExp(`(?:₦|\\bngn\\b|\\bnaira\\b|\\bN(?=\\s*\\d)|#(?=\\s*\\d))\\s*${NUMERIC_PRICE}(?:\\s*${SCALE})?`, 'gi'), 'explicit');
  addMatches(new RegExp(`\\b${NUMERIC_PRICE}\\s*${SCALE}\\b`, 'gi'), 'scaled');
  addMatches(new RegExp(`\\b${PRICE_CONTEXT}\\b\\s*[:=#-]?\\s*${NUMERIC_PRICE}(?:\\s*${SCALE})?`, 'gi'), 'contextual');
  addMatches(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, 'grouped');

  if (mediaContext) {
    addMatches(/\b\d{1,3}\s\d{3}\b/g, 'spaced');
    addMatches(/\b\d{4,9}\b/g, 'media-bare');
  } else {
    addMatches(/\b\d{5,9}\b/g, 'text-bare');
  }

  const wordContext = new RegExp(`(?:\\b${PRICE_CONTEXT}\\b|\\bnaira\\b|\\bngn\\b)\\s*[:=#-]?\\s*([a-z][a-z\\s-]{2,80})`, 'gi');
  for (const match of source.matchAll(wordContext)) {
    const amount = parseNumberWords(match[1]);
    if (amount !== null && amount <= MAX_AMOUNT) {
      candidates.push({ raw: match[0], amount, index: match.index ?? 0, confidence: 'words' });
    }
  }
  const wordCurrency = /\b([a-z][a-z\s-]{2,80}?)\s+(?:naira|ngn)\b/gi;
  for (const match of source.matchAll(wordCurrency)) {
    const amount = parseNumberWords(match[1]);
    if (amount !== null && amount <= MAX_AMOUNT) {
      candidates.push({ raw: match[0], amount, index: match.index ?? 0, confidence: 'words' });
    }
  }

  const unique = new Map();
  for (const candidate of candidates) {
    const key = `${candidate.index}:${candidate.raw.toLowerCase()}`;
    if (!unique.has(key)) unique.set(key, candidate);
  }
  return [...unique.values()].sort((a, b) => a.index - b.index);
}

export function hasPriceInText(text, { mediaContext = false } = {}) {
  return extractNairaPriceCandidates(text, { mediaContext }).length > 0;
}

export function stripPriceFromText(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(new RegExp(`\\b${PRICE_CONTEXT}\\b\\s*[:=#-]?\\s*(?:₦|NGN|Naira|N|#)?\\s*${NUMERIC_PRICE}(?:\\s*${SCALE})?`, 'gi'), '')
    .replace(new RegExp(`(?:₦|\\bngn\\b|\\bnaira\\b|\\bN(?=\\s*\\d)|#(?=\\s*\\d))\\s*${NUMERIC_PRICE}(?:\\s*${SCALE})?`, 'gi'), '')
    .replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, '')
    .replace(/(^|\s)\d+(?:[.,]\d+)?\s*(?:k|m|mil)\b/gi, '$1')
    .replace(/\b(?:per\s+annum|p\.a\.?|per\s+(?:year|month|semester|session)|yearly|monthly)\b/gi, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*([.,;:!?-])\s*([.,;:!?-])+/g, '$1')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/^\s*[,:;-]\s*/gm, '')
    .replace(/\s*[,:;-]\s*$/gm, '')
    .replace(/\n\s*\n\s*\n/g, '\n\n')
    .trim();
}

// ---- Rent-specific rules ---------------------------------------------------

const FEE_WORDS = /\b(?:agreement|agency|agent(?:'s)?\s*fee|commission|caution|legal|service\s*charge|damage|inspection|maintenance|levy|deposit)\b/i;
const TOTAL_WORDS = /\b(?:total|package|all\s*in|altogether)\b/i;
const RENT_WORDS = /\b(?:rent(?:al)?|per\s*annum|p\.a|yearly|annual(?:ly)?|per\s*(?:year|yr|month|semester|session)|a\s+year|monthly)\b/i;
const PERIOD_AFTER = /^\s*(?:\/\s*(?:yr|year|annum|month|mo)|per\b|a\s+(?:year|month)|p\.a|yearly|monthly|annual|rent)/i;

/**
 * The rent in a post. Listings often add fees ("Rent 250k, Agreement 25k,
 * Agency 25k, Caution 20k, Total 320k"). Each figure is judged by its own
 * clause (back to the previous figure, comma, semicolon or line break), whose
 * first label word decides, and by a period right after it ("250k per annum").
 * The rent wins, then a figure with no label, then a total/package as the last
 * resort. Fees never win.
 */
export function pickRentPrice(text, { mediaContext = false } = {}) {
  const source = normalisePriceText(text);
  const candidates = extractNairaPriceCandidates(source, { mediaContext });
  if (!candidates.length) return null;

  // Several patterns can match one figure ("Rent: 250k" and "250k"); keep the
  // widest match for each figure, by where it ends.
  const byEnd = new Map();
  for (const candidate of candidates) {
    const end = candidate.index + candidate.raw.length;
    const kept = byEnd.get(end);
    if (!kept || candidate.index < kept.index) byEnd.set(end, candidate);
  }

  const firstAt = (pattern, haystack) => {
    const match = pattern.exec(haystack);
    return match ? match.index : Infinity;
  };
  let previousEnd = 0;
  const scored = [...byEnd.entries()].sort((a, b) => a[0] - b[0]).map(([end, candidate]) => {
    const before = candidate.index - 1;
    const clauseStart = Math.max(previousEnd, ...['\n', ',', ';', '|'].map(mark => source.lastIndexOf(mark, before) + 1));
    const lead = source.slice(clauseStart, end);
    const lineEnd = source.indexOf('\n', end);
    const trail = source.slice(end, lineEnd === -1 ? undefined : lineEnd).split(/\d/)[0].slice(0, 25);
    previousEnd = end;
    const labels = [['rent', firstAt(RENT_WORDS, lead)], ['fee', firstAt(FEE_WORDS, lead)], ['total', firstAt(TOTAL_WORDS, lead)]]
      .filter(([, at]) => at !== Infinity)
      .sort((a, b) => a[1] - b[1]);
    const label = labels[0]?.[0] || (PERIOD_AFTER.test(trail) ? 'rent' : '');
    const rank = { rent: 0, '': 1, total: 2, fee: 3 }[label];
    return { rank, candidate };
  });
  const best = scored.filter(entry => entry.rank <= 2).sort((a, b) => a.rank - b.rank)[0];
  return best ? best.candidate : null;
}

const PERIOD_PATTERNS = [
  ['night', /\b(?:per|a|\/)\s*(?:night|day|week)\b|\bnightly\b|\bshort[\s-]*let\b/i],
  ['month', /\b(?:per|a|\/)\s*(?:month|mnth|mth)\b|\bmonthly\b|\/\s*mo\b/i],
  ['semester', /\b(?:per|a|\/)\s*semester\b|\bsemesterly\b/i],
  ['2years', /\b(?:2|two)\s*(?:years?|yrs?)\s*(?:upfront|rent|payment)\b|\b(?:2|two)\s*years?\s*(?:min(?:imum)?|required)\b/i],
  ['year', /\bper\s*annum\b|\bp\.a\b\.?|\b(?:per|a|\/|1)\s*(?:year|yr|annum|session)\b|\byearly\b|\bannual(?:ly)?\b/i],
];

/** "year" | "month" | "semester" | "2years" | "night" | null */
export function detectPeriod(text) {
  const source = String(text || '');
  for (const [period, pattern] of PERIOD_PATTERNS) {
    if (pattern.test(source)) return period;
  }
  return null;
}

const REQUEST_PATTERN = /(?:^|[\n.!?]\s*)(?:pls|please|hello|hi|good\s+(?:morning|afternoon|evening))?[\s,!.]*(?:i|we|my\s+\w+)\s*(?:urgently\s+)?(?:need|want|am\s+looking|'m\s+looking|are\s+looking|dey\s+find)\b|\b(?:who\s+(?:has|have|get)|anyone\s+(?:with|has|have)|looking\s+for|in\s+need\s+of|urgently\s+need(?:ed)?|my\s+budget\s+is)\b/i;
// "We need tenants" / "looking for serious tenants" is an agent advertising.
const AGENT_SEEKING_TENANTS = /\b(?:need(?:s|ed)?|looking\s+for|seeking)\s+(?:a\s+|an\s+|serious\s+|responsible\s+|decent\s+)*(?:tenants?|occupants?|clients?|students?\s+to\s+(?:rent|occupy))\b/i;
const SALE_PATTERN = /\b(?:for\s+sale|selling|land\s+for|plots?\s+of\s+land|c\s*of\s*o|survey\s+plan|deed\s+of|governor'?s?\s+consent|outright(?:\s+sale)?|buy\s+and\s+(?:build|move))\b/i;
const LET_PATTERN = /\b(?:to\s+let|for\s+rent|rent(?:al)?|lease|letting|tenants?|per\s+annum|p\.a)\b/i;
const AVAILABLE_PATTERN = /\b(?:available|vacant|to\s+let|for\s+rent|rent(?:al)?|lease|letting|tenants?)\b/i;

function isRequest(source) {
  return REQUEST_PATTERN.test(source) && !AGENT_SEEKING_TENANTS.test(source);
}

/** "rent" | "sale" | "shortlet" | "request" | "other" — a quick local judgement. */
export function detectKind(text) {
  const source = String(text || '');
  if (isRequest(source)) return 'request';
  if (SALE_PATTERN.test(source) && !LET_PATTERN.test(source)) return 'sale';
  if (detectPeriod(source) === 'night') return 'shortlet';
  if (AVAILABLE_PATTERN.test(source) || PROPERTY_TERMS.test(source)) return 'rent';
  return 'other';
}

const PROPERTY_TERMS = /\b(?:self[\s-]?con(?:tain(?:ed|s)?|s)?|room\s*(?:and|&|n)\s*parlou?r|single\s+room|mini[\s-]?flat|\d\s*[-\s]?bed(?:room)?s?|bedroom|flat|duplex|bungalow|apartment|terrace|penthouse|studio|hostel|lodge|bed\s?space|bq|boys'?\s*quarters?|shop|store|office\s+space|warehouse|plaza|to\s+let|for\s+rent|per\s+annum|p\.a\b|caution\s+fee|agreement|agency\s+fee|inspection)\b/i;
const STORE_TERMS = /\b(?:shop|store|office(?:\s+space)?|warehouse|plaza|kiosk|showroom|commercial\s+(?:space|property)|event\s+(?:hall|centre|center))\b/i;
const STUDENT_TERMS = /\b(?:hostel|lodge|students?|bed\s?space|campus|off[\s-]?campus|school\s+gate|main\s+gate|perm(?:anent)?\s+site)\b/i;

// Universities and polytechnics DOMA knows (ui.js NIGERIAN_CAMPUSES short names).
const CAMPUS_SHORTS = ['UNILAG', 'LASU', 'YabaTech', 'UniAbuja', 'UNIPORT', 'RSU', 'UI', 'LAUTECH', 'UNIBEN', 'AAU', 'EDSU', 'Auchi Poly', 'FUNAAB', 'OOU', 'OAU', 'FUTA', 'UNN', 'ESUT', 'UNIZIK', 'DELSU', 'BUK', 'ABU'];

// Short codes (UI, ABU, OAU, LASU…) are also names and words ("Call Abu"), so
// they only count in capitals; longer ones (Uniben, Unilag) in any case.
export function detectCampus(text) {
  const source = String(text || '');
  for (const short of CAMPUS_SHORTS) {
    const escaped = short.replace(/\s+/g, '\\s*');
    const flags = short.length >= 5 ? 'i' : '';
    if (new RegExp(`(^|[^A-Za-z])${escaped}([^A-Za-z]|$)`, flags).test(source)) return short;
  }
  if (/\bauchi\s+polytechnic\b/i.test(source)) return 'Auchi Poly';
  return null;
}

/** "house" | "student" | "store" */
export function detectType(text) {
  const source = String(text || '');
  if (STORE_TERMS.test(source)) return 'store';
  if (STUDENT_TERMS.test(source) || detectCampus(source)) return 'student';
  return 'house';
}

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };

/** What is being let, e.g. "Self-contain", "3-bedroom flat", "Shop". */
export function detectUnit(text) {
  const source = String(text || '');
  const beds = source.match(/\b(\d|one|two|three|four|five|six)\s*[-\s]?\s*(?:bed(?:room)?s?|bdrm|br)\b/i);
  if (beds) {
    const count = NUMBER_WORDS[beds[1].toLowerCase()] || Number(beds[1]);
    const kind = /\bduplex\b/i.test(source) ? 'duplex'
      : /\bbungalow\b/i.test(source) ? 'bungalow'
        : /\bterrace\b/i.test(source) ? 'terrace'
          : /\bpenthouse\b/i.test(source) ? 'penthouse' : 'flat';
    return `${count}-bedroom ${kind}`;
  }
  const units = [
    [/\bmini[\s-]?flat\b/i, 'Mini flat'],
    [/\broom\s*(?:and|&|n)\s*parlou?r\b/i, 'Room and parlour'],
    [/\bself[\s-]?con(?:tain(?:ed|s)?|s)?\b/i, 'Self-contain'],
    [/\bbed\s?space\b/i, 'Bedspace'],
    [/\bsingle\s+room\b/i, 'Single room'],
    [/\bstudio\b/i, 'Studio apartment'],
    [/\bduplex\b/i, 'Duplex'],
    [/\bbungalow\b/i, 'Bungalow'],
    [/\bwarehouse\b/i, 'Warehouse'],
    [/\boffice(?:\s+space)?\b/i, 'Office space'],
    [/\b(?:shop|store|kiosk)\b/i, 'Shop'],
    [/\bhostel\b/i, 'Hostel room'],
  ];
  for (const [pattern, label] of units) if (pattern.test(source)) return label;
  return null;
}

const FEATURES = [
  [/\b(?:borehole|running\s+water|steady\s+water)\b/i, 'Borehole'],
  [/\bprepaid\s+meter\b/i, 'Prepaid meter'],
  [/\b(?:24\s*(?:hrs?|hours?)\s*(?:light|power|electricity)|steady\s+(?:light|power))\b/i, 'Steady power'],
  [/\bsolar\b/i, 'Solar'],
  [/\bp\.?o\.?p\.?\b/i, 'POP ceiling'],
  [/\btiled?\b/i, 'Tiled'],
  [/\ben[\s-]?suite\b/i, 'Ensuite'],
  [/\bwardrobe\b/i, 'Wardrobe'],
  [/\bkitchen\s+cabinets?\b/i, 'Kitchen cabinets'],
  [/\bfully\s+furnished\b|\bfurnished\b/i, 'Furnished'],
  [/\b(?:fenced|gated)\b/i, 'Fenced & gated'],
  [/\bsecurity\b/i, 'Security'],
  [/\bparking\b/i, 'Parking'],
  [/\b(?:water\s+heater|heater)\b/i, 'Water heater'],
  [/\bbq\b|\bboys'?\s*quarters?\b/i, 'BQ'],
];

/** Key amenities, at most 60 characters: "Borehole, prepaid meter, POP ceiling". */
export function detectFeatures(text) {
  const source = String(text || '');
  const found = [];
  for (const [pattern, label] of FEATURES) {
    if (!pattern.test(source)) continue;
    // "Prepaid meter" reads "prepaid meter" after a comma; "POP ceiling" and "BQ" keep their capitals.
    const word = found.length && /^[A-Z][a-z]/.test(label) ? label[0].toLowerCase() + label.slice(1) : label;
    if ([...found, word].join(', ').length > 60) break;
    found.push(word);
  }
  return found.length ? found.join(', ') : null;
}

const NOT_A_PLACE = /^(?:affordable|good|very|cheap|nice|the|a|an|our|my|your|this|that|clean|spacious|lovely|decent|neat|prime|serene|self|room|mini|all|call|contact|whatsapp|dm|front|back|last|first|price|rent|once|no|one|two|three|new|brand|standard|tastefully|well)$/i;

// "5 mins walk to back gate", "10 minutes drive from the junction", "2 mins to
// school", "walking distance to campus": how far a place is, not where it is.
// The duration must lead to a travel word, so "24 hours light" is not one.
const TRAVEL_TIME = /\b(?:\d{1,3}(?:\s*-\s*\d{1,3})?|a|one|two|three|four|five|ten|fifteen|twenty)\s*(?:mins?|minutes?|hrs?|hours?)\.?\s+(?:(?:walk(?:ing)?|drive|driving|ride|bike|okada|keke|trek(?:king)?)\b|(?:to|from|away|of)\b)|\b(?:walking|trekking)\s+distance\b|\bstone'?s?\s+throw\b/i;

/**
 * Splits travel times out of a place: "Edo Street, 5 mins walk to back gate"
 * → { rest: "Edo Street", distance: "5 mins walk to back gate" }. Parts are
 * separated by commas, semicolons, brackets or " - ".
 */
export function splitTravelTime(text) {
  const parts = String(text || '').split(/\s*(?:[,;|()]|\s-\s)\s*/).map(part => part.trim()).filter(Boolean);
  return {
    rest: parts.filter(part => !TRAVEL_TIME.test(part)).join(', '),
    distance: parts.filter(part => TRAVEL_TIME.test(part)).join(', '),
  };
}

/** A labelled location: "Location: Ugbowo", "📍 Ekosodin", "Address: 12 Ekenwan Rd". */
export function detectArea(text) {
  const source = String(text || '');
  const labelled = source.match(/(?:📍|\b(?:location|loc|area|address|located\s+at|situated\s+at|situated\s+in)\b)\s*[:\-–]?\s*([^\n.;|]{3,80})/i);
  if (labelled) {
    return labelled[1].replace(/[*_~]/g, '').replace(/^(?:location|loc|area|address)\s*[:\-–]?\s*/i, '').trim().slice(0, 80);
  }
  for (const match of source.matchAll(/\b(?:at|in|around|off|beside|behind|opposite|close\s+to|near)\s+([A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+){0,3})/g)) {
    if (!NOT_A_PLACE.test(match[1].split(/\s+/)[0])) return match[1].trim().slice(0, 80);
  }
  return null;
}

export function normalizeWhatsAppPhoneNumber(raw) {
  let cleaned = String(raw || '').replace(/\D/g, '');
  if (!cleaned) return '';
  if (cleaned.startsWith('0') && cleaned.length === 11) cleaned = `234${cleaned.slice(1)}`;
  else if (cleaned.length === 10 && !cleaned.startsWith('234')) cleaned = `234${cleaned}`;
  return cleaned;
}

function postPhone(text) {
  const match = String(text || '').match(/(\+?234[\s-]?\d{3}[\s-]?\d{3}[\s-]?\d{4}|0[789][01]\d[\s-]?\d{3}[\s-]?\d{4})/);
  return match ? normalizeWhatsAppPhoneNumber(match[1]) : null;
}

/** Whether a text message is worth queueing as a possible listing. */
export function looksLikeListingPost(text = '', hasMedia = false) {
  // Photos and videos in property groups are nearly always listings; Vision decides.
  if (hasMedia) return true;
  const source = String(text || '').trim();
  if (!source || source.length < 8) return false;
  const chat = /^(?:good\s+(?:morning|afternoon|evening|night)|happy\s+\w+(?:\s+\w+)?|amen|congrat\w*|hello(?:\s+admin)?|admin\s+please|scam\s+alert|fake\s+alert|please\s+remove|thanks?|thank\s+you|ok(?:ay)?|noted|lol|yes|no|available\??|still\s+available\??|dm|inbox\s+me)[.!?\s]*$/i;
  if (chat.test(source)) return false;
  // Requests are still queued when they carry a figure: the AI makes the final call.
  if (isRequest(source) && !hasPriceInText(source)) return false;
  return PROPERTY_TERMS.test(source) || (hasPriceInText(source) && AVAILABLE_PATTERN.test(source));
}

/**
 * Whether a video may be saved. Videos go to Cloudinary, which scans every
 * file and closes accounts that hold prohibited content, so a video is only
 * kept when its caption or its spoken audio is about a property. A clip with
 * neither (a meme, an advert, anything people forward into the group) is
 * never uploaded.
 */
export function videoHasListingDetails(text = '', transcript = '') {
  return looksLikeListingPost([text, transcript].filter(Boolean).join('\n'), false);
}

/** Rule-based reading of a property post, used when the AI is unavailable. */
export function parseTextLocally(text) {
  const clean = String(text || '').trim();
  if (clean.length < 8) return null;
  const kind = detectKind(clean);
  const agentPhone = postPhone(clean);
  if (kind !== 'rent') return { kind, agent_phone: agentPhone, items: [] };

  const priced = pickRentPrice(clean);
  const unit = detectUnit(clean);
  const campus = detectCampus(clean);
  const areaParts = splitTravelTime(detectArea(clean));
  const area = areaParts.rest || null;
  const type = detectType(clean);
  const firstLine = stripPriceFromText(clean.split(/\r?\n/).find(line => /[a-z]{3,}/i.test(line)) || '')
    .replace(/(?:\+?234|0)[789][01]\d{8}/g, '')
    .replace(/[*_~]/g, '')
    .trim();
  const built = unit ? `${unit}${campus ? ` near ${campus}` : area ? ` in ${area}` : ''}` : '';
  const title = (built || firstLine || 'Property to let').slice(0, 80);

  return {
    kind: 'rent',
    agent_phone: agentPhone,
    items: [{
      title,
      type,
      price: priced ? priced.amount : null,
      price_raw: priced ? priced.raw : null,
      period: detectPeriod(clean) || 'year',
      unit,
      features: detectFeatures(clean),
      state: null,
      area,
      address: null,
      campus,
      campus_distance: ((clean.match(/\b(\d{1,2}\s*(?:mins?|minutes?)\s*(?:walk|drive|ride|bike)?[^\n,.;]{0,30})/i) || [])[1]?.trim() || areaParts.distance || '').slice(0, 60) || null,
      image_index: 0,
    }],
  };
}

const PROMPT_TEMPLATE = `
You read WhatsApp posts from Nigerian property groups and extract rental listings for DOMA, a house-hunting site for houses, flats, student hostels and shops to let.

A post may offer one property or several. It may be only photos or a flyer, with the details inside the image. An audio transcript, when given, may contain recognition errors.

First decide what the post is ("kind"):
- "rent": a property (house, flat, room, self-contain, hostel, shop, office, warehouse) offered for rent or lease.
- "sale": land or a building offered for sale.
- "shortlet": a property let by the night, day or week.
- "request": someone looking for a property, e.g. "I need a self-con in Ugbowo, budget 150k".
- "other": chat, adverts for services or goods, notices, anything else.

Rules:
1. Never put a price, fee or currency figure in title, unit, features, area or address.
2. price is the rent for one period as a whole naira number. Posts often list fees: "Rent 250k, Agreement 25k, Agency 25k, Caution 20k, Total 320k". Use the rent (250000), never a fee or the total, unless only a total or package is given. Expand "250k" -> 250000, "1.5m" -> 1500000, "₦600,000" -> 600000, "N350k" -> 350000, "two hundred thousand naira" -> 200000. Never invent a price: use null when none is stated.
3. period is how often that rent is paid: "year" (per annum, yearly, p.a., per session), "month", "semester", or "2years" (two years' rent quoted as one figure). Use "year" when a rent has no period, since Nigerian rent is normally yearly.
4. type: "student" for hostels, lodges, bedspaces and rooms aimed at students or next to a campus; "store" for shops, offices, warehouses and other commercial space; otherwise "house".
5. campus: the short name of a nearby university or polytechnic if the post names one (UNIBEN, UNILAG, LASU, UI, UNIPORT, AAU, OAU, UNN, FUTA, ABU, ...), else null.

Return exactly one JSON object:
- kind: "rent" | "sale" | "shortlet" | "request" | "other"
- agent_phone: Nigerian phone digits written in the post, or null
- items: array of at most 3 properties, each with:
  * title: short and attractive, at most 80 characters, e.g. "Spacious self-contain near UNIBEN main gate"
  * type: "house" | "student" | "store"
  * price: number or null
  * price_raw: the exact wording the price came from, or null
  * period: "year" | "month" | "semester" | "2years" | null
  * unit: what is let, at most 40 characters: "Self-contain", "Room and parlour", "3-bedroom flat", "Shop"
  * features: key amenities, at most 60 characters, e.g. "Borehole, prepaid meter, POP ceiling", or null
  * state: Nigerian state, or null
  * area: neighbourhood and town, e.g. "Ugbowo, Benin City", or null
  * address: street or landmark only, or null. Never a travel time such as "5 mins walk to back gate": that goes in campus_distance
  * campus: as in rule 5, or null
  * campus_distance: how far it is from a campus, school gate, junction or landmark, e.g. "5 mins walk to main gate", or null
  * image_index: 0-based index of the visual input showing this property, 0 if all show it
Output only JSON.
`;

const KINDS = new Set(['rent', 'sale', 'shortlet', 'request', 'other']);
const TYPES = new Set(['house', 'student', 'store']);
const PERIODS = new Set(['year', 'month', 'semester', '2years']);

const VISION_MODELS = [...new Set([process.env.GROQ_MODEL, 'qwen/qwen3.8-27b'].filter(Boolean))];
const TEXT_MODELS = [...new Set([
  process.env.GROQ_TEXT_MODEL,
  process.env.GROQ_MODEL,
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
].filter(Boolean))];

function shortText(value, max) {
  const text = typeof value === 'string' ? stripPriceFromText(value).replace(/\s+/g, ' ').trim() : '';
  return text ? text.slice(0, max) : null;
}

export function normalizeParsedResult(parsed, { mediaIndexMap = [], sourceText = '' } = {}) {
  if (!parsed || typeof parsed !== 'object') return null;
  const kind = KINDS.has(parsed.kind) ? parsed.kind : (parsed.is_listing === true ? 'rent' : 'other');
  const rawItems = Array.isArray(parsed.items) ? parsed.items.slice(0, 3) : [];
  const fallbackPeriod = detectPeriod(sourceText);

  const items = rawItems.map((item, idx) => {
    const row = item && typeof item === 'object' ? item : {};
    const price = parseNairaAmount(row.price ?? row.price_raw);
    const title = shortText(row.title, 100) || shortText(row.unit, 60) || 'Property to let';
    const inputIndex = Number.isInteger(row.image_index) && row.image_index >= 0 ? row.image_index : idx;
    const period = PERIODS.has(row.period) ? row.period : (fallbackPeriod && PERIODS.has(fallbackPeriod) ? fallbackPeriod : 'year');
    const areaParts = splitTravelTime(shortText(row.area, 80));
    const addressParts = splitTravelTime(shortText(row.address, 200));
    return {
      title,
      type: TYPES.has(row.type) ? row.type : detectType(`${title} ${row.unit || ''} ${row.campus || ''}`),
      price,
      price_raw: row.price_raw ? String(row.price_raw).slice(0, 60) : (price ? String(row.price) : null),
      period,
      unit: shortText(row.unit, 60),
      features: shortText(row.features, 60),
      state: shortText(row.state, 40),
      area: areaParts.rest || null,
      address: addressParts.rest || null,
      campus: shortText(row.campus, 40),
      campus_distance: (shortText(row.campus_distance, 60) || addressParts.distance || areaParts.distance || '').slice(0, 60) || null,
      image_index: mediaIndexMap[inputIndex] ?? mediaIndexMap[idx] ?? inputIndex,
    };
  });

  return {
    kind,
    agent_phone: parsed.agent_phone ? normalizeWhatsAppPhoneNumber(parsed.agent_phone) || null : null,
    items: kind === 'rent' ? items : [],
  };
}

function visualUrlFromBuffer(item) {
  const buffer = Buffer.isBuffer(item?.buffer) ? item.buffer : Buffer.isBuffer(item?.previewBuffer) ? item.previewBuffer : null;
  if (!buffer || !buffer.length || buffer.length > MAX_INLINE_IMAGE_BYTES) return '';
  const mimeType = item?.kind === 'video' || item?.type === 'video' ? 'image/jpeg' : (item?.mimeType || 'image/jpeg');
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

function visualInputs(media) {
  const inputs = [];
  for (let mediaIndex = 0; mediaIndex < (media || []).length; mediaIndex += 1) {
    const item = media[mediaIndex] || {};
    const kind = item.kind || item.type;
    if (kind === 'image') {
      const url = item.vision_urls?.[0] || item.url || visualUrlFromBuffer(item);
      if (url) inputs.push({ url, mediaIndex });
    } else if (kind === 'video') {
      const urls = Array.isArray(item.vision_urls) ? item.vision_urls : [];
      for (const url of [...urls, visualUrlFromBuffer(item)].filter(Boolean)) inputs.push({ url, mediaIndex });
    }
  }
  return inputs;
}

function chunk(items, size) {
  const chunks = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
}

function mergeParsedResults(results) {
  const valid = results.filter(Boolean);
  if (!valid.length) return null;
  const byTitle = new Map();
  for (const result of valid) {
    for (const item of result.items || []) {
      const key = String(item.title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const existing = byTitle.get(key);
      if (!existing || (!existing.price && item.price)) byTitle.set(key, item);
    }
  }
  const kinds = valid.map(result => result.kind);
  return {
    kind: kinds.includes('rent') && byTitle.size ? 'rent' : kinds[0],
    agent_phone: valid.map(result => result.agent_phone).find(Boolean) || null,
    items: [...byTitle.values()],
  };
}

async function completeJson(model, messages, maxTokens) {
  const completion = await groq.chat.completions.create({
    model,
    messages,
    response_format: { type: 'json_object' },
    temperature: 0.1,
    max_tokens: maxTokens,
  });
  return JSON.parse(completion.choices?.[0]?.message?.content || '{}');
}

async function parseVisionChunk(message, visualChunk) {
  const mediaIndexMap = visualChunk.map(input => input.mediaIndex);
  const visualContext = visualChunk.map((input, index) => `visual input ${index} is source media ${input.mediaIndex}`).join(', ');
  const text = message
    ? `WhatsApp post:\n"""${message}"""\n\n${visualContext}. Look at every visual input and extract each property offered.`
    : `An agent posted photo(s) or a flyer with no caption. ${visualContext}. Look at every visual input for the property, any flyer text and any visible rent.`;
  const userContent = [
    { type: 'text', text },
    ...visualChunk.map(input => ({ type: 'image_url', image_url: { url: input.url } })),
  ];
  for (const model of VISION_MODELS) {
    try {
      const parsed = await completeJson(model, [
        { role: 'system', content: PROMPT_TEMPLATE },
        { role: 'user', content: userContent },
      ], GROQ_VISION_MAX_TOKENS);
      const normalized = normalizeParsedResult(parsed, { mediaIndexMap, sourceText: message });
      if (normalized) return normalized;
    } catch (error) {
      console.warn(`[Vision parser] Model ${model} failed (${error?.message || error}), trying next...`);
    }
  }
  return null;
}

async function parseTextWithAi(message) {
  if (!process.env.GROQ_API_KEY) return null;
  for (const model of TEXT_MODELS) {
    try {
      const parsed = await completeJson(model, [
        { role: 'system', content: PROMPT_TEMPLATE },
        { role: 'user', content: `WhatsApp post:\n"""${message}"""` },
      ], GROQ_TEXT_MAX_TOKENS);
      const normalized = normalizeParsedResult(parsed, { sourceText: message });
      if (normalized) return normalized;
    } catch (error) {
      console.warn(`[Text parser] Model ${model} failed (${error?.message || error}), trying next...`);
    }
  }
  return null;
}

/** Transcribes a video's audio before its bytes leave the bot. */
export async function transcribeVideoAudio({ buffer, mimeType = '' } = {}) {
  if (String(process.env.WHATSAPP_TRANSCRIBE_VIDEO_AUDIO || 'true').toLowerCase() === 'false') return '';
  if (!process.env.GROQ_API_KEY) return '';
  const maxBytes = Math.max(500_000, Number(process.env.MAX_AUDIO_TRANSCRIBE_BYTES || 2_097_152));
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > maxBytes) return '';
  try {
    const file = await toFile(buffer, 'whatsapp-video.mp4', { type: mimeType || 'video/mp4' });
    const result = await groq.audio.transcriptions.create({
      file,
      model: 'whisper-large-v3',
      language: 'en',
      prompt: 'A Nigerian property agent describing a house, flat, self-contain or shop to let: rent in naira, location, rooms, water, light.',
      temperature: 0,
    });
    return String(result?.text || '').trim().slice(0, 12_000);
  } catch (error) {
    const message = error?.message || String(error);
    if (!/no[_\s]audio[_\s]stream|no audio track/i.test(message)) console.warn(`[Video transcription] ${message}`);
    return '';
  }
}

/**
 * Reads a post. Returns { kind, agent_phone, items } or null when the post had
 * no caption and the AI could not be reached (the job is then retried).
 *
 * As in Bot 2, Vision is only used when there is no written description: a
 * caption is cheaper to read and more reliable than the photos.
 */
export async function parseListing({ text = '', media = [], audioTranscript = '' } = {}) {
  const cleanText = String(text || '').trim();
  const transcript = String(audioTranscript || '').trim();
  const message = [cleanText, transcript ? `Video audio transcript (may contain recognition errors):\n${transcript}` : '']
    .filter(Boolean)
    .join('\n\n');
  const inputs = visualInputs(media);
  if (!message && inputs.length === 0) return { kind: 'other', agent_phone: null, items: [] };

  const hasDescription = cleanText.length >= 8 && /[a-zA-Z]{3,}/.test(cleanText);
  if (hasDescription || (!inputs.length && message)) {
    const aiParsed = await parseTextWithAi(message);
    if (aiParsed) {
      // The AI sometimes misses the rent in a long fee list. With one property
      // in the post, the rules can fill it in; with several they cannot tell
      // whose rent a figure is.
      const [only] = aiParsed.items;
      if (aiParsed.items.length === 1 && !only.price) {
        const priced = pickRentPrice(message);
        if (priced) { only.price = priced.amount; only.price_raw = priced.raw; }
      }
      return aiParsed;
    }
    const local = parseTextLocally(message);
    if (local) {
      console.info(`[Listing parser] AI unavailable; rules read this post as "${local.kind}".`);
      return local;
    }
    return { kind: 'other', agent_phone: null, items: [] };
  }

  if (!process.env.GROQ_API_KEY) {
    console.warn('[Vision parser] GROQ_API_KEY is not set, so a photo-only post cannot be read.');
    return null;
  }
  const parsedChunks = [];
  for (const visualChunk of chunk(inputs, MAX_VISION_IMAGES_PER_REQUEST)) {
    const parsed = await parseVisionChunk(message, visualChunk);
    if (parsed) parsedChunks.push(parsed);
  }
  return mergeParsedResults(parsedChunks);
}
