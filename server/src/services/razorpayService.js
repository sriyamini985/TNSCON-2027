import crypto from 'crypto';
import Razorpay from 'razorpay';

let customClientOverride = null;

/**
 * Allows injecting a mock Razorpay client during automated tests.
 */
export function setRazorpayClientForTesting(client) {
  customClientOverride = client;
}

export function getRazorpayConfig() {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  const configuredMode = (process.env.RAZORPAY_MODE || 'test').trim().toLowerCase();

  const isTestKey = keyId.startsWith('rzp_test_');
  const isLiveKey = keyId.startsWith('rzp_live_');

  return {
    keyId,
    keySecret,
    webhookSecret,
    configuredMode,
    isTestKey,
    isLiveKey,
    mode: isLiveKey ? 'live' : 'test'
  };
}

export function assertRazorpayConfigured({ requireWebhook = false } = {}) {
  const cfg = getRazorpayConfig();

  if (!customClientOverride) {
    if (!cfg.keyId || !cfg.keySecret) {
      throw new Error('Razorpay TEST MODE credentials are not configured on the server (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET).');
    }
    if (cfg.isLiveKey && cfg.configuredMode !== 'live') {
      throw new Error('Safety guard: LIVE Razorpay key detected while RAZORPAY_MODE is not set to "live".');
    }
  }

  if (requireWebhook && !cfg.webhookSecret) {
    throw new Error('RAZORPAY_WEBHOOK_SECRET is not configured on the server.');
  }

  return cfg;
}

export function getRazorpayClient() {
  if (customClientOverride) {
    return customClientOverride;
  }

  const cfg = assertRazorpayConfigured();
  return new Razorpay({
    key_id: cfg.keyId,
    key_secret: cfg.keySecret
  });
}

/**
 * Timing-safe string comparison for HMAC hex digests.
 */
function timingSafeEqualHex(expectedHex, receivedHex) {
  if (!expectedHex || !receivedHex || typeof expectedHex !== 'string' || typeof receivedHex !== 'string') {
    return false;
  }
  const cleanExpected = expectedHex.trim().toLowerCase();
  const cleanReceived = receivedHex.trim().toLowerCase();
  if (cleanExpected.length !== cleanReceived.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(cleanExpected, 'utf8'), Buffer.from(cleanReceived, 'utf8'));
}

/**
 * Creates a server-side Razorpay Order using the official Orders API.
 */
export async function createRazorpayOrder({ amountPaise, currency = 'INR', receipt, notes = {} }) {
  const client = getRazorpayClient();
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw new Error('Invalid payment amount in paise.');
  }

  const order = await client.orders.create({
    amount: amountPaise,
    currency,
    receipt,
    payment_capture: 1,
    notes
  });

  return order;
}

/**
 * Fetches authoritative payment details from Razorpay API.
 */
export async function fetchRazorpayPayment(paymentId) {
  const client = getRazorpayClient();
  return client.payments.fetch(paymentId);
}

/**
 * Fetches authoritative order details (and payments) from Razorpay API.
 */
export async function fetchRazorpayOrder(orderId) {
  const client = getRazorpayClient();
  return client.orders.fetch(orderId);
}

export async function fetchRazorpayOrderPayments(orderId) {
  const client = getRazorpayClient();
  return client.orders.fetchPayments(orderId);
}

/**
 * Verifies Razorpay Checkout signature:
 * HMAC-SHA256(razorpay_order_id + "|" + razorpay_payment_id, key_secret)
 */
export function verifyCheckoutSignature({ orderId, paymentId, signature, secretOverride }) {
  const secret = secretOverride || getRazorpayConfig().keySecret;
  if (!secret || !orderId || !paymentId || !signature) {
    return false;
  }

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  return timingSafeEqualHex(expected, signature);
}

/**
 * Verifies Razorpay Webhook signature using the original raw request body Buffer.
 */
export function verifyWebhookSignature({ rawBody, signature, secretOverride }) {
  const secret = secretOverride || getRazorpayConfig().webhookSecret;
  if (!secret || !rawBody || !signature) {
    return false;
  }

  const payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
  const expected = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');

  return timingSafeEqualHex(expected, signature);
}

export function extractTransactionReference(paymentEntity = {}) {
  const acquirer = paymentEntity.acquirer_data || {};
  return (
    acquirer.rrn ||
    acquirer.upi_transaction_id ||
    acquirer.bank_transaction_id ||
    acquirer.auth_code ||
    paymentEntity.id ||
    null
  );
}
