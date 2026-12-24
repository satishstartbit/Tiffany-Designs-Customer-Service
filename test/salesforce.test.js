const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SF_LOGIN_URL = 'https://example.my.salesforce.com';
process.env.SF_CLIENT_ID = 'client';
process.env.SF_CLIENT_SECRET = 'secret';
process.env.SALESFORCE_TIMEOUT_MS = '50';
const { salesforce } = require('../src/salesforce');

const respond = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('a read Salesforce does not answer is sent once more, a write never is, and requests made together share one token', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const sent = [];
  let dropNext = 0;
  let hangNext = 0;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), method: init.method || 'GET' });
    if (String(url).endsWith('/oauth2/token')) return respond({ access_token: 'token', instance_url: 'https://example.my.salesforce.com' });
    if (dropNext > 0) {
      dropNext -= 1;
      throw new TypeError('fetch failed');
    }
    if (hangNext > 0) {
      hangNext -= 1;
      return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    }
    return init.method === 'POST' ? respond({ id: '500X', success: true }, 201) : respond({ records: [{ Id: '003A' }] });
  };
  const count = (part) => sent.filter((s) => s.url.includes(part)).length;

  await Promise.all([salesforce.query('SELECT Id FROM Contact'), salesforce.search('FIND {9876543210}')]);
  assert.equal(count('/oauth2/token'), 1, 'requests made together share one token request');

  dropNext = 1;
  assert.deepEqual(await salesforce.query('SELECT Id FROM Contact'), [{ Id: '003A' }], 'a dropped connection is tried again');
  hangNext = 1;
  assert.deepEqual(await salesforce.query('SELECT Id FROM Contact'), [{ Id: '003A' }], 'a read that timed out is tried again');
  hangNext = 2;
  await assert.rejects(salesforce.query('SELECT Id FROM Contact'), /Salesforce did not answer \(no answer within 50 ms\)/, 'only once');

  dropNext = 1;
  const before = count('/sobjects/Case');
  await assert.rejects(salesforce.create('Case', { Subject: 'Installation' }), /Salesforce did not answer/);
  assert.equal(count('/sobjects/Case') - before, 1, 'a write may have been saved, so it is never sent twice');
  assert.equal(count('/oauth2/token'), 1);
});
