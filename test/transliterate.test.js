const test = require('node:test');
const assert = require('node:assert/strict');
const { inEnglishLetters, fieldsInEnglish, englishRecords } = require('../src/transliterate');

const name = (text) => inEnglishLetters(text, { titleCase: true });

test('names in Hindi script are written the way they are usually spelled in English', () => {
  const cases = {
    'सतीश चौधरी': 'Satish Choudhary',
    'कमला देवी': 'Kamla Devi',
    'राजेश कुमार': 'Rajesh Kumar',
    'अमरनाथ मिश्र': 'Amarnath Mishra',
    'संजय शर्मा': 'Sanjay Sharma',
    'रवि सिंह': 'Ravi Singh',
    'मोहन लाल गुप्ता': 'Mohan Lal Gupta',
    'सरला यादव': 'Sarla Yadav',
    'अनिल वर्मा': 'Anil Verma',
    'नेहा अग्रवाल': 'Neha Agarwal',
    'लक्ष्मी नारायण': 'Lakshmi Narayan',
    'ज़ैद ख़ान': 'Zaid Khan',
    'फ़ातिमा': 'Fatima',
    'अभिषेक': 'Abhishek',
    'विश्वास': 'Vishwas',
    'सरस्वती': 'Saraswati',
    'जयपुर': 'Jaipur',
    'विजय': 'Vijay',
    'जयंत': 'Jayant',
    'हर्ष अग्रवाल': 'Harsh Agarwal',
    'कृष्णा शर्मा': 'Krishna Sharma',
    'चंद्र प्रकाश शुक्ल': 'Chandra Prakash Shukla',
    'सत्य': 'Satya',
    'रूपेंद्र कुमार': 'Rupendra Kumar',
    'रामेश्वरम': 'Rameshwaram',
    'श्याम चंद': 'Shyam Chand',
  };
  for (const [hindi, english] of Object.entries(cases)) assert.equal(name(hindi), english, hindi);
});

test('other Indian scripts, digits and punctuation are written in English letters too', () => {
  assert.equal(name('ரமேஷ் குமார்'), 'Ramesh Kumar', 'Tamil');
  assert.equal(name('ਸਿੰਘ'), 'Singh', 'Gurmukhi');
  assert.equal(name('অমিত দাস'), 'Amit Das', 'Bengali');
  assert.equal(name('मकान नंबर १२, सेक्टर ४५'), 'Makan Nambar 12, Sektar 45');
  assert.equal(inEnglishLetters('मेरा टेबल टूट गया है।'), 'mera tebal tut gaya hai.');
});

test('text in Latin letters, and anything that is not text, is left as it is', () => {
  for (const value of ['Ravi Kumar', 'TD-ORD-1001', '', 'ravi@example.com']) assert.equal(name(value), value);
  assert.equal(inEnglishLetters(null), null);
  assert.equal(name('Ravi शर्मा'), 'Ravi Sharma', 'a mixed name keeps its Latin part');
  assert.deepEqual(fieldsInEnglish({ Name: 'सतीश चौधरी', Quantity: 2, IsActive: true, Email: 'a@b.in' }), {
    Name: 'Satish Choudhary', Quantity: 2, IsActive: true, Email: 'a@b.in',
  });
});

test('englishRecords writes creates, updates and batches in English letters and leaves reads alone', async () => {
  const log = [];
  const client = {
    log,
    query: async (soql) => { log.push(['query', soql]); return []; },
    create: async (sobject, fields) => { log.push(['create', sobject, fields]); return { id: '1' }; },
    update: async (sobject, id, fields) => { log.push(['update', sobject, id, fields]); return null; },
    createMany: async (sobject, records) => { log.push(['createMany', sobject, records]); return ['1']; },
  };
  const sf = englishRecords(client);
  await sf.query("SELECT Id FROM Contact WHERE Name = 'सतीश'");
  await sf.create('Contact', { FirstName: 'सतीश', LastName: 'चौधरी' });
  await sf.update('Account', '001', { Name: 'सतीश चौधरी' });
  await sf.createMany('Task', [{ Description: 'कॉल करें' }]);
  assert.deepEqual(log, [
    ['query', "SELECT Id FROM Contact WHERE Name = 'सतीश'"],
    ['create', 'Contact', { FirstName: 'Satish', LastName: 'Choudhary' }],
    ['update', 'Account', '001', { Name: 'Satish Choudhary' }],
    ['createMany', 'Task', [{ Description: 'Kol Karen' }]],
  ]);
  assert.equal(sf.log, log, "the client's own properties stay reachable");
});
