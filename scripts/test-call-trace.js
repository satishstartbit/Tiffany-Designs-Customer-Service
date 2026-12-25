// Sends a fake call to the server, to check call tracing (voice-agent-logger.cjs) end to end: two requests to a
// read-only voice agent route under a new X-Interaction-Id, then Sarvam's call-finished webhook for the same id, signed
// with SARVAM_WEBHOOK_SECRET, with a four-line conversation. Nothing is created or changed in Salesforce:
// /api/agent/customer-lookup only looks the two made-up numbers below up.
//
//   npm run dev                                (another terminal; SARVAM_WEBHOOK_SECRET must be in .env, any value)
//   node scripts/test-call-trace.js            (or with the server's address, default http://localhost:<PORT>)
//   node voice-agent-logger.cjs <id it prints> (in the folder the server runs in, which holds logs/)
//
// With --id <interaction id of a real call to the Tiffany agent> (from Sarvam's call logs, such as
// 20261224/311d0be9-...), the fake call takes that id, so the server also fetches Sarvam's trace of that call (about
// 30 seconds after the webhook) and adds it. With a made-up id Sarvam has no trace, and the log says "not found".
require('dotenv').config({ quiet: true });
const crypto = require('node:crypto');

const args = process.argv.slice(2);
const idAt = args.indexOf('--id');
const GIVEN_ID = idAt >= 0 ? args.splice(idAt, 2)[1] : null;
const BASE_URL = (args[0] || `http://localhost:${process.env.PORT || 8081}`).replace(/\/+$/, '');
const AGENT_SECRET = process.env.AGENT_TOOL_SECRET;
const WEBHOOK_SECRET = process.env.SARVAM_WEBHOOK_SECRET;

// Made-up numbers in two forms the agent sends: the number of the call, and a number as the caller said it.
const CALLER = '+919000012345';
const SAID = '90000 54321';

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function post(path, body, headers) {
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });
    return { status: res.status, text: await res.text() };
  } catch (err) {
    return fail(`No answer from ${BASE_URL} (${err.cause?.code || err.message}). Is the server running (npm run dev)?`);
  }
}

// What a step answered, in one short line: the status and the agent's message, or the error.
function summary({ status, text }) {
  try {
    const data = JSON.parse(text);
    return `${status} ${data.message || data.error || JSON.stringify(data)}`.slice(0, 160);
  } catch {
    return `${status} ${text}`.slice(0, 160);
  }
}

async function main() {
  if (!AGENT_SECRET) fail('AGENT_TOOL_SECRET is not set in .env, so the agent routes would refuse the requests.');
  if (!WEBHOOK_SECRET) {
    fail('SARVAM_WEBHOOK_SECRET is not set in .env. For a local test any value works, as long as the server has the same one.');
  }

  if (idAt >= 0 && !GIVEN_ID) fail('--id needs the interaction id after it.');
  const id = GIVEN_ID || `test-call-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${crypto.randomBytes(3).toString('hex')}`;
  const agentHeaders = { 'x-agent-secret': AGENT_SECRET, 'x-interaction-id': id };
  console.log(`Fake call ${id} to ${BASE_URL}`);

  // 1 and 2: the agent looks the caller up, by the number of the call and then by a number the caller said.
  const steps = [
    ['customer lookup, number of the call', await post('/api/agent/customer-lookup', JSON.stringify({ phone: '', caller_phone: CALLER }), agentHeaders)],
    ['customer lookup, number as said', await post('/api/agent/customer-lookup', JSON.stringify({ phone: SAID, caller_phone: CALLER }), agentHeaders)],
  ];

  // 3: the call ends and Sarvam posts the conversation, signed over "<timestamp>.<raw body>".
  const end = Date.now();
  const raw = JSON.stringify({
    interaction_id: id,
    duration: 42,
    start_datetime: new Date(end - 42000).toISOString(),
    end_datetime: new Date(end).toISOString(),
    user_phone_number: CALLER,
    final_agent_variables: { customer_phone: CALLER, call_reason: 'inbound', call_outcome: 'trace test' },
    interaction_transcript: [
      { role: 'agent', en_text: 'Hello, this is the Tiffany Designs AI service assistant. How can I help you?', indic_text: '' },
      { role: 'user', en_text: 'My number is 90000 54321, please check my order.', indic_text: 'मेरा नंबर ९०००० ५४३२१ है, मेरा ऑर्डर देख लीजिए।' },
      { role: 'agent', en_text: 'Thank you. No order is on record for that number. Do you have the order id?', indic_text: '' },
      { role: 'user', en_text: 'No, I will call back later. Bye.', indic_text: '' },
    ],
  });
  const timestamp = String(Math.floor(end / 1000));
  const signature = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${timestamp}.`).update(raw).digest('hex');
  steps.push(['call-finished webhook', await post('/sarvam/call-finished', raw, { 'sarvam-timestamp': timestamp, 'sarvam-signature': `sha256=${signature}` })]);

  for (const [name, result] of steps) console.log(`  ${name}: ${summary(result)}`);
  if (steps.some(([, result]) => result.status !== 200)) fail('A step did not answer 200; see above.');
  console.log(`\nAll three steps answered 200. To see the call:\n  node voice-agent-logger.cjs ${id}`);
  console.log('Sarvam\'s trace of the call is added about 30 seconds later (or "not found" for a made-up id).');
}

main();
