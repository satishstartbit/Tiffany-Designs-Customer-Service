// Records are kept in English letters: a name, an address or a note the voice agent passes in an Indian script (the
// speech recogniser writes Hindi as "सतीश चौधरी") is written in Latin letters before it is saved ("Satish Choudhary").
// This is a plain transliteration, the way Indian names are usually spelled in English; Latin text is left as it is.
//
// The Indian scripts share one layout (ISCII), so a letter's place in its Unicode block names the same sound in every
// script: each is read as Devanagari. Hindi, Marathi, Punjabi, Gujarati, Bengali and Odia drop the unspoken "a" the way
// Hindi does (कमला: Kamla, not Kamala); the South Indian scripts keep it.

const BLOCKS = [
  [0x0900, 'north'], [0x0980, 'north'], [0x0A00, 'north'], [0x0A80, 'north'], [0x0B00, 'north'],
  [0x0B80, 'south'], [0x0C00, 'south'], [0x0C80, 'south'], [0x0D00, 'south'],
];

const CONSONANTS = {
  0x15: 'k', 0x16: 'kh', 0x17: 'g', 0x18: 'gh', 0x19: 'n',
  0x1A: 'ch', 0x1B: 'chh', 0x1C: 'j', 0x1D: 'jh', 0x1E: 'n',
  0x1F: 't', 0x20: 'th', 0x21: 'd', 0x22: 'dh', 0x23: 'n',
  0x24: 't', 0x25: 'th', 0x26: 'd', 0x27: 'dh', 0x28: 'n', 0x29: 'n',
  0x2A: 'p', 0x2B: 'ph', 0x2C: 'b', 0x2D: 'bh', 0x2E: 'm',
  0x2F: 'y', 0x30: 'r', 0x31: 'r', 0x32: 'l', 0x33: 'l', 0x34: 'zh', 0x35: 'v',
  0x36: 'sh', 0x37: 'sh', 0x38: 's', 0x39: 'h',
  0x58: 'q', 0x59: 'kh', 0x5A: 'gh', 0x5B: 'z', 0x5C: 'r', 0x5D: 'rh', 0x5E: 'f', 0x5F: 'y',
};
// A consonant with a nukta (dot below) is another sound: ज़ is z, फ़ is f, ड़ is r.
const NUKTA = { 0x15: 'q', 0x16: 'kh', 0x17: 'gh', 0x1C: 'z', 0x21: 'r', 0x22: 'rh', 0x2B: 'f', 0x2F: 'y' };
const VOWELS = {
  0x05: 'a', 0x06: 'aa', 0x07: 'i', 0x08: 'i', 0x09: 'u', 0x0A: 'u', 0x0B: 'ri', 0x0C: 'li',
  0x0D: 'e', 0x0E: 'e', 0x0F: 'e', 0x10: 'ai', 0x11: 'o', 0x12: 'o', 0x13: 'o', 0x14: 'au', 0x60: 'ri', 0x61: 'li',
};
const SIGNS = {
  0x3E: 'a', 0x3F: 'i', 0x40: 'i', 0x41: 'u', 0x42: 'u', 0x43: 'ri', 0x44: 'ri', 0x45: 'e', 0x46: 'e', 0x47: 'e',
  0x48: 'ai', 0x49: 'o', 0x4A: 'o', 0x4B: 'o', 0x4C: 'au', 0x62: 'li', 0x63: 'li',
};
const VIRAMA = 0x4D;
const NUKTA_SIGN = 0x3C;
// Candrabindu and anusvara, and Gurmukhi's tippi; Gurmukhi's addak doubles the next consonant.
const NASALS = new Set([0x01, 0x02, 0x70]);
const ADDAK = 0x71;
const VISARGA = 0x03;
const LABIALS = new Set(['p', 'ph', 'b', 'bh', 'm', 'f']);

// Common words whose usual English spelling a letter-by-letter reading misses.
const SPELLINGS = new Map(Object.entries({
  'चौधरी': 'Choudhary', 'चौधरि': 'Choudhary', 'सिंह': 'Singh', 'सिंघ': 'Singh', 'सिन्ह': 'Singh',
  'श्री': 'Shri', 'श्रीमती': 'Shrimati', 'जी': 'Ji', 'मोहम्मद': 'Mohammad', 'मुहम्मद': 'Muhammad',
  'दिल्ली': 'Delhi', 'नई': 'New', 'गुड़गांव': 'Gurgaon', 'गुड़गाँव': 'Gurgaon', 'गुरुग्राम': 'Gurugram',
  'मुंबई': 'Mumbai', 'हरियाणा': 'Haryana', 'उत्तर': 'Uttar', 'प्रदेश': 'Pradesh',
  'वर्मा': 'Verma', 'अग्रवाल': 'Agarwal', 'अगरवाल': 'Agarwal', 'जैन': 'Jain',
}));

function blockOf(code) {
  for (const [start, kind] of BLOCKS) if (code >= start && code < start + 0x80) return { offset: code - start, kind };
  return null;
}

const isIndic = (ch) => Boolean(blockOf(ch.codePointAt(0)));

// One word of an Indian script: its letters as units (a consonant with its vowel, or a vowel on its own), with the
// unspoken "a" of North Indian scripts dropped where Hindi drops it.
function wordInLatin(word) {
  const known = SPELLINGS.get(word.normalize('NFC'));
  if (known) return known;
  const units = [];
  let kind = 'north';
  let doubled = false;
  const chars = [...word];
  for (let i = 0; i < chars.length; i += 1) {
    const b = blockOf(chars[i].codePointAt(0));
    if (!b) { units.push({ text: chars[i] }); continue; }
    kind = b.kind;
    const o = b.offset;
    const last = units[units.length - 1];
    if (CONSONANTS[o] !== undefined) {
      // व after another consonant is a w (Ishwar, Swati, Dwarka).
      const cons = o === 0x35 && last?.virama ? 'w' : CONSONANTS[o];
      units.push({ cons: doubled ? cons.charAt(0) + cons : cons, code: o, vowel: 'a', inherent: true });
      doubled = false;
    } else if (o === ADDAK) {
      doubled = true;
    } else if (o === NUKTA_SIGN) {
      if (last?.cons && NUKTA[last.code]) last.cons = NUKTA[last.code];
    } else if (SIGNS[o] !== undefined) {
      if (last?.cons) Object.assign(last, { vowel: SIGNS[o], inherent: false });
    } else if (o === VIRAMA) {
      if (last?.cons) Object.assign(last, { vowel: '', inherent: false, virama: true });
    } else if (VOWELS[o] !== undefined) {
      units.push({ cons: '', vowel: VOWELS[o], inherent: false });
    } else if (NASALS.has(o)) {
      if (last) last.nasal = true;
    } else if (o === VISARGA) {
      if (last) last.visarga = true;
    } else if (o >= 0x66 && o <= 0x6F) {
      units.push({ text: String(o - 0x66) });
    } else if (o === 0x50) {
      units.push({ text: 'om' });
    } else if (o === 0x64 || o === 0x65) {
      units.push({ text: '.' });
    }
  }

  if (kind === 'north') {
    const letters = units.filter((u) => u.cons !== undefined);
    const spoken = (u) => u && u.vowel !== '' && !u.dropped;
    // The last letter loses its "a" (Ram, Satish) unless it is the only one, or closes a cluster on r, y, v, l or a
    // nasal (Mishra, Chandra, Shukla, Krishna); other clusters lose it too (Harsh, Varsh).
    const end = letters[letters.length - 1];
    const keepsA = letters[letters.length - 2]?.virama && ['r', 'y', 'v', 'w', 'l', 'n', 'm'].includes(end.cons);
    if (letters.length > 1 && end.inherent && end.cons && !keepsA && !end.nasal) end.dropped = true;
    // Inside the word, from the right: an "a" between two spoken syllables goes (Kamla, Sarla, Kamlesh).
    for (let i = letters.length - 2; i >= 1; i -= 1) {
      const u = letters[i];
      const before = letters[i - 1];
      const after = letters[i + 1];
      if (u.inherent && u.cons && !u.nasal && spoken(before) && !before.nasal && !before.visarga && after.cons && spoken(after)) {
        u.dropped = true;
      }
    }
  }

  let out = '';
  units.forEach((u, i) => {
    if (u.text !== undefined) { out += u.text; return; }
    out += u.cons + (u.dropped ? '' : u.vowel);
    if (u.nasal) {
      const next = units[i + 1];
      out += next?.cons && LABIALS.has(next.cons) ? 'm' : 'n';
    }
    if (u.visarga) out += 'h';
  });
  // "ay" before a consonant is written ai (Jaipur, Vijay stays).
  return out.replace(/ay(?=[bcdfghjklmnpqrstvwxz])/g, 'ai');
}

const titled = (word) => word.charAt(0).toUpperCase() + word.slice(1);

// The text with every word written in an Indian script turned into Latin letters; other text is left as it is.
// `titleCase` starts each such word with a capital, as names and places are written.
function inEnglishLetters(text, { titleCase = false } = {}) {
  if (typeof text !== 'string' || !/[\u0900-\u0D7F]/.test(text)) return text;
  return text.replace(/[\u0900-\u0D7F\u200C\u200D]+/g, (word) => {
    const latin = wordInLatin(word.replace(/[\u200C\u200D]/g, ''));
    return titleCase || SPELLINGS.has(word) ? titled(latin) : latin;
  }).normalize('NFC');
}

// Every field: a transliterated word starts with a capital, since in a note it is most often a name or a place.
function fieldsInEnglish(fields) {
  if (!fields || typeof fields !== 'object') return fields;
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [
    key,
    typeof value === 'string' ? inEnglishLetters(value, { titleCase: true }) : value,
  ]));
}

// The Salesforce client with every record it creates or changes written in English letters (reads are unchanged).
function englishRecords(salesforce) {
  // Everything else (query, search, describe, remove, a test double's log) is the client's own.
  return Object.assign(Object.create(salesforce), {
    create: (sobject, fields) => salesforce.create(sobject, fieldsInEnglish(fields)),
    update: (sobject, id, fields) => salesforce.update(sobject, id, fieldsInEnglish(fields)),
    createMany: (sobject, records) => salesforce.createMany(sobject, (records || []).map(fieldsInEnglish)),
  });
}

module.exports = { inEnglishLetters, fieldsInEnglish, englishRecords, isIndic };
