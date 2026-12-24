import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';

// Configure TEST MODE environment before importing server/services
process.env.DISABLE_AUTO_LISTEN = 'true';
process.env.NODE_ENV = 'test';
process.env.RAZORPAY_MODE = 'test';
process.env.RAZORPAY_KEY_ID = 'rzp_test_TNSCON2027KEY';
process.env.RAZORPAY_KEY_SECRET = 'tnscon_test_key_secret_12345';
process.env.RAZORPAY_WEBHOOK_SECRET = 'tnscon_test_webhook_secret_67890';

const { calculateRegistrationFee, getActiveSlab } = await import('../src/services/tariffService.js');
const { setRazorpayClientForTesting } = await import('../src/services/razorpayService.js');
const {
  initiateRazorpayRegistration,
  verifyRazorpayPayment,
  recordClientPaymentInterruption,
  getAndReconcilePaymentStatus,
  processRazorpayWebhook,
  reconcilePendingPayments,
  PaymentError
} = await import('../src/services/paymentService.js');
const { exportToCSV, exportToExcel } = await import('../src/services/exportService.js');
const prisma = (await import('../src/db.js')).default;
const { app } = await import('../src/server.js');

function createInMemoryDb() {
  let regSeq = 1;
  let paySeq = 1;
  let evtSeq = 1;
  const registrations = [];
  const payments = [];
  const webhookEvents = [];

  const db = {
    registrations,
    payments,
    webhookEvents,
    registration: {
      async findFirst({ where, orderBy } = {}) {
        let rows = [...registrations];
        if (orderBy?.id === 'desc') {
          rows.sort((a, b) => b.id - a.id);
        }
        if (!where) return rows[0] || null;
        if (where.OR) {
          return (
            rows.find((r) =>
              where.OR.some((cond) => {
                if (cond.registrationId && r.registrationId === cond.registrationId) return true;
                if (cond.email && r.email === cond.email) return true;
                if (cond.mobile && r.mobile === cond.mobile) return true;
                if (cond.razorpayOrderId && r.razorpayOrderId === cond.razorpayOrderId) return true;
                return false;
              })
            ) || null
          );
        }
        return rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) || null;
      },
      async findUnique({ where }) {
        const found = registrations.find((r) =>
          Object.entries(where).every(([k, v]) => r[k] === v)
        );
        return found ? { ...found } : null;
      },
      async findMany({ where, take } = {}) {
        let rows = registrations.filter((r) => {
          if (!where) return true;
          if (where.OR) {
            return where.OR.some((cond) =>
              Object.entries(cond).every(([k, v]) => {
                if (v && typeof v === 'object' && 'in' in v) return v.in.includes(r[k]);
                if (v && typeof v === 'object' && 'not' in v) return r[k] !== v.not;
                return r[k] === v;
              })
            );
          }
          return Object.entries(where).every(([k, v]) => {
            if (v && typeof v === 'object' && 'in' in v) return v.in.includes(r[k]);
            if (v && typeof v === 'object' && 'not' in v) return r[k] !== v.not;
            return r[k] === v;
          });
        });
        if (typeof take === 'number') rows = rows.slice(0, take);
        return rows.map((r) => ({ ...r }));
      },
      async create({ data }) {
        const now = new Date();
        const record = {
          id: regSeq++,
          createdAt: now,
          updatedAt: now,
          verifiedAt: null,
          verifiedBy: null,
          paidAt: null,
          confirmationEmailSentAt: null,
          razorpayOrderId: null,
          razorpayPaymentId: null,
          paymentMethod: null,
          transactionId: null,
          ...data
        };
        registrations.push(record);
        return { ...record };
      },
      async update({ where, data }) {
        const idx = registrations.findIndex((r) =>
          Object.entries(where).every(([k, v]) => r[k] === v)
        );
        if (idx === -1) throw new Error('Registration not found');
        registrations[idx] = {
          ...registrations[idx],
          ...data,
          updatedAt: new Date()
        };
        return { ...registrations[idx] };
      }
    },
    payment: {
      async findUnique({ where, include }) {
        const found = payments.find((p) =>
          Object.entries(where).every(([k, v]) => p[k] === v)
        );
        if (!found) return null;
        const copy = { ...found };
        if (include?.registration) {
          const reg = registrations.find((r) => r.id === found.registrationId);
          copy.registration = reg ? { ...reg } : null;
        }
        return copy;
      },
      async findMany({ where, orderBy, include, take } = {}) {
        let rows = payments.filter((p) =>
          Object.entries(where || {}).every(([k, v]) => {
            if (v && typeof v === 'object' && 'in' in v) return v.in.includes(p[k]);
            if (v && typeof v === 'object' && 'lte' in v) return p[k] <= v.lte;
            return p[k] === v;
          })
        );
        if (orderBy?.createdAt === 'desc') {
          rows.sort((a, b) => b.id - a.id);
        }
        if (typeof take === 'number') rows = rows.slice(0, take);
        return rows.map((found) => {
          const copy = { ...found };
          if (include?.registration) {
            const reg = registrations.find((r) => r.id === found.registrationId);
            copy.registration = reg ? { ...reg } : null;
          }
          return copy;
        });
      },
      async findFirst({ where, orderBy, include } = {}) {
        let rows = payments.filter((p) =>
          Object.entries(where || {}).every(([k, v]) => p[k] === v)
        );
        if (orderBy?.createdAt === 'desc') {
          rows.sort((a, b) => b.id - a.id);
        }
        const found = rows[0];
        if (!found) return null;
        const copy = { ...found };
        if (include?.registration) {
          const reg = registrations.find((r) => r.id === found.registrationId);
          copy.registration = reg ? { ...reg } : null;
        }
        return copy;
      },
      async create({ data }) {
        const now = new Date();
        const record = {
          id: paySeq++,
          createdAt: now,
          updatedAt: now,
          razorpayPaymentId: null,
          razorpaySignature: null,
          paymentMethod: null,
          transactionReference: null,
          failureReason: null,
          paidAt: null,
          ...data
        };
        payments.push(record);
        return { ...record };
      },
      async update({ where, data }) {
        const idx = payments.findIndex((p) =>
          Object.entries(where).every(([k, v]) => p[k] === v)
        );
        if (idx === -1) throw new Error('Payment not found');
        payments[idx] = {
          ...payments[idx],
          ...data,
          updatedAt: new Date()
        };
        return { ...payments[idx] };
      }
    },
    paymentWebhookEvent: {
      async findUnique({ where }) {
        return webhookEvents.find((e) => e.eventId === where.eventId) || null;
      },
      async create({ data }) {
        const record = { id: evtSeq++, processedAt: new Date(), ...data };
        webhookEvents.push(record);
        return { ...record };
      }
    },
    async $transaction(fn) {
      return fn(db);
    }
  };

  // Attach payments list on registration.findFirst when include.payments is requested
  const origFindFirst = db.registration.findFirst;
  db.registration.findFirst = async (args = {}) => {
    const res = await origFindFirst(args);
    if (!res) return null;
    if (args.include?.payments) {
      res.payments = payments
        .filter((p) => p.registrationId === res.id)
        .sort((a, b) => b.id - a.id);
    }
    return res;
  };

  return db;
}

function signCheckout(orderId, paymentId) {
  return crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

function signWebhook(rawBodyString) {
  return crypto
    .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(Buffer.from(rawBodyString, 'utf8'))
    .digest('hex');
}

function makeMockRazorpay({ paymentStatus = 'captured', overrideAmountPaise = null, orderPayments = null } = {}) {
  let orderCounter = 100;
  return {
    orders: {
      async create(params) {
        orderCounter++;
        return {
          id: `order_test_${orderCounter}`,
          entity: 'order',
          amount: params.amount,
          amount_paid: 0,
          amount_due: params.amount,
          currency: params.currency,
          receipt: params.receipt,
          status: 'created',
          notes: params.notes,
          created_at: Math.floor(Date.now() / 1000)
        };
      },
      async fetchPayments(orderId) {
        if (orderPayments) return { items: orderPayments(orderId) };
        return { items: [] };
      }
    },
    payments: {
      async fetch(paymentId) {
        return {
          id: paymentId,
          entity: 'payment',
          amount: overrideAmountPaise ?? 767000,
          currency: 'INR',
          status: paymentStatus,
          order_id: 'order_test_101',
          method: 'upi',
          acquirer_data: { rrn: '429918273645', upi_transaction_id: 'UPI987654321' },
          created_at: Math.floor(Date.now() / 1000)
        };
      }
    }
  };
}

const sampleDelegate = {
  title: 'Dr.',
  firstName: 'Ananya',
  lastName: 'Reddy',
  gender: 'Female',
  designation: 'Consultant Neurosurgeon',
  hospital: 'NIMS Hyderabad',
  mobile: '9849011223',
  email: 'ananya.reddy@example.org',
  category: 'Delegate',
  speciality: 'Neurosurgery',
  includeWorkshop: false
};

test('Server-side tariff calculation computes exact Early Bird + 18% GST and blocks invalid workshop', () => {
  const delegate = calculateRegistrationFee({
    category: 'Delegate',
    speciality: 'Neurosurgery',
    includeWorkshop: false
  });
  assert.equal(delegate.baseFee, 6500);
  assert.equal(delegate.gstFee, 1170);
  assert.equal(delegate.fee, 7670);
  assert.equal(delegate.amountPaise, 767000);

  const withWorkshop = calculateRegistrationFee({
    category: 'Delegate',
    speciality: 'Neurosurgery',
    includeWorkshop: true
  });
  assert.equal(withWorkshop.baseFee, 6500);
  assert.equal(withWorkshop.workshopFee, 6000);
  assert.equal(withWorkshop.gstFee, 2250);
  assert.equal(withWorkshop.fee, 14750);
  assert.equal(withWorkshop.amountPaise, 1475000);

  assert.throws(
    () =>
      calculateRegistrationFee({
        category: 'Delegate',
        speciality: 'Neurology',
        includeWorkshop: true
      }),
    /Neurosurgery/
  );
});

test('Successful payment flow: pending record -> order -> verify signature + Razorpay -> PAID -> single confirmation email', async () => {
  const db = createInMemoryDb();
  const sentEmails = [];
  const emailSender = async (reg, payment) => {
    sentEmails.push({ regId: reg.registrationId, paymentId: payment.razorpayPaymentId });
    return { success: true, messageId: 'msg_1' };
  };

  setRazorpayClientForTesting(makeMockRazorpay({ paymentStatus: 'captured', overrideAmountPaise: 767000 }));

  // Even if client passes tampered fee: 1, server uses authoritative 7670 (767000 paise)
  const initRes = await initiateRazorpayRegistration(
    { ...sampleDelegate, fee: 1 },
    { db, emailSender }
  );

  assert.equal(initRes.order.amount, 767000);
  assert.equal(initRes.registration.paymentStatus, 'Pending');
  assert.equal(initRes.registration.registrationStatus, 'Pending Payment');
  assert.equal(db.registrations[0].fee, 7670);

  const paymentId = 'pay_test_success_1';
  const signature = signCheckout(initRes.order.id, paymentId);

  const verifyRes = await verifyRazorpayPayment(
    {
      registrationId: initRes.registration.registrationId,
      razorpay_order_id: initRes.order.id,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature
    },
    { db, emailSender }
  );

  assert.equal(verifyRes.status, 'Paid');
  assert.equal(verifyRes.emailSent, true);
  assert.equal(verifyRes.registration.paymentStatus, 'Paid');
  assert.equal(verifyRes.registration.registrationStatus, 'Verified');
  assert.equal(verifyRes.registration.razorpayPaymentId, paymentId);
  assert.equal(sentEmails.length, 1);

  // Duplicate verify call is idempotent & does NOT send duplicate email
  const repeatVerify = await verifyRazorpayPayment(
    {
      registrationId: initRes.registration.registrationId,
      razorpay_order_id: initRes.order.id,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature
    },
    { db, emailSender }
  );
  assert.equal(repeatVerify.alreadyVerified, true);
  assert.equal(sentEmails.length, 1);

  // Duplicate registration attempt after PAID is blocked with 409
  await assert.rejects(
    () => initiateRazorpayRegistration(sampleDelegate, { db }),
    (err) => err instanceof PaymentError && err.statusCode === 409
  );
});

test('Invalid payment signature is rejected and registration remains Pending Payment', async () => {
  const db = createInMemoryDb();
  setRazorpayClientForTesting(makeMockRazorpay());

  const initRes = await initiateRazorpayRegistration(sampleDelegate, { db });

  await assert.rejects(
    () =>
      verifyRazorpayPayment(
        {
          registrationId: initRes.registration.registrationId,
          razorpay_order_id: initRes.order.id,
          razorpay_payment_id: 'pay_test_tampered',
          razorpay_signature: '0'.repeat(64)
        },
        { db }
      ),
    (err) => err instanceof PaymentError && err.code === 'INVALID_SIGNATURE'
  );

  assert.equal(db.registrations[0].paymentStatus, 'Pending');
  assert.equal(db.registrations[0].registrationStatus, 'Pending Payment');
});

test('Payment amount mismatch is rejected on verification and webhook', async () => {
  const db = createInMemoryDb();
  // Razorpay returns only 100 paise instead of 767000 paise
  setRazorpayClientForTesting(makeMockRazorpay({ paymentStatus: 'captured', overrideAmountPaise: 100 }));

  const initRes = await initiateRazorpayRegistration(sampleDelegate, { db });
  const paymentId = 'pay_test_mismatch';
  const signature = signCheckout(initRes.order.id, paymentId);

  await assert.rejects(
    () =>
      verifyRazorpayPayment(
        {
          registrationId: initRes.registration.registrationId,
          razorpay_order_id: initRes.order.id,
          razorpay_payment_id: paymentId,
          razorpay_signature: signature
        },
        { db }
      ),
    (err) => err instanceof PaymentError && err.code === 'AMOUNT_MISMATCH'
  );

  assert.equal(db.registrations[0].paymentStatus, 'Pending');

  // Webhook with mismatched amount also fails
  const webhookBody = JSON.stringify({
    event: 'payment.captured',
    created_at: 1735000000,
    payload: {
      payment: {
        entity: {
          id: paymentId,
          order_id: initRes.order.id,
          amount: 100,
          currency: 'INR',
          status: 'captured'
        }
      }
    }
  });
  await assert.rejects(
    () =>
      processRazorpayWebhook(
        {
          rawBody: Buffer.from(webhookBody, 'utf8'),
          signature: signWebhook(webhookBody),
          eventIdHeader: 'evt_mismatch_1'
        },
        { db }
      ),
    (err) => err instanceof PaymentError && err.code === 'AMOUNT_MISMATCH'
  );
  assert.equal(db.registrations[0].paymentStatus, 'Pending');
});

test('Cancelled checkout, failed payment, and browser refresh/retry preserve registration without duplicates', async () => {
  const db = createInMemoryDb();
  const sentEmails = [];
  const emailSender = async (reg) => {
    sentEmails.push(reg.registrationId);
    return { success: true };
  };

  setRazorpayClientForTesting(
    makeMockRazorpay({
      orderPayments: (orderId) => [
        {
          id: 'pay_recovered_999',
          order_id: orderId,
          amount: 767000,
          currency: 'INR',
          status: 'captured',
          method: 'card',
          created_at: Math.floor(Date.now() / 1000)
        }
      ]
    })
  );

  // 1. Initiate
  const firstInit = await initiateRazorpayRegistration(sampleDelegate, { db });
  assert.equal(db.registrations.length, 1);

  // 2. Delegate cancels checkout
  const cancelled = await recordClientPaymentInterruption(
    {
      registrationId: firstInit.registration.registrationId,
      razorpayOrderId: firstInit.order.id,
      status: 'Cancelled',
      reason: 'Closed modal'
    },
    { db }
  );
  assert.equal(cancelled.status, 'Cancelled');
  assert.equal(db.registrations[0].registrationStatus, 'Pending Payment');

  // 3. Delegate refreshes or submits again with same email/mobile -> reuses SAME registrationId!
  const retryInit = await initiateRazorpayRegistration(sampleDelegate, { db });
  assert.equal(db.registrations.length, 1);
  assert.equal(retryInit.registration.registrationId, firstInit.registration.registrationId);
  assert.notEqual(retryInit.order.id, firstInit.order.id);
  assert.equal(db.payments.length, 2);

  // 4. Client reports a failed payment attempt
  const failed = await recordClientPaymentInterruption(
    {
      registrationId: retryInit.registration.registrationId,
      razorpayOrderId: retryInit.order.id,
      status: 'Failed',
      reason: 'Insufficient balance'
    },
    { db }
  );
  assert.equal(failed.status, 'Failed');
  assert.equal(db.registrations[0].registrationStatus, 'Payment Failed');

  // 5. Status check/reconciliation recovers a captured payment from Razorpay if delegate closed browser right after paying
  const reconciled = await getAndReconcilePaymentStatus(retryInit.registration.registrationId, {
    db,
    emailSender
  });
  assert.equal(reconciled.paymentStatus, 'Paid');
  assert.equal(reconciled.registrationStatus, 'Verified');
  assert.equal(reconciled.razorpayPaymentId, 'pay_recovered_999');
  assert.equal(reconciled.mobile, undefined);
  assert.equal(reconciled.email?.includes('***@'), true);
  assert.equal(sentEmails.length, 1);

  // Client cannot downgrade a PAID registration back to Cancelled
  const afterPaidCancel = await recordClientPaymentInterruption(
    {
      registrationId: retryInit.registration.registrationId,
      razorpayOrderId: retryInit.order.id,
      status: 'Cancelled'
    },
    { db }
  );
  assert.equal(afterPaidCancel.status, 'Paid');
  assert.equal(db.registrations[0].paymentStatus, 'Paid');
});

test('Delayed webhook (payment.captured & order.paid), duplicate webhook idempotency, payment.failed, and refunds', async () => {
  const db = createInMemoryDb();
  const sentEmails = [];
  const emailSender = async (reg) => {
    sentEmails.push(reg.registrationId);
    return { success: true };
  };

  setRazorpayClientForTesting(makeMockRazorpay({ paymentStatus: 'authorized', overrideAmountPaise: 767000 }));
  const initRes = await initiateRazorpayRegistration(sampleDelegate, { db });

  // Checkout verifies while still authorized -> Verification Pending
  const paymentId = 'pay_delayed_webhook_1';
  const verifyRes = await verifyRazorpayPayment(
    {
      registrationId: initRes.registration.registrationId,
      razorpay_order_id: initRes.order.id,
      razorpay_payment_id: paymentId,
      razorpay_signature: signCheckout(initRes.order.id, paymentId)
    },
    { db, emailSender }
  );
  assert.equal(verifyRes.status, 'Verification Pending');
  assert.equal(sentEmails.length, 0);

  // Invalid webhook signature is rejected
  const badBody = JSON.stringify({ event: 'payment.captured' });
  await assert.rejects(
    () =>
      processRazorpayWebhook(
        {
          rawBody: Buffer.from(badBody, 'utf8'),
          signature: 'bad_sig',
          eventIdHeader: 'evt_bad'
        },
        { db, emailSender }
      ),
    (err) => err instanceof PaymentError && err.code === 'INVALID_WEBHOOK_SIGNATURE'
  );

  // Delayed payment.captured webhook arrives -> marks Paid + Verified & sends 1 email
  const capturedBody = JSON.stringify({
    event: 'payment.captured',
    created_at: 1735000100,
    payload: {
      payment: {
        entity: {
          id: paymentId,
          order_id: initRes.order.id,
          amount: 767000,
          currency: 'INR',
          status: 'captured',
          method: 'netbanking',
          created_at: 1735000100
        }
      }
    }
  });
  const capturedRes = await processRazorpayWebhook(
    {
      rawBody: Buffer.from(capturedBody, 'utf8'),
      signature: signWebhook(capturedBody),
      eventIdHeader: 'evt_captured_1'
    },
    { db, emailSender }
  );
  assert.equal(capturedRes.duplicate, false);
  assert.equal(db.registrations[0].paymentStatus, 'Paid');
  assert.equal(db.registrations[0].registrationStatus, 'Verified');
  assert.equal(sentEmails.length, 1);

  // Duplicate webhook with same event ID -> ignored idempotently
  const dupRes = await processRazorpayWebhook(
    {
      rawBody: Buffer.from(capturedBody, 'utf8'),
      signature: signWebhook(capturedBody),
      eventIdHeader: 'evt_captured_1'
    },
    { db, emailSender }
  );
  assert.equal(dupRes.duplicate, true);
  assert.equal(sentEmails.length, 1);

  // Subsequent order.paid webhook for the same order -> does NOT send duplicate email
  const orderPaidBody = JSON.stringify({
    event: 'order.paid',
    created_at: 1735000200,
    payload: {
      order: {
        entity: {
          id: initRes.order.id,
          amount: 767000,
          amount_paid: 767000,
          currency: 'INR',
          status: 'paid',
          created_at: 1735000200
        }
      },
      payment: {
        entity: {
          id: paymentId,
          order_id: initRes.order.id,
          amount: 767000,
          currency: 'INR',
          status: 'captured',
          method: 'netbanking',
          created_at: 1735000100
        }
      }
    }
  });
  await processRazorpayWebhook(
    {
      rawBody: Buffer.from(orderPaidBody, 'utf8'),
      signature: signWebhook(orderPaidBody),
      eventIdHeader: 'evt_order_paid_1'
    },
    { db, emailSender }
  );
  assert.equal(sentEmails.length, 1);

  // Refund initiated & refund processed webhooks
  const refundCreatedBody = JSON.stringify({
    event: 'refund.created',
    created_at: 1735000300,
    payload: { refund: { entity: { id: 'rfnd_1', payment_id: paymentId } } }
  });
  await processRazorpayWebhook(
    {
      rawBody: Buffer.from(refundCreatedBody, 'utf8'),
      signature: signWebhook(refundCreatedBody),
      eventIdHeader: 'evt_refund_created_1'
    },
    { db, emailSender }
  );
  assert.equal(db.registrations[0].paymentStatus, 'Refund Initiated');

  const refundProcessedBody = JSON.stringify({
    event: 'refund.processed',
    created_at: 1735000400,
    payload: { refund: { entity: { id: 'rfnd_1', payment_id: paymentId } } }
  });
  await processRazorpayWebhook(
    {
      rawBody: Buffer.from(refundProcessedBody, 'utf8'),
      signature: signWebhook(refundProcessedBody),
      eventIdHeader: 'evt_refund_processed_1'
    },
    { db, emailSender }
  );
  assert.equal(db.registrations[0].paymentStatus, 'Refunded');
  assert.equal(db.registrations[0].registrationStatus, 'Refunded');
});

test('Express HTTP layer: /config hides secret and /webhook verifies raw body before express.json()', async () => {
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const cfgRes = await fetch(`${baseUrl}/api/payments/razorpay/config`);
    assert.equal(cfgRes.status, 200);
    const cfgJson = await cfgRes.json();
    assert.equal(cfgJson.configured, true);
    assert.equal(cfgJson.mode, 'test');
    assert.equal(cfgJson.keyId, 'rzp_test_TNSCON2027KEY');
    assert.equal(JSON.stringify(cfgJson).includes('tnscon_test_key_secret'), false);

    // Invalid webhook signature returns HTTP 400 from Express raw-body middleware
    const rawWebhookPayload = JSON.stringify({ event: 'payment.captured', payload: {} });
    const badWebhookRes = await fetch(`${baseUrl}/api/payments/razorpay/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': 'invalid_signature'
      },
      body: rawWebhookPayload
    });
    assert.equal(badWebhookRes.status, 400);
    const badJson = await badWebhookRes.json();
    assert.equal(badJson.code, 'INVALID_WEBHOOK_SIGNATURE');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Security: Viewer JWT cannot access admin routes, query-string ?token= rejected, and /abstracts/public omits PII', async () => {
  const originalFindMany = prisma.abstractSubmission.findMany;
  let capturedFindManyArgs = null;

  prisma.abstractSubmission.findMany = async (args) => {
    capturedFindManyArgs = args;
    return [
      {
        id: 101,
        submissionId: 'ABS-001',
        title: 'Safe Accepted Title',
        category: 'Free Paper Presentation',
        specialty: 'Neurosurgery',
        subTopic: 'General Neurosurgery',
        wordCount: 150,
        presentingAuthorTitle: 'Dr.',
        presentingAuthorName: 'A. Researcher',
        presentingAuthorDesignation: 'Consultant',
        presentingAuthorInstitution: 'NIMS',
        coAuthors: '',
        introduction: 'Intro',
        results: 'Results',
        conclusion: 'Conclusion',
        fullAbstractText: 'Text',
        status: 'Accepted',
        createdAt: new Date()
      }
    ];
  };

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Acquire public Viewer JWT
    const viewerRes = await fetch(`${baseUrl}/api/viewer/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'viewer@example.com' })
    });
    assert.equal(viewerRes.status, 200);
    const { token: viewerToken } = await viewerRes.json();
    assert.ok(viewerToken);

    // 2. Viewer JWT must fail against /api/admin/stats (401/403 because of separate secret & role check)
    const adminStatsRes = await fetch(`${baseUrl}/api/admin/stats`, {
      headers: { Authorization: `Bearer ${viewerToken}` }
    });
    assert.ok([401, 403].includes(adminStatsRes.status));

    // 3. ?token= query param is no longer accepted on admin export endpoints
    const queryExportRes = await fetch(
      `${baseUrl}/api/admin/registrations/export/csv?token=${encodeURIComponent(viewerToken)}`
    );
    assert.equal(queryExportRes.status, 401);

    // 4. /api/abstracts/public filters strictly by status Accepted & selects non-PII columns
    const pubAbsRes = await fetch(`${baseUrl}/api/abstracts/public`);
    assert.equal(pubAbsRes.status, 200);
    const pubAbsJson = await pubAbsRes.json();
    assert.equal(capturedFindManyArgs?.where?.status, 'Accepted');
    assert.equal(capturedFindManyArgs?.select?.presentingAuthorEmail, undefined);
    assert.equal(capturedFindManyArgs?.select?.presentingAuthorPhone, undefined);
    assert.equal(capturedFindManyArgs?.select?.bonafideFilePath, undefined);
    assert.equal(pubAbsJson.abstracts[0].presentingAuthorEmail, undefined);
  } finally {
    prisma.abstractSubmission.findMany = originalFindMany;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Tariffs: Live ₹10 test tier blocked by default and IST slab transitions work accurately', () => {
  const prevFlag = process.env.ENABLE_TEST_PAYMENT_TIER;
  try {
    delete process.env.ENABLE_TEST_PAYMENT_TIER;
    assert.throws(
      () => calculateRegistrationFee({ category: 'Live Payment Test (₹10)' }),
      /disabled in production/i
    );

    process.env.ENABLE_TEST_PAYMENT_TIER = 'true';
    const testFee = calculateRegistrationFee({ category: 'Live Payment Test (₹10)' });
    assert.equal(testFee.fee, 10);

    // Verify IST slab boundaries
    assert.equal(getActiveSlab(new Date('2027-01-15T23:50:00+05:30')), 'earlyBird');
    assert.equal(getActiveSlab(new Date('2027-01-16T00:05:00+05:30')), 'regular');
    assert.equal(getActiveSlab(new Date('2027-02-26T00:05:00+05:30')), 'spot');

    const regularFee = calculateRegistrationFee({
      category: 'Delegate',
      speciality: 'Neurosurgery',
      date: new Date('2027-01-20T12:00:00+05:30')
    });
    assert.equal(regularFee.slab, 'regular');
    assert.equal(regularFee.baseFee, 8000);
    assert.equal(regularFee.fee, 9440);

    const spotFee = calculateRegistrationFee({
      category: 'Delegate',
      speciality: 'Neurosurgery',
      date: new Date('2027-02-27T12:00:00+05:30')
    });
    assert.equal(spotFee.slab, 'spot');
    assert.equal(spotFee.baseFee, 10000);
    assert.equal(spotFee.fee, 11800);
  } finally {
    if (prevFlag === undefined) delete process.env.ENABLE_TEST_PAYMENT_TIER;
    else process.env.ENABLE_TEST_PAYMENT_TIER = prevFlag;
  }
});

test('Double-capture protection preserves primary paid order when a second order is captured via webhook', async () => {
  const db = createInMemoryDb();
  const sentEmails = [];
  const emailSender = async (reg) => {
    sentEmails.push(reg.registrationId);
    return { success: true };
  };

  let createdOrderCount = 0;
  const createdOrderIds = [];
  setRazorpayClientForTesting({
    orders: {
      async create(payload) {
        createdOrderCount += 1;
        const id = `order_double_${createdOrderCount}`;
        createdOrderIds.push(id);
        return { id, amount: payload.amount, currency: payload.currency, receipt: payload.receipt, status: 'created' };
      },
      async fetchPayments() {
        return { items: [] };
      }
    },
    payments: {
      async fetch(id) {
        return { id, amount: 767000, currency: 'INR', status: 'captured', method: 'upi' };
      }
    }
  });

  // Initiate order 1 then initiate retry order 2 before payment
  const init1 = await initiateRazorpayRegistration(sampleDelegate, { db });
  const init2 = await initiateRazorpayRegistration(sampleDelegate, { db });
  assert.equal(init1.order.id, 'order_double_1');
  assert.equal(init2.order.id, 'order_double_2');

  const signWebhook = (body) =>
    crypto
      .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(body)
      .digest('hex');

  // Order 1 captured first
  const body1 = JSON.stringify({
    event: 'payment.captured',
    created_at: 1735001000,
    payload: {
      payment: {
        entity: {
          id: 'pay_first_1',
          order_id: 'order_double_1',
          amount: 767000,
          currency: 'INR',
          status: 'captured',
          method: 'upi',
          created_at: 1735001000
        }
      }
    }
  });
  await processRazorpayWebhook(
    { rawBody: Buffer.from(body1, 'utf8'), signature: signWebhook(body1), eventIdHeader: 'evt_dc_1' },
    { db, emailSender }
  );
  assert.equal(db.registrations[0].razorpayOrderId, 'order_double_1');
  assert.equal(db.registrations[0].razorpayPaymentId, 'pay_first_1');
  assert.equal(sentEmails.length, 1);

  // Order 2 also captured (e.g. race between tabs)
  const body2 = JSON.stringify({
    event: 'payment.captured',
    created_at: 1735001010,
    payload: {
      payment: {
        entity: {
          id: 'pay_second_2',
          order_id: 'order_double_2',
          amount: 767000,
          currency: 'INR',
          status: 'captured',
          method: 'card',
          created_at: 1735001010
        }
      }
    }
  });
  const res2 = await processRazorpayWebhook(
    { rawBody: Buffer.from(body2, 'utf8'), signature: signWebhook(body2), eventIdHeader: 'evt_dc_2' },
    { db, emailSender }
  );
  assert.equal(res2.result?.duplicatePaymentDetected, true);
  assert.equal(db.registrations[0].razorpayOrderId, 'order_double_1');
  assert.equal(db.registrations[0].razorpayPaymentId, 'pay_first_1');
  const secondPayRecord = db.payments.find((p) => p.razorpayOrderId === 'order_double_2');
  assert.equal(secondPayRecord.status, 'Duplicate Capture');
  assert.equal(sentEmails.length, 1);
});

test('Exports sanitize spreadsheet formulas in CSV and produce valid .xlsx buffers', async () => {
  const rows = [
    {
      registrationId: 'TNS-099',
      title: '',
      firstName: '=HYPERLINK("http://evil.com","Click")',
      lastName: '',
      gender: 'Female',
      speciality: 'Neurology',
      attendNeurologyCme: 'Yes',
      designation: '+CMD|calc',
      qualification: 'DM',
      medicalCouncilNo: '@SUM(A1)',
      hospital: '-2+3',
      city: 'Hyderabad',
      state: 'Telangana',
      pinCode: '500016',
      mobile: '9849012345',
      email: '@SUM(A1)',
      category: 'Delegate',
      fee: 7670,
      paymentStatus: 'Paid',
      registrationStatus: 'Verified',
      transactionId: '+CMD|calc',
      createdAt: new Date()
    }
  ];

  const csvStr = exportToCSV(rows).toString('utf8');
  assert.equal(csvStr.includes("'=HYPERLINK"), true);
  assert.equal(csvStr.includes("'+CMD|calc"), true);
  assert.equal(csvStr.includes("'@SUM(A1)"), true);
  assert.equal(csvStr.includes("'-2+3"), true);

  const xlsxBuf = await exportToExcel(rows);
  assert.equal(Buffer.isBuffer(xlsxBuf), true);
  assert.equal(xlsxBuf.subarray(0, 2).toString('ascii'), 'PK');
});

test('reconcilePendingPayments recovers stale captured payments and retries unsent emails', async () => {
  const db = createInMemoryDb();
  const sentEmails = [];
  const emailSender = async (reg) => {
    sentEmails.push(reg.registrationId);
    return { success: true };
  };

  setRazorpayClientForTesting(
    makeMockRazorpay({
      orderPayments: (orderId) => [
        {
          id: 'pay_bg_reconcile_1',
          order_id: orderId,
          amount: 767000,
          currency: 'INR',
          status: 'captured',
          method: 'upi',
          created_at: Math.floor(Date.now() / 1000)
        }
      ]
    })
  );

  await initiateRazorpayRegistration(sampleDelegate, { db });
  // Make the payment record appear older than 5 minutes
  db.payments[0].createdAt = new Date(Date.now() - 10 * 60 * 1000);

  const summary = await reconcilePendingPayments({ db, emailSender, olderThanMinutes: 5, limit: 10 });
  assert.equal(summary.checkedPending, 1);
  assert.equal(summary.reconciledCount, 1);
  assert.equal(db.registrations[0].paymentStatus, 'Paid');
  assert.equal(db.registrations[0].razorpayPaymentId, 'pay_bg_reconcile_1');
  assert.equal(sentEmails.length, 1);
});

test('Cron reconciliation endpoint enforces CRON_SECRET via timing-safe header check', async () => {
  const prevSecret = process.env.CRON_SECRET;
  const origPayFindMany = prisma.payment.findMany;
  const origRegFindMany = prisma.registration.findMany;

  prisma.payment.findMany = async () => [];
  prisma.registration.findMany = async () => [];

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    delete process.env.CRON_SECRET;
    const unconfiguredRes = await fetch(`${baseUrl}/api/cron/reconcile`, { method: 'POST' });
    assert.equal(unconfiguredRes.status, 503);

    process.env.CRON_SECRET = 'staging_cron_secret_123456';
    const wrongRes = await fetch(`${baseUrl}/api/cron/reconcile`, {
      method: 'POST',
      headers: { 'x-cron-secret': 'wrong_secret' }
    });
    assert.equal(wrongRes.status, 401);

    const okRes = await fetch(`${baseUrl}/api/cron/reconcile`, {
      method: 'POST',
      headers: { 'x-cron-secret': 'staging_cron_secret_123456' }
    });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.success, true);
    assert.equal(okJson.summary.checkedPending, 0);
  } finally {
    prisma.payment.findMany = origPayFindMany;
    prisma.registration.findMany = origRegFindMany;
    if (prevSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevSecret;
    await new Promise((resolve) => server.close(resolve));
  }
});
