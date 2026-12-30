const {
  lastTenDigits, phoneEnding, numberToConfirm, normalizePhone, nameWords, searchNameWords, fullName, hasName, namesMatch, joinDigits,
  trailingNumber, sameReference,
} = require('../rules');
const { todayInIst } = require('../dates');
const { createBusinessHours } = require('./businessHours');
const { parseItems } = require('./orderItems');
const { englishRecords } = require('../transliterate');

// Limits on what the voice agent may order in one call; bigger orders go to the sales team.
const MAX_ORDER_LINES = 10;
const MAX_LINE_QUANTITY = 10;
const CATALOG_TTL_MS = 10 * 60 * 1000;
// One call looks the caller's number up several times (call start, find_customer, find_order, the request tools), so
// the contacts found for a number are kept this long, for at most this many numbers.
const CONTACT_CACHE_MS = 2 * 60 * 1000;
const CONTACT_CACHE_SIZE = 500;
const STATE_ALIASES = { 'new delhi': 'delhi', 'nct of delhi': 'delhi', orissa: 'odisha', pondicherry: 'puducherry' };
// Words that say nothing about which product is meant; a query of only these lists the whole catalog.
const GENERIC_WORDS = new Set([
  'furniture', 'product', 'item', 'thing', 'all', 'any', 'anything', 'everything', 'something', 'the', 'and', 'for',
  'with', 'want', 'need', 'buy', 'order', 'new', 'tiffany', 'design', 'demo', 'have', 'you', 'what', 'which', 'show',
]);

// Case record type for each Service_Type__c, by developer name.
const RECORD_TYPE_BY_SERVICE_TYPE = {
  Installation: 'Installation_Request',
  'Damage or Defect': 'Damage_Defect_Complaint',
  Replacement: 'Replacement_Request',
  'General Query': 'General_Service_Query',
};

// Requests that need no visit or pickup, so no address.
const ADDRESS_FREE_ISSUES = new Set(['general', 'escalation']);

// Installation, damage and replacement requests are registered only for an order the service system holds, and a
// request reached on a number that is not on the customer's record names the person to ask for. What the agent hears.
const ORDER_NEEDED = 'An installation, damage or replacement request is registered only for an order. Ask for the order id, '
  + 'order number or invoice number, and call this tool again with the one that found the order.';
const ORDER_NOT_FOUND = 'Nothing was registered, because this request needs the order. When the order cannot be found, offer the '
  + 'WhatsApp link to upload the invoice.';
const NAME_NEEDED = {
  order: "This mobile number is not on the customer's record for the order, so the full name, first and last, of the person "
    + 'the service team should ask for on it is needed. Ask for it and call this tool again with it as customer_name.',
  customer: 'No customer with a name is on record for this mobile number, so the full name, first and last, is needed. '
    + 'Ask for it and call this tool again with it as customer_name.',
};
// An order is the caller's only when a number given in the call is a mobile on its customer record.
const NUMBER_NEEDED = {
  ask: "Nothing was registered, because the order is not confirmed as the customer's yet. Ask which mobile number the order "
    + 'was placed with, call tool:find_order with the order reference and that number as order_phone, then call this tool again.',
  none: "Nothing was registered: no mobile number is on record for this order, so it cannot be confirmed as the customer's. "
    + 'Offer the WhatsApp link to upload the invoice.',
};

// Case.Description holds at most 32,000 characters.
const CASE_DESCRIPTION_MAX = 32000;

// Voice issue types -> the org's restricted Service_Type__c / Service_Sub_Type__c values.
const SERVICE_TYPES = {
  installation: { serviceType: 'Installation', subType: 'Initial Installation' },
  installation_reschedule: { serviceType: 'Installation', subType: 'Installation Rescheduling' },
  installation_followup: { serviceType: 'Installation', subType: 'Installation Follow-up' },
  reinstallation: { serviceType: 'Installation', subType: 'Re-installation' },
  damaged: { serviceType: 'Damage or Defect', subType: 'Damaged Component' },
  delivery_damage: { serviceType: 'Damage or Defect', subType: 'Damage During Delivery' },
  defective: { serviceType: 'Damage or Defect', subType: 'Defective Component' },
  missing_parts: { serviceType: 'Damage or Defect', subType: 'Missing Component' },
  wrong_part: { serviceType: 'Damage or Defect', subType: 'Wrong Component' },
  quality_issue: { serviceType: 'Damage or Defect', subType: 'Product Quality Issue' },
  replacement: { serviceType: 'Replacement', subType: null },
  return: { serviceType: 'Replacement', subType: null },
  general: { serviceType: 'General Query', subType: null },
  escalation: { serviceType: 'General Query', subType: null },
};

// What a request is about: installation (a reschedule included), installation_followup, damage or replacement. A
// request of the same kind as one open on the same order updates that one instead. Older cases often have no sub
// type, so kinds are broad; general queries and call backs are not compared.
function requestKind(serviceType, subType) {
  if (serviceType === 'Installation') return ['Installation Follow-up', 'Re-installation'].includes(subType) ? 'installation_followup' : 'installation';
  if (serviceType === 'Damage or Defect') return 'damage';
  if (serviceType === 'Replacement') return 'replacement';
  return null;
}

// The languages the voice agent speaks, as Salesforce stores a caller's choice.
const AGENT_LANGUAGES = ['English', 'Hindi', 'Bengali', 'Gujarati', 'Kannada', 'Malayalam', 'Marathi', 'Odia', 'Punjabi', 'Tamil', 'Telugu'];

const ORDER_FIELDS = [
  'Id', 'OrderNumber', 'ERP_Order_Id__c', 'Invoice_Number__c', 'Order_Source__c', 'Delivery_Status__c',
  'Delivery_Date__c', 'AccountId', 'Account.Name', 'CustomerAuthorizedById', 'ShippingStreet', 'ShippingCity', 'ShippingPostalCode',
  'ShippingState',
].join(', ');

const CONTACT_FIELDS = 'Id, FirstName, LastName, AccountId, MobilePhone, Phone, MailingStreet, MailingCity, MailingState, MailingPostalCode';

const VISIT_SUBQUERY = '(SELECT Id, Status__c, Scheduled_Start__c, Technician__r.Name FROM Service_Visits__r ORDER BY Scheduled_Start__c DESC NULLS LAST LIMIT 1)';
const SHIPMENT_SUBQUERY = '(SELECT Id, Shipment_Status__c, Expected_Delivery_Date__c, Courier__c, Tracking_Number__c, Component__r.Name FROM Replacement_Shipments__r ORDER BY CreatedDate DESC LIMIT 1)';

function escapeSoql(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function escapeSoqlLike(value) {
  return escapeSoql(value).replace(/[%_]/g, '\\$&');
}

function escapeSosl(value) {
  return String(value).replace(/[?&|!{}[\]()^~*:\\"'+-]/g, '\\$&');
}

function soqlDateTime(value) {
  return new Date(value).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const productSummaryOf = (items) => items.map((i) => i.productName).filter(Boolean).join(', ');

function toOrder(row, items = []) {
  if (!row) return null;
  return {
    id: row.Id,
    orderNumber: row.OrderNumber,
    erpOrderId: row.ERP_Order_Id__c,
    invoiceNumber: row.Invoice_Number__c,
    orderSource: row.Order_Source__c,
    deliveryStatus: row.Delivery_Status__c,
    deliveryDate: row.Delivery_Date__c,
    accountId: row.AccountId,
    accountName: row.Account?.Name || null,
    contactId: row.CustomerAuthorizedById,
    street: row.ShippingStreet,
    city: row.ShippingCity,
    postalCode: row.ShippingPostalCode,
    state: row.ShippingState,
    items,
    productSummary: productSummaryOf(items),
  };
}

// A record saved without a name ("Unknown Customer") has no name to use.
function toContact(row) {
  if (!row) return null;
  const name = [row.FirstName, row.LastName].filter(Boolean).join(' ');
  const named = hasName(name);
  return {
    id: row.Id,
    name: named ? name : null,
    firstName: named ? row.FirstName || null : null,
    accountId: row.AccountId,
    mobile: row.MobilePhone,
    phone: row.Phone,
    street: row.MailingStreet,
    city: row.MailingCity,
    state: row.MailingState,
    postalCode: row.MailingPostalCode,
  };
}

function toVisit(record) {
  if (!record) return null;
  return { status: record.Status__c, scheduledStart: record.Scheduled_Start__c, technician: record.Technician__r?.Name || null };
}

function toShipment(record) {
  if (!record) return null;
  return {
    id: record.Id,
    status: record.Shipment_Status__c,
    expectedDate: record.Expected_Delivery_Date__c,
    courier: record.Courier__c,
    trackingNumber: record.Tracking_Number__c,
    component: record.Component__r?.Name || null,
  };
}

// The ways a caller says one id ("td ord 1001", "TD-ORD-1001"), as SOQL literals; SOQL equality ignores case.
function idForms(value) {
  const raw = String(value || '').trim();
  const dashed = raw.toUpperCase().replace(/[\s_]+/g, '-').replace(/-{2,}/g, '-');
  return [...new Set([raw, dashed].filter(Boolean))].map((f) => `'${escapeSoql(f)}'`).join(', ');
}

// Salesforce order number as stored (8 digits) from "122", "00000122", "ORD-00000122" or "order number 122".
function orderNumberOf(reference) {
  const match = /^(?:ord(?:er)?)?(?:\s*(?:no|number))?[\s.#:-]*([\d\s]{1,14})$/i.exec(String(reference || '').trim());
  const digits = match ? match[1].replace(/\D/g, '') : '';
  return digits && digits.length <= 10 ? digits.padStart(8, '0') : null;
}

// Salesforce's state picklist entries that belong to India (the org uses state and country picklists). `address` is
// the address field's prefix: Shipping on an order, Mailing on a contact.
function indianStatesOf(described, address = 'Shipping') {
  const field = (n) => described.fields.find((f) => f.name === n)?.picklistValues || [];
  const india = field(`${address}CountryCode`).findIndex((c) => c.value === 'IN');
  if (india < 0) return [];
  return field(`${address}StateCode`)
    .filter((state) => {
      const bits = state.validFor ? Buffer.from(state.validFor, 'base64') : null;
      return state.active && bits && (bits[india >> 3] & (0x80 >> (india % 8)));
    })
    .map((state) => ({ value: state.value, label: state.label }));
}

// What a request's description says the customer reported, from the lines createServiceCase writes (and the free
// text the site chat or staff write): the issue in the customer's words, the part, its number and quantity, the
// product and the preferred slot. The address, the contact person and their number, and the internal notes are left
// out, and phone numbers and email addresses are removed from what is kept, so the agent can read it to the caller.
const DETAIL_LINES = {
  'part / component': 'part',
  'part number': 'partNumber',
  quantity: 'quantity',
  product: 'product',
  'preferred slot': 'preferredSlot',
};
const SKIPPED_LINE = /^(\[|address:|contact for this request:|order id given:|order number given:|captured by|the order given is not linked|the customer (confirmed|gave a new|chose)|customer requested installation\.$)/i;
function requestDetails(description) {
  const details = { issue: null, part: null, partNumber: null, quantity: null, product: null, preferredSlot: null };
  const issue = [];
  for (const raw of String(description || '').split(/\r?\n/)) {
    const line = raw.replace(/(?:\+91[\s-]?)?\b\d(?: ?\d){9,}\b/g, '').replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '').replace(/\s{2,}/g, ' ').trim();
    if (!line || SKIPPED_LINE.test(line)) continue;
    const labelled = /^([^:]{3,20}):\s*(.+)$/.exec(line);
    const key = labelled && DETAIL_LINES[labelled[1].trim().toLowerCase()];
    if (key) details[key] = labelled[2].trim();
    else issue.push(line.replace(/^reason:\s*/i, ''));
  }
  const text = issue.join(' ');
  details.issue = text ? (text.length > 300 ? `${text.slice(0, 297).replace(/\s+\S*$/, '')}…` : text) : null;
  return details;
}

function compact(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null && v !== ''));
}

// The order a caller means by an order id, the Salesforce order number of a phone order, or an invoice number, found
// with the CRM's lookups. Returns { order }, { problem } to say, or {} when no reference was given.
async function findOrderFromReferences(lookups, { orderId, orderNumber, invoiceNumber, phone } = {}) {
  const text = (value) => String(value ?? '').trim();
  let invoice = text(invoiceNumber);
  let references = [text(orderId), text(orderNumber)].filter(Boolean);
  // An invoice number said where the order id was expected.
  if (!invoice) invoice = references.find((r) => /^inv/i.test(r)) || '';
  references = references.filter((r) => r !== invoice);
  if (!references.length && !invoice) return {};

  // A short number can match several orders, and one invoice number can be on several: the caller's mobile picks
  // theirs, otherwise more is needed.
  const narrow = async (matches) => {
    if (matches.length > 1 && phone) {
      const accounts = lookups.findAccountIdsByPhone
        ? await lookups.findAccountIdsByPhone(phone)
        : [(await lookups.findContactByPhone(phone))?.accountId].filter(Boolean);
      const own = matches.filter((o) => accounts.includes(o.accountId));
      if (own.length) return own;
    }
    return matches;
  };
  // The match already has the order's fields, so only its products are read (withItems); lookups without it read the
  // order again.
  const chosen = async (matches) => ({
    order: (lookups.withItems ? await lookups.withItems(matches[0]) : await lookups.getOrderById(matches[0].id)) || matches[0],
  });

  // The order id or order number, said in full or as the number at its end ("1009" for TD-ORD-1009).
  for (const reference of references) {
    const matches = await narrow(await lookups.findOrdersByReference(reference));
    if (matches.length === 1) return chosen(matches);
    if (matches.length > 1) return { problem: 'More than one order ends in these digits. Ask for the full order id or the invoice number.' };
  }
  // The invoice number, in full or as its digits ("009" for INV-009). Digits that named no order are tried as an
  // invoice number too, since callers often say only the number.
  for (const reference of [invoice, ...references.filter((r) => !/[a-z]/i.test(r))].filter(Boolean)) {
    const matches = await narrow(await lookups.findOrdersByInvoice(reference));
    if (matches.length === 1) return chosen(matches);
    if (matches.length > 1) return { problem: 'More than one order has this invoice number. Ask for the order id or the order number.' };
  }
  return { notFound: true, problem: 'No order matches that number. Ask the customer to read the order id, order number or invoice number again.' };
}

function createCrm({
  salesforce,
  now = () => Date.now(),
  businessHours = createBusinessHours({ salesforce, now }),
  customerAccountRecordType = '',
  productCodePrefix = 'TD-',
}) {
  // Every record saved from here is in English letters: a name, address or note given in Hindi script is transliterated.
  salesforce = englishRecords(salesforce);
  let recordTypes = null;
  let customerRecordTypeId;
  let catalogCache = null;
  let regionCache = null;
  let indianStates = null;

  // Without a configured customer record type, new accounts get the org default (today "Service Provider").
  async function accountRecordTypeId() {
    if (!customerAccountRecordType) return undefined;
    if (customerRecordTypeId === undefined) {
      const [row] = await salesforce.query(
        `SELECT Id FROM RecordType WHERE SobjectType = 'Account' AND DeveloperName = '${escapeSoql(customerAccountRecordType)}' AND IsActive = true LIMIT 1`,
      );
      customerRecordTypeId = row?.Id || null;
    }
    return customerRecordTypeId || undefined;
  }

  async function caseRecordTypeId(serviceType) {
    if (!recordTypes) {
      const rows = await salesforce.query("SELECT Id, DeveloperName FROM RecordType WHERE SobjectType = 'Case' AND IsActive = true");
      recordTypes = Object.fromEntries(rows.map((r) => [r.DeveloperName, r.Id]));
    }
    return recordTypes[RECORD_TYPE_BY_SERVICE_TYPE[serviceType]] || null;
  }

  // The contacts of the numbers looked up in the last CONTACT_CACHE_MS, each as the promise of its lookup, so lookups
  // made at the same time share one. A number with no contact, or a lookup that failed, is not kept, so a customer
  // added elsewhere is found at once; a contact this server saves clears them all (forgetContacts).
  const contactCache = new Map();
  const forgetContacts = () => contactCache.clear();
  function keptContacts(digits) {
    const kept = contactCache.get(digits);
    if (kept && kept.until > now()) return kept.contacts;
    if (kept) contactCache.delete(digits);
    return null;
  }

  async function findContactByPhone(phone) {
    const digits = lastTenDigits(phone);
    if (!digits) return null;
    // Every contact with the number, when a lookup of them has them or is getting them: the first is the one below.
    const kept = keptContacts(digits);
    const contacts = kept && await kept.catch(() => null);
    if (contacts) return contacts[0] ? { ...contacts[0] } : null;
    const results = await salesforce.search(
      `FIND {${escapeSosl(digits)}} IN PHONE FIELDS RETURNING Contact(${CONTACT_FIELDS} ORDER BY CreatedDate) LIMIT 5`,
    );
    const match = results.find((r) => [r.MobilePhone, r.Phone].some((p) => lastTenDigits(p) === digits));
    if (match) return toContact(match);
    // Search indexing lags behind new records, so a contact created moments ago in this call is matched exactly.
    const forms = [`+91${digits}`, digits].map((f) => `'${f}'`).join(', ');
    const rows = await salesforce.query(
      `SELECT ${CONTACT_FIELDS} FROM Contact WHERE MobilePhone IN (${forms}) OR Phone IN (${forms}) ORDER BY CreatedDate LIMIT 1`,
    );
    return toContact(rows[0] || null);
  }

  // Every contact with this number. One mobile can sit on several customers' records (the org has numbers on two to
  // four accounts), so a caller's orders and requests are looked up on all of them, not only the first contact's.
  async function findContactsByPhone(phone) {
    const digits = lastTenDigits(phone);
    if (!digits) return [];
    let contacts = keptContacts(digits);
    if (!contacts) {
      contacts = searchContacts(digits);
      const entry = { contacts, until: now() + CONTACT_CACHE_MS };
      if (contactCache.size >= CONTACT_CACHE_SIZE) contactCache.delete(contactCache.keys().next().value);
      contactCache.set(digits, entry);
      const drop = () => { if (contactCache.get(digits) === entry) contactCache.delete(digits); };
      contacts.then((found) => { if (!found.length) drop(); }, drop);
    }
    return (await contacts).map((c) => ({ ...c }));
  }

  async function searchContacts(digits) {
    const forms = [`+91${digits}`, digits].map((f) => `'${f}'`).join(', ');
    const [searched, exact] = await Promise.all([
      salesforce.search(`FIND {${escapeSosl(digits)}} IN PHONE FIELDS RETURNING Contact(${CONTACT_FIELDS} ORDER BY CreatedDate) LIMIT 20`),
      // Search indexing lags behind new records, so a contact created moments ago is matched exactly too.
      salesforce.query(`SELECT ${CONTACT_FIELDS} FROM Contact WHERE MobilePhone IN (${forms}) OR Phone IN (${forms}) ORDER BY CreatedDate LIMIT 20`),
    ]);
    const seen = new Set();
    return [...searched, ...exact]
      .filter((r) => [r.MobilePhone, r.Phone].some((p) => lastTenDigits(p) === digits))
      .filter((r) => !seen.has(r.Id) && seen.add(r.Id))
      .map(toContact);
  }

  // The accounts of every contact with this number.
  async function findAccountIdsByPhone(phone) {
    return [...new Set((await findContactsByPhone(phone)).map((c) => c.accountId).filter(Boolean))];
  }

  async function getContactById(contactId) {
    const rows = await salesforce.query(`SELECT ${CONTACT_FIELDS} FROM Contact WHERE Id = '${escapeSoql(contactId)}' LIMIT 1`);
    return toContact(rows[0]);
  }

  async function getAccountContact(accountId) {
    const rows = await salesforce.query(
      `SELECT ${CONTACT_FIELDS} FROM Contact WHERE AccountId = '${escapeSoql(accountId)}' AND (MobilePhone != null OR Phone != null) ORDER BY CreatedDate LIMIT 1`,
    );
    return toContact(rows[0]);
  }

  async function getOrderItems(orderId) {
    const rows = await salesforce.query(
      `SELECT Product2Id, Product2.Name, Product2.ProductCode, Quantity FROM OrderItem WHERE OrderId = '${escapeSoql(orderId)}'`,
    );
    return rows.map((r) => ({ productId: r.Product2Id, productName: r.Product2?.Name, productCode: r.Product2?.ProductCode, quantity: r.Quantity }));
  }

  // An order found without its products (findOrdersByReference, findOrdersByInvoice), with them: one query, where
  // getOrderById reads the order again first.
  async function withItems(order) {
    if (!order) return null;
    const items = await getOrderItems(order.id);
    return { ...order, items, productSummary: productSummaryOf(items) };
  }

  async function queryOrder(where) {
    const rows = await salesforce.query(`SELECT ${ORDER_FIELDS} FROM Order WHERE ${where} LIMIT 1`);
    if (!rows[0]) return null;
    return toOrder(rows[0], await getOrderItems(rows[0].Id));
  }

  const getOrderById = (orderId) => queryOrder(`Id = '${escapeSoql(orderId)}'`);
  const getOrderByErpId = (erpOrderId) => queryOrder(`ERP_Order_Id__c = '${escapeSoql(String(erpOrderId).trim())}'`);
  const getOrderByInvoice = (invoiceNumber) => queryOrder(`Invoice_Number__c IN (${idForms(invoiceNumber)})`);

  // Every order an invoice number names (the org has duplicates); line items are not loaded. The exact number
  // first ("INV-009", "inv 009"); else the invoices ending in the number the caller said ("009" or "9" for INV-009).
  async function findOrdersByInvoice(invoiceNumber) {
    const ref = joinDigits(invoiceNumber);
    if (!ref) return [];
    const exact = await salesforce.query(
      `SELECT ${ORDER_FIELDS} FROM Order WHERE Invoice_Number__c IN (${idForms(ref)}) ORDER BY CreatedDate DESC LIMIT 5`,
    );
    if (exact.length) return exact.map((r) => toOrder(r));
    const number = trailingNumber(ref);
    if (!number) return [];
    const rows = await salesforce.query(
      `SELECT ${ORDER_FIELDS} FROM Order WHERE Invoice_Number__c LIKE '%${number}%' ORDER BY CreatedDate DESC LIMIT 50`,
    );
    return rows.filter((r) => sameReference(ref, r.Invoice_Number__c)).slice(0, 5).map((r) => toOrder(r));
  }

  async function findRecentOrdersForAccount(accountId, limit = 5) {
    return findRecentOrdersForAccounts([accountId], limit);
  }

  // The newest orders across these accounts, with their products, so the agent can name each order.
  async function findRecentOrdersForAccounts(accountIds, limit = 5) {
    const ids = [...new Set([].concat(accountIds).filter(Boolean))];
    if (!ids.length) return [];
    const rows = await salesforce.query(
      `SELECT ${ORDER_FIELDS} FROM Order WHERE AccountId IN (${ids.map((id) => `'${escapeSoql(id)}'`).join(', ')}) `
      + `ORDER BY EffectiveDate DESC NULLS LAST, CreatedDate DESC LIMIT ${limit}`,
    );
    return Promise.all(rows.map(async (r) => toOrder(r, await getOrderItems(r.Id))));
  }

  // Customer to call about an order: the authorising contact, else the account's first contact with a number.
  async function getOrderContact(order) {
    const contact = order.contactId ? await getContactById(order.contactId) : null;
    if (contact && (contact.mobile || contact.phone)) return contact;
    return order.accountId ? getAccountContact(order.accountId) : contact;
  }

  async function accountContacts(accountId) {
    const rows = await salesforce.query(
      `SELECT ${CONTACT_FIELDS} FROM Contact WHERE AccountId = '${escapeSoql(accountId)}' ORDER BY CreatedDate LIMIT 20`,
    );
    return rows.map(toContact);
  }

  // An order is shown only to someone who also has its invoice number or a mobile on the order's account.
  // Unknown and unverified orders give the same answer, so order ids cannot be probed.
  // A caller without the mobile or invoice can give the full name on the order instead (first and last name).
  // `verification` is one factor or a list (invoice numbers and mobiles); any one of them is enough.
  // Every order a caller may mean by a reference, the surest kind first. The exact ERP id ("TD-ORD-1009",
  // "td ord 1009"; "ORD-010" is an ERP id, not order number 10); else every order whose Salesforce order number is
  // the number said ("120", "ORD-00000120") or whose ERP id ends in it ("1009" or "ORD 1009" for TD-ORD-1009,
  // "9" for ORD-009). More than one means the caller has to say more. No ownership check; line items are not loaded.
  async function findOrdersByReference(reference) {
    const ref = joinDigits(reference);
    if (!ref) return [];
    const exact = await salesforce.query(`SELECT ${ORDER_FIELDS} FROM Order WHERE ERP_Order_Id__c IN (${idForms(ref)}) LIMIT 2`);
    if (exact.length) return exact.map((r) => toOrder(r));
    const number = trailingNumber(ref);
    if (!number) return [];
    const orderNumber = orderNumberOf(ref);
    const rows = await salesforce.query(
      `SELECT ${ORDER_FIELDS} FROM Order WHERE ${orderNumber ? `OrderNumber = '${orderNumber}' OR ` : ''}`
      + `ERP_Order_Id__c LIKE '%${number}%' ORDER BY CreatedDate DESC LIMIT 50`,
    );
    return rows
      .filter((r) => (orderNumber && r.OrderNumber === orderNumber) || (r.ERP_Order_Id__c && sameReference(ref, r.ERP_Order_Id__c)))
      .map((r) => toOrder(r));
  }

  // The one order a reference names, or null when none or several do.
  async function findOrderByReference(reference) {
    const matches = await findOrdersByReference(reference);
    return matches.length === 1 ? matches[0] : null;
  }

  // Who on the order's account the caller is: the contact with one of the mobiles given, or with the full name given
  // (the account's own name counts); and whether one of the factors is the order's invoice number.
  async function matchOrderCustomer(order, factors, customerName) {
    const contacts = order.accountId ? await accountContacts(order.accountId) : [];
    const mobiles = factors.map(lastTenDigits).filter(Boolean);
    return {
      contacts,
      byInvoice: Boolean(order.invoiceNumber) && factors.some((f) => sameReference(f, order.invoiceNumber)),
      byPhone: contacts.find((c) => [c.mobile, c.phone].some((p) => p && mobiles.includes(lastTenDigits(p)))) || null,
      byName: customerName
        ? contacts.find((c) => namesMatch(customerName, c.name)) || (namesMatch(customerName, order.accountName) ? contacts[0] || {} : null)
        : null,
    };
  }

  // Whether one of these numbers is a mobile on the order's customer record: its own contact, or a contact of its
  // account. The voice agent shares an order's details and registers requests for it only then. `onRecord` is false
  // when the order has no number to compare with; `phone` is the number that matched (+91 form).
  async function confirmOrderNumber(order, phones) {
    const contacts = order.accountId ? await accountContacts(order.accountId) : [];
    if (order.contactId && !contacts.some((c) => c.id === order.contactId)) {
      const own = await getContactById(order.contactId);
      if (own) contacts.push(own);
    }
    const onRecord = new Set(contacts.flatMap((c) => [c.mobile, c.phone]).map(lastTenDigits).filter(Boolean));
    const match = [].concat(phones).map(lastTenDigits).find((p) => p && onRecord.has(p));
    return { onRecord: onRecord.size > 0, confirmed: Boolean(match), phone: match ? normalizePhone(match) : null };
  }

  async function verifyOrder(erpOrderId, verification, { customerName } = {}) {
    const factors = [].concat(verification).map((f) => String(f ?? '').trim()).filter(Boolean);
    if (!erpOrderId || (!factors.length && !customerName)) return { found: false };
    const order = await findOrderByReference(erpOrderId);
    if (!order) return { found: false };

    const { contacts, byInvoice, byPhone: matched, byName } = await matchOrderCustomer(order, factors, customerName);
    const named = !byInvoice && !matched ? byName : null;
    if (!byInvoice && !matched && !named) return { found: false };

    return {
      found: true,
      customerName: order.accountName,
      orderSource: order.orderSource,
      deliveryStatus: order.deliveryStatus,
      deliveryDate: order.deliveryDate,
      order,
      contactId: (matched || named || contacts[0])?.id || null,
      verifiedBy: byInvoice ? 'invoice' : matched ? 'phone' : 'name',
    };
  }

  // Finds the caller by full name and a PIN code on their record (address or an order's delivery PIN) when they do
  // not know the registered mobile. Only one customer may match; otherwise nothing is returned.
  async function findCustomerByNameAndPin(customerName, postalCode) {
    const pin = String(postalCode || '').replace(/\D/g, '');
    const words = searchNameWords(customerName);
    if (words.length < 2 || !/^[1-9]\d{5}$/.test(pin)) return { status: 'invalid' };

    const terms = words.map((w) => escapeSosl(w)).join(' OR ');
    const rows = await salesforce.search(
      `FIND {${terms}} IN NAME FIELDS RETURNING Contact(${CONTACT_FIELDS}, Account.Name, Account.BillingPostalCode, Account.ShippingPostalCode) LIMIT 50`,
    );
    const named = rows.filter((r) => namesMatch(customerName, [r.FirstName, r.LastName].filter(Boolean).join(' ')));
    if (!named.length) return { status: 'none' };

    const digitsOf = (value) => String(value || '').replace(/\D/g, '');
    let matches = named.filter((r) => [r.MailingPostalCode, r.Account?.BillingPostalCode, r.Account?.ShippingPostalCode].some((p) => digitsOf(p) === pin));
    if (!matches.length) {
      const accountIds = [...new Set(named.map((r) => r.AccountId).filter(Boolean))];
      const delivered = accountIds.length
        ? await salesforce.query(
          `SELECT AccountId FROM Order WHERE AccountId IN (${accountIds.map((id) => `'${escapeSoql(id)}'`).join(', ')}) AND ShippingPostalCode = '${pin}' LIMIT 50`,
        )
        : [];
      const shippedTo = new Set(delivered.map((o) => o.AccountId));
      matches = named.filter((r) => shippedTo.has(r.AccountId));
    }
    const accounts = new Set(matches.map((r) => r.AccountId || r.Id));
    if (accounts.size !== 1) return { status: matches.length ? 'ambiguous' : 'none' };
    return { status: 'found', contact: toContact(matches[0]) };
  }

  // A new caller's account and contact. `name` is a first and last name (rules fullName); nothing is saved without one.
  async function createCustomer(phone, name, accountFields = {}, contactFields = {}) {
    const words = name.split(' ');
    const account = await salesforce.create('Account', compact({ Name: name, RecordTypeId: await accountRecordTypeId(), ...accountFields }));
    const contact = await salesforce.create('Contact', compact({
      AccountId: account.id,
      FirstName: words[0],
      LastName: words.slice(1).join(' '),
      MobilePhone: phone,
      ...contactFields,
    }));
    forgetContacts();
    return { id: contact.id, accountId: account.id, name, created: true };
  }

  // A record the voice agent once saved without a name (Unknown Customer) takes the full name given for its number,
  // on the contact and on its account when that has no name either. A named record is never changed.
  async function nameCustomer(contact, name) {
    const words = name.split(' ');
    await salesforce.update('Contact', contact.id, { FirstName: words[0], LastName: words.slice(1).join(' ') });
    forgetContacts();
    if (contact.accountId) {
      const [account] = await salesforce.query(`SELECT Name FROM Account WHERE Id = '${escapeSoql(contact.accountId)}' LIMIT 1`);
      if (account && !hasName(account.Name)) await salesforce.update('Account', contact.accountId, { Name: name });
    }
    return { ...contact, name, firstName: words[0] };
  }

  // The customer record for a mobile number, made when there is none. Null when the number has no named record and no
  // full name was given, so nothing is saved under a made-up name.
  async function resolveOrCreateContact(phone, customerName, accountFields = {}, contactFields = {}) {
    const existing = await findContactByPhone(phone);
    if (existing?.name) return { ...existing, created: false };
    const name = fullName(customerName);
    if (!name) return null;
    if (existing) return { ...(await nameCustomer(existing, name)), created: false };
    return createCustomer(phone, name, accountFields, contactFields);
  }

  async function accountAddress(accountId) {
    if (!accountId) return {};
    const [account] = await salesforce.query(
      `SELECT BillingStreet, BillingCity, BillingState, BillingPostalCode FROM Account WHERE Id = '${escapeSoql(accountId)}' LIMIT 1`,
    );
    return { street: account?.BillingStreet, city: account?.BillingCity, state: account?.BillingState, postalCode: account?.BillingPostalCode };
  }

  async function serviceLocation(input, order) {
    if (input.city || input.postalCode) return { city: input.city, state: input.state, postalCode: input.postalCode };
    if (!order) return {};
    if (order.city || order.postalCode) return { city: order.city, state: order.state, postalCode: order.postalCode };
    const { city, state, postalCode } = await accountAddress(order.accountId);
    return { city, state, postalCode };
  }

  // What Salesforce holds for an order (its customer's mobile and the delivery address) or for a customer (mobile and
  // mailing address), with the account's billing address when the record has none. The agent confirms these with the
  // caller instead of asking again; it hears only the last digits of the mobile, the city and the PIN code.
  async function getDetailsOnFile({ order, contact }) {
    const person = order ? await getOrderContact(order) : contact;
    const accountId = order?.accountId || person?.accountId || null;
    let address = order
      ? { street: order.street, city: order.city, state: order.state, postalCode: order.postalCode }
      : { street: person?.street, city: person?.city, state: person?.state, postalCode: person?.postalCode };
    if (!address.city && !address.postalCode) address = await accountAddress(accountId);
    return {
      contactId: person?.id || null,
      accountId,
      name: person?.name || order?.accountName || null,
      mobile: normalizePhone(person?.mobile) || normalizePhone(person?.phone) || null,
      street: address.street || null,
      city: address.city || null,
      state: address.state || null,
      postalCode: address.postalCode || null,
    };
  }

  async function componentId(partNumber) {
    if (!partNumber) return null;
    const [row] = await salesforce.query(
      `SELECT Id FROM Product_Component__c WHERE Part_Number__c = '${escapeSoql(String(partNumber).trim())}' LIMIT 1`,
    );
    return row?.Id || null;
  }

  // Active products with a list price in the standard price book, limited to Tiffany's own product codes.
  async function catalog() {
    if (catalogCache && now() - catalogCache.loadedAt < CATALOG_TTL_MS) return catalogCache.entries;
    const prefix = productCodePrefix ? ` AND Product2.ProductCode LIKE '${escapeSoqlLike(productCodePrefix)}%'` : '';
    const rows = await salesforce.query(
      'SELECT Id, UnitPrice, Pricebook2Id, Product2Id, Product2.Name, Product2.ProductCode FROM PricebookEntry '
      + `WHERE Pricebook2.IsStandard = true AND IsActive = true AND Product2.IsActive = true${prefix} ORDER BY Product2.Name`,
    );
    const entries = rows.map((r) => ({
      pricebookEntryId: r.Id,
      pricebookId: r.Pricebook2Id,
      productId: r.Product2Id,
      name: r.Product2?.Name,
      productCode: r.Product2?.ProductCode,
      unitPrice: r.UnitPrice,
    }));
    catalogCache = { loadedAt: now(), entries };
    return entries;
  }

  async function findProducts(query) {
    const entries = await catalog();
    const words = String(query || '').toLowerCase().split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3)
      .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w))
      .filter((w) => !GENERIC_WORDS.has(w));
    if (!words.length) return entries;
    const text = (e) => `${e.name} ${e.productCode}`.toLowerCase();
    const everyWord = entries.filter((e) => words.every((w) => text(e).includes(w)));
    return everyWord.length ? everyWord : entries.filter((e) => words.some((w) => text(e).includes(w)));
  }

  // Salesforce's state picklist for India, label or code to code; an unknown state is left out of the address.
  async function indianStateCode(name) {
    if (!name) return undefined;
    if (!indianStates) {
      indianStates = new Map();
      for (const state of indianStatesOf(await salesforce.describe('Order'))) {
        indianStates.set(state.label.toLowerCase(), state.value);
        indianStates.set(state.value.toLowerCase(), state.value);
      }
    }
    const key = String(name).trim().toLowerCase();
    return indianStates.get(STATE_ALIASES[key] || key);
  }

  // A phone order is saved as a Draft, since Salesforce takes products only on a Draft order. Once its products are on
  // it, it is activated and marked Delivered, with today (India) as the delivery date. When Salesforce refuses that, the
  // delivery is saved on its own and the order is kept as a Draft (`activated` false); its description says what was
  // refused, for the sales team to set by hand.
  async function createOrder(input) {
    if (!input.phone) return { created: false, error: 'A valid mobile number is needed to place the order.' };
    const parsed = parseItems(input.items);
    if (parsed.error) return { created: false, error: parsed.error };
    if (!parsed.items.length) return { created: false, error: 'No product was given. Ask which product and how many.' };
    if (parsed.items.length > MAX_ORDER_LINES) {
      return { created: false, error: `Up to ${MAX_ORDER_LINES} different products can be ordered by phone. Offer a call back from the sales team for larger orders.` };
    }

    const entries = await catalog();
    const lines = [];
    for (const item of parsed.items) {
      const entry = entries.find((e) => String(e.productCode).toUpperCase() === item.productCode);
      if (!entry) return { created: false, error: `Product code ${item.productCode} is not in the catalog. Check the product with find_products.` };
      if (item.quantity < 1 || item.quantity > MAX_LINE_QUANTITY) {
        return { created: false, error: `Quantities from 1 to ${MAX_LINE_QUANTITY} can be ordered by phone. Offer a call back from the sales team for larger quantities.` };
      }
      lines.push({ ...entry, quantity: item.quantity });
    }

    const pin = String(input.postalCode || '').replace(/\D/g, '');
    if (!String(input.address || '').trim() || !String(input.city || '').trim()) {
      return { created: false, error: 'The delivery address and city are needed.' };
    }
    if (!/^[1-9]\d{5}$/.test(pin)) return { created: false, error: 'A valid six digit PIN code is needed for delivery.' };

    const stateCode = await indianStateCode(input.state).catch(() => undefined);
    const address = compact({
      Street: String(input.address).trim(),
      City: String(input.city).trim(),
      PostalCode: pin,
      CountryCode: 'IN',
      StateCode: stateCode,
    });
    const prefixed = (prefix) => Object.fromEntries(Object.entries(address).map(([k, v]) => [`${prefix}${k}`, v]));
    const customer = await resolveOrCreateContact(input.phone, input.customerName, prefixed('Billing'));
    if (!customer) return { created: false, error: "The customer's full name, first and last, is needed to place the order. Ask for it." };
    const givenName = String(input.customerName || '').trim();

    const description = [
      'Placed by phone through the AI voice agent.',
      'Confirm the final price, delivery charges, delivery date and payment with the customer.',
      !customer.created && givenName && givenName.toLowerCase() !== String(customer.name || '').toLowerCase()
        ? `The caller gave the name ${givenName}; the mobile belongs to ${customer.name}.`
        : null,
      input.notes ? `Customer notes: ${input.notes}` : null,
    ].filter(Boolean).join('\n');
    const today = todayInIst(now()).toISOString().slice(0, 10);
    const order = await salesforce.create('Order', compact({
      AccountId: customer.accountId,
      CustomerAuthorizedById: customer.id,
      EffectiveDate: today,
      Status: 'Draft',
      Pricebook2Id: lines[0].pricebookId,
      Order_Source__c: 'Other',
      Description: description,
      ...prefixed('Shipping'),
    }));

    try {
      await salesforce.createMany('OrderItem', lines.map((l) => ({
        OrderId: order.id,
        PricebookEntryId: l.pricebookEntryId,
        Quantity: l.quantity,
        UnitPrice: l.unitPrice,
      })));
    } catch (err) {
      await salesforce.remove('Order', order.id).catch(() => {});
      throw err;
    }

    const delivery = { Delivery_Status__c: 'Delivered', Delivery_Date__c: today };
    let activated = true;
    let delivered = true;
    try {
      await salesforce.update('Order', order.id, { Status: 'Activated', ...delivery });
    } catch (err) {
      activated = false;
      const problems = [`The order could not be activated and was left Draft: ${String(err.message || err).slice(0, 500)} Activate it by hand.`];
      await salesforce.update('Order', order.id, delivery).catch((deliveryErr) => {
        delivered = false;
        problems.push(`It could not be marked Delivered: ${String(deliveryErr.message || deliveryErr).slice(0, 500)}`);
      });
      await salesforce.update('Order', order.id, { Description: [description, ...problems].join('\n') }).catch(() => {});
    }

    const [saved] = await salesforce.query(`SELECT OrderNumber, TotalAmount FROM Order WHERE Id = '${escapeSoql(order.id)}'`);
    return {
      created: true,
      activated,
      delivered,
      deliveryDate: delivered ? today : null,
      orderId: order.id,
      orderNumber: saved?.OrderNumber || null,
      total: saved?.TotalAmount ?? lines.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0),
      lines: lines.map(({ name, productCode, quantity, unitPrice }) => ({ name, productCode, quantity, unitPrice })),
      newCustomer: customer.created,
    };
  }

  // The order placed during a call: by the number the agent noted, else the caller's newest order. Only orders
  // created since the call began qualify, so a misheard number cannot link someone else's older order.
  async function findVoiceOrderSince({ orderNumber, contactId, since }) {
    if (!since || Number.isNaN(Date.parse(since))) return null;
    const newest = async (where) => {
      const [row] = await salesforce.query(
        `SELECT Id, OrderNumber FROM Order WHERE ${where} AND CreatedDate >= ${soqlDateTime(since)} ORDER BY CreatedDate DESC LIMIT 1`,
      );
      return row ? { id: row.Id, orderNumber: row.OrderNumber } : null;
    };
    const digits = String(orderNumber || '').replace(/\D/g, '');
    const byNumber = digits && digits.length <= 8 ? await newest(`OrderNumber = '${digits.padStart(8, '0')}'`) : null;
    if (byNumber || !contactId) return byNumber;
    return newest(`CustomerAuthorizedById = '${escapeSoql(contactId)}'`);
  }

  // Parts of the products on an order, or of products whose name matches.
  async function findParts({ erpOrderId, productName }) {
    let where;
    if (erpOrderId) {
      const found = await findOrderByReference(erpOrderId);
      const order = found ? await withItems(found) : null;
      const productIds = (order?.items || []).map((i) => i.productId).filter(Boolean);
      if (!productIds.length) return [];
      where = `Product__c IN (${productIds.map((id) => `'${escapeSoql(id)}'`).join(', ')})`;
    } else if (productName && String(productName).trim()) {
      where = `Product__r.Name LIKE '%${escapeSoqlLike(String(productName).trim())}%'`;
    } else {
      return [];
    }
    const rows = await salesforce.query(
      `SELECT Name, Part_Number__c, Product__r.Name FROM Product_Component__c WHERE ${where} ORDER BY Product__r.Name, Name LIMIT 20`,
    );
    return rows.map((r) => ({
      name: String(r.Name || '').split(' - ').pop(),
      partNumber: r.Part_Number__c,
      productName: r.Product__r?.Name || null,
    }));
  }

  // Classifies the request, links order, contact and part, and saves the Case. Salesforce's
  // Case_Service_Routing flow then sets Service_Route__c and the owning queue from the city and PIN.
  // Installation, damage and replacement requests need the order, confirmed as the caller's by a number on its
  // customer record (the request's mobile, the number of the call, or the number the caller said the order was placed
  // with): the case carries the order, its invoice number and the order's customer, whichever number the caller uses
  // to be reached. General queries and call backs can go without one; an order they cannot confirm is not linked.
  async function createServiceCase(input) {
    const mapping = SERVICE_TYPES[input.issueType];
    if (!mapping) throw new Error(`Unknown issue type: ${input.issueType}`);
    if (!String(input.description || '').trim()) return { created: false, error: 'A description of the issue is required.' };

    const needsOrder = mapping.serviceType !== 'General Query';
    const found = await findOrderFromReferences(
      { findOrdersByReference, findOrdersByInvoice, findContactByPhone, findAccountIdsByPhone, getOrderById, withItems },
      { orderId: input.erpOrderId, orderNumber: input.orderNumber, invoiceNumber: input.invoiceNumber, phone: input.phone },
    );
    let { order } = found;
    if (!order && needsOrder) {
      return { created: false, error: found.problem ? `${found.problem} ${ORDER_NOT_FOUND}` : ORDER_NEEDED };
    }
    let unlinkedNote = null;
    if (order) {
      const check = await confirmOrderNumber(order, [input.phone, input.orderPhone, input.callerPhone]);
      if (!check.confirmed && needsOrder) return { created: false, numberNeeded: true, error: check.onRecord ? NUMBER_NEEDED.ask : NUMBER_NEEDED.none };
      if (!check.confirmed) {
        unlinkedNote = 'The order given is not linked: no number given in the call is on its customer record.';
        order = null;
      }
    }

    // An order has one open request of each kind: a new installation, damage or replacement request (a reschedule
    // included) is added as an update to the open one of the same kind, and a new request is registered only when
    // none of that kind is open, also when an earlier one is closed. The checks below apply to an update all the same.
    const kind = requestKind(mapping.serviceType, mapping.subType);
    const existing = order && kind ? (await getOpenRequests(order.id)).find((r) => r.kind === kind) || null : null;

    // When the caller agreed to use the details on file (for the order, or for the caller's own number), they are used;
    // a number or address the caller gives instead replaces them for this request only.
    let onFile = null;
    if (input.useDetailsOnFile) {
      if (order) onFile = await getDetailsOnFile({ order });
      else if (input.phone) {
        const known = await findContactByPhone(input.phone);
        if (known) onFile = await getDetailsOnFile({ contact: known });
      }
    }
    if (onFile && !input.phone && !onFile.mobile) {
      return { created: false, error: 'No mobile number is on file for this order. Ask the customer for a mobile number to reach them on.' };
    }
    // Every request has the number the service team calls: the one given for it, else the one on file for the order.
    const orderContact = !order ? null : onFile ? { id: onFile.contactId, mobile: onFile.mobile } : await getOrderContact(order);
    const mobile = input.phone || onFile?.mobile || normalizePhone(orderContact?.mobile) || normalizePhone(orderContact?.phone) || null;
    if (!mobile) {
      return { created: false, error: 'A mobile number is needed to register the request. Ask for the 10 digit number the service team should call.' };
    }
    // For the voice agent (confirmNumber), nothing is saved until the caller has agreed to this number by its ending.
    if (input.confirmNumber) {
      const unconfirmed = numberToConfirm(mobile, { confirmedEnding: input.numberEnding, given: input.phone, caller: input.callerPhone });
      if (unconfirmed) return { created: false, numberToConfirm: unconfirmed };
    }

    // The caller chose the address the order was delivered to, or the customer's address on file when the order has
    // none; any address given with it is ignored.
    let delivery = null;
    if (input.atDeliveryAddress) {
      if (!order) return { created: false, error: 'The order is needed to use its delivery address. Ask for the order id, order number or invoice number.' };
      delivery = onFile || await getDetailsOnFile({ order });
      if (!delivery.city && !delivery.postalCode) {
        return { created: false, error: 'No delivery address is on record for this order. Ask for the house, street and area, the city and the six digit PIN code.' };
      }
    }
    const addressSource = !delivery ? null : order.city || order.postalCode ? 'delivery' : 'customer';

    const givenPlace = !delivery && Boolean(input.city || input.postalCode);
    const fromFile = delivery || (!givenPlace && (onFile?.city || onFile?.postalCode) ? onFile : null);
    const location = fromFile
      ? { city: fromFile.city, state: fromFile.state, postalCode: fromFile.postalCode }
      : await serviceLocation(input, order);
    if (onFile && !ADDRESS_FREE_ISSUES.has(input.issueType) && !location.city && !location.postalCode) {
      return { created: false, error: 'No address is on file for this order. Ask for the house, street and area, the city and the six digit PIN code.' };
    }
    // A new city or PIN code means a new address, so the street on file no longer applies.
    const street = delivery ? delivery.street : input.address || (onFile && !givenPlace ? onFile.street : null);

    // With an order, the case belongs to the order's customer: the contact with the request's mobile, or the one the
    // caller verified as, else the order's own contact. A number that is not on the customer's record makes no new
    // customer; the case names the person to ask for on it. Without an order, the caller's record for the number.
    let customer;
    let contactNote = null;
    if (order) {
      const factors = [input.phone, input.orderPhone, input.callerPhone].map((f) => String(f ?? '').trim()).filter(Boolean);
      const match = await matchOrderCustomer(order, factors, input.customerName);
      const isMobile = (p) => Boolean(p) && lastTenDigits(p) === lastTenDigits(mobile);
      const reached = match.contacts.find((c) => isMobile(c.mobile) || isMobile(c.phone))
        || (isMobile(orderContact?.mobile) || isMobile(orderContact?.phone) ? orderContact : null);
      customer = { id: (reached || match.byPhone || match.byName)?.id || orderContact?.id || null, accountId: order.accountId };
      if (!reached) {
        // The person to ask for: the full name given, else whoever the number is registered to, else the caller, when
        // the number of the call is on this order's customer record (the caller is then the customer, ringing about
        // their own order and giving another number to be reached on).
        const callerOnOrder = input.callerPhone && match.contacts.find((c) => [c.mobile, c.phone].some((p) => p && lastTenDigits(p) === lastTenDigits(input.callerPhone)));
        const person = fullName(input.customerName) || fullName((await findContactByPhone(mobile))?.name) || fullName(callerOnOrder?.name);
        if (!person) return { created: false, error: NAME_NEEDED.order };
        contactNote = `Contact for this request: ${person}, on ${mobile}, a number that is not on the customer's record.`;
      }
    } else {
      // An upload has nobody to ask (customerOptional): without a name it is saved with no customer, never a made-up one.
      customer = await resolveOrCreateContact(mobile, input.customerName) || (input.customerOptional ? { id: null, accountId: null } : null);
      if (!customer) return { created: false, error: NAME_NEEDED.customer };
    }

    const changed = [
      onFile && input.phone && onFile.mobile && lastTenDigits(input.phone) !== lastTenDigits(onFile.mobile) && 'mobile number',
      onFile && !delivery && (givenPlace || input.address) && 'address',
    ].filter(Boolean);
    const detailsNote = !onFile ? null : changed.length
      ? `The customer gave a new ${changed.join(' and ')} for this request; the details on file are unchanged.`
      : 'The customer confirmed the mobile number and address on file.';
    const placeNote = addressSource === 'delivery' ? 'The customer chose the delivery address of the order.'
      : addressSource === 'customer' ? 'The customer chose their address on file; the order has no delivery address.' : null;
    const withinBusinessHours = await businessHours.isOpen(new Date(now())).catch(() => true);

    const description = [
      withinBusinessHours ? null : '[Received outside business hours]',
      input.issueType === 'return' ? 'Customer requests a return.' : null,
      input.issueType === 'escalation' ? 'Customer asked for a service team member to call back.' : null,
      input.description,
      input.partName && `Part / component: ${input.partName}`,
      input.partNumber && `Part number: ${input.partNumber}`,
      input.quantity && `Quantity: ${input.quantity}`,
      input.productName && `Product: ${input.productName}`,
      input.erpOrderId && `Order id given: ${input.erpOrderId}`,
      input.orderNumber && `Order number given: ${input.orderNumber}`,
      unlinkedNote,
      street && `Address: ${street}`,
      (input.preferredDate || input.preferredTime) && `Preferred slot: ${[input.preferredDate, input.preferredTime].filter(Boolean).join(' ')}`,
      placeNote,
      detailsNote,
      contactNote,
      input.capturedBy || 'Captured by the AI voice agent.',
    ].filter(Boolean).join('\n');

    if (existing) return updateOpenRequest(existing, { description, input, mapping, mobile, withinBusinessHours, onFile, addressSource });

    const orderName = order?.erpOrderId || order?.orderNumber;
    const fields = compact({
      RecordTypeId: await caseRecordTypeId(mapping.serviceType),
      Subject: `${mapping.serviceType}${orderName ? ` - ${orderName}` : ''}`,
      Description: description,
      Origin: input.origin || 'Phone',
      Status: input.issueType === 'escalation' ? 'Escalated' : undefined,
      ContactId: customer.id,
      AccountId: order || !customer.id ? customer.accountId : undefined,
      Service_Type__c: mapping.serviceType,
      Service_Sub_Type__c: mapping.subType,
      Order__c: order?.id,
      Invoice_Number__c: order?.invoiceNumber || input.invoiceNumber,
      Order_Source__c: order ? order.orderSource : input.orderSource,
      Customer_Mobile__c: mobile,
      Damaged_Component__c: await componentId(input.partNumber),
      Service_City__c: location.city,
      Service_State__c: location.state,
      Service_PIN__c: location.postalCode,
    });

    const created = await salesforce.create('Case', fields);
    const [saved] = await salesforce.query(`SELECT CaseNumber, Service_Route__c FROM Case WHERE Id = '${escapeSoql(created.id)}'`);
    return {
      created: true,
      caseId: created.id,
      caseNumber: saved?.CaseNumber || null,
      serviceRoute: saved?.Service_Route__c || null,
      withinBusinessHours,
      contactNumberEnding: phoneEnding(mobile),
      orderVerified: Boolean(order),
      orderLinked: Boolean(order),
      ...(onFile ? { usedDetailsOnFile: true } : {}),
      ...(addressSource ? { addressSource } : {}),
    };
  }

  // Adds what the caller said now to the open request: its description gets a dated update (the newest preferred slot,
  // part and quantity are the ones a later call reads back), a reschedule marks the request as one, and a part number
  // fills the damaged component when the request has none yet.
  async function updateOpenRequest(existing, { description, input, mapping, mobile, withinBusinessHours, onFile, addressSource }) {
    const [current] = await salesforce.query(`SELECT Description, Damaged_Component__c FROM Case WHERE Id = '${escapeSoql(existing.id)}'`);
    const stamp = new Date(now()).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
    });
    const update = `\n\n[Update, ${stamp}]\n${description}`;
    const before = String(current?.Description || '');
    const merged = before.length + update.length > CASE_DESCRIPTION_MAX ? `${before.slice(0, CASE_DESCRIPTION_MAX - update.length - 2)}…${update}` : `${before}${update}`;
    const component = !current?.Damaged_Component__c ? await componentId(input.partNumber) : null;
    await salesforce.update('Case', existing.id, compact({
      Description: merged.trim(),
      Service_Sub_Type__c: input.issueType === 'installation_reschedule' ? mapping.subType : undefined,
      Damaged_Component__c: component,
    }));
    return {
      created: false,
      updated: true,
      kind: existing.kind,
      caseId: existing.id,
      caseNumber: existing.caseNumber,
      registeredOn: existing.createdDate,
      withinBusinessHours,
      contactNumberEnding: phoneEnding(mobile),
      orderVerified: true,
      orderLinked: true,
      ...(onFile ? { usedDetailsOnFile: true } : {}),
      ...(addressSource ? { addressSource } : {}),
    };
  }

  function caseWhere({ caseId, caseNumber }) {
    if (caseId) return `Id = '${escapeSoql(caseId)}'`;
    if (caseNumber) return `CaseNumber = '${escapeSoql(String(caseNumber).replace(/\D/g, '').padStart(8, '0'))}'`;
    return null;
  }

  // Requests by number, or the customer's requests on these accounts: the open ones, or with `recent` the newest ones
  // closed included. Each comes with what was registered (requestDetails) and the products of its order, so a caller
  // who rings again can be told what the request says.
  async function getCaseStatus({ caseNumber, accountId, accountIds, recent = false }) {
    let where = caseWhere({ caseNumber });
    const owners = [...new Set([accountId, ...[].concat(accountIds || [])].filter(Boolean))];
    if (!where && owners.length) {
      where = `AccountId IN (${owners.map((id) => `'${escapeSoql(id)}'`).join(', ')})${recent ? '' : ' AND IsClosed = false'}`;
    }
    if (!where) return [];
    const rows = await salesforce.query(
      'SELECT Id, CaseNumber, Service_Type__c, Service_Sub_Type__c, Status, IsClosed, CreatedDate, ClosedDate, Description, AccountId, Account.Name, '
      + 'Contact.Name, Order__c, Order__r.ERP_Order_Id__c, Order__r.OrderNumber, Invoice_Number__c, Damaged_Component__r.Name, '
      + `Damaged_Component__r.Part_Number__c, ${VISIT_SUBQUERY}, ${SHIPMENT_SUBQUERY} FROM Case WHERE ${where} ORDER BY CreatedDate DESC LIMIT 3`,
    );
    const items = Object.fromEntries(await Promise.all([...new Set(rows.map((r) => r.Order__c).filter(Boolean))]
      .map(async (id) => [id, await getOrderItems(id)])));
    return rows.map((r) => ({
      id: r.Id,
      caseNumber: r.CaseNumber,
      accountId: r.AccountId,
      accountName: r.Account?.Name || null,
      contactName: r.Contact?.Name || null,
      serviceType: r.Service_Type__c,
      subType: r.Service_Sub_Type__c,
      status: r.Status,
      closed: Boolean(r.IsClosed),
      createdDate: r.CreatedDate,
      closedDate: r.ClosedDate || null,
      erpOrderId: r.Order__r?.ERP_Order_Id__c || null,
      orderNumber: r.Order__r?.OrderNumber || null,
      invoiceNumber: r.Invoice_Number__c || null,
      products: (items[r.Order__c] || []).map((i) => i.productName).filter(Boolean),
      damagedPart: r.Damaged_Component__r ? { name: String(r.Damaged_Component__r.Name || '').split(' - ').pop(), partNumber: r.Damaged_Component__r.Part_Number__c || null } : null,
      details: requestDetails(r.Description),
      visit: toVisit(r.Service_Visits__r?.records?.[0]),
      shipment: toShipment(r.Replacement_Shipments__r?.records?.[0]),
    }));
  }

  // The order's open installation, damage and replacement requests, newest first.
  async function getOpenRequests(orderId) {
    if (!orderId) return [];
    const rows = await salesforce.query(
      'SELECT Id, CaseNumber, Service_Type__c, Service_Sub_Type__c, Status, CreatedDate FROM Case '
      + `WHERE Order__c = '${escapeSoql(orderId)}' AND IsClosed = false ORDER BY CreatedDate DESC LIMIT 20`,
    );
    return rows
      .map((r) => ({
        id: r.Id,
        caseNumber: r.CaseNumber,
        serviceType: r.Service_Type__c,
        subType: r.Service_Sub_Type__c,
        status: r.Status,
        createdDate: r.CreatedDate,
        kind: requestKind(r.Service_Type__c, r.Service_Sub_Type__c),
      }))
      .filter((r) => r.kind);
  }

  // The language a caller chose on a voice call, saved on their contact so staff (and later calls) know it.
  async function savePreferredLanguage(contactId, language) {
    const name = AGENT_LANGUAGES.find((l) => l.toLowerCase() === String(language || '').trim().toLowerCase());
    if (!contactId || !name) return { saved: false };
    const [row] = await salesforce.query(`SELECT Languages__c FROM Contact WHERE Id = '${escapeSoql(contactId)}' LIMIT 1`);
    if (!row) return { saved: false };
    if (row.Languages__c === name) return { saved: false, language: name };
    await salesforce.update('Contact', contactId, { Languages__c: name });
    return { saved: true, language: name };
  }

  // Everything a notification call needs: who to call and what changed.
  async function getCaseNotice(ref) {
    const where = caseWhere(ref);
    if (!where) return null;
    const rows = await salesforce.query(
      'SELECT Id, CaseNumber, Service_Type__c, Status, Customer_Mobile__c, ContactId, Contact.FirstName, Contact.LastName, '
      + `Contact.MobilePhone, Contact.Phone, Order__r.ERP_Order_Id__c, ${VISIT_SUBQUERY}, ${SHIPMENT_SUBQUERY} FROM Case WHERE ${where} LIMIT 1`,
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.Id,
      caseNumber: r.CaseNumber,
      serviceType: r.Service_Type__c,
      status: r.Status,
      phone: r.Customer_Mobile__c || r.Contact?.MobilePhone || r.Contact?.Phone || null,
      customerName: [r.Contact?.FirstName, r.Contact?.LastName].filter(Boolean).join(' ') || null,
      contactId: r.ContactId,
      erpOrderId: r.Order__r?.ERP_Order_Id__c || null,
      visit: toVisit(r.Service_Visits__r?.records?.[0]),
      shipment: toShipment(r.Replacement_Shipments__r?.records?.[0]),
    };
  }

  // The newest phone case for this mobile since a moment; used to avoid duplicating a case the agent already created.
  async function findVoiceCaseSince(phone, since) {
    if (!phone || !since || Number.isNaN(Date.parse(since))) return null;
    const rows = await salesforce.query(
      `SELECT Id, CaseNumber FROM Case WHERE Origin = 'Phone' AND Customer_Mobile__c = '${escapeSoql(phone)}' `
      + `AND CreatedDate >= ${soqlDateTime(since)} ORDER BY CreatedDate DESC LIMIT 1`,
    );
    return rows[0] ? { id: rows[0].Id, caseNumber: rows[0].CaseNumber } : null;
  }

  const getServiceHours = () => businessHours.getStatus();

  async function serviceRegions() {
    if (regionCache && now() - regionCache.loadedAt < CATALOG_TTL_MS) return regionCache.rows;
    const rows = await salesforce.query('SELECT Match_Type__c, Match_Value__c FROM Service_Region__mdt');
    regionCache = { loadedAt: now(), rows };
    return rows;
  }

  // Mirrors the Case_Service_Routing flow: a Delhi NCR city, or a PIN starting with a Delhi NCR prefix, goes to the
  // internal team; any other location goes to a service partner.
  async function checkServiceArea({ city, postalCode }) {
    const cityName = String(city || '').trim();
    const pin = String(postalCode || '').replace(/\D/g, '');
    if (String(postalCode || '').trim() && !/^[1-9]\d{5}$/.test(pin)) return { valid: false, reason: 'pin' };
    if (!cityName && !pin) return { valid: false, reason: 'missing' };
    const regions = await serviceRegions();
    const listed = (type, value) => regions.some((r) => r.Match_Type__c === type && String(r.Match_Value__c || '').toLowerCase() === value.toLowerCase());
    const inNcr = Boolean((cityName && listed('City', cityName)) || (pin && listed('PIN Prefix', pin.slice(0, 3))));
    return { valid: true, route: inNcr ? 'Internal' : 'External Provider', city: cityName || null, postalCode: pin || null };
  }

  // A new caller gets an account and contact. A caller cannot prove they own a number, so an existing record is never
  // changed: the details go to the service team as a task to check with the customer.
  async function saveCustomerDetails(input) {
    if (!input.phone) return { saved: false, error: 'A valid mobile number is needed.' };
    const name = String(input.customerName || '').trim();
    const email = String(input.email || '').trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { saved: false, error: 'The email address does not look complete. Ask the customer to spell it again.' };
    }
    const otherPhone = input.alternatePhone ? normalizePhone(input.alternatePhone) : null;
    if (input.alternatePhone && !otherPhone) return { saved: false, error: 'The other phone number is not valid. Ask for it again.' };
    const pin = String(input.postalCode || '').replace(/\D/g, '');
    if (String(input.postalCode || '').trim() && !/^[1-9]\d{5}$/.test(pin)) return { saved: false, error: 'A valid six digit PIN code is needed.' };
    const street = String(input.address || '').trim();
    const cityName = String(input.city || '').trim();

    const existing = await findContactByPhone(input.phone);
    if (!existing) {
      if (!fullName(name)) return { saved: false, error: "The customer's full name, first and last, is needed to save a new customer." };
      const stateCode = await indianStateCode(input.state).catch(() => undefined);
      const address = compact({ Street: street, City: cityName, PostalCode: pin, StateCode: stateCode, CountryCode: street || cityName || pin ? 'IN' : undefined });
      const prefixed = (prefix) => Object.fromEntries(Object.entries(address).map(([k, v]) => [`${prefix}${k}`, v]));
      const customer = await createCustomer(input.phone, fullName(name), prefixed('Billing'), compact({ Email: email, OtherPhone: otherPhone, ...prefixed('Mailing') }));
      return { saved: true, newCustomer: true, name: customer.name, contactId: customer.id };
    }

    // A record saved without a name takes the full name now; any other change is checked first.
    const named = !existing.name && fullName(name) ? await nameCustomer(existing, fullName(name)) : null;
    const details = [
      name && !named && `Name: ${name}`,
      email && `Email: ${email}`,
      otherPhone && `Other phone: ${otherPhone}`,
      (street || cityName || input.state || pin) && `Address: ${[street, cityName, input.state, pin].filter(Boolean).join(', ')}`,
    ].filter(Boolean);
    if (named && !details.length) return { saved: true, newCustomer: false, name: named.name, contactId: existing.id };
    if (!details.length) return { saved: false, error: 'No details were given to save. Ask what should be saved.' };
    // A new address, PIN code or phone given while the customer has an open installation request also goes on that
    // request, so the visit is not planned at the old place: on a call a customer changing the PIN code of an order with
    // an open installation was told it was updated, and nothing reached the team. With several open installations the
    // task names them and none is changed, as the team has to ask which one it is for.
    const visitDetails = [otherPhone && `Other phone: ${otherPhone}`,
      (street || cityName || input.state || pin) && `Address: ${[street, cityName, input.state, pin].filter(Boolean).join(', ')}`].filter(Boolean);
    const installations = visitDetails.length && existing.accountId ? (await salesforce.query(
      'SELECT Id, CaseNumber, Service_Type__c, Service_Sub_Type__c FROM Case '
      + `WHERE AccountId = '${escapeSoql(existing.accountId)}' AND IsClosed = false AND Service_Type__c = 'Installation' ORDER BY CreatedDate DESC LIMIT 5`,
    )).filter((r) => requestKind(r.Service_Type__c, r.Service_Sub_Type__c) === 'installation') : [];
    const request = installations.length === 1 ? installations[0] : null;
    if (request) {
      await appendCaseUpdate(request.Id, ['The customer gave new details for this visit on a voice agent call. Confirm them with the customer before the visit.', ...visitDetails].join('\n'));
    }
    const requestsNamed = installations.length > 1
      ? [`Open installation requests: ${installations.map((r) => r.CaseNumber).join(', ')}. Ask which one the new details are for.`] : [];
    await salesforce.create('Task', compact({
      WhoId: existing.id,
      WhatId: request?.Id,
      Subject: 'Customer details to update',
      Description: ['The caller gave these details on a voice agent call. Confirm them with the customer before changing the record.', ...details, ...requestsNamed].join('\n'),
      Status: 'Not Started',
      Priority: 'Normal',
      ActivityDate: todayInIst(now()).toISOString().slice(0, 10),
    }));
    return {
      saved: true,
      newCustomer: false,
      name: named?.name || existing.name,
      contactId: existing.id,
      ...(request ? { addedToRequest: request.CaseNumber } : {}),
    };
  }

  // Adds a dated note to the end of a request's description, as an update to an open request does.
  async function appendCaseUpdate(caseId, text) {
    const [current] = await salesforce.query(`SELECT Description FROM Case WHERE Id = '${escapeSoql(caseId)}'`);
    const stamp = new Date(now()).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
    });
    const update = `\n\n[Update, ${stamp}]\n${text}`;
    const before = String(current?.Description || '');
    const merged = before.length + update.length > CASE_DESCRIPTION_MAX ? `${before.slice(0, CASE_DESCRIPTION_MAX - update.length - 2)}…${update}` : `${before}${update}`;
    await salesforce.update('Case', caseId, { Description: merged.trim() });
  }

  // The customer's latest requests, open or closed, and the latest logged calls.
  async function getServiceHistory({ accountId, contactId }) {
    if (!accountId && !contactId) return { cases: [], calls: [] };
    const owner = accountId ? `AccountId = '${escapeSoql(accountId)}'` : null;
    const cases = await salesforce.query(
      'SELECT CaseNumber, Service_Type__c, Service_Sub_Type__c, Status, IsClosed, CreatedDate, ClosedDate FROM Case '
      + `WHERE ${owner || `ContactId = '${escapeSoql(contactId)}'`} ORDER BY CreatedDate DESC LIMIT 5`,
    );
    const calls = await salesforce.query(
      'SELECT CallType, CallDisposition, ActivityDate, CreatedDate FROM Task '
      + `WHERE TaskSubtype = 'Call' AND ${owner || `WhoId = '${escapeSoql(contactId)}'`} ORDER BY CreatedDate DESC LIMIT 3`,
    );
    return {
      cases: cases.map((r) => ({
        caseNumber: r.CaseNumber,
        serviceType: r.Service_Type__c,
        subType: r.Service_Sub_Type__c,
        status: r.Status,
        closed: r.IsClosed,
        createdDate: r.CreatedDate,
        closedDate: r.ClosedDate,
      })),
      calls: calls.map((r) => ({ direction: r.CallType, outcome: r.CallDisposition, date: r.ActivityDate || r.CreatedDate })),
    };
  }

  async function logCall(input) {
    const fields = Object.fromEntries(Object.entries({
      Subject: input.subject,
      Description: input.description,
      WhoId: input.contactId,
      WhatId: input.relatedId,
      Status: 'Completed',
      TaskSubtype: 'Call',
      ActivityDate: input.activityDate,
      CallType: input.direction === 'inbound' ? 'Inbound' : 'Outbound',
      CallDisposition: input.disposition ? String(input.disposition).slice(0, 255) : undefined,
      CallObject: input.callId,
      CallDurationInSeconds: input.durationSeconds != null ? Math.round(input.durationSeconds) : undefined,
    }).filter(([, v]) => v !== undefined && v !== null && v !== ''));
    const created = await salesforce.create('Task', fields);
    return { id: created.id };
  }

  return {
    findContactByPhone,
    findContactsByPhone,
    findAccountIdsByPhone,
    forgetContacts,
    findRecentOrdersForAccounts,
    getContactById,
    getOrderById,
    withItems,
    getOrderByErpId,
    getOrderByInvoice,
    findRecentOrdersForAccount,
    getOrderContact,
    confirmOrderNumber,
    resolveOrCreateContact,
    verifyOrder,
    findOrderByReference,
    findOrdersByReference,
    findOrdersByInvoice,
    getDetailsOnFile,
    findCustomerByNameAndPin,
    findParts,
    findProducts,
    indianStateCode,
    createOrder,
    findVoiceOrderSince,
    createServiceCase,
    getCaseStatus,
    getOpenRequests,
    getCaseNotice,
    findVoiceCaseSince,
    getServiceHours,
    checkServiceArea,
    saveCustomerDetails,
    savePreferredLanguage,
    getServiceHistory,
    logCall,
  };
}

module.exports = {
  createCrm, findOrderFromReferences, requestDetails, SERVICE_TYPES, AGENT_LANGUAGES, requestKind, escapeSoql, escapeSoqlLike, escapeSosl, soqlDateTime,
  indianStatesOf,
};
