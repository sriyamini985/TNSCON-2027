import crypto from 'crypto';
import prisma from '../db.js';
import { calculateRegistrationFee } from './tariffService.js';
import {
  assertRazorpayConfigured,
  createRazorpayOrder,
  extractTransactionReference,
  fetchRazorpayOrderPayments,
  fetchRazorpayPayment,
  verifyCheckoutSignature,
  verifyWebhookSignature
} from './razorpayService.js';
import {
  createWithUniqueRegistrationId,
  validateEmail,
  validateMobileNumber
} from './registrationService.js';
import { sendRazorpayPaymentSuccessEmail } from './emailService.js';

export class PaymentError extends Error {
  constructor(message, statusCode = 400, code = 'PAYMENT_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const PAID_STATES = new Set(['Paid', 'Captured', 'Verified']);

export function isRegistrationPaid(reg) {
  if (!reg) return false;
  return PAID_STATES.has(reg.paymentStatus) || reg.registrationStatus === 'Verified';
}

function maskEmail(email) {
  if (!email || !email.includes('@')) return undefined;
  const [local, domain] = email.split('@');
  const visible = local.slice(0, 2);
  return `${visible}${'*'.repeat(Math.max(local.length - 2, 2))}@${domain}`;
}

function buildPublicRegistrationSummary(reg, payment = null, { includePrivateContact = false } = {}) {
  return {
    registrationId: reg.registrationId,
    name: `${reg.title || ''} ${reg.firstName} ${reg.lastName || ''}`.trim(),
    ...(includePrivateContact
      ? { email: reg.email, mobile: reg.mobile }
      : { email: maskEmail(reg.email) }),
    hospital: reg.hospital,
    category: reg.category,
    speciality: reg.speciality,
    attendNeurologyCme: reg.attendNeurologyCme,
    baseFee: reg.baseFee,
    workshopFee: reg.workshopFee,
    gstFee: reg.gstFee,
    fee: reg.fee,
    currency: reg.currency || 'INR',
    paymentGateway: reg.paymentGateway,
    transactionId: reg.transactionId,
    razorpayOrderId: reg.razorpayOrderId,
    razorpayPaymentId: reg.razorpayPaymentId,
    paymentMethod: reg.paymentMethod || payment?.paymentMethod || null,
    paymentStatus: reg.paymentStatus,
    registrationStatus: reg.registrationStatus,
    paidAt: reg.paidAt || payment?.paidAt || null,
    verifiedAt: reg.verifiedAt || null,
    createdAt: reg.createdAt
  };
}

/**
 * Step 5 & 6:
 * Validates delegate details, calculates authoritative fee on server,
 * creates or resumes a pending registration record, and creates a Razorpay order.
 */
export async function initiateRazorpayRegistration(
  payload,
  { db = prisma, emailSender = sendRazorpayPaymentSuccessEmail } = {}
) {
  const {
    title,
    firstName,
    lastName,
    gender,
    designation,
    qualification,
    medicalCouncilNo,
    hospital,
    address,
    city,
    state,
    pinCode,
    mobile,
    email,
    category,
    speciality,
    attendNeurologyCme,
    includeWorkshop,
    termsAccepted
  } = payload || {};

  if (!firstName?.trim() || !hospital?.trim() || !mobile?.trim() || !email?.trim() || !category?.trim()) {
    throw new PaymentError('Please provide all required delegate details.', 400, 'VALIDATION_ERROR');
  }

  const normalizedEmail = email.trim().toLowerCase();
  const normalizedMobile = mobile.trim();

  if (!validateEmail(normalizedEmail)) {
    throw new PaymentError('Please provide a valid email address.', 400, 'INVALID_EMAIL');
  }

  if (!validateMobileNumber(normalizedMobile)) {
    throw new PaymentError('Please provide a valid 10-digit mobile number.', 400, 'INVALID_MOBILE');
  }

  let tariff;
  try {
    tariff = calculateRegistrationFee({
      category: category.trim(),
      speciality: speciality || 'Neurosurgery',
      includeWorkshop: Boolean(includeWorkshop === true || includeWorkshop === 'true')
    });
  } catch (err) {
    throw new PaymentError(err.message, 400, 'INVALID_TARIFF');
  }

  const cfg = assertRazorpayConfigured();

  // Check for existing records by email or mobile to prevent duplicates while supporting safe resume
  const [byEmail, byMobile] = await Promise.all([
    db.registration.findUnique({ where: { email: normalizedEmail } }),
    db.registration.findUnique({ where: { mobile: normalizedMobile } })
  ]);

  if (byEmail && isRegistrationPaid(byEmail)) {
    throw new PaymentError(
      `This email address is already registered and paid (Registration ID: ${byEmail.registrationId}).`,
      409,
      'DUPLICATE_PAID_EMAIL'
    );
  }
  if (byMobile && isRegistrationPaid(byMobile)) {
    throw new PaymentError(
      `This mobile number is already registered and paid (Registration ID: ${byMobile.registrationId}).`,
      409,
      'DUPLICATE_PAID_MOBILE'
    );
  }

  if (byEmail && byMobile && byEmail.id !== byMobile.id) {
    throw new PaymentError(
      'Email and mobile number belong to different existing pending registrations. Please use consistent contact details or check registration status.',
      409,
      'CONFLICTING_PENDING_RECORDS'
    );
  }

  const existingPending = byEmail || byMobile;
  const regInput = {
    title: title || 'Dr.',
    firstName: firstName.trim(),
    lastName: lastName ? lastName.trim() : '',
    gender: gender || 'Male',
    designation: designation || 'Consultant',
    qualification: qualification || '',
    speciality: tariff.speciality,
    attendNeurologyCme:
      tariff.speciality === 'Neurology' ? (attendNeurologyCme || 'Yes') : null,
    medicalCouncilNo: medicalCouncilNo || '',
    hospital: hospital.trim(),
    address: address || '',
    city: city || '',
    state: state || '',
    pinCode: pinCode || '',
    mobile: normalizedMobile,
    email: normalizedEmail,
    category: tariff.category,
    fee: tariff.fee,
    baseFee: tariff.baseFee,
    workshopFee: tariff.workshopFee,
    gstFee: tariff.gstFee,
    currency: tariff.currency,
    paymentGateway: 'RAZORPAY',
    registrationStatus: 'Pending Payment',
    paymentStatus: 'Pending'
  };

  let registration;
  const acceptedAt = termsAccepted ? new Date() : undefined;
  if (existingPending) {
    registration = await db.registration.update({
      where: { id: existingPending.id },
      data: {
        ...regInput,
        ...(acceptedAt ? { termsAcceptedAt: acceptedAt } : {})
      }
    });
  } else {
    registration = await createWithUniqueRegistrationId(db, (registrationId) =>
      db.registration.create({
        data: {
          registrationId,
          ...regInput,
          ...(acceptedAt ? { termsAcceptedAt: acceptedAt } : {}),
          paymentScreenshot: '',
          exportStatus: 'Pending'
        }
      })
    );
  }

  // Create Razorpay order on server
  const order = await createRazorpayOrder({
    amountPaise: tariff.amountPaise,
    currency: tariff.currency,
    receipt: registration.registrationId,
    notes: {
      registrationId: registration.registrationId,
      delegateName: `${registration.title || ''} ${registration.firstName} ${registration.lastName || ''}`.trim(),
      email: registration.email,
      category: tariff.category,
      speciality: tariff.speciality,
      includeWorkshop: String(tariff.includeWorkshop)
    }
  });

  if (!order?.id || Number(order.amount) !== tariff.amountPaise || order.currency !== tariff.currency) {
    throw new PaymentError('Razorpay order creation returned mismatched order details.', 502, 'ORDER_MISMATCH');
  }

  const payment = await db.payment.create({
    data: {
      registrationId: registration.id,
      registrationCode: registration.registrationId,
      gateway: 'RAZORPAY',
      razorpayOrderId: order.id,
      amount: tariff.fee,
      amountPaise: tariff.amountPaise,
      currency: tariff.currency,
      status: 'Pending',
      rawPayload: JSON.stringify(order)
    }
  });

  registration = await db.registration.update({
    where: { id: registration.id },
    data: {
      razorpayOrderId: order.id
    }
  });

  return {
    keyId: cfg.keyId,
    mode: cfg.mode,
    order: {
      id: order.id,
      amount: order.amount,
      currency: order.currency,
      receipt: order.receipt
    },
    tariff,
    payment,
    registration: buildPublicRegistrationSummary(registration, payment, { includePrivateContact: true }),
    emailSender // unused here, keeps signature uniform
  };
}

/**
 * Transitions registration + payment atomically to PAID / Verified and triggers email once.
 */
async function finalizeCapturedPayment({
  db,
  paymentRecord,
  registration,
  razorpayPaymentEntity,
  razorpaySignature = null,
  source = 'checkout_verify',
  emailSender = sendRazorpayPaymentSuccessEmail,
  includePrivateContact = true
}) {
  const paymentId = razorpayPaymentEntity.id;
  const paidAmountPaise = Number(razorpayPaymentEntity.amount);
  const currency = String(razorpayPaymentEntity.currency || '').toUpperCase();

  if (razorpayPaymentEntity.order_id && razorpayPaymentEntity.order_id !== paymentRecord.razorpayOrderId) {
    throw new PaymentError('Razorpay order ID mismatch.', 400, 'ORDER_ID_MISMATCH');
  }

  if (paidAmountPaise !== paymentRecord.amountPaise) {
    throw new PaymentError(
      `Payment amount mismatch. Expected ${paymentRecord.amountPaise} paise, received ${paidAmountPaise} paise.`,
      400,
      'AMOUNT_MISMATCH'
    );
  }

  if (currency !== (paymentRecord.currency || 'INR')) {
    throw new PaymentError(
      `Payment currency mismatch. Expected ${paymentRecord.currency || 'INR'}, received ${currency}.`,
      400,
      'CURRENCY_MISMATCH'
    );
  }

  const now = new Date();
  const paidAt = razorpayPaymentEntity.created_at
    ? new Date(Number(razorpayPaymentEntity.created_at) * 1000)
    : now;
  const method = razorpayPaymentEntity.method || paymentRecord.paymentMethod || null;
  const txRef = extractTransactionReference(razorpayPaymentEntity) || paymentId;

  const { updatedPayment, updatedReg, shouldSendEmail, duplicatePaymentDetected } = await db.$transaction(async (tx) => {
    const freshReg = await tx.registration.findUnique({ where: { id: registration.id } });
    const freshPayment = await tx.payment.findUnique({ where: { id: paymentRecord.id } });

    const alreadyPaid = isRegistrationPaid(freshReg) && freshPayment?.status === 'Paid';
    const paidUnderDifferentOrder =
      isRegistrationPaid(freshReg) &&
      freshReg?.razorpayOrderId &&
      freshReg.razorpayOrderId !== paymentRecord.razorpayOrderId;

    const nextSignature = razorpaySignature || freshPayment?.razorpaySignature || null;

    if (paidUnderDifferentOrder) {
      const dupPayment = await tx.payment.update({
        where: { id: paymentRecord.id },
        data: {
          razorpayPaymentId: paymentId,
          razorpaySignature: nextSignature,
          status: 'Duplicate Capture',
          paymentMethod: method,
          transactionReference: txRef,
          failureReason: `Duplicate payment captured for already paid registration (${freshReg.registrationId}, primary order ${freshReg.razorpayOrderId}); refund required.`,
          paidAt: freshPayment?.paidAt || paidAt,
          rawPayload: JSON.stringify(razorpayPaymentEntity)
        }
      });
      console.warn(
        `[RAZORPAY DUPLICATE CAPTURE DETECTED] Registration=${freshReg.registrationId} PrimaryOrder=${freshReg.razorpayOrderId} DuplicateOrder=${paymentRecord.razorpayOrderId} Payment=${paymentId}`
      );
      return {
        updatedPayment: dupPayment,
        updatedReg: freshReg,
        shouldSendEmail: false,
        duplicatePaymentDetected: true
      };
    }

    const p = await tx.payment.update({
      where: { id: paymentRecord.id },
      data: {
        razorpayPaymentId: paymentId,
        razorpaySignature: nextSignature,
        status: 'Paid',
        paymentMethod: method,
        transactionReference: txRef,
        failureReason: null,
        paidAt: freshPayment?.paidAt || paidAt,
        rawPayload: JSON.stringify(razorpayPaymentEntity)
      }
    });

    const r = await tx.registration.update({
      where: { id: registration.id },
      data: {
        paymentGateway: 'RAZORPAY',
        razorpayOrderId: paymentRecord.razorpayOrderId,
        razorpayPaymentId: paymentId,
        transactionId: paymentId,
        paymentMethod: method,
        paymentStatus: 'Paid',
        registrationStatus: 'Verified',
        paidAt: freshReg?.paidAt || paidAt,
        verifiedAt: freshReg?.verifiedAt || now,
        verifiedBy: freshReg?.verifiedBy || `Razorpay (${source})`
      }
    });

    return {
      updatedPayment: p,
      updatedReg: r,
      shouldSendEmail: !alreadyPaid && !freshReg?.confirmationEmailSentAt,
      duplicatePaymentDetected: false
    };
  });

  let emailResult = null;
  if (shouldSendEmail && updatedReg.email && emailSender) {
    try {
      emailResult = await emailSender(updatedReg, updatedPayment);
      if (emailResult?.success) {
        await db.registration.update({
          where: { id: updatedReg.id },
          data: { confirmationEmailSentAt: new Date() }
        });
      }
    } catch (emailErr) {
      console.error('[RAZORPAY] Confirmation email error:', emailErr.message);
      emailResult = { success: false, error: emailErr.message };
    }
  }

  return {
    registration: buildPublicRegistrationSummary(updatedReg, updatedPayment, { includePrivateContact }),
    payment: updatedPayment,
    emailSent: Boolean(emailResult?.success),
    alreadyVerified: !shouldSendEmail,
    duplicatePaymentDetected
  };
}

/**
 * Step 9, 10, 11:
 * Verifies checkout signature + confirms payment with Razorpay API before updating status to PAID.
 */
export async function verifyRazorpayPayment(
  { registrationId, razorpay_order_id, razorpay_payment_id, razorpay_signature },
  { db = prisma, emailSender = sendRazorpayPaymentSuccessEmail } = {}
) {
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    throw new PaymentError(
      'Missing required Razorpay verification fields (order_id, payment_id, signature).',
      400,
      'MISSING_SIGNATURE_FIELDS'
    );
  }

  const validSignature = verifyCheckoutSignature({
    orderId: razorpay_order_id,
    paymentId: razorpay_payment_id,
    signature: razorpay_signature
  });

  if (!validSignature) {
    throw new PaymentError(
      'Invalid Razorpay payment signature. Payment could not be verified.',
      400,
      'INVALID_SIGNATURE'
    );
  }

  const paymentRecord = await db.payment.findUnique({
    where: { razorpayOrderId: razorpay_order_id },
    include: { registration: true }
  });

  if (!paymentRecord || !paymentRecord.registration) {
    throw new PaymentError('No registration payment record found for this Razorpay order.', 404, 'ORDER_NOT_FOUND');
  }

  if (registrationId && paymentRecord.registrationCode !== registrationId) {
    throw new PaymentError('Registration ID does not match this Razorpay order.', 400, 'REGISTRATION_MISMATCH');
  }

  // Idempotent return if already captured & verified
  if (
    paymentRecord.status === 'Paid' &&
    paymentRecord.razorpayPaymentId === razorpay_payment_id &&
    isRegistrationPaid(paymentRecord.registration)
  ) {
    return {
      status: 'Paid',
      alreadyVerified: true,
      emailSent: false,
      registration: buildPublicRegistrationSummary(paymentRecord.registration, paymentRecord, {
        includePrivateContact: true
      })
    };
  }

  // Confirm live/test payment status directly with Razorpay server-side API
  const rpPayment = await fetchRazorpayPayment(razorpay_payment_id);
  if (!rpPayment) {
    throw new PaymentError('Unable to fetch payment details from Razorpay.', 502, 'RAZORPAY_FETCH_FAILED');
  }

  if (rpPayment.order_id !== razorpay_order_id) {
    throw new PaymentError('Razorpay payment order_id does not match the expected order.', 400, 'ORDER_ID_MISMATCH');
  }

  if (Number(rpPayment.amount) !== paymentRecord.amountPaise) {
    throw new PaymentError(
      `Payment amount mismatch. Expected ₹${paymentRecord.amount}, got ₹${Number(rpPayment.amount) / 100}.`,
      400,
      'AMOUNT_MISMATCH'
    );
  }

  if (String(rpPayment.currency || '').toUpperCase() !== (paymentRecord.currency || 'INR')) {
    throw new PaymentError('Payment currency mismatch.', 400, 'CURRENCY_MISMATCH');
  }

  if (rpPayment.status === 'captured') {
    const result = await finalizeCapturedPayment({
      db,
      paymentRecord,
      registration: paymentRecord.registration,
      razorpayPaymentEntity: rpPayment,
      razorpaySignature: razorpay_signature,
      source: 'checkout_verify',
      emailSender
    });
    return { status: 'Paid', ...result };
  }

  if (rpPayment.status === 'authorized') {
    // Payment authorized but capture pending; keep status as Verification Pending until webhook captures
    const updatedPayment = await db.payment.update({
      where: { id: paymentRecord.id },
      data: {
        razorpayPaymentId: razorpay_payment_id,
        razorpaySignature: razorpay_signature,
        status: 'Verification Pending',
        paymentMethod: rpPayment.method || null,
        transactionReference: extractTransactionReference(rpPayment) || razorpay_payment_id,
        rawPayload: JSON.stringify(rpPayment)
      }
    });

    const updatedReg = await db.registration.update({
      where: { id: paymentRecord.registration.id },
      data: {
        paymentGateway: 'RAZORPAY',
        razorpayPaymentId: razorpay_payment_id,
        transactionId: razorpay_payment_id,
        paymentMethod: rpPayment.method || null,
        paymentStatus: 'Verification Pending',
        registrationStatus: 'Pending Verification'
      }
    });

    return {
      status: 'Verification Pending',
      alreadyVerified: false,
      emailSent: false,
      registration: buildPublicRegistrationSummary(updatedReg, updatedPayment, {
        includePrivateContact: true
      })
    };
  }

  if (rpPayment.status === 'failed') {
    const reason = rpPayment.error_description || rpPayment.error_reason || 'Payment failed at gateway.';
    await db.payment.update({
      where: { id: paymentRecord.id },
      data: {
        razorpayPaymentId: razorpay_payment_id,
        status: 'Failed',
        failureReason: reason,
        rawPayload: JSON.stringify(rpPayment)
      }
    });
    await db.registration.update({
      where: { id: paymentRecord.registration.id },
      data: {
        paymentStatus: 'Failed',
        registrationStatus: 'Payment Failed'
      }
    });
    throw new PaymentError(reason, 400, 'PAYMENT_FAILED');
  }

  throw new PaymentError(
    `Payment is currently in "${rpPayment.status}" status and cannot be marked paid yet.`,
    400,
    'UNEXPECTED_PAYMENT_STATUS'
  );
}

/**
 * Records checkout dismissal (Cancelled) or client-side payment failure (Failed).
 * Never allowed to mark a payment as Paid.
 */
export async function recordClientPaymentInterruption(
  { registrationId, razorpayOrderId, status, reason, razorpayPaymentId },
  { db = prisma } = {}
) {
  if (!['Cancelled', 'Failed'].includes(status)) {
    throw new PaymentError('Client interruption status must be Cancelled or Failed.', 400, 'INVALID_STATUS');
  }

  if (!razorpayOrderId) {
    throw new PaymentError('razorpayOrderId is required.', 400, 'MISSING_IDENTIFIER');
  }

  const paymentRecord = await db.payment.findUnique({
    where: { razorpayOrderId },
    include: { registration: true }
  });

  if (!paymentRecord || !paymentRecord.registration) {
    throw new PaymentError('Pending registration order not found.', 404, 'ORDER_NOT_FOUND');
  }

  if (registrationId && paymentRecord.registrationCode !== registrationId) {
    throw new PaymentError('Registration ID does not match this Razorpay order.', 400, 'REGISTRATION_MISMATCH');
  }

  if (isRegistrationPaid(paymentRecord.registration) || paymentRecord.status === 'Paid') {
    return {
      status: 'Paid',
      registration: buildPublicRegistrationSummary(paymentRecord.registration, paymentRecord)
    };
  }

  const regStatus = status === 'Failed' ? 'Payment Failed' : 'Pending Payment';

  const updatedPayment = await db.payment.update({
    where: { id: paymentRecord.id },
    data: {
      status,
      razorpayPaymentId: razorpayPaymentId || paymentRecord.razorpayPaymentId,
      failureReason: reason || (status === 'Cancelled' ? 'Checkout closed by delegate before completion.' : 'Payment failed.')
    }
  });

  const updatedReg = await db.registration.update({
    where: { id: paymentRecord.registration.id },
    data: {
      paymentStatus: status,
      registrationStatus: regStatus
    }
  });

  return {
    status,
    registration: buildPublicRegistrationSummary(updatedReg, updatedPayment)
  };
}

/**
 * Checks registration payment status and reconciles with Razorpay if still pending.
 */
export async function getAndReconcilePaymentStatus(
  identifier,
  { db = prisma, emailSender = sendRazorpayPaymentSuccessEmail } = {}
) {
  const q = String(identifier || '').trim();
  if (!q) {
    throw new PaymentError('Registration identifier is required.', 400, 'MISSING_IDENTIFIER');
  }

  const reg = await db.registration.findFirst({
    where: {
      OR: [
        { registrationId: q },
        { email: q.toLowerCase() },
        { mobile: q },
        { razorpayOrderId: q }
      ]
    },
    include: {
      payments: {
        orderBy: { createdAt: 'desc' },
        take: 1
      }
    }
  });

  if (!reg) {
    throw new PaymentError('No registration found matching the provided identifier.', 404, 'NOT_FOUND');
  }

  const latestPayment = reg.payments?.[0] || null;

  // Attempt safe server-side reconciliation with Razorpay if still unpaid
  if (
    !isRegistrationPaid(reg) &&
    reg.paymentGateway === 'RAZORPAY' &&
    latestPayment?.razorpayOrderId &&
    ['Pending', 'Verification Pending', 'Cancelled', 'Failed'].includes(reg.paymentStatus)
  ) {
    try {
      const orderPayments = await fetchRazorpayOrderPayments(latestPayment.razorpayOrderId);
      const items = Array.isArray(orderPayments?.items) ? orderPayments.items : [];
      const captured = items.find((p) => p.status === 'captured');
      if (captured) {
        const finalized = await finalizeCapturedPayment({
          db,
          paymentRecord: latestPayment,
          registration: reg,
          razorpayPaymentEntity: captured,
          source: 'reconcile',
          emailSender,
          includePrivateContact: false
        });
        return finalized.registration;
      }
    } catch (reconcileErr) {
      // Do not fail lookup if Razorpay polling fails (e.g. missing test keys in offline dev)
      console.warn('[RAZORPAY] Status reconciliation skipped:', reconcileErr.message);
    }
  }

  return buildPublicRegistrationSummary(reg, latestPayment);
}

/**
 * Step 3 (Webhooks):
 * Verifies raw request body HMAC-SHA256 signature and processes events idempotently.
 */
export async function processRazorpayWebhook(
  { rawBody, signature, eventIdHeader },
  { db = prisma, emailSender = sendRazorpayPaymentSuccessEmail } = {}
) {
  const valid = verifyWebhookSignature({ rawBody, signature });
  if (!valid) {
    throw new PaymentError('Invalid Razorpay webhook signature.', 400, 'INVALID_WEBHOOK_SIGNATURE');
  }

  const rawString = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  let payload;
  try {
    payload = JSON.parse(rawString);
  } catch {
    throw new PaymentError('Invalid webhook JSON payload.', 400, 'INVALID_WEBHOOK_JSON');
  }

  const eventType = payload?.event;
  if (!eventType) {
    throw new PaymentError('Missing webhook event type.', 400, 'MISSING_EVENT_TYPE');
  }

  const paymentEntity = payload?.payload?.payment?.entity || null;
  const orderEntity = payload?.payload?.order?.entity || null;
  const refundEntity = payload?.payload?.refund?.entity || null;

  const orderId = paymentEntity?.order_id || orderEntity?.id || null;
  const paymentId = paymentEntity?.id || refundEntity?.payment_id || null;

  const payloadDigest = crypto.createHash('sha256').update(rawString).digest('hex').slice(0, 16);
  const eventId =
    (eventIdHeader && String(eventIdHeader).trim()) ||
    `${eventType}:${paymentId || orderId || 'unknown'}:${payload?.created_at || payloadDigest}`;

  // Idempotency check
  const existingEvent = await db.paymentWebhookEvent.findUnique({ where: { eventId } });
  if (existingEvent) {
    return { received: true, duplicate: true, eventId, eventType };
  }

  let processingStatus = 'Processed';
  let resultSummary = null;

  if (eventType === 'payment.captured') {
    if (!paymentEntity?.order_id) {
      processingStatus = 'Ignored_MissingOrder';
    } else {
      const paymentRecord = await db.payment.findUnique({
        where: { razorpayOrderId: paymentEntity.order_id },
        include: { registration: true }
      });

      if (!paymentRecord || !paymentRecord.registration) {
        processingStatus = 'Ignored_UnknownOrder';
      } else {
        resultSummary = await finalizeCapturedPayment({
          db,
          paymentRecord,
          registration: paymentRecord.registration,
          razorpayPaymentEntity: paymentEntity,
          source: 'webhook_payment_captured',
          emailSender
        });
      }
    }
  } else if (eventType === 'order.paid') {
    const targetOrderId = orderEntity?.id || paymentEntity?.order_id;
    if (!targetOrderId) {
      processingStatus = 'Ignored_MissingOrder';
    } else {
      const paymentRecord = await db.payment.findUnique({
        where: { razorpayOrderId: targetOrderId },
        include: { registration: true }
      });

      if (!paymentRecord || !paymentRecord.registration) {
        processingStatus = 'Ignored_UnknownOrder';
      } else {
        let resolvedPayment = paymentEntity;
        if (!resolvedPayment || resolvedPayment.status !== 'captured') {
          const orderPayments = await fetchRazorpayOrderPayments(targetOrderId);
          resolvedPayment = (orderPayments?.items || []).find((p) => p.status === 'captured') || resolvedPayment;
        }

        if (resolvedPayment && resolvedPayment.status === 'captured') {
          resultSummary = await finalizeCapturedPayment({
            db,
            paymentRecord,
            registration: paymentRecord.registration,
            razorpayPaymentEntity: resolvedPayment,
            source: 'webhook_order_paid',
            emailSender
          });
        } else if (
          orderEntity &&
          Number(orderEntity.amount_paid) === paymentRecord.amountPaise &&
          String(orderEntity.currency || '').toUpperCase() === (paymentRecord.currency || 'INR')
        ) {
          // Order confirmed paid even if payment entity wasn't attached
          const syntheticEntity = {
            id: paymentRecord.razorpayPaymentId || `order_paid_${targetOrderId}`,
            order_id: targetOrderId,
            amount: orderEntity.amount_paid,
            currency: orderEntity.currency,
            status: 'captured',
            method: paymentRecord.paymentMethod || 'online',
            created_at: orderEntity.created_at
          };
          resultSummary = await finalizeCapturedPayment({
            db,
            paymentRecord,
            registration: paymentRecord.registration,
            razorpayPaymentEntity: syntheticEntity,
            source: 'webhook_order_paid',
            emailSender
          });
        } else {
          throw new PaymentError('order.paid event amount or currency mismatch.', 400, 'AMOUNT_MISMATCH');
        }
      }
    }
  } else if (eventType === 'payment.failed') {
    if (paymentEntity?.order_id) {
      const paymentRecord = await db.payment.findUnique({
        where: { razorpayOrderId: paymentEntity.order_id },
        include: { registration: true }
      });
      if (paymentRecord && paymentRecord.registration && !isRegistrationPaid(paymentRecord.registration)) {
        const reason =
          paymentEntity.error_description ||
          paymentEntity.error_reason ||
          'Payment failed at Razorpay gateway.';
        await db.payment.update({
          where: { id: paymentRecord.id },
          data: {
            razorpayPaymentId: paymentEntity.id || paymentRecord.razorpayPaymentId,
            status: 'Failed',
            paymentMethod: paymentEntity.method || paymentRecord.paymentMethod,
            failureReason: reason,
            rawPayload: JSON.stringify(paymentEntity)
          }
        });
        await db.registration.update({
          where: { id: paymentRecord.registration.id },
          data: {
            paymentStatus: 'Failed',
            registrationStatus: 'Payment Failed'
          }
        });
      }
    }
  } else if (eventType === 'refund.created' || eventType === 'refund.processed') {
    const targetPaymentId = refundEntity?.payment_id || paymentId;
    if (targetPaymentId) {
      const paymentRecord = await db.payment.findUnique({
        where: { razorpayPaymentId: targetPaymentId },
        include: { registration: true }
      });
      if (paymentRecord && paymentRecord.registration) {
        const nextPaymentStatus = eventType === 'refund.processed' ? 'Refunded' : 'Refund Initiated';
        await db.payment.update({
          where: { id: paymentRecord.id },
          data: {
            status: nextPaymentStatus,
            rawPayload: JSON.stringify(payload)
          }
        });
        await db.registration.update({
          where: { id: paymentRecord.registration.id },
          data: {
            paymentStatus: nextPaymentStatus,
            registrationStatus: eventType === 'refund.processed' ? 'Refunded' : paymentRecord.registration.registrationStatus
          }
        });
      }
    }
  } else {
    processingStatus = 'Ignored_UnhandledEvent';
  }

  await db.paymentWebhookEvent.create({
    data: {
      eventId,
      eventType,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      status: processingStatus,
      payload: rawString
    }
  });

  return {
    received: true,
    duplicate: false,
    eventId,
    eventType,
    status: processingStatus,
    result: resultSummary
  };
}

/**
 * Automated reconciliation & unsent confirmation email retry for pending Razorpay orders.
 */
export async function reconcilePendingPayments({
  db = prisma,
  emailSender = sendRazorpayPaymentSuccessEmail,
  olderThanMinutes = 5,
  limit = 25
} = {}) {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000);
  const pendingPayments = await db.payment.findMany({
    where: {
      gateway: 'RAZORPAY',
      status: { in: ['Pending', 'Verification Pending', 'Cancelled'] },
      createdAt: { lte: cutoff }
    },
    include: { registration: true },
    orderBy: { createdAt: 'desc' },
    take: limit
  });

  let reconciledCount = 0;
  let duplicateCount = 0;
  let emailsRetried = 0;

  for (const paymentRecord of pendingPayments) {
    if (!paymentRecord.registration || !paymentRecord.razorpayOrderId) continue;
    try {
      const orderPayments = await fetchRazorpayOrderPayments(paymentRecord.razorpayOrderId);
      const captured = (orderPayments?.items || []).find((p) => p.status === 'captured');
      if (captured) {
        const res = await finalizeCapturedPayment({
          db,
          paymentRecord,
          registration: paymentRecord.registration,
          razorpayPaymentEntity: captured,
          source: 'scheduled_reconcile',
          emailSender,
          includePrivateContact: false
        });
        reconciledCount++;
        if (res.duplicatePaymentDetected) duplicateCount++;
        if (res.emailSent) emailsRetried++;
      }
    } catch (err) {
      console.warn(`[RECONCILE] Order ${paymentRecord.razorpayOrderId} check failed:`, err.message);
    }
  }

  // Also retry confirmation emails for PAID Razorpay registrations where email delivery failed earlier
  const unsentPaid = await db.registration.findMany({
    where: {
      paymentGateway: 'RAZORPAY',
      paymentStatus: 'Paid',
      confirmationEmailSentAt: null
    },
    take: limit
  });

  for (const reg of unsentPaid) {
    if (!reg.email || !emailSender) continue;
    try {
      const emailRes = await emailSender(reg);
      if (emailRes?.success) {
        await db.registration.update({
          where: { id: reg.id },
          data: { confirmationEmailSentAt: new Date() }
        });
        emailsRetried++;
      }
    } catch (err) {
      console.warn(`[EMAIL RETRY] Failed for ${reg.registrationId}:`, err.message);
    }
  }

  return {
    checkedPending: pendingPayments.length,
    reconciledCount,
    duplicateCount,
    checkedUnsentEmails: unsentPaid.length,
    emailsRetried
  };
}
