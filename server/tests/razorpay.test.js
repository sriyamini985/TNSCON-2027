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

const { calculateRegistrationFee } = await import('../src/services/tariffService.js');
const { setRazorpayClientForTesting } = await import('../src/services/razorpayService.js');
const {
  initiateRazorpayRegistration,
  verifyRazorpayPayment,
  recordClientPaymentInterruption,
  getAndReconcilePaymentStatus,
  processRazorpayWebhook,
  PaymentError
} = await import('../src/services/paymentService.js');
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
