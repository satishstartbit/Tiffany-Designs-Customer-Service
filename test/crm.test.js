const test = require('node:test');
const assert = require('node:assert/strict');
const { createCrm, findOrderFromReferences, requestDetails, SERVICE_TYPES, escapeSoql, escapeSosl } = require('../src/crm/crm');

function fakeSalesforce({ queries = {}, search = [], describe = {} } = {}) {
  const log = { queries: [], searches: [], creates: [], updates: [], batches: [], deletes: [], describes: [] };
  return {
    log,
    async query(soql) {
      log.queries.push(soql);
      const hit = Object.entries(queries).find(([match]) => soql.includes(match));
      return hit ? hit[1](soql) : [];
    },
    async search(sosl) {
      log.searches.push(sosl);
      return search;
    },
    async describe(sobject) {
      log.describes.push(sobject);
      if (!describe[sobject]) throw new Error(`Salesforce request failed (404): NOT_FOUND ${sobject}`);
      return describe[sobject];
    },
    async create(sobject, fields) {
      log.creates.push({ sobject, fields });
      return { id: `${sobject}-${log.creates.length}`, success: true };
    },
    async createMany(sobject, records) {
      log.batches.push({ sobject, records });
      return records.map((_, i) => `${sobject}-B${i + 1}`);
    },
    async update(sobject, id, fields) {
      log.updates.push({ sobject, id, fields });
      return null;
    },
    async remove(sobject, id) {
      log.deletes.push({ sobject, id });
      return null;
    },
  };
}

const open = { isOpen: async () => true };
const closed = { isOpen: async () => false };

// The org's data for one delivered order on Aarav's account, as the REST API returns it.
const ORG = {
  'FROM Order ': (soql) => (soql.includes("'TD-ORD-1001'")
    ? [{ Id: '801A', ERP_Order_Id__c: 'TD-ORD-1001', Invoice_Number__c: 'INV-2001', Order_Source__c: 'Website', Delivery_Status__c: 'Delivered', Delivery_Date__c: '2026-10-14', AccountId: '001A', Account: { Name: 'Demo Customer - Aarav Sharma' }, ShippingCity: null, ShippingPostalCode: null }]
    : []),
  // The order's contact is the first one on the account with a number; the account's contacts are all of them.
  "FROM Contact WHERE AccountId = '001A' AND (MobilePhone != null": () => [{ Id: '003A', FirstName: 'Aarav', LastName: 'Sharma', AccountId: '001A', MobilePhone: '+91 98100 00001' }],
  "FROM Contact WHERE AccountId = '001A'": () => [{ Id: '003Z', FirstName: 'Other', LastName: 'Family', AccountId: '001A', MobilePhone: null }, { Id: '003A', FirstName: 'Aarav', LastName: 'Sharma', AccountId: '001A', MobilePhone: '+91 98100 00001' }],
  "FROM Account WHERE Id = '001A'": () => [{ BillingCity: 'Delhi', BillingState: 'Delhi', BillingPostalCode: '110001' }],
  'FROM RecordType': () => [
    { Id: '012RT-DMG', DeveloperName: 'Damage_Defect_Complaint' },
    { Id: '012RT-GEN', DeveloperName: 'General_Service_Query' },
    { Id: '012RT-INS', DeveloperName: 'Installation_Request' },
    { Id: '012RT-REP', DeveloperName: 'Replacement_Request' },
  ],
  "Part_Number__c = 'S01-PNL-002'": () => [{ Id: 'a0PART' }],
  'SELECT CaseNumber, Service_Route__c FROM Case': () => [{ CaseNumber: '00001100', Service_Route__c: 'Internal' }],
};

test('every issue type maps to the org restricted Service Type and Sub-Type values', () => {
  const serviceTypes = ['Installation', 'Damage or Defect', 'Replacement', 'General Query'];
  const subTypes = [
    'Initial Installation', 'Installation After Replacement Part', 'Re-installation', 'Installation Rescheduling',
    'Installation Follow-up', 'Damaged Component', 'Defective Component', 'Missing Component', 'Wrong Component',
    'Damage During Delivery', 'Product Quality Issue', 'Other Product Issue',
  ];
  for (const [issue, m] of Object.entries(SERVICE_TYPES)) {
    assert.ok(serviceTypes.includes(m.serviceType), `${issue} service type`);
    assert.ok(m.subType === null || subTypes.includes(m.subType), `${issue} sub-type`);
  }
  assert.deepEqual(SERVICE_TYPES.missing_parts, { serviceType: 'Damage or Defect', subType: 'Missing Component' });
});

test('escaping keeps quotes and SOSL operators from breaking queries', () => {
  assert.equal(escapeSoql("O'Brien\\x"), "O\\'Brien\\\\x");
  assert.equal(escapeSosl('98765-43210'), '98765\\-43210');
});

test('findContactByPhone matches on the last ten digits, whatever the stored format', async () => {
  const sf = fakeSalesforce({
    search: [
      { Id: '003X', FirstName: 'Other', LastName: 'Person', MobilePhone: '(111) 654-3210' },
      { Id: '003A', FirstName: 'Aarav', LastName: 'Sharma', AccountId: '001A', MobilePhone: '(987) 654-3210' },
    ],
  });
  const crm = createCrm({ salesforce: sf });
  const contact = await crm.findContactByPhone('+91 98765 43210');
  assert.match(sf.log.searches[0], /^FIND \{9876543210\} IN PHONE FIELDS RETURNING Contact\(/);
  assert.equal(contact.id, '003A');
  assert.equal(contact.name, 'Aarav Sharma');
  assert.equal(contact.accountId, '001A');

  assert.equal(await crm.findContactByPhone('123'), null);
  assert.equal(sf.log.searches.length, 1, 'an unusable number never reaches Salesforce');
  assert.equal(sf.log.queries.length, 0, 'a search hit needs no second lookup');
});

test('findContactByPhone finds a contact created moments ago, before search has indexed it', async () => {
  const sf = fakeSalesforce({
    search: [],
    queries: { 'FROM Contact WHERE MobilePhone IN': () => [{ Id: '003NEW', FirstName: 'Voice', LastName: 'Caller', AccountId: '001NEW', MobilePhone: '+919000000099' }] },
  });
  const contact = await createCrm({ salesforce: sf }).findContactByPhone('090000 00099');
  assert.equal(contact.id, '003NEW');
  assert.match(sf.log.queries[0], /WHERE MobilePhone IN \('\+919000000099', '9000000099'\) OR Phone IN \('\+919000000099', '9000000099'\) ORDER BY CreatedDate LIMIT 1$/);
});

test('the contacts found for a number are kept a short while, shared by lookups made together, and cleared by a save', async () => {
  let time = Date.parse('2026-12-24T10:00:00+05:30');
  const aarav = { Id: '003A', FirstName: 'Aarav', LastName: 'Sharma', AccountId: '001A', MobilePhone: '+919876543210' };
  const sf = fakeSalesforce({ search: [aarav] });
  const crm = createCrm({ salesforce: sf, now: () => time });

  const [accounts, contact] = await Promise.all([crm.findAccountIdsByPhone('9876543210'), crm.findContactByPhone('+91 98765 43210')]);
  assert.deepEqual(accounts, ['001A']);
  assert.equal(contact.id, '003A');
  assert.equal(sf.log.searches.length, 1, 'the lookups made together share one search');
  (await crm.findContactsByPhone('09876543210'))[0].name = 'Changed';
  assert.equal((await crm.findContactByPhone('9876543210')).name, 'Aarav Sharma', 'each lookup gets its own copy');
  assert.equal(sf.log.searches.length, 1, 'a later lookup in the call needs no Salesforce round');

  time += 2 * 60 * 1000 + 1;
  await crm.findContactsByPhone('9876543210');
  assert.equal(sf.log.searches.length, 2, 'kept two minutes');

  await crm.resolveOrCreateContact('+919000000001', 'Ravi Kumar');
  const searched = sf.log.searches.length;
  await crm.findContactsByPhone('9876543210');
  assert.equal(sf.log.searches.length, searched + 1, 'a customer this server saves clears what was kept');

  const none = fakeSalesforce({ search: [] });
  const fresh = createCrm({ salesforce: none });
  assert.deepEqual(await fresh.findContactsByPhone('9000000002'), []);
  assert.equal(await fresh.findContactByPhone('9000000002'), null);
  assert.equal(none.log.searches.length, 2, 'a number with no contact is looked up again, so a customer added elsewhere is found at once');

  const down = fakeSalesforce();
  down.search = async () => { throw new Error('Salesforce is down'); };
  const flaky = createCrm({ salesforce: down });
  await assert.rejects(flaky.findContactsByPhone('9876543210'), /Salesforce is down/);
  down.search = async () => [aarav];
  assert.equal((await flaky.findContactsByPhone('9876543210'))[0].id, '003A', 'a failed lookup is not kept');
});

test('an order found by a reference is read once, with its products', async () => {
  const sf = fakeSalesforce({
    queries: { ...ORG, 'FROM OrderItem': () => [{ Product2Id: '01tW', Product2: { Name: 'Demo 3-Door Wardrobe' }, Quantity: 1 }] },
  });
  const { order } = await findOrderFromReferences(createCrm({ salesforce: sf }), { orderId: 'TD-ORD-1001' });
  assert.equal(order.erpOrderId, 'TD-ORD-1001');
  assert.equal(order.productSummary, 'Demo 3-Door Wardrobe');
  assert.equal(sf.log.queries.filter((q) => q.includes('FROM Order ')).length, 1, 'the order found is not read again');
  assert.equal(sf.log.queries.filter((q) => q.includes('FROM OrderItem')).length, 1);
});

test('getOrderByErpId reads the org order fields and line items', async () => {
  const sf = fakeSalesforce({
    queries: {
      'FROM Order ': () => [{ Id: '801A', OrderNumber: '00000101', ERP_Order_Id__c: "TD-ORD-'1", Invoice_Number__c: 'INV-2001', Delivery_Status__c: 'Delivered', AccountId: '001A', Account: { Name: 'Aarav' }, CustomerAuthorizedById: '003A', ShippingCity: 'Delhi' }],
      'FROM OrderItem': () => [{ Product2: { Name: 'Demo 3-Door Wardrobe', ProductCode: 'TD-WRD-3D' }, Quantity: 1 }, { Product2: { Name: 'Demo Shoe Cabinet' }, Quantity: 2 }],
    },
  });
  const order = await createCrm({ salesforce: sf }).getOrderByErpId("TD-ORD-'1");
  assert.match(sf.log.queries[0], /WHERE ERP_Order_Id__c = 'TD-ORD-\\'1'/);
  assert.equal(order.erpOrderId, "TD-ORD-'1");
  assert.equal(order.deliveryStatus, 'Delivered');
  assert.equal(order.contactId, '003A');
  assert.equal(order.productSummary, 'Demo 3-Door Wardrobe, Demo Shoe Cabinet');
});

test('getOrderContact falls back to the account contact when the authorising contact has no number', async () => {
  const sf = fakeSalesforce({
    queries: {
      "WHERE Id = '003A'": () => [{ Id: '003A', FirstName: 'No', LastName: 'Phone' }],
      "WHERE AccountId = '001A'": () => [{ Id: '003B', FirstName: 'Has', LastName: 'Mobile', MobilePhone: '9876543210' }],
    },
  });
  const contact = await createCrm({ salesforce: sf }).getOrderContact({ contactId: '003A', accountId: '001A' });
  assert.equal(contact.id, '003B');
});

test('verifyOrder accepts the invoice number as the second factor', async () => {
  const sf = fakeSalesforce({ queries: ORG });
  const result = await createCrm({ salesforce: sf, businessHours: open }).verifyOrder(' TD-ORD-1001 ', 'inv-2001');
  assert.match(sf.log.queries[0], /WHERE ERP_Order_Id__c IN \('TD-ORD-1001'\)/);
  assert.equal(result.found, true);
  assert.equal(result.customerName, 'Demo Customer - Aarav Sharma');
  assert.equal(result.deliveryStatus, 'Delivered');
  assert.equal(result.contactId, '003Z', 'without a matching mobile the first contact on the account is used');
});

test('verifyOrder accepts any mobile on the order account, whatever its format', async () => {
  const result = await createCrm({ salesforce: fakeSalesforce({ queries: ORG }), businessHours: open }).verifyOrder('TD-ORD-1001', '9810000001');
  assert.equal(result.found, true);
  assert.equal(result.contactId, '003A');
});

test('verifyOrder gives the same answer for a wrong factor and an unknown order', async () => {
  const crm = createCrm({ salesforce: fakeSalesforce({ queries: ORG }), businessHours: open });
  assert.deepEqual(await crm.verifyOrder('TD-ORD-1001', 'INV-9999'), { found: false });
  assert.deepEqual(await crm.verifyOrder('TD-ORD-1001', '9820011111'), { found: false });
  const unknown = createCrm({ salesforce: fakeSalesforce(), businessHours: open });
  assert.deepEqual(await unknown.verifyOrder('TD-ORD-9999', 'INV-2001'), { found: false });
});

test('verifyOrder does not touch Salesforce without a second factor', async () => {
  const sf = fakeSalesforce({ queries: ORG });
  assert.deepEqual(await createCrm({ salesforce: sf, businessHours: open }).verifyOrder('TD-ORD-1001', ''), { found: false });
  assert.equal(sf.log.queries.length, 0);
});

test('createServiceCase saves a classified phone case linked to the verified order, contact and part', async () => {
  const sf = fakeSalesforce({ queries: ORG });
  const result = await createCrm({ salesforce: sf, businessHours: open }).createServiceCase({
    issueType: 'delivery_damage',
    description: 'Side panel cracked when the box was opened',
    phone: '+919810000001',
    erpOrderId: 'TD-ORD-1001',
    partNumber: 'S01-PNL-002',
    partName: 'Side Panel',
    quantity: 1,
  });

  assert.deepEqual(result, {
    created: true, caseId: 'Case-1', caseNumber: '00001100', serviceRoute: 'Internal', withinBusinessHours: true, contactNumberEnding: '0001', orderVerified: true, orderLinked: true,
  });
  assert.equal(sf.log.creates.length, 1, 'no account or contact is created for a known customer');
  const { sobject, fields } = sf.log.creates[0];
  assert.equal(sobject, 'Case');
  assert.deepEqual({ ...fields, Description: undefined }, {
    RecordTypeId: '012RT-DMG',
    Subject: 'Damage or Defect - TD-ORD-1001',
    Description: undefined,
    Origin: 'Phone',
    ContactId: '003A',
    AccountId: '001A',
    Service_Type__c: 'Damage or Defect',
    Service_Sub_Type__c: 'Damage During Delivery',
    Order__c: '801A',
    Invoice_Number__c: 'INV-2001',
    Order_Source__c: 'Website',
    Customer_Mobile__c: '+919810000001',
    Damaged_Component__c: 'a0PART',
    Service_City__c: 'Delhi',
    Service_State__c: 'Delhi',
    Service_PIN__c: '110001',
  });
  assert.match(fields.Description, /^Side panel cracked when the box was opened\nPart \/ component: Side Panel\nPart number: S01-PNL-002\nQuantity: 1\nOrder id given: TD-ORD-1001\nCaptured by the AI voice agent\.$/);
  assert.equal('Status' in fields, false, 'new cases keep the default status');
  assert.equal(sf.log.updates.length, 0, 'everything is set when the case is created');
});

test('a location the customer gives wins over the order account address', async () => {
  const sf = fakeSalesforce({ queries: ORG });
  await createCrm({ salesforce: sf, businessHours: open }).createServiceCase({
    issueType: 'installation', description: 'Install', phone: '+919810000001', erpOrderId: 'TD-ORD-1001', city: 'Gurugram', postalCode: '122002',
  });
  const { fields } = sf.log.creates[0];
  assert.equal(fields.Service_City__c, 'Gurugram');
  assert.equal(fields.Service_PIN__c, '122002');
  assert.equal(fields.RecordTypeId, '012RT-INS');
  assert.equal(sf.log.queries.some((q) => q.includes('FROM Account')), false);
});

test('an unknown caller gets an account and contact before the case is saved', async () => {
  const sf = fakeSalesforce({ queries: ORG });
  const result = await createCrm({ salesforce: sf, businessHours: open }).createServiceCase({
    issueType: 'general', description: 'Warranty question', phone: '+919000000001', customerName: 'Ravi Kumar Verma', city: 'Pune',
  });
  assert.equal(result.orderVerified, false);
  assert.deepEqual(sf.log.creates.map((c) => c.sobject), ['Account', 'Contact', 'Case']);
  assert.deepEqual(sf.log.creates[0].fields, { Name: 'Ravi Kumar Verma' });
  assert.deepEqual(sf.log.creates[1].fields, { AccountId: 'Account-1', FirstName: 'Ravi', LastName: 'Kumar Verma', MobilePhone: '+919000000001' });
  assert.equal(sf.log.creates[2].fields.ContactId, 'Contact-2');
  assert.equal(sf.log.creates[2].fields.Subject, 'General Query');
});

test('new caller accounts use the configured customer record type', async () => {
  const sf = fakeSalesforce({ queries: { "DeveloperName = 'Customer'": () => [{ Id: '012CUST' }], ...ORG } });
  const crm = createCrm({ salesforce: sf, businessHours: open, customerAccountRecordType: 'Customer' });
  await crm.createServiceCase({ issueType: 'general', description: 'x', phone: '+919000000001', customerName: 'Ravi Kumar' });
  await crm.createServiceCase({ issueType: 'general', description: 'y', phone: '+919000000002', customerName: 'Asha Rao' });
  const accounts = sf.log.creates.filter((c) => c.sobject === 'Account');
  assert.deepEqual(accounts.map((a) => a.fields.RecordTypeId), ['012CUST', '012CUST']);
  assert.equal(sf.log.queries.filter((q) => q.includes("SobjectType = 'Account'")).length, 1, 'looked up once');
});

const KNOWN_AARAV = { Id: '003A', FirstName: 'Aarav', LastName: 'Sharma', AccountId: '001A', MobilePhone: '+919810000001' };

test('installation, damage and replacement requests are registered only for an order that is found', async () => {
  const sf = fakeSalesforce({ queries: ORG, search: [KNOWN_AARAV] });
  const crm = createCrm({ salesforce: sf, businessHours: open });
  const base = { description: 'Door scratched', phone: '+919810000001', customerName: 'Aarav Sharma' };

  const unknown = await crm.createServiceCase({ ...base, issueType: 'damaged', erpOrderId: 'TD-ORD-9999' });
  assert.equal(unknown.created, false);
  assert.match(unknown.error, /^No order matches that number\. .* Nothing was registered, because this request needs the order\. When the order cannot be found, offer the WhatsApp link to upload the invoice\.$/);
  for (const issueType of ['installation', 'replacement', 'return', 'missing_parts']) {
    const none = await crm.createServiceCase({ ...base, issueType });
    assert.match(none.error, /^An installation, damage or replacement request is registered only for an order\./, issueType);
  }
  assert.equal(sf.log.creates.length, 0, 'nothing is saved without the order');

  // A general question can go without one; the reference the caller gave is noted, and the caller's record is used.
  await crm.createServiceCase({ ...base, issueType: 'general', erpOrderId: 'TD-ORD-9999' });
  assert.deepEqual(sf.log.creates.map((c) => c.sobject), ['Case']);
  assert.equal(sf.log.creates[0].fields.ContactId, '003A');
  assert.equal('Order__c' in sf.log.creates[0].fields, false);
  assert.match(sf.log.creates[0].fields.Description, /Order id given: TD-ORD-9999/);
});

test('a phone order is found by its order number, and the invoice number alone finds an order too', async () => {
  const phoneOrder = { Id: '801P', OrderNumber: '00000142', ERP_Order_Id__c: null, Invoice_Number__c: 'IN-1687', AccountId: '001A', Account: { Name: 'Aarav Sharma' } };
  const sf = fakeSalesforce({
    queries: {
      "OrderNumber = '00000142'": () => [phoneOrder],
      "Invoice_Number__c IN ('IN-1687'": () => [phoneOrder],
      ...ORG,
    },
  });
  const crm = createCrm({ salesforce: sf, businessHours: open });
  const byNumber = await crm.createServiceCase({ issueType: 'installation', description: 'Install', phone: '+919810000001', orderNumber: '00000142' });
  assert.equal(byNumber.orderLinked, true);
  const { fields } = sf.log.creates.at(-1);
  assert.deepEqual([fields.Order__c, fields.Invoice_Number__c, fields.Subject], ['801P', 'IN-1687', 'Installation - 00000142']);
  assert.match(fields.Description, /Order number given: 00000142/);

  const byInvoice = await crm.createServiceCase({ issueType: 'replacement', description: 'Shelf', phone: '+919810000001', invoiceNumber: 'IN-1687' });
  assert.equal(byInvoice.orderLinked, true);
  assert.equal(sf.log.creates.at(-1).fields.Order__c, '801P');
});

test('escalations are created as Escalated general queries', async () => {
  const sf = fakeSalesforce({ queries: ORG, search: [KNOWN_AARAV] });
  await createCrm({ salesforce: sf, businessHours: open }).createServiceCase({ issueType: 'escalation', description: 'Wants a manager', phone: '+919810000001' });
  const { fields } = sf.log.creates[0];
  assert.equal(fields.Status, 'Escalated');
  assert.equal(fields.RecordTypeId, '012RT-GEN');
  assert.match(fields.Description, /^Customer asked for a service team member to call back\.\nWants a manager/);
});

test('a request outside business hours is marked for the team', async () => {
  const sf = fakeSalesforce({ queries: ORG, search: [KNOWN_AARAV] });
  const result = await createCrm({ salesforce: sf, businessHours: closed }).createServiceCase({ issueType: 'general', description: 'Late question', phone: '+919810000001' });
  assert.equal(result.withinBusinessHours, false);
  assert.match(sf.log.creates[0].fields.Description, /^\[Received outside business hours\]\nLate question/);
});

test('a business hours failure does not block the request', async () => {
  const sf = fakeSalesforce({ queries: ORG, search: [KNOWN_AARAV] });
  const broken = { isOpen: async () => { throw new Error('INVALID_TYPE'); } };
  const result = await createCrm({ salesforce: sf, businessHours: broken }).createServiceCase({ issueType: 'general', description: 'x', phone: '+919810000001' });
  assert.equal(result.created, true);
  assert.equal(result.withinBusinessHours, true);
});

test('requests without a description or a way to reach the customer are refused before anything is saved', async () => {
  const sf = fakeSalesforce({ queries: ORG });
  const crm = createCrm({ salesforce: sf, businessHours: open });
  assert.deepEqual(await crm.createServiceCase({ issueType: 'general', description: '  ', phone: '+919810000001' }), { created: false, error: 'A description of the issue is required.' });
  const noNumber = 'A mobile number is needed to register the request. Ask for the 10 digit number the service team should call.';
  assert.deepEqual(await crm.createServiceCase({ issueType: 'general', description: 'x' }), { created: false, error: noNumber });
  const unknownOrder = createCrm({ salesforce: fakeSalesforce(), businessHours: open });
  assert.deepEqual(await unknownOrder.createServiceCase({ issueType: 'general', description: 'x', erpOrderId: 'TD-ORD-9999' }), { created: false, error: noNumber });
  assert.equal(sf.log.creates.length, 0);
});

test('a request for an order is registered only once a number on the order\'s record confirms it', async () => {
  const sf = fakeSalesforce({ queries: ORG });
  const crm = createCrm({ salesforce: sf, businessHours: open });
  const input = { issueType: 'installation', description: 'Install', phone: '+917845784578', customerName: 'Ravi Kumar', erpOrderId: 'TD-ORD-1001' };

  for (const extra of [{}, { orderPhone: '+919000000000' }]) {
    const refused = await crm.createServiceCase({ ...input, ...extra });
    assert.equal(refused.created, false);
    assert.equal(refused.numberNeeded, true);
    assert.match(refused.error, /^Nothing was registered, because the order is not confirmed as the customer's yet\. Ask which mobile number the order was placed with, call tool:find_order with the order reference and that number as order_phone, then call this tool again\.$/);
  }
  assert.equal(sf.log.creates.length, 0);
  assert.equal((await crm.createServiceCase({ ...input, orderPhone: '98100 00001' })).created, true, 'the number the order was placed with');
  assert.equal((await crm.createServiceCase({ ...input, phone: undefined, useDetailsOnFile: true, callerPhone: '+919810000001' })).created, true, 'the number of the call');

  // A call back or a question still goes, without the order it cannot confirm.
  const general = await crm.createServiceCase({ ...input, issueType: 'escalation' });
  assert.equal(general.orderLinked, false);
  const { fields } = sf.log.creates.at(-1);
  assert.equal('Order__c' in fields, false);
  assert.match(fields.Description, /Order id given: TD-ORD-1001\nThe order given is not linked: no number given in the call is on its customer record\./);

  // No number on record for the order: nothing can confirm it.
  const bare = fakeSalesforce({ queries: { 'FROM Order ': ORG['FROM Order '] } });
  const none = await createCrm({ salesforce: bare, businessHours: open }).createServiceCase({ ...input, orderPhone: '+919810000001' });
  assert.match(none.error, /^Nothing was registered: no mobile number is on record for this order, .* Offer the WhatsApp link to upload the invoice\.$/);
});

test('a caller on another number registers for the order\'s customer, with their own name and number on the request', async () => {
  const sf = fakeSalesforce({ queries: ORG });
  const crm = createCrm({ salesforce: sf, businessHours: open });
  // The caller confirmed the number the order was placed with, and wants to be reached on their own.
  const input = { issueType: 'installation', description: 'Customer requested installation.', phone: '+917845784578', orderPhone: '+919810000001', erpOrderId: 'TD-ORD-1001' };

  // Nobody on record for the number: the name of the person to ask for is needed, and nothing is made up.
  for (const customerName of [undefined, 'Ravi', 'Mr Ravi', 'Unknown Customer']) {
    const refused = await crm.createServiceCase({ ...input, customerName });
    assert.equal(refused.created, false, String(customerName));
    assert.match(refused.error, /^This mobile number is not on the customer's record for the order, so the full name, first and last, .* as customer_name\.$/);
  }
  assert.equal(sf.log.creates.length, 0);

  const result = await crm.createServiceCase({ ...input, customerName: ' ravi  kumar ji ' });
  assert.equal(result.orderLinked, true);
  assert.equal(result.orderVerified, true);
  assert.deepEqual(sf.log.creates.map((c) => c.sobject), ['Case'], 'no new customer for the other number');
  const { fields } = sf.log.creates[0];
  assert.deepEqual([fields.Order__c, fields.Invoice_Number__c, fields.AccountId, fields.ContactId], ['801A', 'INV-2001', '001A', '003A']);
  assert.equal(fields.Customer_Mobile__c, '+917845784578');
  assert.match(fields.Description, /\nContact for this request: ravi kumar, on \+917845784578, a number that is not on the customer's record\.\n/);

  // A number on record for someone else names them without asking; a name in Hindi script counts as a full name.
  const known = fakeSalesforce({ queries: ORG, search: [{ Id: '003C', FirstName: 'Satish', LastName: 'Chaudhary', AccountId: '001C', MobilePhone: '+917845784578' }] });
  await createCrm({ salesforce: known, businessHours: open }).createServiceCase(input);
  assert.match(known.log.creates[0].fields.Description, /Contact for this request: Satish Chaudhary, on \+917845784578/);
  assert.equal(known.log.creates[0].fields.ContactId, '003A', 'the order\'s customer, not the caller');
  const hindi = fakeSalesforce({ queries: ORG });
  await createCrm({ salesforce: hindi, businessHours: open }).createServiceCase({ ...input, customerName: 'रवि चौधरी' });
  assert.match(hindi.log.creates[0].fields.Description, /Contact for this request: Ravi Choudhary, on/);

  // The customer rings from the number on the order and asks to be reached on another: the caller is the person to ask
  // for, so a first name alone is enough and the caller's full name on record is used (a 10 November call was asked
  // for the name the greeting had just used).
  const own = fakeSalesforce({ queries: ORG });
  const byCaller = await createCrm({ salesforce: own, businessHours: open }).createServiceCase({ ...input, orderPhone: undefined, callerPhone: '+919810000001', customerName: 'Aarav' });
  assert.equal(byCaller.created, true);
  assert.match(own.log.creates[0].fields.Description, /Contact for this request: Aarav Sharma, on \+917845784578/);
});

test('for the voice agent nothing is saved until the caller has confirmed the number by its last four digits', async () => {
  const sf = fakeSalesforce({ queries: ORG });
  const crm = createCrm({ salesforce: sf, businessHours: open });
  // The order was confirmed with the number it was placed with; the caller wants to be reached on the number of the call.
  const input = {
    issueType: 'installation', description: 'Customer requested installation.', erpOrderId: 'TD-ORD-1001', orderPhone: '+919810000001',
    phone: '+917845784578', callerPhone: '+917845784578', customerName: 'Ramesh Kumar', confirmNumber: true,
  };
  assert.deepEqual(await crm.createServiceCase(input), { created: false, numberToConfirm: { ending: '4578', source: 'call', confirmed: null } });
  assert.deepEqual((await crm.createServiceCase({ ...input, numberEnding: '0001' })).numberToConfirm, { ending: '4578', source: 'call', confirmed: '0001' });
  assert.deepEqual((await crm.createServiceCase({ ...input, phone: undefined, useDetailsOnFile: true })).numberToConfirm, { ending: '0001', source: 'file', confirmed: null });
  assert.deepEqual((await crm.createServiceCase({ ...input, phone: '+919000000002' })).numberToConfirm, { ending: '0002', source: 'given', confirmed: null });
  assert.equal(sf.log.creates.length, 0);

  const result = await crm.createServiceCase({ ...input, numberEnding: '4578' });
  assert.equal(result.contactNumberEnding, '4578');
  assert.equal(sf.log.creates[0].fields.Customer_Mobile__c, '+917845784578');

  // No customer is made for a new caller before the number is confirmed.
  const fresh = fakeSalesforce({ queries: ORG });
  const general = { issueType: 'general', description: 'x', phone: '+919000000001', customerName: 'Ravi Kumar', confirmNumber: true };
  assert.equal((await createCrm({ salesforce: fresh, businessHours: open }).createServiceCase(general)).created, false);
  assert.equal(fresh.log.creates.length, 0);
});

test('without a mobile given, the order\'s customer is reached on the number on file', async () => {
  const sf = fakeSalesforce({ queries: ORG });
  const input = { issueType: 'replacement', description: 'Need a new shelf', erpOrderId: 'TD-ORD-1001', invoiceNumber: 'INV-2001' };
  const crm = createCrm({ salesforce: sf, businessHours: open });
  assert.equal((await crm.createServiceCase(input)).numberNeeded, true, 'the invoice number alone does not confirm the order');
  const result = await crm.createServiceCase({ ...input, callerPhone: '+919810000001' });
  assert.equal(result.created, true);
  assert.equal(result.orderVerified, true);
  const { fields } = sf.log.creates[0];
  assert.equal(fields.RecordTypeId, '012RT-REP');
  assert.deepEqual([fields.ContactId, fields.Customer_Mobile__c], ['003A', '+919810000001']);
  assert.doesNotMatch(fields.Description, /Contact for this request/, 'the customer\'s own number needs no other name');
});

test('a new caller is saved only under a full name, and a record saved without one takes the name given', async () => {
  const sf = fakeSalesforce({ queries: ORG });
  const crm = createCrm({ salesforce: sf, businessHours: open });
  for (const customerName of [undefined, '', 'Ravi', 'Customer', 'Unknown Customer', 'अज्ञात ग्राहक', 'रमेश जी']) {
    const refused = await crm.createServiceCase({ issueType: 'escalation', description: 'Call me', phone: '+919000000001', customerName });
    assert.match(refused.error, /^No customer with a name is on record for this mobile number, so the full name, first and last, is needed\./, String(customerName));
  }
  assert.equal(sf.log.creates.length, 0, 'no Unknown Customer is ever created');

  const placeholder = { Id: '003U', FirstName: 'Unknown', LastName: 'Customer', AccountId: '001U', MobilePhone: '+919000000001' };
  const old = fakeSalesforce({ queries: { ...ORG, "SELECT Name FROM Account WHERE Id = '001U'": () => [{ Name: 'Unknown Customer' }] }, search: [placeholder] });
  const oldCrm = createCrm({ salesforce: old, businessHours: open });
  const found = await oldCrm.findContactByPhone('+919000000001');
  assert.deepEqual([found.name, found.firstName], [null, null], 'a placeholder is no name to greet');
  assert.equal((await oldCrm.createServiceCase({ issueType: 'general', description: 'x', phone: '+919000000001' })).created, false);

  await oldCrm.createServiceCase({ issueType: 'general', description: 'x', phone: '+919000000001', customerName: 'Ravi Chaudhary' });
  assert.deepEqual(old.log.updates, [
    { sobject: 'Contact', id: '003U', fields: { FirstName: 'Ravi', LastName: 'Chaudhary' } },
    { sobject: 'Account', id: '001U', fields: { Name: 'Ravi Chaudhary' } },
  ]);
  assert.deepEqual(old.log.creates.map((c) => c.sobject), ['Case']);
  assert.equal(old.log.creates[0].fields.ContactId, '003U');
});

test('a Salesforce error while saving is not hidden', async () => {
  const sf = fakeSalesforce({ queries: ORG, search: [KNOWN_AARAV] });
  sf.create = async () => { throw new Error('Salesforce request failed (400): FIELD_CUSTOM_VALIDATION_EXCEPTION'); };
  await assert.rejects(
    createCrm({ salesforce: sf, businessHours: open }).createServiceCase({ issueType: 'general', description: 'x', phone: '+919810000001' }),
    /FIELD_CUSTOM_VALIDATION_EXCEPTION/,
  );
});

test('getCaseStatus pads case numbers and includes the latest visit and shipment', async () => {
  const sf = fakeSalesforce({
    queries: {
      'FROM Case': () => [{
        Id: '500X', CaseNumber: '00001063', AccountId: '001A', Service_Type__c: 'Installation', Status: 'Appointment Scheduled',
        Order__r: { ERP_Order_Id__c: 'TD-ORD-1001' },
        Service_Visits__r: { records: [{ Status__c: 'Appointment Scheduled', Scheduled_Start__c: '2026-10-16T05:30:00Z', Technician__r: { Name: 'Demo Tech - Vikram (Internal)' } }] },
        Replacement_Shipments__r: null,
      }],
    },
  });
  const [c] = await createCrm({ salesforce: sf }).getCaseStatus({ caseNumber: 'case 1063' });
  assert.match(sf.log.queries[0], /CaseNumber = '00001063'/);
  assert.match(sf.log.queries[0], /FROM Service_Visits__r/);
  assert.match(sf.log.queries[0], /FROM Replacement_Shipments__r/);
  assert.equal(c.id, '500X');
  assert.equal(c.erpOrderId, 'TD-ORD-1001');
  assert.deepEqual(c.visit, { status: 'Appointment Scheduled', scheduledStart: '2026-10-16T05:30:00Z', technician: 'Demo Tech - Vikram (Internal)' });
  assert.equal(c.shipment, null);
});

test('getOrderByInvoice looks the order up by invoice number', async () => {
  const sf = fakeSalesforce({ queries: { 'FROM Order ': () => [{ Id: '801A', ERP_Order_Id__c: 'TD-ORD-1001', Invoice_Number__c: 'INV-2001' }] } });
  const order = await createCrm({ salesforce: sf }).getOrderByInvoice(' INV-2001 ');
  assert.match(sf.log.queries[0], /WHERE Invoice_Number__c IN \('INV-2001'\)/);
  assert.equal(order.erpOrderId, 'TD-ORD-1001');
});

test('findParts lists the components of the products on an order', async () => {
  const sf = fakeSalesforce({
    queries: {
      'FROM Order ': () => [{ Id: '801A', ERP_Order_Id__c: 'TD-ORD-1001' }],
      'FROM OrderItem': () => [{ Product2Id: '01tW', Product2: { Name: 'Demo 3-Door Wardrobe' }, Quantity: 1 }],
      'FROM Product_Component__c': () => [{ Name: 'Demo 3-Door Wardrobe - Hardware Kit', Part_Number__c: 'WRD-3D-HDW-001', Product__r: { Name: 'Demo 3-Door Wardrobe' } }],
    },
  });
  const parts = await createCrm({ salesforce: sf }).findParts({ erpOrderId: 'TD-ORD-1001' });
  assert.match(sf.log.queries.at(-1), /WHERE Product__c IN \('01tW'\)/);
  assert.deepEqual(parts, [{ name: 'Hardware Kit', partNumber: 'WRD-3D-HDW-001', productName: 'Demo 3-Door Wardrobe' }]);
});

test('findParts by product name escapes LIKE wildcards', async () => {
  const sf = fakeSalesforce();
  await createCrm({ salesforce: sf }).findParts({ productName: "kid's 100%_bed" });
  assert.match(sf.log.queries[0], /Product__r\.Name LIKE '%kid\\'s 100\\%\\_bed%'/);
  assert.deepEqual(await createCrm({ salesforce: sf }).findParts({}), []);
});

test('findParts returns nothing for an order without products', async () => {
  const sf = fakeSalesforce();
  assert.deepEqual(await createCrm({ salesforce: sf }).findParts({ erpOrderId: 'TD-ORD-0' }), []);
  assert.equal(sf.log.queries.some((q) => q.includes('Product_Component__c')), false);
});

test('getCaseNotice gathers the customer number, visit and shipment', async () => {
  const sf = fakeSalesforce({
    queries: {
      'FROM Case': () => [{
        Id: '500Y', CaseNumber: '00001060', Service_Type__c: 'Damage or Defect', Status: 'Replacement Dispatched',
        Customer_Mobile__c: null, ContactId: '003B', Contact: { FirstName: 'Meera', LastName: 'Iyer', MobilePhone: null, Phone: '+91 98200 11111' },
        Order__r: { ERP_Order_Id__c: 'TD-ORD-1111' },
        Service_Visits__r: null,
        Replacement_Shipments__r: { records: [{ Id: 'a01', Shipment_Status__c: 'Dispatched', Expected_Delivery_Date__c: '2026-10-18', Courier__c: 'BlueDart', Component__r: { Name: 'Demo Bookcase - Side Panel' } }] },
      }],
    },
  });
  const notice = await createCrm({ salesforce: sf }).getCaseNotice({ caseNumber: '1060' });
  assert.match(sf.log.queries[0], /CaseNumber = '00001060'/);
  assert.equal(notice.phone, '+91 98200 11111', 'falls back to the contact number');
  assert.equal(notice.customerName, 'Meera Iyer');
  assert.equal(notice.shipment.courier, 'BlueDart');
  assert.equal(notice.visit, null);
  assert.equal(await createCrm({ salesforce: sf }).getCaseNotice({}), null);
});

test('findVoiceCaseSince filters phone cases for the number since the call started', async () => {
  const sf = fakeSalesforce({ queries: { 'FROM Case': () => [{ Id: '500A', CaseNumber: '00001100' }] } });
  const found = await createCrm({ salesforce: sf }).findVoiceCaseSince('+919876543210', '2026-10-14T06:30:12.345Z');
  assert.match(sf.log.queries[0], /Origin = 'Phone' AND Customer_Mobile__c = '\+919876543210' AND CreatedDate >= 2026-10-14T06:30:12Z /);
  assert.deepEqual(found, { id: '500A', caseNumber: '00001100' });
  assert.equal(await createCrm({ salesforce: sf }).findVoiceCaseSince('+919876543210', 'garbage'), null);
});

test('logCall writes a completed call Task', async () => {
  const sf = fakeSalesforce();
  await createCrm({ salesforce: sf }).logCall({
    subject: 'AI voice agent call (outbound)',
    description: 'Summary',
    contactId: '003A',
    relatedId: '801A',
    direction: 'outbound',
    durationSeconds: 92.6,
    disposition: 'delivered_ok',
    callId: 'int-1',
    activityDate: '2026-10-14',
  });
  assert.deepEqual(sf.log.creates[0], {
    sobject: 'Task',
    fields: {
      Subject: 'AI voice agent call (outbound)',
      Description: 'Summary',
      WhoId: '003A',
      WhatId: '801A',
      Status: 'Completed',
      TaskSubtype: 'Call',
      ActivityDate: '2026-10-14',
      CallType: 'Outbound',
      CallDisposition: 'delivered_ok',
      CallObject: 'int-1',
      CallDurationInSeconds: 93,
    },
  });
  assert.equal('Type' in sf.log.creates[0].fields, false, 'this org has no Task.Type field');
});

// The standard price book and India's state picklist, as the org returns them.
const CATALOG = [
  { Id: '01uSTD', UnitPrice: 8999, Pricebook2Id: '01sSTD', Product2Id: '01tSTD', Product2: { Name: 'Demo Study Table', ProductCode: 'TD-STD-01' } },
  { Id: '01uPRM', UnitPrice: 15999, Pricebook2Id: '01sSTD', Product2Id: '01tPRM', Product2: { Name: 'Demo Premium Height-Adjustable Study Table', ProductCode: 'TD-STD-PR' } },
  { Id: '01uCHR', UnitPrice: 4999, Pricebook2Id: '01sSTD', Product2Id: '01tCHR', Product2: { Name: 'Demo Ergonomic Study Chair', ProductCode: 'TD-CHR-01' } },
  { Id: '01uBKC', UnitPrice: 7499, Pricebook2Id: '01sSTD', Product2Id: '01tBKC', Product2: { Name: 'Demo Bookcase', ProductCode: 'TD-BKC-01' } },
];

// validFor is a bitmap over the country list: AU is bit 0, IN is bit 1.
const ORDER_DESCRIBE = {
  fields: [
    { name: 'ShippingCountryCode', picklistValues: [{ value: 'AU', label: 'Australia', active: true }, { value: 'IN', label: 'India', active: true }] },
    {
      name: 'ShippingStateCode',
      picklistValues: [
        { value: 'DL', label: 'Delhi', active: true, validFor: 'QA==' },
        { value: 'HR', label: 'Haryana', active: true, validFor: 'QA==' },
        { value: 'OD', label: 'Odisha', active: true, validFor: 'QA==' },
        { value: 'WA', label: 'Western Australia', active: true, validFor: 'gA==' },
        { value: 'XX', label: 'Retired State', active: false, validFor: 'QA==' },
      ],
    },
  ],
};

const AARAV = { Id: '003A', FirstName: 'Aarav', LastName: 'Sharma', AccountId: '001A', MobilePhone: '+91 98100 00001' };
const ORDER_INPUT = {
  customerName: 'Aarav Sharma',
  phone: '+919810000001',
  items: 'TD-STD-01 x 1, td-chr-01 x 2',
  address: ' 12 MG Road ',
  city: 'New Delhi',
  state: 'new delhi',
  postalCode: '110 001',
};
// 01:30 on 15 October in India, still 14 October in UTC.
const lateEvening = () => Date.parse('2026-10-14T20:00:00Z');

function orderOrg({ search = [], describe = { Order: ORDER_DESCRIBE } } = {}) {
  return fakeSalesforce({
    queries: {
      'FROM PricebookEntry': () => CATALOG,
      'SELECT OrderNumber, TotalAmount FROM Order': () => [{ OrderNumber: '00000120', TotalAmount: 18997 }],
    },
    search,
    describe,
  });
}

test('createOrder saves an order with price book lines for a known caller and activates it', async () => {
  const sf = orderOrg({ search: [AARAV] });
  const result = await createCrm({ salesforce: sf, businessHours: open, now: lateEvening }).createOrder({ ...ORDER_INPUT, notes: 'Ring the bell twice' });
  assert.deepEqual(result, {
    created: true,
    activated: true,
    delivered: true,
    deliveryDate: '2026-10-15',
    orderId: 'Order-1',
    orderNumber: '00000120',
    total: 18997,
    lines: [
      { name: 'Demo Study Table', productCode: 'TD-STD-01', quantity: 1, unitPrice: 8999 },
      { name: 'Demo Ergonomic Study Chair', productCode: 'TD-CHR-01', quantity: 2, unitPrice: 4999 },
    ],
    newCustomer: false,
  });
  assert.deepEqual(sf.log.creates.map((c) => c.sobject), ['Order'], 'the caller account and contact are reused');
  const { fields } = sf.log.creates[0];
  assert.deepEqual({ ...fields, Description: undefined }, {
    AccountId: '001A',
    CustomerAuthorizedById: '003A',
    EffectiveDate: '2026-10-15',
    Status: 'Draft',
    Pricebook2Id: '01sSTD',
    Order_Source__c: 'Other',
    Description: undefined,
    ShippingStreet: '12 MG Road',
    ShippingCity: 'New Delhi',
    ShippingPostalCode: '110001',
    ShippingCountryCode: 'IN',
    ShippingStateCode: 'DL',
  });
  assert.equal(fields.Description, [
    'Placed by phone through the AI voice agent.',
    'Confirm the final price, delivery charges, delivery date and payment with the customer.',
    'Customer notes: Ring the bell twice',
  ].join('\n'));
  assert.deepEqual(sf.log.batches, [{
    sobject: 'OrderItem',
    records: [
      { OrderId: 'Order-1', PricebookEntryId: '01uSTD', Quantity: 1, UnitPrice: 8999 },
      { OrderId: 'Order-1', PricebookEntryId: '01uCHR', Quantity: 2, UnitPrice: 4999 },
    ],
  }]);
  assert.equal(sf.log.deletes.length, 0);
  assert.deepEqual(sf.log.updates, [{ sobject: 'Order', id: 'Order-1', fields: { Status: 'Activated', Delivery_Status__c: 'Delivered', Delivery_Date__c: '2026-10-15' } }],
    'activated and marked Delivered today (India) once its products are on it');
});

test('a new caller gets an account with the billing address and a contact before the order', async () => {
  const sf = orderOrg();
  const result = await createCrm({ salesforce: sf, businessHours: open, now: lateEvening }).createOrder({
    ...ORDER_INPUT, customerName: 'Ravi Kumar Verma', phone: '+919000000001', city: 'Gurugram', state: 'Haryana', postalCode: '122002',
  });
  assert.equal(result.newCustomer, true);
  assert.deepEqual(sf.log.creates.map((c) => c.sobject), ['Account', 'Contact', 'Order']);
  assert.deepEqual(sf.log.creates[0].fields, {
    Name: 'Ravi Kumar Verma', BillingStreet: '12 MG Road', BillingCity: 'Gurugram', BillingPostalCode: '122002', BillingCountryCode: 'IN', BillingStateCode: 'HR',
  });
  assert.deepEqual(sf.log.creates[1].fields, { AccountId: 'Account-1', FirstName: 'Ravi', LastName: 'Kumar Verma', MobilePhone: '+919000000001' });
  assert.equal(sf.log.creates[2].fields.AccountId, 'Account-1');
  assert.equal(sf.log.creates[2].fields.CustomerAuthorizedById, 'Contact-2');
  assert.doesNotMatch(sf.log.creates[2].fields.Description, /gave the name/);
});

test('a new caller and order given in Hindi script are saved in English letters', async () => {
  const sf = orderOrg();
  const result = await createCrm({ salesforce: sf, businessHours: open, now: lateEvening }).createOrder({
    ...ORDER_INPUT, customerName: 'सतीश चौधरी', phone: '+919000000001', address: 'मकान नंबर १२, सेक्टर ४५', city: 'गुरुग्राम', state: 'Haryana',
    postalCode: '122002', notes: 'शाम को कॉल करें',
  });
  assert.equal(result.newCustomer, true);
  assert.deepEqual(sf.log.creates.map((c) => c.sobject), ['Account', 'Contact', 'Order']);
  const [account, contact, order] = sf.log.creates.map((c) => c.fields);
  assert.equal(account.Name, 'Satish Choudhary');
  assert.equal(account.BillingStreet, 'Makan Nambar 12, Sektar 45');
  assert.equal(account.BillingCity, 'Gurugram');
  assert.deepEqual([contact.FirstName, contact.LastName], ['Satish', 'Choudhary']);
  assert.equal(order.ShippingStreet, 'Makan Nambar 12, Sektar 45');
  assert.equal(order.ShippingCity, 'Gurugram');
  assert.match(order.Description, /Customer notes: Sham Ko Kol Karen$/);
  for (const { fields } of sf.log.creates) {
    assert.doesNotMatch(JSON.stringify(fields), /[\u0900-\u0D7F]/, 'nothing in an Indian script is saved');
  }
});

test('saveCustomerDetails saves a new caller in English letters, and the task for a known one too', async () => {
  const sf = orderOrg();
  await createCrm({ salesforce: sf, businessHours: open }).saveCustomerDetails({
    phone: '+919000000001', customerName: 'कमला देवी', address: 'गांधी नगर', city: 'जयपुर', postalCode: '302015',
  });
  const [account, contact] = sf.log.creates.map((c) => c.fields);
  assert.equal(account.Name, 'Kamla Devi');
  assert.deepEqual([contact.FirstName, contact.LastName, contact.MailingCity], ['Kamla', 'Devi', 'Jaipur']);

  const known = orderOrg({ search: [AARAV] });
  await createCrm({ salesforce: known, businessHours: open }).saveCustomerDetails({ phone: '+919810000001', address: 'गांधी नगर', city: 'जयपुर' });
  assert.match(known.log.creates[0].fields.Description, /Address: Gandhi Nagar, Jaipur/);
});

test('an order for a new caller is not placed without a full name', async () => {
  const sf = orderOrg();
  const result = await createCrm({ salesforce: sf, businessHours: open, now: lateEvening }).createOrder({ ...ORDER_INPUT, customerName: 'Ravi', phone: '+919000000001' });
  assert.deepEqual(result, { created: false, error: "The customer's full name, first and last, is needed to place the order. Ask for it." });
  assert.equal(sf.log.creates.length, 0);
});

test('a different name on a known mobile is noted for the sales team', async () => {
  const sf = orderOrg({ search: [AARAV] });
  await createCrm({ salesforce: sf, businessHours: open, now: lateEvening }).createOrder({ ...ORDER_INPUT, customerName: 'Rahul Mehta' });
  const { fields } = sf.log.creates[0];
  assert.equal(fields.AccountId, '001A', 'the order stays with the owner of the mobile');
  assert.match(fields.Description, /\nThe caller gave the name Rahul Mehta; the mobile belongs to Aarav Sharma\.$/);
});

test('a state that is not an Indian state is left out of the address instead of failing the order', async () => {
  for (const state of ['Atlantis', 'Western Australia', 'Retired State', undefined]) {
    const sf = orderOrg({ search: [AARAV] });
    const result = await createCrm({ salesforce: sf, businessHours: open, now: lateEvening }).createOrder({ ...ORDER_INPUT, state });
    assert.equal(result.created, true, String(state));
    assert.equal('ShippingStateCode' in sf.log.creates[0].fields, false, String(state));
    assert.equal(sf.log.creates[0].fields.ShippingCountryCode, 'IN');
  }
  const noDescribe = orderOrg({ search: [AARAV], describe: {} });
  assert.equal((await createCrm({ salesforce: noDescribe, businessHours: open }).createOrder(ORDER_INPUT)).created, true, 'a describe failure is not fatal');
});

test('order requests are checked before anything is saved', async () => {
  const sf = orderOrg({ search: [AARAV] });
  const crm = createCrm({ salesforce: sf, businessHours: open, now: lateEvening });
  const quantityLimit = 'Quantities from 1 to 10 can be ordered by phone. Offer a call back from the sales team for larger quantities.';
  const refusals = [
    [{ phone: '' }, 'A valid mobile number is needed to place the order.'],
    [{ items: '' }, 'No product was given. Ask which product and how many.'],
    [{ items: 'a big study table' }, 'No product code was given in "a big study table". Check the product with find_products.'],
    [{ items: 'TD-SOFA-01 x 1' }, 'Product code TD-SOFA-01 is not in the catalog. Check the product with find_products.'],
    [{ items: 'TD-STD-01 x 11' }, quantityLimit],
    [{ items: 'TD-STD-01 x 0' }, quantityLimit],
    [{ items: 'TD-STD-01 x 6, TD-STD-01 x 5' }, quantityLimit],
    [{ items: Array.from({ length: 11 }, (_, i) => `TD-X${i}-01`).join(', ') }, 'Up to 10 different products can be ordered by phone. Offer a call back from the sales team for larger orders.'],
    [{ address: ' ' }, 'The delivery address and city are needed.'],
    [{ city: undefined }, 'The delivery address and city are needed.'],
    [{ postalCode: '11001' }, 'A valid six digit PIN code is needed for delivery.'],
    [{ postalCode: '011001' }, 'A valid six digit PIN code is needed for delivery.'],
  ];
  for (const [change, error] of refusals) {
    assert.deepEqual(await crm.createOrder({ ...ORDER_INPUT, ...change }), { created: false, error }, JSON.stringify(change));
  }
  assert.equal(sf.log.creates.length, 0);
  assert.equal(sf.log.batches.length, 0);
  assert.equal(sf.log.searches.length, 0, 'the caller is not looked up for a refused order');
});

test('if the order lines are refused the draft order is deleted and the error is passed on', async () => {
  const sf = orderOrg({ search: [AARAV] });
  sf.createMany = async () => { throw new Error('Salesforce rejected OrderItem records: FIELD_INTEGRITY_EXCEPTION'); };
  await assert.rejects(createCrm({ salesforce: sf, businessHours: open }).createOrder(ORDER_INPUT), /FIELD_INTEGRITY_EXCEPTION/);
  assert.deepEqual(sf.log.deletes, [{ sobject: 'Order', id: 'Order-1' }]);
});

test('an order Salesforce does not activate is kept as a Draft with the reason in its description', async () => {
  const sf = orderOrg({ search: [AARAV] });
  const update = sf.update;
  sf.update = async (sobject, id, fields) => {
    if (fields.Status === 'Activated') throw new Error('Salesforce request failed (400): An order must have a contract.');
    return update(sobject, id, fields);
  };
  const result = await createCrm({ salesforce: sf, businessHours: open, now: lateEvening }).createOrder(ORDER_INPUT);
  assert.equal(result.created, true);
  assert.equal(result.activated, false);
  assert.equal(result.delivered, true);
  assert.equal(sf.log.deletes.length, 0, 'the order is kept');
  assert.equal(sf.log.updates.length, 2);
  assert.deepEqual(sf.log.updates[0].fields, { Delivery_Status__c: 'Delivered', Delivery_Date__c: '2026-10-15' }, 'the delivery is saved on its own');
  assert.match(sf.log.updates[1].fields.Description, /\nThe order could not be activated and was left Draft: .*An order must have a contract\. Activate it by hand\.$/);
});

test('findProducts searches the TD- price book entries by every word, then by any word', async () => {
  const sf = orderOrg();
  let clock = Date.parse('2026-10-14T06:30:00Z');
  const crm = createCrm({ salesforce: sf, businessHours: open, now: () => clock });
  const codes = async (query) => (await crm.findProducts(query)).map((p) => p.productCode);
  assert.deepEqual(await codes('study table'), ['TD-STD-01', 'TD-STD-PR']);
  assert.deepEqual(await codes('Study Chairs'), ['TD-CHR-01'], 'plurals match');
  assert.deepEqual(await codes('wooden bookcase'), ['TD-BKC-01'], 'an unknown word does not hide a match');
  assert.deepEqual(await codes('td-bkc-01'), ['TD-BKC-01']);
  assert.deepEqual(await codes('sofa'), []);
  assert.equal((await crm.findProducts('')).length, 4);
  assert.equal((await crm.findProducts('what furniture products do you have')).length, 4, 'a general question lists everything');
  assert.deepEqual(await codes('I want to buy a new bookcase'), ['TD-BKC-01']);
  assert.deepEqual(await crm.findProducts('bookcase'), [
    { pricebookEntryId: '01uBKC', pricebookId: '01sSTD', productId: '01tBKC', name: 'Demo Bookcase', productCode: 'TD-BKC-01', unitPrice: 7499 },
  ]);
  assert.equal(sf.log.queries.length, 1, 'the catalog is cached');
  assert.match(sf.log.queries[0], /FROM PricebookEntry WHERE Pricebook2\.IsStandard = true AND IsActive = true AND Product2\.IsActive = true AND Product2\.ProductCode LIKE 'TD-%' /);
  clock += 11 * 60 * 1000;
  await crm.findProducts('desk');
  assert.equal(sf.log.queries.length, 2, 'and reloaded after ten minutes');

  const unfiltered = orderOrg();
  await createCrm({ salesforce: unfiltered, businessHours: open, productCodePrefix: '' }).findProducts('desk');
  assert.doesNotMatch(unfiltered.log.queries[0], /LIKE/);
});

test('indianStateCode reads the Indian states from the Order describe, by name, code or common alias', async () => {
  const sf = orderOrg();
  const crm = createCrm({ salesforce: sf });
  assert.equal(await crm.indianStateCode('Delhi'), 'DL');
  assert.equal(await crm.indianStateCode(' new delhi '), 'DL');
  assert.equal(await crm.indianStateCode('hr'), 'HR');
  assert.equal(await crm.indianStateCode('Orissa'), 'OD');
  assert.equal(await crm.indianStateCode('Western Australia'), undefined, 'states of other countries are ignored');
  assert.equal(await crm.indianStateCode('Retired State'), undefined, 'inactive states are ignored');
  assert.equal(await crm.indianStateCode(''), undefined);
  assert.deepEqual(sf.log.describes, ['Order'], 'described once');
});

// Answers order queries as Salesforce would: the exact ERP id query, then the order number or ERP id ending query.
function ordersOrg(rows) {
  return fakeSalesforce({
    queries: {
      'FROM Order ': (soql) => {
        const exact = /ERP_Order_Id__c IN \(([^)]*)\)/.exec(soql);
        if (exact) {
          const ids = exact[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '').toUpperCase());
          return rows.filter((r) => r.ERP_Order_Id__c && ids.includes(r.ERP_Order_Id__c.toUpperCase()));
        }
        const invoice = /Invoice_Number__c IN \(([^)]*)\)/.exec(soql);
        if (invoice) {
          const ids = invoice[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '').toUpperCase());
          return rows.filter((r) => r.Invoice_Number__c && ids.includes(r.Invoice_Number__c.toUpperCase()));
        }
        const orderNumber = /OrderNumber = '(\d+)'/.exec(soql)?.[1];
        const erpLike = /ERP_Order_Id__c LIKE '%(\d+)%'/.exec(soql)?.[1];
        const invoiceLike = /Invoice_Number__c LIKE '%(\d+)%'/.exec(soql)?.[1];
        return rows.filter((r) => (orderNumber && r.OrderNumber === orderNumber)
          || (erpLike && String(r.ERP_Order_Id__c || '').includes(erpLike))
          || (invoiceLike && String(r.Invoice_Number__c || '').includes(invoiceLike)));
      },
      "FROM Contact WHERE AccountId = '001A'": ORG["FROM Contact WHERE AccountId = '001A'"],
    },
  });
}

test('verifyOrder also accepts the Salesforce order number of a phone order', async () => {
  const sf = ordersOrg([{ Id: '801P', OrderNumber: '00000120', AccountId: '001A', Account: { Name: 'Aarav Sharma' } }]);
  const crm = createCrm({ salesforce: sf, businessHours: open });
  const result = await crm.verifyOrder(' 120 ', '9810000001');
  assert.match(sf.log.queries[0], /WHERE ERP_Order_Id__c IN \('120'\) LIMIT 2$/, 'the exact order id first');
  assert.match(sf.log.queries[1], /WHERE OrderNumber = '00000120' OR ERP_Order_Id__c LIKE '%120%'/);
  assert.equal(result.found, true);
  assert.equal(result.order.id, '801P');
  assert.equal(result.contactId, '003A');

  await crm.verifyOrder('TD-ORD-1001', '9810000001');
  const orderQueries = sf.log.queries.filter((q) => q.includes('FROM Order '));
  assert.ok(orderQueries.slice(2).every((q) => !/OrderNumber =/.test(q)), 'an ERP id is never read as an order number');
});

test('verifyOrder reads the order number however the caller says it, and tries every factor', async () => {
  const sf = ordersOrg([{ Id: '801P', OrderNumber: '00000122', AccountId: '001A', Account: { Name: 'Aarav Sharma' } }]);
  const crm = createCrm({ salesforce: sf, businessHours: open });
  for (const said of ['ORD-00000122', 'ord 122', 'Order number 122', '00000122', '1 2 2']) {
    const result = await crm.verifyOrder(said, ['INV-0000', '9810000001']);
    assert.equal(result.found, true, said);
    assert.equal(result.verifiedBy, 'phone');
  }

  await crm.verifyOrder('td ord 1001', '9810000001');
  assert.ok(sf.log.queries.some((q) => /ERP_Order_Id__c IN \('td ord 1001', 'TD-ORD-1001'\)/.test(q)));
});

test('verifyOrder prefers the order whose ERP id was said over one with the same order number', async () => {
  const sf = ordersOrg([
    { Id: '801N', OrderNumber: '00000010', AccountId: '001A', Account: { Name: 'Aarav Sharma' } },
    { Id: '801E', OrderNumber: '00000117', ERP_Order_Id__c: 'ORD-010', Invoice_Number__c: 'INV-010', AccountId: '001A', Account: { Name: 'Aarav Sharma' } },
  ]);
  const result = await createCrm({ salesforce: sf, businessHours: open }).verifyOrder('ORD-010', 'INV 010');
  assert.equal(result.order.id, '801E');
  assert.equal(result.verifiedBy, 'invoice', 'invoice numbers match without regard to spaces or dashes');
  const short = await createCrm({ salesforce: sf, businessHours: open }).verifyOrder('ORD-010', '010');
  assert.equal(short.verifiedBy, 'invoice', 'the digits of the invoice number are enough');
});

// The org's real numbering: TD-ORD-1009 is order 00000125, ORD-009 has INV-009, and INV-2006 is on two orders.
const ORG_ORDERS = [
  { Id: '801A', OrderNumber: '00000100', ERP_Order_Id__c: 'TD-ORD-1001', Invoice_Number__c: 'INV-2001', AccountId: '001A', Account: { Name: 'Aarav Sharma' } },
  { Id: '801K', OrderNumber: '00000105', ERP_Order_Id__c: 'TD-ORD-1006', Invoice_Number__c: 'INV-2006', AccountId: '001A', Account: { Name: 'Aarav Sharma' } },
  { Id: '801G', OrderNumber: '00000116', ERP_Order_Id__c: 'ORD-009', Invoice_Number__c: 'INV-009', AccountId: '001A', Account: { Name: 'Aarav Sharma' } },
  { Id: '801F', OrderNumber: '00000120', ERP_Order_Id__c: 'TD-ORD-1008', Invoice_Number__c: 'INV-2006', AccountId: '001A', Account: { Name: 'Aarav Sharma' } },
  { Id: '801M', OrderNumber: '00000125', ERP_Order_Id__c: 'TD-ORD-1009', Invoice_Number__c: 'INV-2007', AccountId: '001A', Account: { Name: 'Aarav Sharma' } },
];

test('an order is found from the short number a caller says', async () => {
  const crm = createCrm({ salesforce: ordersOrg(ORG_ORDERS), businessHours: open });
  const found = async (said) => (await crm.findOrdersByReference(said)).map((o) => o.erpOrderId);

  assert.deepEqual(await found('1009'), ['TD-ORD-1009'], 'the number at the end of the order id');
  assert.deepEqual(await found('1 0 0 9'), ['TD-ORD-1009'], 'said digit by digit');
  assert.deepEqual(await found('ORD 1009'), ['TD-ORD-1009'], 'part of the letters');
  assert.deepEqual(await found('TD 1009'), ['TD-ORD-1009']);
  assert.deepEqual(await found('order number 1009'), ['TD-ORD-1009']);
  assert.deepEqual(await found('9'), ['ORD-009'], 'leading zeros do not matter');
  assert.deepEqual(await found('009'), ['ORD-009']);
  assert.deepEqual(await found('120'), ['TD-ORD-1008'], 'the Salesforce order number of the order');
  assert.deepEqual(await found('td-ord-1009'), ['TD-ORD-1009'], 'the full id still works');
  assert.deepEqual(await found('INV 1009'), [], 'other letters do not name the order');
  assert.deepEqual(await found('5555'), []);
  assert.equal((await crm.findOrderByReference('1009')).id, '801M');
});

test('several orders ending in the same number are all returned, so the agent asks for more', async () => {
  const crm = createCrm({
    salesforce: ordersOrg([...ORG_ORDERS, { Id: '801Z', OrderNumber: '00000130', ERP_Order_Id__c: 'WEB-1009', AccountId: '001B', Account: { Name: 'Meera Iyer' } }]),
    businessHours: open,
  });
  assert.deepEqual((await crm.findOrdersByReference('1009')).map((o) => o.erpOrderId).sort(), ['TD-ORD-1009', 'WEB-1009']);
  assert.equal(await crm.findOrderByReference('1009'), null, 'no guess between them');
  assert.deepEqual((await crm.findOrdersByReference('TD-ORD-1009')).map((o) => o.erpOrderId), ['TD-ORD-1009'], 'the full id picks one');
});

test('an invoice is found from its digits: 009 or 9 for INV-009', async () => {
  const sf = ordersOrg(ORG_ORDERS);
  const crm = createCrm({ salesforce: sf, businessHours: open });
  const invoices = async (said) => (await crm.findOrdersByInvoice(said)).map((o) => o.erpOrderId);
  assert.deepEqual(await invoices('009'), ['ORD-009']);
  assert.deepEqual(await invoices('9'), ['ORD-009']);
  assert.deepEqual(await invoices('inv 009'), ['ORD-009']);
  assert.deepEqual(await invoices('2007'), ['TD-ORD-1009']);
  assert.deepEqual((await invoices('2006')).sort(), ['TD-ORD-1006', 'TD-ORD-1008'], 'one invoice number on two orders');
  assert.deepEqual(await invoices('INV-2001'), ['TD-ORD-1001']);
  assert.deepEqual(await invoices('1009'), [], 'an order id is not an invoice number');
});

test('findVoiceOrderSince finds the order placed during the call by number, else by the caller', async () => {
  const sf = fakeSalesforce({
    queries: {
      "OrderNumber = '00000120'": () => [{ Id: '801P', OrderNumber: '00000120' }],
      "CustomerAuthorizedById = '003A'": () => [{ Id: '801Q', OrderNumber: '00000121' }],
    },
  });
  const crm = createCrm({ salesforce: sf });
  const since = '2026-10-14T06:30:12.345Z';
  assert.deepEqual(await crm.findVoiceOrderSince({ orderNumber: '1 2 0', contactId: '003A', since }), { id: '801P', orderNumber: '00000120' });
  assert.match(sf.log.queries[0], /FROM Order WHERE OrderNumber = '00000120' AND CreatedDate >= 2026-10-14T06:30:12Z ORDER BY CreatedDate DESC LIMIT 1$/);
  assert.deepEqual(await crm.findVoiceOrderSince({ orderNumber: '999', contactId: '003A', since }), { id: '801Q', orderNumber: '00000121' });
  assert.deepEqual(await crm.findVoiceOrderSince({ contactId: '003A', since }), { id: '801Q', orderNumber: '00000121' });
  assert.equal(await crm.findVoiceOrderSince({ orderNumber: '999', since }), null);
  const before = sf.log.queries.length;
  assert.equal(await crm.findVoiceOrderSince({ orderNumber: '120', contactId: '003A', since: 'garbage' }), null);
  assert.equal(await crm.findVoiceOrderSince({ orderNumber: '123456789', since }), null, 'longer than an order number');
  assert.equal(sf.log.queries.length, before);
});

test('getServiceHours passes the business hours status through', async () => {
  const hours = { configured: true, open: false, opensAt: new Date('2026-10-15T03:30:00Z') };
  const crm = createCrm({ salesforce: fakeSalesforce(), businessHours: { isOpen: async () => false, getStatus: async () => hours } });
  assert.equal(await crm.getServiceHours(), hours);
});

test('checkServiceArea follows the routing flow: a Delhi NCR city or PIN prefix is internal, anything else a partner', async () => {
  const sf = fakeSalesforce({
    queries: {
      'FROM Service_Region__mdt': () => [
        { Match_Type__c: 'City', Match_Value__c: 'Gurugram' },
        { Match_Type__c: 'City', Match_Value__c: 'New Delhi' },
        { Match_Type__c: 'PIN Prefix', Match_Value__c: '110' },
        { Match_Type__c: 'PIN Prefix', Match_Value__c: '201' },
      ],
    },
  });
  const crm = createCrm({ salesforce: sf });
  assert.deepEqual(await crm.checkServiceArea({ city: ' new delhi ', postalCode: '' }), { valid: true, route: 'Internal', city: 'new delhi', postalCode: null });
  assert.deepEqual(await crm.checkServiceArea({ city: 'Ghaziabad', postalCode: '201 001' }), { valid: true, route: 'Internal', city: 'Ghaziabad', postalCode: '201001' }, 'the PIN prefix is enough');
  assert.deepEqual(await crm.checkServiceArea({ city: 'Mumbai', postalCode: '400001' }), { valid: true, route: 'External Provider', city: 'Mumbai', postalCode: '400001' });
  assert.deepEqual(await crm.checkServiceArea({ postalCode: '122001' }), { valid: true, route: 'External Provider', city: null, postalCode: '122001' }, 'only listed prefixes count');
  assert.deepEqual(await crm.checkServiceArea({ city: 'Delhi', postalCode: '11001' }), { valid: false, reason: 'pin' });
  assert.deepEqual(await crm.checkServiceArea({}), { valid: false, reason: 'missing' });
  assert.equal(sf.log.queries.length, 1, 'the regions are read once');
});

test('saveCustomerDetails creates a new customer with email, other phone and address', async () => {
  const sf = orderOrg();
  const result = await createCrm({ salesforce: sf, businessHours: open, now: lateEvening }).saveCustomerDetails({
    customerName: 'Ravi Kumar Verma', phone: '+919000000001', email: ' ravi@example.com ', alternatePhone: '98111 22233',
    address: '12 MG Road', city: 'Gurugram', state: 'Haryana', postalCode: '122 002',
  });
  assert.deepEqual(result, { saved: true, newCustomer: true, name: 'Ravi Kumar Verma', contactId: 'Contact-2' });
  assert.deepEqual(sf.log.creates.map((c) => c.sobject), ['Account', 'Contact']);
  assert.deepEqual(sf.log.creates[0].fields, {
    Name: 'Ravi Kumar Verma', BillingStreet: '12 MG Road', BillingCity: 'Gurugram', BillingPostalCode: '122002', BillingStateCode: 'HR', BillingCountryCode: 'IN',
  });
  assert.deepEqual(sf.log.creates[1].fields, {
    AccountId: 'Account-1', FirstName: 'Ravi', LastName: 'Kumar Verma', MobilePhone: '+919000000001', Email: 'ravi@example.com', OtherPhone: '+919811122233',
    MailingStreet: '12 MG Road', MailingCity: 'Gurugram', MailingPostalCode: '122002', MailingStateCode: 'HR', MailingCountryCode: 'IN',
  });
});

test('saveCustomerDetails never changes an existing customer; the details go to the team as a task', async () => {
  const sf = orderOrg({ search: [AARAV] });
  const result = await createCrm({ salesforce: sf, businessHours: open, now: lateEvening }).saveCustomerDetails({
    customerName: 'Aarav Sharma', phone: '+919810000001', email: 'aarav@example.com', address: 'Flat 9, Sector 62', city: 'Noida', state: 'Uttar Pradesh', postalCode: '201309',
  });
  assert.deepEqual(result, { saved: true, newCustomer: false, name: 'Aarav Sharma', contactId: '003A' });
  assert.deepEqual(sf.log.creates.map((c) => c.sobject), ['Task']);
  assert.equal(sf.log.updates.length, 0);
  assert.deepEqual(sf.log.creates[0].fields, {
    WhoId: '003A',
    Subject: 'Customer details to update',
    Description: [
      'The caller gave these details on a voice agent call. Confirm them with the customer before changing the record.',
      'Name: Aarav Sharma',
      'Email: aarav@example.com',
      'Address: Flat 9, Sector 62, Noida, Uttar Pradesh, 201309',
    ].join('\n'),
    Status: 'Not Started',
    Priority: 'Normal',
    ActivityDate: '2026-10-15',
  });
});

test('a new address or PIN code from a customer with one open installation request is added to that request', async () => {
  const sf = fakeSalesforce({
    search: [AARAV],
    queries: {
      "Service_Type__c = 'Installation'": () => [{ Id: '500I', CaseNumber: '00001225', Service_Type__c: 'Installation', Service_Sub_Type__c: null }],
      "SELECT Description FROM Case WHERE Id = '500I'": () => [{ Description: 'Install the study table.' }],
    },
  });
  const result = await createCrm({ salesforce: sf, businessHours: open, now: lateEvening }).saveCustomerDetails({
    phone: '+919810000001', email: 'aarav@example.com', postalCode: '201309',
  });
  assert.deepEqual(result, { saved: true, newCustomer: false, name: 'Aarav Sharma', contactId: '003A', addedToRequest: '00001225' });
  assert.equal(sf.log.updates.length, 1);
  const [{ sobject, id, fields }] = sf.log.updates;
  assert.deepEqual([sobject, id], ['Case', '500I']);
  assert.match(fields.Description, /^Install the study table\.\n\n\[Update, [^\]]+\]\nThe customer gave new details for this visit/);
  assert.match(fields.Description, /\nAddress: 201309$/);
  assert.doesNotMatch(fields.Description, /aarav@example\.com/, 'only what the visit needs goes on the request');
  const [task] = sf.log.creates;
  assert.deepEqual([task.sobject, task.fields.WhoId, task.fields.WhatId], ['Task', '003A', '500I']);
});

test('with several open installation requests the new details only name them for the team', async () => {
  const sf = fakeSalesforce({
    search: [AARAV],
    queries: {
      "Service_Type__c = 'Installation'": () => [
        { Id: '500I', CaseNumber: '00001225', Service_Type__c: 'Installation', Service_Sub_Type__c: null },
        { Id: '500J', CaseNumber: '00001226', Service_Type__c: 'Installation', Service_Sub_Type__c: null },
      ],
    },
  });
  const result = await createCrm({ salesforce: sf, businessHours: open, now: lateEvening }).saveCustomerDetails({ phone: '+919810000001', address: 'Flat 9', city: 'Noida' });
  assert.equal(result.addedToRequest, undefined);
  assert.equal(sf.log.updates.length, 0);
  const [task] = sf.log.creates;
  assert.equal(task.fields.WhatId, undefined);
  assert.match(task.fields.Description, /\nOpen installation requests: 00001225, 00001226\. Ask which one the new details are for\.$/);
});

test('saveCustomerDetails refuses incomplete details before saving anything', async () => {
  const sf = orderOrg();
  const crm = createCrm({ salesforce: sf, businessHours: open });
  const base = { phone: '+919000000001', customerName: 'Ravi' };
  assert.deepEqual(await crm.saveCustomerDetails({ customerName: 'Ravi' }), { saved: false, error: 'A valid mobile number is needed.' });
  assert.deepEqual(await crm.saveCustomerDetails({ ...base, email: 'ravi at example' }), { saved: false, error: 'The email address does not look complete. Ask the customer to spell it again.' });
  assert.deepEqual(await crm.saveCustomerDetails({ ...base, alternatePhone: '12345' }), { saved: false, error: 'The other phone number is not valid. Ask for it again.' });
  assert.deepEqual(await crm.saveCustomerDetails({ ...base, postalCode: '1220' }), { saved: false, error: 'A valid six digit PIN code is needed.' });
  const needsName = { saved: false, error: "The customer's full name, first and last, is needed to save a new customer." };
  assert.deepEqual(await crm.saveCustomerDetails({ phone: '+919000000001' }), needsName);
  assert.deepEqual(await crm.saveCustomerDetails(base), needsName, 'a first name alone is not saved as a new customer');

  const known = orderOrg({ search: [AARAV] });
  assert.deepEqual(await createCrm({ salesforce: known, businessHours: open }).saveCustomerDetails({ phone: '+919810000001' }), {
    saved: false, error: 'No details were given to save. Ask what should be saved.',
  });
  assert.equal(sf.log.creates.length + known.log.creates.length, 0);
});

test('getServiceHistory reads the latest cases, closed ones included, and the logged calls', async () => {
  const sf = fakeSalesforce({
    queries: {
      'FROM Case': () => [{ CaseNumber: '00001063', Service_Type__c: 'Installation', Service_Sub_Type__c: 'Initial Installation', Status: 'New', IsClosed: false, CreatedDate: '2026-10-12T05:00:00.000+0000', ClosedDate: null }],
      'FROM Task': () => [{ CallType: 'Outbound', CallDisposition: 'delivered_ok', ActivityDate: '2026-10-13', CreatedDate: '2026-10-13T08:00:00.000+0000' }],
    },
  });
  const crm = createCrm({ salesforce: sf });
  assert.deepEqual(await crm.getServiceHistory({ accountId: '001A', contactId: '003A' }), {
    cases: [{ caseNumber: '00001063', serviceType: 'Installation', subType: 'Initial Installation', status: 'New', closed: false, createdDate: '2026-10-12T05:00:00.000+0000', closedDate: null }],
    calls: [{ direction: 'Outbound', outcome: 'delivered_ok', date: '2026-10-13' }],
  });
  assert.match(sf.log.queries[0], /FROM Case WHERE AccountId = '001A' ORDER BY CreatedDate DESC LIMIT 5$/);
  assert.match(sf.log.queries[1], /FROM Task WHERE TaskSubtype = 'Call' AND AccountId = '001A' ORDER BY CreatedDate DESC LIMIT 3$/);

  await crm.getServiceHistory({ contactId: "003'Z" });
  assert.match(sf.log.queries[2], /WHERE ContactId = '003\\'Z'/, 'a contact without an account is read by contact, escaped');
  assert.match(sf.log.queries[3], /WHERE TaskSubtype = 'Call' AND WhoId = '003\\'Z'/);
  assert.deepEqual(await crm.getServiceHistory({}), { cases: [], calls: [] });
  assert.equal(sf.log.queries.length, 4);
});

test('verifyOrder accepts the full name on the order when there is no mobile or invoice', async () => {
  const crm = createCrm({ salesforce: fakeSalesforce({ queries: ORG }), businessHours: open });
  const byName = await crm.verifyOrder('TD-ORD-1001', undefined, { customerName: 'Aarav Sharma' });
  assert.equal(byName.found, true);
  assert.equal(byName.verifiedBy, 'name');
  assert.equal(byName.contactId, '003A', 'the contact with that name');
  assert.equal((await crm.verifyOrder('TD-ORD-1001', null, { customerName: 'arav sharma' })).found, true, 'one letter off still matches');
  assert.deepEqual(await crm.verifyOrder('TD-ORD-1001', null, { customerName: 'Aarav' }), { found: false });
  assert.deepEqual(await crm.verifyOrder('TD-ORD-1001', null, { customerName: 'Demo Customer' }), { found: false });
  assert.deepEqual(await crm.verifyOrder('TD-ORD-1001', null, { customerName: 'Meera Iyer' }), { found: false });
  assert.equal((await crm.verifyOrder('TD-ORD-1001', '9810000001', { customerName: 'Meera Iyer' })).verifiedBy, 'phone');
});

test('getCaseStatus returns the names on the request', async () => {
  const sf = fakeSalesforce({
    queries: { 'FROM Case': () => [{ Id: '500A', CaseNumber: '00001063', AccountId: '001A', Account: { Name: 'Demo Customer - Aarav Sharma' }, Contact: { Name: 'Aarav Sharma' } }] },
  });
  const [request] = await createCrm({ salesforce: sf }).getCaseStatus({ caseNumber: '1063' });
  assert.equal(request.accountName, 'Demo Customer - Aarav Sharma');
  assert.equal(request.contactName, 'Aarav Sharma');
  assert.match(sf.log.queries[0], /Account\.Name, Contact\.Name/);
});

test('findCustomerByNameAndPin finds one customer by full name and a PIN on their record', async () => {
  const person = (id, first, last, accountId, mailingPin, billingPin) => ({
    Id: id, FirstName: first, LastName: last, AccountId: accountId, MailingPostalCode: mailingPin,
    Account: { Name: `Demo Customer - ${first} ${last}`, BillingPostalCode: billingPin },
  });
  const sf = fakeSalesforce({
    search: [
      person('003A', 'Aarav', 'Sharma', '001A', '110001', '110001'),
      person('003Q', 'Aarav', 'Sharma', '001Q', null, '400001'),
      person('003R', 'Rohan', 'Sharma', '001R', '201301', '201301'),
    ],
    queries: { 'FROM Order WHERE AccountId IN': (soql) => (soql.includes("ShippingPostalCode = '302012'") ? [{ AccountId: '001Q' }] : []) },
  });
  const crm = createCrm({ salesforce: sf });

  const found = await crm.findCustomerByNameAndPin('Arav Sharma', '110 001');
  assert.equal(found.status, 'found');
  assert.equal(found.contact.id, '003A');
  assert.match(sf.log.searches[0], /^FIND \{arav OR sharma\} IN NAME FIELDS RETURNING Contact\(/);
  assert.equal((await crm.findCustomerByNameAndPin('Aarav Sharma', '400001')).contact.id, '003Q', 'the account billing PIN counts');
  assert.equal((await crm.findCustomerByNameAndPin('Aarav Sharma', '302012')).contact.id, '003Q', 'so does the PIN an order was delivered to');
  assert.deepEqual(await crm.findCustomerByNameAndPin('Aarav Sharma', '560001'), { status: 'none' });
  assert.deepEqual(await crm.findCustomerByNameAndPin('Kabir Singh', '110001'), { status: 'none' });

  const searches = sf.log.searches.length;
  assert.deepEqual(await crm.findCustomerByNameAndPin('Aarav', '110001'), { status: 'invalid' });
  assert.deepEqual(await crm.findCustomerByNameAndPin('Aarav Sharma', '1100'), { status: 'invalid' });
  assert.equal(sf.log.searches.length, searches, 'nothing is searched for incomplete details');
});

test('findCustomerByNameAndPin gives nothing when two customers share the name and PIN', async () => {
  const twin = (id, accountId) => ({ Id: id, FirstName: 'Aarav', LastName: 'Sharma', AccountId: accountId, MailingPostalCode: '110001', Account: { Name: 'Aarav Sharma' } });
  const crm = createCrm({ salesforce: fakeSalesforce({ search: [twin('003A', '001A'), twin('003B', '001B')] }) });
  assert.deepEqual(await crm.findCustomerByNameAndPin('Aarav Sharma', '110001'), { status: 'ambiguous' });
});

test('requestDetails keeps what the customer reported and leaves out the address, the contact and any number', () => {
  const description = [
    '[Received outside business hours]',
    'The side panel arrived cracked.',
    'Part / component: Side organizer end panel (sticker 3)',
    'Part number: KIS-WALKY-12',
    'Quantity: 1',
    'Product: Rocco Walky Kitchen Island',
    'Order id given: TD-ORD-1001',
    'Address: 20 by 30 Bhrugupath Mansarovar',
    'Preferred slot: 2026-10-17 11 am',
    'The customer confirmed the mobile number and address on file.',
    'Contact for this request: Pradeep Kumar, on +919876543210, a number that is not on the customer record.',
    'Call me on 98765 43210 or at a@b.com.',
    'Captured by the AI voice agent.',
  ].join('\r\n');
  assert.deepEqual(requestDetails(description), {
    issue: 'The side panel arrived cracked. Call me on or at',
    part: 'Side organizer end panel (sticker 3)',
    partNumber: 'KIS-WALKY-12',
    quantity: '1',
    product: 'Rocco Walky Kitchen Island',
    preferredSlot: '2026-10-17 11 am',
  });
  assert.equal(requestDetails('Reason: wants a call back about the delivery').issue, 'wants a call back about the delivery');
  assert.deepEqual(requestDetails(null), { issue: null, part: null, partNumber: null, quantity: null, product: null, preferredSlot: null });
});
