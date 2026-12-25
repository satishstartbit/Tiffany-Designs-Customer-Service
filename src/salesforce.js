const { logStep } = require('../voice-agent-logger.cjs');

const API_VERSION = 'v62.0';

// A request Salesforce does not answer keeps the caller in silence until the voice platform gives up on the tool (10
// seconds), so a read gets READ_TIMEOUT_MS and is sent once more when it timed out or its connection failed (such as
// an idle connection Salesforce had closed). A write is never sent twice, since it may have been saved.
const READ_TIMEOUT_MS = Number(process.env.SALESFORCE_TIMEOUT_MS) || 4000;
const WRITE_TIMEOUT_MS = 20000;

let cachedToken = null;
let tokenRequest = null;

// A request that failed before Salesforce answered: no answer in time, or no connection.
const unanswered = (err) => err?.name === 'TimeoutError' || err?.name === 'AbortError' || err instanceof TypeError;

function noAnswer(err, timeoutMs) {
  const reason = err.name === 'TimeoutError' ? `no answer within ${timeoutMs} ms` : err.cause?.code || err.message;
  return new Error(`Salesforce did not answer (${reason})`);
}

// fetch with a time limit, sent once more when it went unanswered and `again` allows it.
async function send(url, init, { timeoutMs, again }) {
  const attempt = () => fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  try {
    return await attempt().catch((err) => (again && unanswered(err) ? attempt() : Promise.reject(err)));
  } catch (err) {
    throw unanswered(err) ? noAnswer(err, timeoutMs) : err;
  }
}

function loginUrl() {
  const url = (process.env.SF_LOGIN_URL || '').replace(/\/+$/, '');
  if (!url) throw new Error('SF_LOGIN_URL is not set');
  if (/login\.salesforce\.com|my\.salesforce-setup\.com/.test(url)) {
    throw new Error('SF_LOGIN_URL must be your My Domain URL (https://<domain>.my.salesforce.com)');
  }
  return url;
}

async function requestToken() {
  // Asking for a token changes nothing, so it is sent once more like a read.
  const res = await send(`${loginUrl()}/services/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: process.env.SF_CLIENT_ID,
      client_secret: process.env.SF_CLIENT_SECRET,
    }),
  }, { timeoutMs: READ_TIMEOUT_MS, again: true });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Salesforce token request failed (${res.status}): ${data.error || ''} ${data.error_description || ''}`.trim());
  }

  cachedToken = { accessToken: data.access_token, instanceUrl: data.instance_url };
  return cachedToken;
}

// What Salesforce answered, or why it failed, with the time it took, for the trace of the voice agent request being
// answered (voice-agent-logger.cjs, which masks it and logs nothing outside such a request). `shown` picks what of the
// answer is logged. Logging never throws, so the answer and any error reach the caller as before.
function traced(action, request, run, shown = (result) => ({ result })) {
  const started = Date.now();
  return run().then(
    (result) => {
      logStep(`salesforce.${action}`, { ...request, ms: Date.now() - started, ...shown(result) });
      return result;
    },
    (err) => {
      logStep(`salesforce.${action}`, { ...request, ms: Date.now() - started, error: err.message });
      throw err;
    },
  );
}

// Requests made at the same time, as after a restart, share one token request. Its trace step has the time only.
async function getAccessToken({ force = false } = {}) {
  if (cachedToken && !force) return cachedToken;
  if (!tokenRequest) tokenRequest = traced('token', {}, requestToken, () => ({})).finally(() => { tokenRequest = null; });
  return tokenRequest;
}

// `timeoutMs` replaces the time limit for one request.
async function sfRequest(path, options = {}, retried = false) {
  const { timeoutMs, ...init } = options;
  const read = !init.method || init.method.toUpperCase() === 'GET';
  const { accessToken, instanceUrl } = await getAccessToken();
  const res = await send(`${instanceUrl}/services/data/${API_VERSION}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  }, { timeoutMs: timeoutMs || (read ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS), again: read });

  if (res.status === 401 && !retried) {
    await getAccessToken({ force: true });
    return sfRequest(path, options, true);
  }

  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(`Salesforce request failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

// Saves several records in one call; with allOrNone nothing is kept if any record fails.
async function createMany(sobject, records) {
  const results = await sfRequest('/composite/sobjects', {
    method: 'POST',
    body: JSON.stringify({ allOrNone: true, records: records.map((r) => ({ attributes: { type: sobject }, ...r })) }),
  });
  const failed = results.filter((r) => !r.success);
  if (failed.length) {
    throw new Error(`Salesforce rejected ${sobject} records: ${failed.flatMap((r) => r.errors || []).map((e) => e.message).join('; ')}`);
  }
  return results.map((r) => r.id);
}

// A describe is the object's whole schema, so its trace step has the number of fields only.
const salesforce = {
  query: (soql) => traced('query', { soql }, () => sfRequest(`/query?q=${encodeURIComponent(soql)}`).then((r) => r.records)),
  search: (sosl) => traced('search', { sosl }, () => sfRequest(`/search?q=${encodeURIComponent(sosl)}`).then((r) => r.searchRecords || [])),
  describe: (sobject) => traced('describe', { sobject }, () => sfRequest(`/sobjects/${sobject}/describe`), (r) => ({ fields: r?.fields?.length ?? null })),
  create: (sobject, fields) => traced('create', { sobject, fields }, () => sfRequest(`/sobjects/${sobject}`, { method: 'POST', body: JSON.stringify(fields) })),
  createMany: (sobject, records) => traced('createMany', { sobject, records }, () => createMany(sobject, records)),
  update: (sobject, id, fields) => traced('update', { sobject, id, fields }, () => sfRequest(`/sobjects/${sobject}/${id}`, { method: 'PATCH', body: JSON.stringify(fields) })),
  remove: (sobject, id) => traced('remove', { sobject, id }, () => sfRequest(`/sobjects/${sobject}/${id}`, { method: 'DELETE' })),
};

module.exports = { getAccessToken, sfRequest, salesforce };
