const { cleanApiKey } = require('./sarvam');
const { invoiceReaderSettings } = require('./invoiceReader');

const env = process.env;

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

// Vercel sets VERCEL_PROJECT_PRODUCTION_URL (host only) on every deployment.
const vercelUrl = env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : '';

module.exports = {
  port: int(env.PORT, 8081),
  serverless: Boolean(env.VERCEL),
  publicBaseUrl: (env.PUBLIC_BASE_URL || vercelUrl).replace(/\/+$/, ''),
  internalApiKey: env.INTERNAL_API_KEY || '',
  cronSecret: env.CRON_SECRET || '',
  // Narrow key for the website "call me" panel: it can only request a callback.
  siteCallApiKey: env.SITE_CALL_API_KEY || '',
  agentToolSecret: env.AGENT_TOOL_SECRET || '',
  // How long the caller lookup at call start may take (ms); the agent's greeting waits for it, and Sarvam gives up on
  // the lookup (identify_caller) after 3 seconds.
  callStartBudgetMs: int(env.CALL_START_BUDGET_MS, 2000),
  webhookToken: env.SARVAM_WEBHOOK_TOKEN || '',

  sarvam: {
    baseUrl: (env.SARVAM_APPS_BASE_URL || 'https://apps.sarvam.ai').replace(/\/+$/, ''),
    apiKey: cleanApiKey(env.SARVAM_API_KEY),
    orgId: env.SARVAM_ORG_ID || '',
    workspaceId: env.SARVAM_WORKSPACE_ID || '',
    agentId: env.SARVAM_APP_ID || env.SARVAM_AGENT_ID || '',
    appVersion: int(env.SARVAM_APP_VERSION, 0),
    connectionId: env.SARVAM_CONNECTION_ID || '',
    agentPhone: env.SARVAM_AGENT_PHONE || '',
    followUpCampaignId: env.SARVAM_FOLLOWUP_CAMPAIGN_ID || '',
    callbackCampaignId: env.SARVAM_CALLBACK_CAMPAIGN_ID || env.SARVAM_FOLLOWUP_CAMPAIGN_ID || '',
    // Notification calls (module 13) stay off until a campaign is configured for them.
    notifyCampaignId: env.SARVAM_NOTIFY_CAMPAIGN_ID || '',
  },

  callbacks: {
    // "registered" only calls numbers that belong to a Salesforce contact; "any" calls any Indian mobile.
    allowedNumbers: env.CALLBACK_ALLOWED_NUMBERS === 'registered' ? 'registered' : 'any',
    maxPerHour: int(env.CALLBACK_MAX_PER_HOUR, 20),
    maxPerDay: int(env.CALLBACK_MAX_PER_DAY, 100),
  },

  // Browser calls started from the website widget, across all visitors.
  webCalls: {
    maxPerHour: int(env.WEB_CALLS_MAX_PER_HOUR, 30),
    maxPerDay: int(env.WEB_CALLS_MAX_PER_DAY, 200),
    // Websites allowed to host the widget, comma-separated (https://shop.example.com); "*" allows any site.
    allowedOrigins: env.WEB_CALL_ALLOWED_ORIGINS || '*',
  },

  salesforce: {
    // Developer name of the Account record type for new callers; empty uses the org default.
    customerAccountRecordType: env.SF_CUSTOMER_ACCOUNT_RECORD_TYPE || '',
    // Only products whose code starts with this are offered by phone (the org also holds sample products).
    productCodePrefix: env.PRODUCT_CODE_PREFIX ?? 'TD-',
  },

  // Delivery check calls placed by /cron/run, all of a run's calls at once.
  deliveryCalls: {
    maxPerRun: int(env.DELIVERY_CALLS_PER_RUN, 20),
    // Orders of one customer one call covers. Above 1 needs an agent version (SARVAM_APP_VERSION) with more_orders,
    // since Sarvam drops a variable the agent lacks and the call would cover only the first order.
    ordersPerCall: int(env.DELIVERY_CALLS_ORDERS_PER_CALL, 1),
    // "true" calls only while the service team is working; otherwise calls go out at any hour.
    serviceHoursOnly: env.DELIVERY_CALLS_SERVICE_HOURS_ONLY === 'true',
  },

  // Invoice upload links the voice agent sends on WhatsApp when it cannot find a caller's order.
  invoiceUploads: {
    // How long after the link is sent an upload is still matched to the caller's request.
    linkDays: int(env.INVOICE_LINK_DAYS, 7),
    // Invoice readings (AI calls) across all customers.
    maxPerHour: int(env.INVOICE_UPLOADS_MAX_PER_HOUR, 30),
    maxPerDay: int(env.INVOICE_UPLOADS_MAX_PER_DAY, 150),
  },

  whatsapp: {
    eventsUrl: env.WHATSAPP_EVENTS_URL || 'https://whatsapp.startbit.co/api/integrations/voice-agent/events',
    apiKey: env.WHATSAPP_API_KEY || '',
  },

  // Reads uploaded invoices (a vision model with structured output): OpenAI when OPENAI_API_KEY is set, else Groq.
  invoiceReader: invoiceReaderSettings(env),

  // Groq: the website chat's text models, and the invoice reader when OpenAI has no key.
  groq: {
    apiKey: env.GROQ_API_KEY || '',
    model: env.GROQ_OCR_MODEL || 'qwen/qwen3.8-27b',
    baseUrl: (env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/+$/, ''),
  },

  // The website chat's text models on Groq, tried in this order (each has its own per-minute limit).
  chat: {
    models: String(env.CHAT_MODELS || '').split(',').map((m) => m.trim()).filter(Boolean),
  },

  followUpDelayMinutes: int(env.FOLLOWUP_DELAY_MINUTES, 60),
  schedulerIntervalSeconds: int(env.SCHEDULER_INTERVAL_SECONDS, 30),
  jobStorePath: env.JOB_STORE_PATH || 'data/jobs.json',

  // Upstash Redis (Vercel Marketplace). The integration names the variables KV_* or UPSTASH_REDIS_*.
  redis: {
    url: env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL || '',
    token: env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN || '',
    prefix: env.REDIS_KEY_PREFIX || 'tiffany:',
  },
};
