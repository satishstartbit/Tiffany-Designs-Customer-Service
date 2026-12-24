const { normalizePhone } = require('./rules');
const { VARS, OPENING_LANGUAGE, confirmIdentityLine } = require('./callFlows');
const { todayInIst } = require('./dates');
const { formatDate } = require('./speech');

// Agent call reason for these calls: confirm every part arrived, then offer installation.
const CALL_REASON = 'delivery_check';
const INDIAN_MOBILE = /^\+91[6-9]\d{9}$/;

// Sarvam ignores app_overrides.initial_bot_message while the agent has a greeting, so the greeting is the variable
// opening_line, in Hindi like every call's first line (src/callFlows.js).
function openingLine(customerName) {
  return confirmIdentityLine(customerName, 'आपकी हाल की डिलीवरी के बारे में कॉल किया है।');
}

function mobileToCall(customer) {
  return [customer?.mobile, customer?.phone].map(normalizePhone).find((p) => p && INDIAN_MOBILE.test(p)) || null;
}

// Why an order gets no call, or null when it is due one.
function skipReason(order, { called, openRequests, followUps, fromInvoice = new Set() }) {
  if (order.deliveryStatus !== 'Delivered') return 'not_delivered';
  if (!mobileToCall(order.customer)) return 'no_phone';
  if (called.has(order.id)) return 'already_called';
  // Added from an invoice the customer uploaded: its delivery date is the day of the upload.
  if (fromInvoice.has(order.id)) return 'added_from_invoice';
  // The Salesforce-triggered follow-up (POST /api/orders/delivered) already calls about this order.
  if (followUps.has(order.id)) return 'followup_scheduled';
  if (openRequests.has(order.id)) return 'open_request';
  return null;
}

const orderRef = (order) => order.erpOrderId || order.orderNumber;

// The person a call asks for by name; orders of the same person on one number can share a call.
const personKey = (customer) => String(customer?.name || customer?.id || '').trim().replace(/\s+/g, ' ').toLowerCase();

// The calls a run places: at most maxPerRun, and one to each number, since a second call to a phone already ringing
// would not get through. A call covers up to ordersPerCall orders of the person it asks for, oldest first. The rest, and
// orders of someone else on the same number, are called on a later run.
function pickCalls(due, { maxPerRun, ordersPerCall = 1 }) {
  const byPhone = new Map();
  const calls = [];
  const deferred = [];
  for (const order of due) {
    const phone = mobileToCall(order.customer);
    const call = byPhone.get(phone);
    if (!call && calls.length < maxPerRun) {
      const next = { phone, person: personKey(order.customer), orders: [order] };
      byPhone.set(phone, next);
      calls.push(next);
    } else if (call && call.person === personKey(order.customer) && call.orders.length < ordersPerCall) {
      call.orders.push(order);
    } else {
      deferred.push(order);
    }
  }
  return { calls, deferred };
}

// The orders a call covers after its first (more_orders). The prompt puts it straight after the first order's delivery
// date in the line the agent says, so it starts with a comma, and a call about one order sends nothing.
function moreOrdersLine(orders, products) {
  const each = orders.map((o) => {
    const date = formatDate(o.deliveryDate);
    return `order ${orderRef(o)}${products[o.id] ? `, the ${products[o.id]}` : ''}${date ? `, delivered on ${date}` : ''}`;
  });
  return `, and also ${each.join(', and ')}`;
}

function createDeliveryCalls({ orders, crm, sarvam, scheduler, config, now = () => Date.now(), logger = console }) {
  let running = false;
  // Orders this process has called, so a failed save of the Salesforce marker never leads to a second call.
  const calledHere = new Set();

  function webhookFor(order) {
    if (!config.publicBaseUrl || !config.webhookToken) return null;
    return {
      url: `${config.publicBaseUrl}/api/webhooks/sarvam?token=${encodeURIComponent(config.webhookToken)}`,
      metadata: { identifier: `order:${order.id}`, source: CALL_REASON, record_id: order.customer?.id || null },
    };
  }

  async function followUpOrders() {
    const jobs = await scheduler.list().catch(() => []);
    return new Set(jobs.filter((j) => j.type === 'delivery_followup' && ['pending', 'done'].includes(j.status)).map((j) => j.payload?.orderId));
  }

  // Records the order as called. Returns the error message when the Salesforce marker could not be saved.
  async function markCalled(order, attemptId) {
    calledHere.add(order.id);
    try {
      await orders.markCalled({ orderId: order.id, contactId: order.customer?.id, attemptId });
      return null;
    } catch (err) {
      logger.error(`Saving the call marker for order ${order.id} failed: ${err.message}`);
      return err.message;
    }
  }

  // One call about the orders in `call`: the first is the call's order (and gets its call log), the others go to the
  // agent in more_orders. Every one of them is marked as called.
  async function place(call, products) {
    const [order, ...more] = call.orders;
    const name = order.customer?.name || null;
    const markAll = async (attemptId) => {
      const errors = [];
      for (const o of call.orders) errors.push(await markCalled(o, attemptId));
      return errors.find(Boolean) || null;
    };
    try {
      const { attemptId } = await sarvam.startCall({
        phone: call.phone,
        variables: {
          [VARS.customerName]: name,
          [VARS.customerPhone]: call.phone,
          [VARS.orderNumber]: orderRef(order),
          [VARS.productName]: products[order.id],
          delivery_date: formatDate(order.deliveryDate),
          [VARS.deliveryCity]: order.city,
          [VARS.callReason]: CALL_REASON,
          ...(more.length ? { [VARS.moreOrders]: moreOrdersLine(more, products) } : {}),
          opening_line: openingLine(name),
        },
        overrides: { initial_bot_message: openingLine(name), initial_language_name: OPENING_LANGUAGE },
        webhook: webhookFor(order),
      });
      const markerError = await markAll(attemptId);
      return { attemptId, ...(markerError ? { markerError } : {}) };
    } catch (err) {
      // Sarvam answered and refused, so nobody was called and the next run tries again. Without an answer the call
      // may have gone out, so its orders are marked as called all the same.
      if (!/^(Sarvam|Instant calls)/.test(err.message)) await markAll(null);
      throw err;
    }
  }

  async function check(dryRun) {
    const { serviceHoursOnly } = config.deliveryCalls;
    const hours = await crm.getServiceHours();
    if (serviceHoursOnly && !hours.open && !dryRun) return { skipped: 'outside_service_hours', opensAt: hours.opensAt };

    const today = todayInIst(now()).toISOString().slice(0, 10);
    const delivered = await orders.findDeliveredToday(today);
    const ids = delivered.map((o) => o.id);
    const [marked, openRequests, followUps, fromInvoice] = await Promise.all([
      orders.alreadyCalled(ids), orders.withOpenRequests(ids), followUpOrders(), orders.addedFromInvoice(ids),
    ]);
    const called = new Set([...marked, ...calledHere]);

    const skipped = {};
    const due = [];
    for (const order of delivered) {
      const reason = skipReason(order, { called, openRequests, followUps, fromInvoice });
      if (reason) (skipped[reason] ||= []).push(orderRef(order));
      else due.push(order);
    }
    const { calls, deferred } = pickCalls(due, config.deliveryCalls);
    // Each call is listed with the orders it covers.
    const refs = (call) => call.orders.map(orderRef);
    const summary = { dryRun, serviceOpen: hours.open, deliveredOn: today, checked: delivered.length, skipped, deferred: deferred.map(orderRef) };
    if (dryRun) return { ...summary, wouldCall: calls.map(refs) };

    const products = await orders.productNames(calls.flatMap((call) => call.orders.map((o) => o.id)));
    const outcomes = await Promise.allSettled(calls.map((call) => place(call, products)));
    const placed = [];
    const failed = [];
    outcomes.forEach((outcome, i) => {
      const call = calls[i];
      if (outcome.status === 'fulfilled') {
        placed.push({ orders: refs(call), ...outcome.value });
      } else {
        logger.error(`Delivery check call for order ${call.orders.map((o) => o.id).join(', ')} failed: ${outcome.reason.message}`);
        failed.push({ orders: refs(call), error: outcome.reason.message });
      }
    });
    return { ...summary, placed, failed };
  }

  // One pass: find the orders delivered today, apply the rules and call every customer who is due, all at once. dryRun
  // calls nobody.
  async function run({ dryRun = false } = {}) {
    if (!dryRun && !sarvam.canStartCalls) {
      const err = new Error('Delivery check calls need SARVAM_AGENT_ID, SARVAM_APP_VERSION, SARVAM_CONNECTION_ID and SARVAM_AGENT_PHONE');
      err.status = 503;
      throw err;
    }
    if (running) return { skipped: 'already_running' };
    running = true;
    try {
      return await check(dryRun);
    } finally {
      running = false;
    }
  }

  return { run };
}

module.exports = { createDeliveryCalls, mobileToCall, skipReason, CALL_REASON };
