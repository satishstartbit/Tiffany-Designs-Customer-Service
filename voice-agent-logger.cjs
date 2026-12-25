/**
 * Logs every API request the Sarvam voice agent makes, grouped by phone call.
 *
 * 1. In your Express app, in this order:
 *      const { voiceAgentLogger, logStep, sarvamWebhook } = require('./voice-agent-logger.cjs');
 *      app.post('/sarvam/call-finished', sarvamWebhook());   // BEFORE express.json()
 *      app.use(express.json());
 *      app.use(voiceAgentLogger());                          // before your routes
 *    (ES modules: import { voiceAgentLogger, logStep, sarvamWebhook } from './voice-agent-logger.cjs')
 *
 * 2. Inside a route, to see what Salesforce really returned:
 *      logStep('salesforce', result);
 *
 * 3. In Sarvam, add this header to every API tool:
 *      X-Interaction-Id   ->  type @ and pick "Interaction ID"
 *
 * 4. For the conversation itself: in Sarvam, Settings > Webhooks > Add webhook, with the URL of the
 *    route above. Put its signing secret in SARVAM_WEBHOOK_SECRET and select the webhook on the line.
 *    With sarvamWebhook({ fetchTrace }), Sarvam's own trace of the call (each turn's LLM reply and
 *    tool calls) is fetched after the call and added to it.
 *
 * Read the logs:
 *      node voice-agent-logger.cjs                    last 10 calls
 *      node voice-agent-logger.cjs <interaction-id>   everything in one call
 *
 * Optional, to see the same data in LangSmith (one phone call = one trace):
 *      npm i langsmith, then set LANGSMITH_API_KEY (and LANGSMITH_PROJECT, default "voice-agent").
 *      Only requests that carry X-Interaction-Id are sent.
 *
 * Phone numbers, emails, address fields and secrets are masked. Names are not, and neither is an
 * address that a customer says aloud, because that is ordinary text in the transcript.
 * Files older than 14 days are deleted. Add logs/ to .gitignore.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');

const LOG_DIR = process.env.VOICE_LOG_DIR || path.join(process.cwd(), 'logs');
const KEEP_DAYS = Number(process.env.VOICE_LOG_KEEP_DAYS || 14);
const BIG_REPLY = 1000; // characters: longer replies fill up the agent's context
const MAX_LOGGED = 20000; // characters kept per request or reply
const ZONE = 'Asia/Kolkata';
const current = new AsyncLocalStorage();

const SECRET_KEY = /authorization|token|password|secret|api[-_]?key|otp$|cookie|signature/i;
const PRIVATE_KEY = /address|street|email|^house|^flat|caller_details/i;
// Indian mobile and 10 digit numbers: with or without +91 or 0, with spaces, or in Hindi digits.
const PHONE = /(?<![\d०-९])(?:\+?91[\s-]*|0)?[6-9६-९](?:[\s-]?[\d०-९]){9}(?![\d०-९])/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

function mask(value, key = '') {
  if (value === null || value === undefined || typeof value === 'boolean') return value;
  if (SECRET_KEY.test(key)) return '[hidden]';
  if (Array.isArray(value)) return value.map((item) => mask(item, key));
  if (typeof value === 'object') {
    const plain = typeof value.toJSON === 'function' ? value.toJSON() : value;
    if (typeof plain !== 'object' || plain === null) return mask(plain, key);
    return Object.fromEntries(Object.entries(plain).map(([k, v]) => [k, mask(v, k)]));
  }
  if (PRIVATE_KEY.test(key)) return '[hidden]';
  const text = String(value);
  const safe = text
    .replace(EMAIL, '[email]')
    .replace(PHONE, (match) => `******${match.replace(/[^\d०-९]/g, '').slice(-4)}`);
  return safe === text ? value : safe;
}

const size = (data) => {
  if (data === undefined) return 0;
  return (typeof data === 'string' ? data : JSON.stringify(data) || '').length;
};

function forLog(data, limit = MAX_LOGGED) {
  if (data === undefined || Buffer.isBuffer(data)) return undefined;
  let value = data;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { /* plain text */ }
  }
  const safe = mask(value);
  const text = JSON.stringify(safe) || '';
  return text.length > limit ? `${text.slice(0, limit)}... [cut]` : safe;
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: ZONE });

// Logging must never break the API, so every failure here is swallowed.
function write(entry) {
  try {
    const line = JSON.stringify({ time: new Date().toISOString(), ...entry });
    console.log(`[voice-agent] ${line}`);
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFile(path.join(LOG_DIR, `voice-agent-${today()}.log`), `${line}\n`, () => {});
  } catch { /* ignore */ }
}

// ---- Optional LangSmith export. Everything sent has already been masked. ----
const CALL_IDLE_MS = 70 * 60 * 1000; // closes a trace when no webhook arrives; Sarvam calls last 60 min at most
const openCalls = new Map(); // callKey(interactionId) -> { root, requests, timer }
// Sarvam's trace of a call may be written a little after the call-finished webhook, so it is asked for after each wait.
const TRACE_WAITS_MS = [2000, 8000, 20000];
const finishedCalls = new Set(); // calls already saved, so a second delivery of the same call adds nothing
// The same call may be named "<YYYYMMDD>/<id>" in one place and "<id>" in another.
const callKey = (interactionId) => String(interactionId).replace(/^\d{8}\//, '');
let RunTree;
if (process.env.LANGSMITH_API_KEY && require.main !== module) {
  try {
    ({ RunTree } = require('langsmith'));
  } catch {
    console.warn('[voice-agent] LANGSMITH_API_KEY is set but the package is missing. Run: npm i langsmith');
  }
}

const quiet = (promise) => { Promise.resolve(promise).catch(() => {}); };
const asObject = (data) => (data && typeof data === 'object' && !Array.isArray(data) ? data : { value: data ?? null });

function openCall(interactionId, startTime) {
  let call = openCalls.get(callKey(interactionId));
  if (!call) {
    const root = new RunTree({
      name: 'Phone call',
      run_type: 'chain',
      inputs: { interactionId },
      project_name: process.env.LANGSMITH_PROJECT || 'voice-agent',
      metadata: { thread_id: interactionId },
      ...(startTime ? { start_time: startTime } : {}),
    });
    call = { root, requests: 0 };
    openCalls.set(callKey(interactionId), call);
    quiet(root.postRun());
  }
  clearTimeout(call.timer);
  call.timer = setTimeout(closeCall, CALL_IDLE_MS, interactionId);
  call.timer.unref();
  return call;
}

function closeCall(interactionId, outputs = {}, endTime = Date.now()) {
  const call = openCalls.get(callKey(interactionId));
  if (!call) return;
  openCalls.delete(callKey(interactionId));
  clearTimeout(call.timer);
  quiet((async () => {
    await call.root.end({ ...outputs, apiRequests: call.requests }, undefined, endTime);
    await call.root.patchRun();
  })());
}

function startTrace(interactionId, name, inputs) {
  if (!RunTree || interactionId === 'no-id') return undefined;
  try {
    const call = openCall(interactionId);
    call.requests += 1;
    return call.root.createChild({ name, run_type: 'tool', inputs: asObject(inputs), metadata: { thread_id: interactionId } });
  } catch {
    return undefined;
  }
}

function endTrace(run, outputs, error) {
  if (!run) return;
  quiet((async () => {
    await run.end(asObject(outputs), error);
    await run.postRun();
  })());
}

function deleteOldFiles() {
  try {
    const oldest = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
    for (const name of fs.readdirSync(LOG_DIR)) {
      const file = path.join(LOG_DIR, name);
      if (/^voice-agent-.*\.log$/.test(name) && fs.statSync(file).mtimeMs < oldest) fs.unlinkSync(file);
    }
  } catch { /* no folder yet */ }
}

function voiceAgentLogger() {
  deleteOldFiles();
  setInterval(deleteOldFiles, 24 * 60 * 60 * 1000).unref();

  return (req, res, next) => {
    const started = Date.now();
    const interactionId = req.get('x-interaction-id') || 'no-id';
    const url = mask(req.originalUrl.split('?')[0]);
    const request = forLog({ ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) });
    const trace = startTrace(interactionId, `${req.method} ${url}`, request);
    let reply;

    const json = res.json.bind(res);
    const send = res.send.bind(res);
    res.json = (data) => { reply = data; return json(data); };
    res.send = (data) => { if (reply === undefined) reply = data; return send(data); };

    res.on('close', () => {
      const chars = size(reply);
      const status = res.writableFinished ? res.statusCode : 'NO REPLY (agent stopped waiting)';
      const safeReply = forLog(reply);
      write({
        interactionId,
        type: 'api',
        method: req.method,
        url,
        // The agent stops waiting after the tool's "Max wait"; the reply then never reaches it.
        status,
        ms: Date.now() - started,
        replyChars: chars,
        ...(chars > BIG_REPLY ? { bigReply: true } : {}),
        request,
        reply: safeReply,
      });
      endTrace(trace, safeReply, status < 400 ? undefined : `Status ${status}`);
    });

    current.run({ interactionId, trace }, next);
  };
}

function validSignature(req, raw, secret) {
  // Sarvam-Timestamp is in Unix seconds; Sarvam's docs ask to refuse a delivery older than five minutes (a replay).
  const timestamp = Number(req.get('sarvam-timestamp'));
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const digest = crypto.createHmac('sha256', secret).update(`${req.get('sarvam-timestamp') || ''}.`).update(raw).digest();
  // Sarvam's docs don't say whether the value is hex or base64, so both are accepted.
  const given = Buffer.from(String(req.get('sarvam-signature') || '').replace(/^(sha256|v1)=/i, ''));
  return ['hex', 'base64'].some((encoding) => {
    const wanted = Buffer.from(digest.toString(encoding));
    return wanted.length === given.length && crypto.timingSafeEqual(wanted, given);
  });
}

// ---- Sarvam's own trace of a call: what the agent's LLM was given and answered, and every tool it called. ----

// Sarvam names a trace "<YYYYMMDD>/<id>"; a webhook may give the id alone, with the day in start_datetime.
function traceIdOf(call) {
  const id = String(call.interaction_id);
  if (/^\d{8}\//.test(id)) return id;
  const day = String(call.start_datetime || '').slice(0, 10).replace(/-/g, '');
  return /^\d{8}$/.test(day) ? `${day}/${id}` : id;
}

const parsed = (text) => {
  if (typeof text !== 'string') return text;
  try { return JSON.parse(text); } catch { return text; }
};

function llmOutput(output) {
  const text = output?.text && typeof output.text === 'object' ? output.text : { audio: output?.text };
  const calls = (text.tool_calls || []).map((c) => ({ tool: c.function?.name, arguments: parsed(c.function?.arguments) }));
  return { ...(text.audio ? { said: text.audio } : {}), ...(calls.length ? { tool_calls: calls } : {}) };
}

// The trace as a list of steps in order: the call's start, each turn's events, the post-call analysis and the end.
function sarvamSteps(trace) {
  const steps = [];
  const lifecycle = trace.lifecycle_events || [];
  const start = lifecycle.find((e) => e.event_type === 'ServerToolEvent.on_start');
  if (start) {
    steps.push({
      turn: 0, kind: 'event', name: 'Conversation started', status: start.status,
      input: { agent_variables: start.input?.on_start_input?.agent_variables }, output: { greeting: start.output?.initial_bot_message },
    });
  }
  for (const turn of trace.turns || []) {
    for (const e of turn.events || []) {
      const type = String(e.event_type || '');
      const base = { turn: turn.turn_id, status: e.status };
      if (type.startsWith('ServerChatLLMEvent')) {
        steps.push({ ...base, kind: 'llm', name: 'Agent LLM', input: { heard: e.input?.text }, output: llmOutput(e.output) });
      } else if (type.startsWith('ServerToolEvent.')) {
        steps.push({ ...base, kind: 'tool', name: `Tool ${type.slice('ServerToolEvent.'.length)}`, input: e.input?.args ?? e.input, output: parsed(e.output?.text) ?? e.output });
      } else {
        steps.push({ ...base, kind: 'event', name: e.display_name || type, input: e.input, output: e.output });
      }
    }
  }
  const analysis = lifecycle.find((e) => e.event_type === 'ServerPostInteractionLLMEvent');
  if (analysis) steps.push({ turn: 0, kind: 'llm', name: 'Post-call analysis', status: analysis.status, input: {}, output: analysis.output });
  const end = lifecycle.find((e) => e.event_type === 'ServerToolEvent.on_end');
  if (end) {
    // The final agent variables and the transcript are in the webhook already; the version tells which prompt ran.
    steps.push({ turn: 0, kind: 'event', name: 'Conversation ended', status: end.status, input: {}, output: { app_version: end.input?.interaction_transcript?.app_version } });
  }
  return steps;
}

async function sarvamTrace(id, fetchTrace) {
  for (const wait of TRACE_WAITS_MS) {
    await new Promise((resolve) => { setTimeout(resolve, wait).unref(); });
    try {
      const trace = await fetchTrace(id);
      if (trace) return trace;
    } catch { /* asked again after the next wait */ }
  }
  return null;
}

const RUN_TYPES = { llm: 'llm', tool: 'tool' };
const failedStep = (step) => (step.status && step.status !== 'success' ? `Status ${step.status}` : undefined);

// Adds the steps to the call's LangSmith trace: a "Sarvam agent" run, with a run per turn holding its LLM and tool steps.
// Sarvam's events carry no times, so every run is placed at the end of the call (at), inside the call's own run.
async function addSarvamRuns(interactionId, steps, at) {
  const call = openCalls.get(callKey(interactionId));
  if (!call) return;
  const metadata = { thread_id: interactionId };
  const child = (parent, name, runType, inputs) => parent.createChild({ name, run_type: runType, inputs: asObject(inputs), metadata, start_time: at });
  const agent = child(call.root, 'Sarvam agent', 'chain', {});
  await agent.postRun();
  const turns = new Map();
  for (const step of steps) {
    let parent = agent;
    if (step.turn) {
      if (!turns.has(step.turn)) {
        const llm = steps.filter((s) => s.turn === step.turn && s.kind === 'llm');
        const run = child(agent, `Turn ${step.turn}`, 'chain', forLog({ heard: llm[0]?.input?.heard }));
        await run.postRun();
        turns.set(step.turn, { run, said: llm.map((s) => s.output?.said).filter(Boolean).join(' ') });
      }
      parent = turns.get(step.turn).run;
    }
    const run = child(parent, step.name, RUN_TYPES[step.kind] || 'chain', forLog(step.input));
    await run.end(asObject(forLog(step.output)), failedStep(step), at);
    await run.postRun();
  }
  for (const { run, said } of turns.values()) {
    await run.end(asObject(forLog({ said })), undefined, at);
    await run.patchRun();
  }
  await agent.end({ steps: steps.length }, undefined, at);
  await agent.patchRun();
}

// Saves a finished call: its conversation and final variables, then, with fetchTrace, Sarvam's trace of it, and closes
// the call's LangSmith trace. Nothing here is awaited by the request that delivered it.
function saveFinishedCall(call, { fetchTrace } = {}) {
  const interactionId = call.interaction_id;
  if (!interactionId) return; // an outbound attempt that never connected
  const key = callKey(interactionId);
  if (finishedCalls.has(key)) return;
  finishedCalls.add(key);
  if (finishedCalls.size > 1000) finishedCalls.delete(finishedCalls.values().next().value);

  const turns = (call.interaction_transcript || []).map((turn) => ({
    role: turn.role === 'agent' ? 'assistant' : 'user',
    content: turn.indic_text || turn.en_text || '',
  }));
  const messages = forLog(turns, 200000);
  const variables = forLog(call.final_agent_variables ?? undefined);
  write({ interactionId, type: 'call', seconds: call.duration, messages, variables });
  const outputs = { messages, seconds: call.duration, variables };
  const end = Date.parse(call.end_datetime) || Date.now();
  if (RunTree) openCall(interactionId, Date.parse(call.start_datetime) || undefined);
  if (!fetchTrace) {
    if (RunTree) closeCall(interactionId, outputs, end);
    return;
  }
  quiet((async () => {
    try {
      const trace = await sarvamTrace(traceIdOf(call), fetchTrace);
      const steps = trace ? sarvamSteps(trace) : null;
      write({ interactionId, type: 'trace', found: Boolean(steps), ...(steps ? { steps: forLog(steps, 200000) } : {}) });
      if (RunTree && steps) await addSarvamRuns(interactionId, steps, end);
    } finally {
      if (RunTree) closeCall(interactionId, outputs, end);
    }
  })());
}

/** Saves a finished call delivered by another route (such as an unsigned per-call webhook). Never throws. */
function traceFinishedCall(call, options) {
  try { saveFinishedCall(call || {}, options); } catch { /* logging must never break the caller */ }
}

/**
 * Receives Sarvam's call-finished webhook. Mount it before express.json(): the signature covers the raw body.
 * fetchTrace(interactionId) returns Sarvam's trace of the call, which is then added to it.
 */
function sarvamWebhook({ secret = process.env.SARVAM_WEBHOOK_SECRET, fetchTrace = null } = {}) {
  return (req, res) => {
    if (!secret) return res.status(500).json({ error: 'SARVAM_WEBHOOK_SECRET is not set' });
    if (req.body !== undefined && !Buffer.isBuffer(req.body)) {
      return res.status(500).json({ error: 'Mount sarvamWebhook() before express.json()' });
    }
    const receive = (raw) => {
      if (!validSignature(req, raw, secret)) return res.status(401).json({ error: 'Bad signature' });
      let call;
      try { call = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'Not JSON' }); }
      res.json({ ok: true });
      try { saveFinishedCall(call, { fetchTrace }); } catch { /* logging must never break the webhook */ }
      return undefined;
    };
    if (Buffer.isBuffer(req.body)) return receive(req.body); // express.raw() was used

    const chunks = [];
    let length = 0;
    req.on('data', (chunk) => {
      length += chunk.length;
      if (length <= 5000000) chunks.push(chunk);
    });
    req.on('end', () => (length > 5000000 ? res.status(413).json({ error: 'Too large' }) : receive(Buffer.concat(chunks))));
    return undefined;
  };
}

function logStep(step, data) {
  try {
    // Only inside a request voiceAgentLogger() saw. The same Salesforce helper also serves the staff console, the cron
    // and the webhooks, and their results belong to no call.
    const store = current.getStore();
    if (!store) return;
    const { interactionId = 'no-id', trace } = store;
    const safe = forLog(data);
    write({ interactionId, type: 'step', step, chars: size(data), data: safe });
    if (trace) endTrace(trace.createChild({ name: step, run_type: 'retriever', inputs: {}, metadata: { thread_id: interactionId } }), safe);
  } catch { /* ignore */ }
}

function readAll() {
  if (!fs.existsSync(LOG_DIR)) return [];
  return fs.readdirSync(LOG_DIR)
    .filter((name) => /^voice-agent-.*\.log$/.test(name))
    .sort()
    .flatMap((name) => fs.readFileSync(path.join(LOG_DIR, name), 'utf8').split('\n'))
    .filter(Boolean)
    .flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
}

const clock = (iso) => new Date(iso).toLocaleString('en-IN', { timeZone: ZONE, hour12: false });
const failed = (entry) => entry.type === 'api' && !(entry.status < 400);

function show(id) {
  const entries = readAll();
  if (!id) {
    const calls = new Map();
    for (const entry of entries) {
      const key = callKey(entry.interactionId);
      calls.set(key, [...(calls.get(key) || []), entry]);
    }
    const last = [...calls].sort((a, b) => a[1].at(-1).time.localeCompare(b[1].at(-1).time)).slice(-10);
    if (!last.length) return console.log(`No logs yet in ${LOG_DIR}`);
    for (const [callId, list] of last) {
      const api = list.filter((entry) => entry.type === 'api');
      console.log(`${clock(list[0].time)}  ${callId}  API requests: ${api.length}  errors: ${api.filter(failed).length}`);
    }
    return undefined;
  }
  const list = entries.filter((entry) => callKey(entry.interactionId) === callKey(id));
  if (!list.length) return console.log(`Nothing logged for ${id}`);
  const cut = (data) => {
    const text = typeof data === 'string' ? data : JSON.stringify(data) ?? '-';
    return text.length > 600 ? `${text.slice(0, 600)}...` : text;
  };
  for (const entry of list) {
    if (entry.type === 'trace') {
      console.log(`\n${clock(entry.time)}  SARVAM TRACE${entry.found ? '' : '  not found (Sarvam had no trace for this call)'}`);
      for (const step of Array.isArray(entry.steps) ? entry.steps : []) {
        const turn = step.turn ? `turn ${step.turn}` : '      ';
        const status = step.status && step.status !== 'success' ? `  [${step.status}]` : '';
        console.log(`   ${turn}  ${step.name}${status}: ${cut(step.input)}  ->  ${cut(step.output)}`);
      }
    } else if (entry.type === 'call') {
      console.log(`\n${clock(entry.time)}  CALL FINISHED  ${entry.seconds ?? '?'} seconds`);
      const lines = Array.isArray(entry.messages) ? entry.messages : [];
      for (const line of lines) console.log(`   ${line.role === 'assistant' ? 'Agent' : 'Customer'}: ${line.content}`);
    } else if (entry.type === 'step') {
      console.log(`\n${clock(entry.time)}  ${entry.step} (${entry.chars} chars)\n   ${JSON.stringify(entry.data)}`);
    } else {
      const flags = `${failed(entry) ? '  ERROR' : ''}${entry.bigReply ? '  BIG REPLY' : ''}`;
      console.log(`\n${clock(entry.time)}  ${entry.method} ${entry.url}  ${entry.status}  ${entry.ms} ms  ${entry.replyChars} chars${flags}`);
      console.log(`   agent sent: ${JSON.stringify(entry.request)}`);
      console.log(`   API replied: ${JSON.stringify(entry.reply) ?? '-'}`);
    }
  }
  return undefined;
}

module.exports = { voiceAgentLogger, logStep, sarvamWebhook, traceFinishedCall };

if (require.main === module) show(process.argv[2]);
