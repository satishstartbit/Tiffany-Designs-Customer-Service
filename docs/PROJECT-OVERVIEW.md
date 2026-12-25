# Tiffany Designs Customer Service: project overview for developers

This document explains what the project does, which services it uses, and what happens, step by step, for each action a customer or staff member takes. Section 12 is a short prompt you can paste into an AI coding assistant (or hand to a new developer) as starting context.

For full details, see [README.md](../README.md) (API, deploys, invoice uploads, delivery calls), [sarvam/README.md](../sarvam/README.md) (agent tools and variables), [sarvam/agent-prompt.md](../sarvam/agent-prompt.md) (the voice agent's instructions) and [CLAUDE.md](../CLAUDE.md) (project rules).

---

## 1. What the project is

Tiffany Designs sells home furniture (study tables, wardrobes, beds, kitchen islands) online, in showrooms and on Amazon, Flipkart and FirstCry. This project is its **AI customer service**:

- a **voice agent** (Sarvam AI) that answers phone calls and website calls in Hindi, English and other Indian languages, and makes outbound calls after deliveries;
- a **Node.js server** that holds all the business logic: it checks who the caller is, finds and verifies orders, and creates cases, orders and call logs in **Salesforce**;
- a **Next.js website**: a staff service console, plus the public customer care page with a call widget, a text chat, and an invoice upload page.

The agent registers requests (installation, damage, missing parts, replacement, return, callback, general queries) and places phone orders. People on the Tiffany team handle every request afterwards: the agent never confirms appointments, refunds or prices.

## 2. Architecture

```
                         ┌──────────────────────────── Sarvam AI (voice agent "Tiffany") ───────────────────────────┐
 Customer phone ──────►  │  Phone line +917965481270 (deployment)   │  Web call widget   │  Instant outbound calls   │
                         │  STT → LLM (agent-prompt.md) → TTS       │                    │  (delivery check, callback)│
                         └──────────────┬───────────────────────────┴─────────┬──────────┴──────────────┬────────────┘
                                        │ API tools (x-agent-secret)          │ webhooks after the call │
                                        ▼                                     ▼                         │
 ┌───────────────── Node server (Express 5, Render, src/) ──────────────────────────────────────────────┐ │
 │ /api/agent/*   voice agent tools (also used by the website chat)                                     │◄┘
 │ /api/webhooks/sarvam   call log Task + fallback case       /sarvam/call-finished   call tracing      │
 │ /cron/run      delivery check calls (cron-job.org, every 15 min)                                     │
 │ /api/calls, /api/orders, /api/cron/jobs   callbacks, follow-up jobs, scheduler                       │
 │ /api/admin/*   staff console data        /api/chat/*   website text chat (Groq)                      │
 │ /api/invoice-uploads   public invoice upload (OCR with OpenAI or Groq)                               │
 │ /api/sarvam/.../url    signed web call link                                                          │
 └───────┬──────────────────────┬───────────────────────┬────────────────────┬──────────────────────────┘
         │ REST data API only   │                       │                    │
         ▼                      ▼                       ▼                    ▼
   Salesforce org        Upstash Redis           WhatsApp integration    LangSmith (traces, masked)
   (Orders, Cases,       (jobs, rate limits)     (invoice upload link)
    Contacts, Tasks…)

 Next.js site (web/, Vercel) ──► Node server, with NODE_API_KEY on the server side only
   /            staff console (sign-in)
   /support     public care page: call widget, text chat (SUPPORT_CHAT=on), service hours
   /invoice     public invoice upload page (link sent on WhatsApp)

 Salesforce Experience site ──► LWC "tiffanyVoiceCall" → Apex → Node /api/calls/request → agent calls the customer
```

## 3. Tech stack and where each piece runs

| Piece | Technology | Runs on | Code |
| --- | --- | --- | --- |
| Voice agent | Sarvam AI Samvaad (speech recognition, LLM, speech), with API tools and webhooks | Sarvam cloud | [sarvam/](../sarvam/) (prompt and tool list kept in sync with Sarvam) |
| Business logic server | Node 22, Express 5, CommonJS | Render (from the `stage` branch). Vercel also works ([api/index.js](../api/index.js)) | [src/](../src/) |
| CRM | Salesforce, standard REST data API (SOQL, SOSL, describe, create, update, composite). **No Apex calls from Node** | Salesforce org | [src/salesforce.js](../src/salesforce.js), [src/crm/](../src/crm/) |
| Website | Next.js (App Router) | Vercel, Root Directory `web` | [web/](../web/) |
| Website text chat | Groq models (`openai/gpt-oss-120b`, then fallbacks), free plan with 8,000 tokens a minute per model | Node server | [src/chat/](../src/chat/), [sarvam/chat-prompt.md](../sarvam/chat-prompt.md) |
| Invoice reading (OCR) | OpenAI vision model (`gpt-4.1-mini`), else a Groq vision model; PDFs opened with `pdfjs-dist` | Node server | [src/invoiceReader.js](../src/invoiceReader.js), [src/pdfPages.js](../src/pdfPages.js) |
| WhatsApp message | Startbit WhatsApp integration, event `invoice_upload_requested` | external | [src/whatsapp.js](../src/whatsapp.js), [src/invoiceLinks.js](../src/invoiceLinks.js) |
| Job store and rate limits | Upstash Redis (falls back to `data/jobs.json` locally) | Upstash | [src/redis.js](../src/redis.js), [src/scheduler.js](../src/scheduler.js), [src/rateLimit.js](../src/rateLimit.js) |
| Scheduled triggers | cron-job.org calls `/cron/run` every 15 minutes; the in-process timer (30 s) or `/api/cron/jobs` places follow-up jobs | external, Node | [src/routes/cron.js](../src/routes/cron.js), [src/deliveryCalls.js](../src/deliveryCalls.js) |
| Call tracing | Local log files plus LangSmith; masks phone numbers, emails and addresses | Node server | [voice-agent-logger.cjs](../voice-agent-logger.cjs) |
| Salesforce "Call me" panel | LWC, Apex controller, Named Credential `Tiffany_Voice_API` | Salesforce | [salesforce/force-app](../salesforce/force-app) |

## 4. Repository map

| Path | What is there |
| --- | --- |
| `src/index.js`, `src/server.js`, `src/app.js` | Start-up, wiring (`buildServer`) and the Express routes |
| `src/config.js` | Every environment variable |
| `src/routes/agentTools.js` | All voice agent tools (`/api/agent/*`); the biggest file |
| `src/rules.js` | Phone and PIN normalisation, spoken digits (`digitsSaid`), name matching, issue types, last-four check (`numberToConfirm`) |
| `src/crm/crm.js` | Salesforce operations the agent needs: contacts by phone (cached 2 minutes), orders, order confirmation (`confirmOrderNumber`), cases (`createServiceCase`), phone orders, call log Tasks |
| `src/crm/console.js`, `customers.js`, `productGuides.js` | Staff console reads and the allowed edits (`ORDER_EDITS`, `CUSTOMER_EDITS`, `GUIDE_FIELDS`) |
| `src/crm/invoiceUploads.js`, `src/invoiceLinks.js`, `src/invoiceReader.js` | Invoice upload link, OCR, matching or adding the order |
| `src/crm/deliveredOrders.js`, `src/deliveryCalls.js` | Which delivered orders get a check call, and placing those calls |
| `src/callFlows.js`, `src/scheduler.js` | Outbound call jobs (delivery follow-up, callback, service update) and their store |
| `src/installationSlots.js`, `src/dates.js` | Installation day and time rules, spoken date parsing in IST |
| `src/crm/businessHours.js` | Service hours and holidays from Salesforce |
| `src/chat/` | Website text chat: Groq client, tool bridge, conversation loop |
| `src/sarvam.js` | Sarvam API client: instant outbound calls, web call links, interaction traces |
| `voice-agent-logger.cjs` | Call tracing (log files and LangSmith) |
| `sarvam/agent-prompt.md`, `sarvam/tools.json` | Voice agent instructions and tool definitions (the copy of what is on Sarvam) |
| `sarvam/chat-prompt.md` | Website chat instructions (mirrors the voice rules) |
| `web/` | Next.js site: `app/(console)/` staff pages, `app/support`, `app/invoice`, `app/api/*` routes, `lib/` server helpers |
| `salesforce/force-app` | LWC call panel, Apex, credential, permission set (deploy with `npm run deploy:salesforce`) |
| `test/` | Node test runner suites, no network calls (`npm test`) |
| `.claude/hooks/sarvam-agent-guard.js` | Blocks Sarvam changes to any agent other than Tiffany's |

## 5. Flows: what happens on each action

### 5.1 A customer calls the Tiffany phone number (inbound)

1. The customer dials **+917965481270**. The Sarvam deployment on this line answers with the Tiffany agent (`SARVAM_AGENT_ID`).
2. Before the greeting, Sarvam runs the on-start tool **`identify_caller`**, which calls `POST /api/agent/call-start` with the caller's number.
3. The server looks up the number in Salesforce: the Contact, every Account the number is on, and their orders and open requests. It has a budget of `CALL_START_BUDGET_MS` (2000 ms); anything slower is skipped and the agent looks the caller up later with `find_customer`.
4. The server answers with agent variables:
   - `customer_phone`: the number of the call, so the agent never asks for it;
   - `customer_name`: the first name;
   - `opening_line`: "नमस्ते Satish जी, …" for a known caller, else the default welcome;
   - `caller_details`: a short text of what is on record (name, orders, open requests).
5. The agent speaks `{{opening_line}}`. From then on it follows the phases in `agent-prompt.md`:

   | The customer wants… | Agent phase | Tools it calls |
   | --- | --- | --- |
   | where an order is | Phase 5 | `find_order` |
   | an installation, or to move one | Phase 6 | `find_order`, `get_installation_address`, `resolve_date` (day, then time), `check_service_area`, `book_installation` |
   | to report damage, or a missing or wrong part | Phase 7 | `get_product_guide` (with `item`), `find_parts`, `find_order`, `get_details_on_file`, `register_service_request` |
   | a replacement, a return, or to ask a general question | Phase 8 | `register_service_request` |
   | the status of a request, or earlier calls | Phase 9 | `check_request_status`, `get_service_history` |
   | to talk to a person, or is upset | Phase 10 | `request_human_callback`, `check_service_hours` |
   | to buy something, or a price | Phase 12 | `find_products`, `place_order` |
   | to save an email, address or other number | Phase 13 | `save_customer_details` |
   | (no order found) | Phase 15 | `send_invoice_upload_link`, `check_invoice_upload` |
   | help assembling it themselves | Phase 16 | `get_product_guide` (`purpose: assembly`) |

   Whenever the customer says a PIN code or mobile number, the agent first calls `check_number` and reads back what it answers.
6. Each tool is an HTTPS POST to the Node server with the `x-agent-secret` header. The server does the Salesforce work and answers with JSON plus a `message`, which tells the agent in plain words what to say or ask next.
7. The agent ends the call with Sarvam's built-in `end_interaction`.
8. **After the call**, Sarvam sends two webhooks:
   - `POST /api/webhooks/sarvam?token=…` ([src/routes/webhooks.js](../src/routes/webhooks.js)):
     - logs the call as a Salesforce **Task**: outcome, summary, transcript, recording, and `CallObject` set to the interaction id;
     - links the Task to the contact and to the case or order created on the call (found in Salesforce by time, not taken from the agent's variables);
     - saves the customer's language;
     - creates a **fallback case** when the agent detected an issue but could not register one.
   - `POST /sarvam/call-finished` (signed with `SARVAM_WEBHOOK_SECRET`): call tracing only (see 5.14).

### 5.2 A customer calls from the website (`/support` call widget)

1. The customer opens `/support` and types a 10-digit Indian mobile number. The Start call button stays dimmed until the number is valid.
2. The browser asks the site's own route `web/app/api/sarvam/.../url/route.js` (logic in `web/lib/webSession.js`) for a call link. The number goes in the `X-Caller-Phone` header.
3. That route:
   - checks the limits: 5 calls per visitor per 10 minutes and 20 a day; 30 an hour and 200 a day overall;
   - gets a **signed call URL** from Sarvam with `SARVAM_API_KEY`, which stays on the server;
   - looks up only the customer's **first name** through `GET /api/admin/caller`.
4. The widget starts the call with `customer_phone` and `customer_name` in the agent variables ([web/lib/caller.js](../web/lib/caller.js)). From here the call runs exactly as in 5.1.

### 5.3 A customer chats by text on the website (`SUPPORT_CHAT=on`)

1. On `/support` the widget panel offers **Call** and **Chat** under the mobile number field.
2. A chat goes through the site's `/api/chat` route ([web/lib/chatSession.js](../web/lib/chatSession.js)). Each new chat counts against the same web call limits. That route forwards it to the Node server: `POST /api/chat/sessions`, then `POST /api/chat/sessions/:id/messages`.
3. Sarvam has no text chat for a voice agent, so the Node server runs the chat itself ([src/chat/chatAgent.js](../src/chat/chatAgent.js)):
   - a **Groq** model with `sarvam/chat-prompt.md`;
   - the **same tools** as the voice agent, called through `/api/agent`, so every check is the same;
   - if a model is at its per-minute limit, the next model in the list is used.
4. The chat starts like a website call: the number goes through `/call-start` and the greeting is the call's opening line. Requests made in a chat have `Origin = Web`.

### 5.4 A visitor asks for a call back from the Salesforce Experience site ("Call me" panel)

1. The LWC `tiffanyVoiceCall` takes the number and a consent tick.
2. The Apex controller `TiffanyVoiceCallController` calls `POST /api/calls/request` through the Named Credential `Tiffany_Voice_API`. Its key, `SITE_CALL_API_KEY`, can only request calls.
3. The Node server checks the rate limits per number and overall. It then asks Sarvam for an **instant outbound call** with `call_reason = callback_request`, and the customer's phone rings at once.
4. After the call, the webhook in 5.1 step 8 logs it.

### 5.5 Delivery check calls (automatic, after delivery)

1. **cron-job.org** calls `GET /cron/run` on Render every 15 minutes. `?dryRun=true` lists who would be called and calls nobody.
2. [src/crm/deliveredOrders.js](../src/crm/deliveredOrders.js) picks the orders. An order is called only when all of these hold:
   - `Delivery_Status__c = Delivered`, delivered today in India (or yesterday when marked today);
   - the customer has an Indian mobile number;
   - it was not called before (no "AI delivery check call" Task);
   - it has no open installation, damage or replacement request;
   - it was not added from an uploaded invoice.
3. [src/deliveryCalls.js](../src/deliveryCalls.js) places up to `DELIVERY_CALLS_PER_RUN` (20) calls at the same time, one per mobile number, through Sarvam Instant Outbound. Each call carries these variables:
   - `call_reason = delivery_check`;
   - `customer_name`, `order_number`, `product_name`, `delivery_date`, `delivery_city`;
   - `opening_line`;
   - optionally `more_orders`, when `DELIVERY_CALLS_ORDERS_PER_CALL` is above 1.
4. Once Sarvam accepts a call, a completed Task "AI delivery check call" is saved on each order, so later runs skip it.
5. On the call (Phase 1), the agent:
   - confirms it is speaking to the right person;
   - says which order was delivered on which date;
   - asks whether every part arrived in good condition;
   - then offers an installation (Phase 6) or assembly help (Phase 16), or registers the damage (Phase 7).

   Calls can be limited to service hours with `DELIVERY_CALLS_SERVICE_HOURS_ONLY=true`.

### 5.6 Other outbound calls: follow-up, callback and service update jobs

- `POST /api/orders/delivered` (a Salesforce flow can call it) schedules a `delivery_followup` call 1 hour after delivery (`FOLLOWUP_DELAY_MINUTES`).
- `POST /api/calls/notify` schedules a `service_update` call when a case is registered, an appointment is scheduled, or a replacement is dispatched. It is off until `SARVAM_NOTIFY_CAMPAIGN_ID` is set.
- The jobs live in Redis (or `data/jobs.json` locally). They are placed by the scheduler's 30-second timer, or by `GET /api/cron/jobs` with `CRON_SECRET`. See [src/callFlows.js](../src/callFlows.js) and [src/scheduler.js](../src/scheduler.js).

### 5.7 Finding and verifying an order (`find_order`, the core security rule)

1. The agent passes what the customer said:
   - `order_id` (TD-ORD-…, ORD-…), `order_number` (digits) or `invoice_number` (INV-…);
   - or nothing, with phone left empty, for the number of the call;
   - or a full name with a PIN code.

   Customers often say only the last digits; the server matches those as well.
2. The server finds the order. It gives the order's products and delivery status **only when a number from the call is a mobile on the order's customer record** (`confirmOrderNumber` in `src/crm/crm.js`). That number can be:
   - the caller's own number (`caller_phone`);
   - the number the caller says the order was placed with (`order_phone`).
3. Until then, the answer only says an order matches, and tells the agent to ask which number the order was placed with. Addresses and full phone numbers are never returned.
4. A confirmed order is written to the `confirmed_order` agent variable, which the prompt shows for the rest of the call, so the agent never looks it up again.
5. A number can be on several customer records. The server searches every record the number is on and lists the orders when there are several. A name passed with the lookup helps pick the right record:
   - a first name alone is enough;
   - a name in another script than the record (English vs Hindi) does not hide the orders;
   - a clearly different name in the same script gets "under another name".

### 5.8 Installation request

1. Needs a confirmed order with a mobile number and a delivery address. Without them, the invoice link flow (5.10) starts.
2. `get_installation_address`: the city and PIN code of the delivery address and the last four digits of the mobile. The agent asks: at this address or somewhere else?
3. `resolve_date` is called twice: once for the day the customer says ("kal", "Saturday", "17/10"), then again with the time. The server does all date arithmetic in IST. It accepts only **Monday to Saturday, 10 am to 6 pm, still ahead** ([src/installationSlots.js](../src/installationSlots.js)).
4. The agent reads back the day, time, place and the last four digits of the mobile, and waits for a yes.
5. `book_installation` creates the Salesforce Case. If an installation request is already open on the order, the server **updates** that one instead of opening a second (a reschedule moves the slot). The routing flow `Case_Service_Routing` then sets the queue: Delhi NCR goes to the internal team, everywhere else to service partners.

### 5.9 Damage, defects, missing or wrong parts

1. The agent starts with the parts. `get_product_guide` returns every part with its **sticker number**, quantity and part number, the hardware by letter, and the product's rules. The guides are `Product_Guide__c` records, only Published ones.
2. On long calls, earlier tool answers drop out of what the model sees. So each part detail is fetched again with `item` set to one sticker number, letter, box or name, never given from memory.
3. For each affected part, the agent asks:
   - how many arrived and how many are damaged;
   - what is wrong;
   - whether the damage was there when the box was opened (`delivery_damage`) or happened later (`damaged`).
4. Then it finds the order (5.7), settles the contact number, reads everything back, and calls `register_service_request` once. The first part goes in `Damaged_Component__c`; every part is listed in the description.

### 5.10 No order found: WhatsApp invoice upload

1. After two failed lookups, or when the order has no mobile number or delivery address, the agent offers a WhatsApp link.
2. `send_invoice_upload_link` saves an open Task "Invoice upload link sent on WhatsApp to +91…". It then posts the event `invoice_upload_requested` to the WhatsApp integration, with only the phone number and the name. One number gets at most 3 links a day.
3. The customer opens `/invoice` (the same address for everyone) and uploads a photo or PDF. The page sends only the file, through its own route, to `POST /api/invoice-uploads`. That endpoint is public and rate-limited: 10 an hour and 20 a day per visitor, 30 an hour and 150 a day overall.
4. The server reads the invoice with OCR and accepts only invoices **sold by Tiffany Designs Private Limited**. It then:
   - **matches** an order by invoice number, by the phone on the invoice, or by order number or order id, and updates that order from the invoice, recording every change in a Task;
   - or **adds** a new order. This needs the invoice number printed, every product an active catalog product, and none of the invoice number, order number or order id already on several orders. The order is created Draft with its products, then activated and marked Delivered on the day of the upload;
   - or hands the invoice to the service team on a case.

   The page never shows any Salesforce data.
5. When the customer says it is uploaded, on the same call or a later one, the agent calls `check_invoice_upload`. That gives the order id. The agent then confirms the order with `find_order` and carries on from where it stopped.

### 5.11 Phone orders

1. `find_products` lists products from the standard price book: active entries whose product code starts with `TD-`.
2. The agent then collects the quantity, the full name, the delivery address one part at a time, and the last four digits of the mobile.
3. `place_order` creates the Order as Draft and adds its lines in one composite call. It then activates the order and marks it Delivered today. The sales team calls the customer to confirm price, delivery and payment. Nothing is paid on the call.

### 5.12 Callback, status, history, hours, area, customer details

| Tool | What it does |
| --- | --- |
| `request_human_callback` | Escalated Case for a call back (there is no live transfer) |
| `check_request_status` | The caller's own cases, the latest `Service_Visit__c` (technician, schedule) and `Replacement_Shipment__c` |
| `get_service_history` | The latest 5 requests and the last 3 logged calls |
| `check_service_hours` | Whether the team is working now (Mon to Sat, 9 am to 6 pm IST, plus Salesforce `Holiday` records) |
| `check_service_area` | Delhi NCR or service partner, from `Service_Region__mdt` |
| `save_customer_details` | A new caller gets an Account and Contact. For an existing customer, a Task asks the team to update the record (nothing is overwritten) |

### 5.13 Staff service console (`web/`, behind a sign-in)

1. Staff sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`. The session is a signed cookie (`SESSION_SECRET`) that lasts 12 hours.
2. The pages are: dashboard, products, orders, customers, cases, requests, field service, activity, voice agent and search. They read Salesforce live through the Node server's `/api/admin/*`. The site's server sends `NODE_API_KEY`; no browser ever holds it.
3. Staff can edit only these:
   - order fields in `ORDER_EDITS`;
   - customer fields in `CUSTOMER_EDITS` (mobiles saved in +91 form; a number another customer already has is refused);
   - product guide fields in `GUIDE_FIELDS`.

   Each value is checked against the org's describe, and each save leaves a completed Task naming the editor (`X-Console-User`).

### 5.14 Call tracing (for debugging calls)

1. `voice-agent-logger.cjs` records, for each call:
   - every `/api/agent` request with its answer and timing (keyed by the `X-Interaction-Id` header);
   - every Salesforce call made for that request.
2. After the call, `/sarvam/call-finished` (HMAC-SHA256 signature, at most 5 minutes old) adds:
   - the conversation and the final variables;
   - Sarvam's own turn-by-turn trace, fetched 2, 10 and 30 seconds later: words heard, LLM replies, tool calls with their arguments, tool answers, post-call analysis.
3. Everything is **masked** before it is written (phone numbers down to their last four digits, emails, addresses, secrets). It goes to `logs/voice-agent-<date>.log` and, with `LANGSMITH_API_KEY`, to LangSmith as one trace per call.
4. LangSmith is never awaited inside a request, and its errors never reach the agent.
5. To read it: `node voice-agent-logger.cjs` lists the last calls, and `node voice-agent-logger.cjs <interaction id>` shows one.

## 6. Voice agent tools (all `POST /api/agent/*`, header `x-agent-secret`)

| Tool | Endpoint | Purpose |
| --- | --- | --- |
| `identify_caller` (on start, not called by the model) | `/call-start` | Caller lookup before the greeting; sets `customer_phone`, `customer_name`, `opening_line`, `caller_details` |
| `check_number` | `/check-number` | Reads a spoken PIN or mobile ("30 20 20", "double five"), counts the digits, gives the digits to read back |
| `find_customer` | `/customer-lookup` | Customer, recent orders, open requests by mobile; or by full name and PIN code |
| `find_order` | `/order-lookup` | Find and confirm an order (see 5.7) |
| `get_details_on_file` | `/details-on-file` | Last four digits of the mobile, and the city, state and PIN on file |
| `get_installation_address` | `/installation-address` | Where to install and which mobile to use |
| `resolve_date` | `/resolve-date` | Spoken day and time into a valid installation slot |
| `book_installation` | `/installation` | Installation or reschedule Case |
| `get_product_guide` | `/product-guide` | Parts with sticker numbers, hardware, assembly steps; `item` for one detail |
| `find_parts` | `/part-lookup` | Parts (`Product_Component__c`) when there is no guide |
| `register_service_request` | `/cases` | Damage, missing or wrong part, replacement, return and general Cases (14 issue types) |
| `request_human_callback` | `/escalate` | Escalated callback Case |
| `check_request_status` | `/case-status` | Status of the caller's requests |
| `get_service_history` | `/history` | Past requests and calls |
| `check_service_hours` | `/service-hours` | Team working now or not |
| `check_service_area` | `/service-area` | Delhi NCR team or service partner |
| `find_products` | `/products` | Catalog and list prices |
| `place_order` | `/orders` | Phone order |
| `save_customer_details` | `/customer` | New customer, or an update Task for an existing one |
| `send_invoice_upload_link` | `/invoice-upload-link` | WhatsApp invoice upload link |
| `check_invoice_upload` | `/invoice-upload-status` | What came of the upload |

Built into Sarvam: `end_interaction` ends the call.

## 7. Agent variables the prompt shows

| Variable | Set by | Meaning |
| --- | --- | --- |
| `call_reason` | server or default | `inbound`, `delivery_followup`, `delivery_check`, `callback_request`, `service_update` |
| `customer_phone` | call start, widget, outbound call | The number of this call; the agent never asks for it |
| `customer_name` | same | First name |
| `opening_line` | call start, widget, outbound call | The greeting (always set by the server, since Sarvam ignores greeting overrides) |
| `caller_details` | call start, `find_customer` | What is on record for the number |
| `confirmed_order` | `find_order` | The order confirmed on this call |
| `order_phone` | `find_order` | The number that confirmed the order |
| `order_number`, `product_name`, `delivery_date`, `delivery_city`, `more_orders` | delivery calls | What the outbound call is about |
| `notice_details` | service update calls | The update text |
| `issue_type`, `call_outcome`, `call_summary`, `case_number`, `preferred_language`, … | Sarvam post-call analysis | Read by the webhook for the call log and the fallback case |

## 8. Rules that shape the code (do not break these)

1. **Verification before details.** Order details are given, and anything is registered for an order, only once a number from the call is a mobile on that order's customer record. Addresses and full phone numbers never leave the server; the agent only hears the last four digits.
2. **The model never counts digits.** Spoken numbers go to `check_number`, and every tool re-reads and checks them on the server (`digitsSaid` in `src/rules.js`, `saidNumberProblem` in `src/routes/agentTools.js`).
3. **The model never does date arithmetic.** Every day and time goes through `resolve_date`.
4. **The last four digits are confirmed before saving.** A request, order or customer detail is saved on a mobile only after the caller confirms its last four digits (`contact_number_ending`, `numberToConfirm`). "Use my current number" becomes `use_calling_number: true`, and the server fills in the number of the call.
5. **One open request of each kind per order.** A request of the same kind as an open one updates that one (`createServiceCase` in `src/crm/crm.js`).
6. **No customer is saved without a full name** (first and last). Name matching allows one letter off per word, for speech recognition errors.
7. **Contact cache.** Contacts found for a phone are cached for 2 minutes. Any code that creates or changes a Contact must call `crm.forgetContacts()`.
8. **The token budget is tight.** The prompt and tool definitions sit close to the model's limit. On overflow, the customer's words are dropped and the agent repeats its greeting. So keep tool descriptions short, put each instruction in the prompt once, and test a long tool answer in a chat before committing.
9. **The agent prompt style is required by Sarvam:** third person, no quotes, `call tool:name`.
10. **Keep these in sync:**
    - `sarvam/agent-prompt.md` and `sarvam/tools.json` with what is on Sarvam;
    - `chat-prompt.md` with `agent-prompt.md`;
    - `web/lib/webSession.js` and `web/lib/limits.js` with `src/routes/webCalls.js` and `src/rateLimit.js`;
    - the voice rules with the org's Apex intake (`ServiceIntakeService`, used by the site's Agentforce chat) when the verification or case rules change.

## 9. Security and keys

| Key | Who sends it | Protects |
| --- | --- | --- |
| `AGENT_TOOL_SECRET` (`x-agent-secret`) | Sarvam tools, the chat bridge | `/api/agent/*` |
| `INTERNAL_API_KEY` (`x-api-key`) | Next.js server (`NODE_API_KEY`), Salesforce flows | `/api/admin`, `/api/chat`, `/api/orders`, `/api/calls/notify`, `/api/jobs` |
| `SITE_CALL_API_KEY` | Salesforce `Tiffany_Voice_API` credential | Only `/api/calls/request` |
| `SARVAM_WEBHOOK_TOKEN` (query) | Sarvam call-end webhook | `/api/webhooks/sarvam` |
| `SARVAM_WEBHOOK_SECRET` (HMAC) | Sarvam signed webhook | `/sarvam/call-finished` |
| `CRON_SECRET` (Bearer) | Vercel Cron or an external scheduler | `/api/cron/jobs` |
| `SARVAM_API_KEY` | Node server and the Next.js server only | Sarvam API (calls, web call links, traces) |
| `GROQ_API_KEY`, `OPENAI_API_KEY`, `WHATSAPP_API_KEY`, `LANGSMITH_API_KEY` | Node server | Chat and OCR, WhatsApp, tracing |

Public endpoints have server-side limits instead of keys: `/support` call links and chats, `/invoice` uploads, `/cron/run` (at most one run a second, and it only calls customers who are due a call). Keys live only in server environments (`.env`, `web/.env.local`, Render and Vercel variables), never in browser code or `NEXT_PUBLIC_` variables.

## 10. Run, test and deploy

```bash
npm install
npm run dev                 # Node server on PORT (8081)
npm test                    # all suites, no network calls
cd web && npm install && npm run dev   # website on http://localhost:3000 (needs web/.env.local)
npm run deploy:salesforce   # deploy salesforce/force-app, validate and run Apex tests
node voice-agent-logger.cjs [interaction id]   # read call traces
node scripts/test-call-trace.js [--id <interaction id>]   # send a fake traced call to a running server
```

- **Node server:** Render, built from the `stage` branch. A push to `stage` deploys. Render is kept awake, and `CALL_START_BUDGET_MS=2000`. Set `SARVAM_APP_VERSION` to the committed agent version that outbound calls should use.
- **Website:** Vercel, Root Directory `web`.
- **Sarvam:** the prompt and tools are edited as a draft. They are live only after the draft is committed, as a new app version, from the Sarvam dashboard.
- **Do not** call `/cron/run` without `?dryRun=true` while testing: it places real calls.

## 11. Boundaries and known gaps

- **Sarvam:** work only on the Tiffany agent (`SARVAM_AGENT_ID` in `.env`). Note that `CLAUDE.md` and the README name the older id `Tiffany-Des-0db8e21d-e099`. Knowledge bases, secrets, campaigns and telephony are shared across the workspace. `+917965851546` belongs to another agent: never deploy or campaign Tiffany on it.
- **Salesforce:** never change `Tiffany_Agent_API`, `AgentChatController` or `tiffanyChat`; they belong to the site's Agentforce chat. The Node server must not call Apex.
- **Gaps:**
  - No holidays are set up in Salesforce yet.
  - There is no live transfer to a person, only callbacks.
  - Phone orders are activated before the sales team confirms them.
  - `/cron/run` has no key.
  - The Sarvam API tools do not send the `X-Interaction-Id` header yet, so tool requests are not tied to a call in LangSmith.

## 12. Prompt to hand to a developer or an AI coding assistant

```text
You are working on "Tiffany Designs Customer Service", an AI customer service system for a furniture brand in India.

System:
- A Sarvam AI voice agent ("Tiffany", id in SARVAM_AGENT_ID) answers inbound calls on +917965481270, calls from the
  website widget (/support), and makes outbound calls (delivery checks every 15 min via /cron/run, callbacks, follow-ups).
  Its instructions are sarvam/agent-prompt.md and its tools are sarvam/tools.json.
- Every agent tool is an HTTPS POST to a Node 22 / Express 5 server (src/, deployed on Render from the `stage` branch) at
  /api/agent/*, with the x-agent-secret header. The server holds all business logic and talks to Salesforce only through
  the standard REST data API (never Apex): it finds callers and orders, verifies them, and creates Cases, Orders,
  Contacts and call log Tasks.
- At call start, /api/agent/call-start looks up the caller within 2 s and sets the agent variables customer_phone,
  customer_name, opening_line and caller_details. After the call, the webhook /api/webhooks/sarvam logs a Task and creates
  a fallback case. The signed /sarvam/call-finished webhook feeds call tracing (voice-agent-logger.cjs: masked log files
  plus LangSmith).
- A Next.js site (web/, Vercel) has a staff console (sign-in, reads and limited edits via /api/admin with NODE_API_KEY on
  the server only), the public /support page (call widget, optional Groq text chat that uses the same agent tools), and the
  public /invoice upload page (WhatsApp link; OCR with OpenAI or Groq; matches or adds the order in Salesforce).
- A Salesforce LWC "Call me" panel calls /api/calls/request through Apex and the Tiffany_Voice_API credential.

Rules you must keep:
1. Give order details, or register anything for an order, only when a number from the call (the caller's, or order_phone)
   is a mobile on the order's customer record. Never return addresses or full phone numbers, only the last four digits.
2. The LLM never counts digits or does date arithmetic: check_number and resolve_date do it on the server, and every
   tool re-checks spoken numbers (digitsSaid, saidNumberProblem).
3. Save nothing on a mobile until the caller confirms its last four digits (contact_number_ending). use_calling_number
   means the number of the call, filled in by the server.
4. One open installation, damage or replacement request of each kind per order: the same kind updates the open one.
5. Installation slots only Monday to Saturday, 10 am to 6 pm IST, still ahead. No customer is saved without a full name.
6. Call crm.forgetContacts() after creating or changing a Contact (contacts are cached for 2 minutes).
7. Keep the prompt and tool descriptions short (the token budget is tight). Agent prompt style: third person, no quotes,
   "call tool:name". Keep chat-prompt.md in step with agent-prompt.md, and sarvam/*.md / tools.json in step with Sarvam.
8. Keys only in server environments, never in browser code or NEXT_PUBLIC_ variables. Public routes need server-side limits.
9. Touch only the Tiffany Sarvam agent. Never change Tiffany_Agent_API, AgentChatController or tiffanyChat in Salesforce.
   Never use +917965851546 for Tiffany. Never call /cron/run without ?dryRun=true while testing (it places real calls).
10. Run `npm test` (no network) before handing over. Do not commit or push without the owner's approval: a push to
    `stage` deploys to Render.

Read first: CLAUDE.md, README.md, sarvam/README.md, sarvam/agent-prompt.md, docs/PROJECT-OVERVIEW.md.
The main code is src/routes/agentTools.js, src/crm/crm.js and src/rules.js.
```
