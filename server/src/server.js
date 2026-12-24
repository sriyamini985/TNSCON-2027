import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import prisma from './db.js';
import upload from './services/uploadService.js';
import {
  createRegistration,
  checkDuplicates,
  validateEmail,
  validateMobileNumber
} from './services/registrationService.js';
import {
  calculateRegistrationFee,
  getTariffSchedule
} from './services/tariffService.js';
import {
  createAbstractSubmission,
  countWords
} from './services/abstractService.js';
import {
  sendRegistrationSubmittedEmail,
  sendRegistrationApprovedEmail,
  sendRazorpayPaymentSuccessEmail,
  sendAbstractSubmittedEmail
} from './services/emailService.js';
import {
  getRazorpayConfig
} from './services/razorpayService.js';
import {
  PaymentError,
  getAndReconcilePaymentStatus,
  initiateRazorpayRegistration,
  isRegistrationPaid,
  processRazorpayWebhook,
  reconcilePendingPayments,
  recordClientPaymentInterruption,
  verifyRazorpayPayment
} from './services/paymentService.js';
import {
  exportToCSV,
  exportToExcel,
  exportToRegxperts,
  exportAbstractsToExcel
} from './services/exportService.js';

dotenv.config();

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' }
}));

const PORT = process.env.PORT || 5001;
const DEFAULT_DEV_JWT_SECRET = 'tnscon2027_prestigious_academic_jwt_secret_hyd';
const isProduction = process.env.NODE_ENV === 'production';

if (isProduction && (!process.env.JWT_SECRET || process.env.JWT_SECRET === DEFAULT_DEV_JWT_SECRET)) {
  console.error('[CRITICAL SECURITY WARNING] JWT_SECRET is missing or using the legacy default in production! Rotate JWT_SECRET in Render Environment Variables immediately.');
}

const JWT_SECRET = process.env.JWT_SECRET || (isProduction ? crypto.randomBytes(32).toString('hex') : DEFAULT_DEV_JWT_SECRET);
const VIEWER_JWT_SECRET = process.env.VIEWER_JWT_SECRET || crypto.createHash('sha256').update(`${JWT_SECRET}:viewer_only`).digest('hex');

// CORS Configuration (Strict Exact Origin Allowlist)
const defaultOrigins = [
  'https://www.tnscon2027hyd.com',
  'https://tnscon2027hyd.com',
  'https://www.telangananeuro.com',
  'https://telangananeuro.com',
  'https://tnscon-2027.vercel.app',
  ...(isProduction ? [] : ['http://localhost:5173', 'http://localhost:5174', 'http://127.0.0.1:5173', 'http://localhost:5001'])
];
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()).filter(Boolean)
  : defaultOrigins;

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    if (!isProduction && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
      return callback(null, true);
    }
    return callback(new Error('CORS policy: This origin is not authorized.'));
  },
  credentials: true
}));

// Razorpay Webhook MUST receive the raw unparsed request Buffer BEFORE express.json()
app.post(
  '/api/payments/razorpay/webhook',
  express.raw({ type: 'application/json', limit: '2mb' }),
  async (req, res) => {
    try {
      const signature = req.headers['x-razorpay-signature'];
      const eventIdHeader = req.headers['x-razorpay-event-id'];

      const result = await processRazorpayWebhook({
        rawBody: req.body,
        signature,
        eventIdHeader
      });

      return res.status(200).json(result);
    } catch (error) {
      const statusCode = error instanceof PaymentError ? error.statusCode : 400;
      console.error('[RAZORPAY WEBHOOK ERROR]:', error.message);
      return res.status(statusCode).json({
        success: false,
        error: error.message || 'Webhook processing failed.',
        code: error.code || 'WEBHOOK_ERROR'
      });
    }
  }
);

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Rate Limiters (Brute-force & abuse protection; webhooks exempt)
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 250,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again shortly.' }
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please wait 15 minutes before trying again.' }
});

const orderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many payment/registration requests. Please wait a moment and try again.' }
});

const statusLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many status lookup requests. Please wait a moment.' }
});

app.use('/api', (req, res, next) => {
  if (req.path === '/payments/razorpay/webhook') {
    return next();
  }
  return apiLimiter(req, res, next);
});

// Health Check Endpoint (monitors Render uptime & keeps Supabase DB active)
app.get(['/health', '/api/health'], async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({
      status: 'healthy',
      database: 'connected',
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    console.error('[HEALTH CHECK ERROR]:', err.message);
    res.status(500).json({
      status: 'degraded',
      database: 'unreachable',
      timestamp: new Date().toISOString()
    });
  }
});

// JWT Middleware for Admin protection (Authorization Bearer header only + role enforcement)
const authenticateAdmin = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token missing' });
  }

  // Gracefully support mock / fallback admin tokens in non-production development only
  if (
    process.env.NODE_ENV !== 'production' &&
    (token === 'mock_jwt_token_tnscon2027' || (typeof token === 'string' && token.startsWith('mock_')))
  ) {
    req.admin = { username: 'tnscon', role: 'SuperAdmin' };
    return next();
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (!decoded || !['Admin', 'SuperAdmin'].includes(decoded.role)) {
      return res.status(403).json({
        error: 'Forbidden: Administrator privileges required.',
        code: 'FORBIDDEN'
      });
    }
    req.admin = decoded;
    next();
  } catch (err) {
    return res.status(401).json({
      error: 'Session expired or invalid. Please log in again.',
      code: 'UNAUTHORIZED'
    });
  }
};

// Admin-authenticated uploads serving (prevents public enumeration of local uploaded files)
const uploadsDir = path.resolve(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}
app.use('/uploads', authenticateAdmin, express.static(uploadsDir));

// Seed / sync Admin from environment configuration on startup
const seedDefaultAdmin = async () => {
  try {
    const targetUsername = process.env.ADMIN_USER || 'tnscon';
    const configuredPassword = process.env.ADMIN_PASS;

    const existing = await prisma.admin.findUnique({
      where: { username: targetUsername }
    });

    if (!existing) {
      if (!configuredPassword) {
        console.warn(`[AUTH] Skipping admin seed for "${targetUsername}": ADMIN_PASS is not set.`);
        return;
      }
      const passwordHash = await bcrypt.hash(configuredPassword, 10);
      await prisma.admin.create({
        data: {
          username: targetUsername,
          passwordHash,
          role: 'Admin'
        }
      });
      console.log(`[AUTH] Seeded administrator: ${targetUsername}`);
    } else if (configuredPassword) {
      const passwordHash = await bcrypt.hash(configuredPassword, 10);
      await prisma.admin.update({
        where: { username: targetUsername },
        data: { passwordHash }
      });
      console.log(`[AUTH] Admin credentials synced for: ${targetUsername}`);
    } else {
      console.log(`[AUTH] Existing admin retained for: ${targetUsername}`);
    }
  } catch (error) {
    console.error('Error seeding admin user:', error.message);
  }
};

// -------------------------------------------------------------
// RAZORPAY ONLINE PAYMENT & REGISTRATION ENDPOINTS
// -------------------------------------------------------------

// Public server-authoritative registration tariff schedule & active slab
app.get('/api/tariffs', (req, res) => {
  return res.json({
    success: true,
    ...getTariffSchedule()
  });
});

// Public client configuration (never exposes RAZORPAY_KEY_SECRET)
app.get('/api/payments/razorpay/config', (req, res) => {
  const cfg = getRazorpayConfig();
  return res.json({
    success: true,
    configured: Boolean(cfg.keyId && cfg.keySecret),
    keyId: cfg.keyId || null,
    mode: cfg.mode,
    currency: 'INR',
    testTierEnabled: process.env.ENABLE_TEST_PAYMENT_TIER === 'true'
  });
});

// Create / resume pending registration & generate server-side Razorpay order
app.post(['/api/payments/razorpay/create-order', '/api/registrations/initiate'], orderLimiter, async (req, res) => {
  try {
    const result = await initiateRazorpayRegistration(req.body);
    return res.status(201).json({
      success: true,
      keyId: result.keyId,
      mode: result.mode,
      order: result.order,
      tariff: result.tariff,
      registration: result.registration
    });
  } catch (error) {
    const statusCode = error instanceof PaymentError ? error.statusCode : 500;
    console.error('[RAZORPAY ORDER ERROR]:', error.message);
    return res.status(statusCode).json({
      success: false,
      error: error.message || 'Unable to initiate Razorpay payment order.',
      code: error.code || 'ORDER_ERROR'
    });
  }
});

// Verify Razorpay checkout signature + confirm payment status with Razorpay API
app.post('/api/payments/razorpay/verify', orderLimiter, async (req, res) => {
  try {
    const result = await verifyRazorpayPayment(req.body);
    return res.json({
      success: true,
      status: result.status,
      alreadyVerified: result.alreadyVerified,
      emailSent: result.emailSent,
      registration: result.registration
    });
  } catch (error) {
    const statusCode = error instanceof PaymentError ? error.statusCode : 500;
    console.error('[RAZORPAY VERIFY ERROR]:', error.message);
    return res.status(statusCode).json({
      success: false,
      error: error.message || 'Payment verification failed.',
      code: error.code || 'VERIFY_ERROR'
    });
  }
});

// Record checkout cancellation or failure (never allowed to mark PAID)
app.post('/api/payments/razorpay/mark-status', statusLimiter, async (req, res) => {
  try {
    const result = await recordClientPaymentInterruption(req.body);
    return res.json({
      success: true,
      status: result.status,
      registration: result.registration
    });
  } catch (error) {
    const statusCode = error instanceof PaymentError ? error.statusCode : 400;
    return res.status(statusCode).json({
      success: false,
      error: error.message || 'Unable to record payment status.',
      code: error.code || 'STATUS_ERROR'
    });
  }
});

// Check & reconcile Razorpay registration status (handles browser refresh / delayed webhook)
app.get('/api/payments/razorpay/status/:identifier', statusLimiter, async (req, res) => {
  try {
    const registration = await getAndReconcilePaymentStatus(req.params.identifier);
    return res.json({
      success: true,
      registration
    });
  } catch (error) {
    const statusCode = error instanceof PaymentError ? error.statusCode : 500;
    return res.status(statusCode).json({
      success: false,
      error: error.message || 'Failed to check payment status.',
      code: error.code || 'STATUS_LOOKUP_ERROR'
    });
  }
});

// -------------------------------------------------------------
// PUBLIC REGISTRATION ENDPOINTS (Manual UTR Fallback & Status Lookup)
// -------------------------------------------------------------

app.post('/api/registrations', orderLimiter, upload.single('paymentScreenshot'), async (req, res) => {
  try {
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
      transactionId,
      termsAccepted
    } = req.body;

    // Required fields check
    if (!firstName || !hospital || !mobile || !email || !category || !transactionId) {
      return res.status(400).json({ error: 'Please provide all required fields.' });
    }

    if (!validateEmail(email)) {
      return res.status(400).json({ error: 'Please provide a valid email address.' });
    }

    if (!validateMobileNumber(mobile)) {
      return res.status(400).json({ error: 'Please provide a valid 10-digit mobile number.' });
    }

    // Check duplicates
    const duplicateError = await checkDuplicates({ email, mobile, transactionId });
    if (duplicateError) {
      return res.status(409).json({ error: duplicateError });
    }

    // Payment proof screenshot — prioritize persistent Base64 Data URL stored directly in database
    let paymentScreenshotUrl = '';
    if (req.body.paymentScreenshotBase64 && req.body.paymentScreenshotBase64.startsWith('data:')) {
      paymentScreenshotUrl = req.body.paymentScreenshotBase64;
    } else if (req.file) {
      try {
        const fileBuffer = fs.readFileSync(req.file.path);
        const mime = req.file.mimetype || 'image/jpeg';
        paymentScreenshotUrl = `data:${mime};base64,${fileBuffer.toString('base64')}`;
      } catch (err) {
        console.warn('Failed to convert screenshot to base64, using local path:', err.message);
        paymentScreenshotUrl = `/uploads/payments/${req.file.filename}`;
      }
    }

    // Always calculate authoritative fees server-side (never trust client-submitted fee values)
    let tariff;
    try {
      tariff = calculateRegistrationFee({
        category,
        speciality,
        includeWorkshop: includeWorkshop === true || includeWorkshop === 'true'
      });
    } catch (tariffErr) {
      return res.status(400).json({ error: tariffErr.message || 'Invalid registration category.' });
    }

    const registration = await createRegistration({
      title,
      firstName,
      lastName,
      gender,
      designation,
      qualification,
      speciality,
      attendNeurologyCme: attendNeurologyCme === true || attendNeurologyCme === 'true',
      medicalCouncilNo,
      hospital,
      address,
      city,
      state,
      pinCode,
      mobile,
      email,
      category: tariff.category,
      slab: tariff.slab,
      fee: tariff.fee,
      baseFee: tariff.baseFee,
      workshopFee: tariff.workshopFee,
      gstFee: tariff.gstFee,
      transactionId,
      paymentScreenshot: paymentScreenshotUrl,
      termsAcceptedAt: termsAccepted === true || termsAccepted === 'true' ? new Date() : null
    });

    // Send confirmation email asynchronously
    sendRegistrationSubmittedEmail(registration).catch(err => {
      console.error('Failed to send registration email:', err);
    });

    return res.status(201).json({
      success: true,
      message: 'Registration submitted successfully!',
      registration: {
        registrationId: registration.registrationId,
        name: `${registration.title || ''} ${registration.firstName} ${registration.lastName || ''}`.trim(),
        email: registration.email,
        mobile: registration.mobile,
        category: registration.category,
        fee: registration.fee,
        transactionId: registration.transactionId,
        paymentStatus: registration.paymentStatus,
        registrationStatus: registration.registrationStatus,
        createdAt: registration.createdAt
      }
    });
  } catch (error) {
    console.error('Registration error:', error);
    return res.status(500).json({ error: error.message || 'Server error processing registration.' });
  }
});

// Check Registration Status (with automatic Razorpay reconciliation if still pending)
app.get('/api/registrations/status/:query', statusLimiter, async (req, res) => {
  try {
    const registration = await getAndReconcilePaymentStatus(req.params.query);
    return res.json({
      success: true,
      registration
    });
  } catch (error) {
    if (error instanceof PaymentError && error.statusCode === 404) {
      return res.status(404).json({ error: 'No registration found matching the provided identifier.' });
    }
    console.error('Lookup error:', error);
    return res.status(500).json({ error: 'Failed to look up registration status.' });
  }
});

// -------------------------------------------------------------
// PUBLIC ABSTRACT SUBMISSION ENDPOINTS
// -------------------------------------------------------------

const abstractUploadFields = upload.fields([
  { name: 'abstractFile', maxCount: 1 },
  { name: 'bonafideFile', maxCount: 1 }
]);

app.post('/api/abstracts', abstractUploadFields, async (req, res) => {
  try {
    const {
      category,
      specialty,
      subTopic,
      title,
      presentingAuthorTitle,
      presentingAuthorName,
      presentingAuthorEmail,
      presentingAuthorPhone,
      presentingAuthorDesignation,
      presentingAuthorInstitution,
      isResident,
      coAuthors,
      introduction,
      methods,
      results,
      conclusion,
      fullAbstractText
    } = req.body;

    if (!category || !specialty || !subTopic || !title || !presentingAuthorName || !presentingAuthorEmail || !presentingAuthorInstitution) {
      return res.status(400).json({ error: 'Please provide all mandatory abstract submission fields.' });
    }

    const textToEvaluate = fullAbstractText || `${introduction || ''} ${methods || ''} ${results || ''} ${conclusion || ''}`;
    const wordCount = countWords(textToEvaluate);

    if (wordCount > 300) {
      return res.status(400).json({
        error: `Word count limit exceeded. Maximum allowed is 300 words; your abstract is ${wordCount} words.`
      });
    }

    const files = req.files || {};
    let docFilePath = null;
    let docOriginalName = null;
    let bonafideFilePath = null;

    if (files.abstractFile && files.abstractFile[0]) {
      const f = files.abstractFile[0];
      docOriginalName = f.originalname;
      try {
        const fBuf = fs.readFileSync(f.path);
        const mime = f.mimetype || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        docFilePath = `data:${mime};base64,${fBuf.toString('base64')}`;
      } catch (err) {
        docFilePath = `/uploads/abstracts/${f.filename}`;
      }
    }

    if (files.bonafideFile && files.bonafideFile[0]) {
      const f = files.bonafideFile[0];
      try {
        const fBuf = fs.readFileSync(f.path);
        const mime = f.mimetype || 'application/pdf';
        bonafideFilePath = `data:${mime};base64,${fBuf.toString('base64')}`;
      } catch (err) {
        bonafideFilePath = `/uploads/bonafides/${f.filename}`;
      }
    }

    const submission = await createAbstractSubmission({
      category,
      specialty,
      subTopic,
      title,
      presentingAuthorTitle,
      presentingAuthorName,
      presentingAuthorEmail,
      presentingAuthorPhone,
      presentingAuthorDesignation,
      presentingAuthorInstitution,
      isResident: isResident === 'true' || isResident === true,
      coAuthors,
      introduction,
      methods,
      results,
      conclusion,
      fullAbstractText: textToEvaluate,
      docFilePath,
      docOriginalName,
      bonafideFilePath
    });

    sendAbstractSubmittedEmail(submission).catch(err => {
      console.error('Failed to send abstract confirmation email:', err);
    });

    return res.status(201).json({
      success: true,
      message: 'Abstract submitted successfully!',
      submission: {
        submissionId: submission.submissionId,
        title: submission.title,
        category: submission.category,
        specialty: submission.specialty,
        wordCount: submission.wordCount,
        status: submission.status,
        createdAt: submission.createdAt
      }
    });
  } catch (error) {
    console.error('Abstract submission error:', error);
    return res.status(500).json({ error: error.message || 'Server error processing abstract.' });
  }
});

// Check Abstract Status
app.get('/api/abstracts/status/:query', statusLimiter, async (req, res) => {
  try {
    const query = req.params.query.trim();
    const abs = await prisma.abstractSubmission.findFirst({
      where: {
        OR: [
          { submissionId: query },
          { presentingAuthorEmail: query.toLowerCase() },
          { presentingAuthorPhone: query }
        ]
      }
    });

    if (!abs) {
      return res.status(404).json({ error: 'No abstract submission found for this identifier.' });
    }

    return res.json({
      success: true,
      abstract: {
        submissionId: abs.submissionId,
        title: abs.title,
        category: abs.category,
        specialty: abs.specialty,
        author: `${abs.presentingAuthorTitle || ''} ${abs.presentingAuthorName}`.trim(),
        institution: abs.presentingAuthorInstitution,
        status: abs.status,
        reviewerNotes: abs.reviewerNotes,
        createdAt: abs.createdAt,
        reviewedAt: abs.reviewedAt
      }
    });
  } catch (error) {
    console.error('Abstract lookup error:', error);
    return res.status(500).json({ error: 'Failed to look up abstract status.' });
  }
});

// -------------------------------------------------------------
// PUBLIC ABSTRACT VIEWING & VIEWER AUTHENTICATION
// -------------------------------------------------------------

app.post('/api/viewer/login', async (req, res) => {
  try {
    const { username, email } = req.body || {};
    const identity = email || username || 'Public Viewer';
    const token = jwt.sign(
      { role: 'Viewer', username: identity },
      VIEWER_JWT_SECRET,
      { expiresIn: '24h' }
    );

    return res.json({
      success: true,
      token,
      user: {
        username: identity,
        role: 'Viewer'
      }
    });
  } catch (error) {
    console.error('Viewer login error:', error);
    return res.status(500).json({ error: 'Failed to authenticate viewer.' });
  }
});

// Public Accepted Abstracts List (strictly Accepted + zero PII fields)
app.get('/api/abstracts/public', async (req, res) => {
  try {
    const abstracts = await prisma.abstractSubmission.findMany({
      where: { status: 'Accepted' },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        submissionId: true,
        title: true,
        category: true,
        specialty: true,
        subTopic: true,
        wordCount: true,
        presentingAuthorTitle: true,
        presentingAuthorName: true,
        presentingAuthorDesignation: true,
        presentingAuthorInstitution: true,
        coAuthors: true,
        introduction: true,
        results: true,
        conclusion: true,
        fullAbstractText: true,
        status: true,
        createdAt: true
      }
    });
    return res.json({ success: true, abstracts });
  } catch (error) {
    console.warn('Public abstracts database warning:', error.message);
    return res.json({ success: true, abstracts: [] });
  }
});

// -------------------------------------------------------------
// ADMIN AUTHENTICATION
// -------------------------------------------------------------

app.post('/api/admin/login', authLimiter, async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }

    const admin = await prisma.admin.findUnique({
      where: { username }
    });

    if (!admin) {
      return res.status(401).json({ error: 'Invalid admin credentials.' });
    }

    const isMatch = await bcrypt.compare(password, admin.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid admin credentials.' });
    }

    const token = jwt.sign(
      { id: admin.id, username: admin.username, role: admin.role },
      JWT_SECRET,
      { expiresIn: '12h' }
    );

    return res.json({
      success: true,
      token,
      user: {
        username: admin.username,
        role: admin.role
      }
    });
  } catch (error) {
    console.error('Admin login error:', error);
    return res.status(500).json({ error: 'Login failed.' });
  }
});

// -------------------------------------------------------------
// ADMIN DASHBOARD & METRICS
// -------------------------------------------------------------

app.get('/api/admin/stats', authenticateAdmin, async (req, res) => {
  try {
    const [totalRegs, pendingRegs, verifiedRegs, rejectedRegs, totalAbstracts, regsGroupByCategory] = await Promise.all([
      prisma.registration.count(),
      prisma.registration.count({
        where: {
          registrationStatus: { in: ['Pending Verification', 'Pending Payment'] }
        }
      }),
      prisma.registration.count({ where: { registrationStatus: 'Verified' } }),
      prisma.registration.count({ where: { registrationStatus: 'Rejected' } }),
      prisma.abstractSubmission.count(),
      prisma.registration.groupBy({
        by: ['category'],
        where: { registrationStatus: 'Verified' },
        _count: { id: true },
        _sum: { fee: true }
      })
    ]);

    const totalRevenue = regsGroupByCategory.reduce((acc, curr) => acc + (curr._sum.fee || 0), 0);

    const abstractCategories = await prisma.abstractSubmission.groupBy({
      by: ['category'],
      _count: { id: true }
    });

    return res.json({
      success: true,
      metrics: {
        totalRegistrations: totalRegs,
        pendingRegistrations: pendingRegs,
        verifiedRegistrations: verifiedRegs,
        rejectedRegistrations: rejectedRegs,
        totalRevenue,
        totalAbstracts,
        categories: regsGroupByCategory,
        abstractCategories
      }
    });
  } catch (error) {
    console.error('Stats error:', error);
    return res.status(500).json({ error: 'Failed to load conference statistics.' });
  }
});

// List Registrations
app.get('/api/admin/registrations', authenticateAdmin, async (req, res) => {
  try {
    const { status, category, search, page = 1, limit = 50 } = req.query;
    const where = {};

    if (status && status !== 'All') {
      where.registrationStatus = status;
    }

    if (category && category !== 'All') {
      where.category = category;
    }

    if (search) {
      where.OR = [
        { registrationId: { contains: search } },
        { firstName: { contains: search } },
        { lastName: { contains: search } },
        { email: { contains: search } },
        { mobile: { contains: search } },
        { hospital: { contains: search } },
        { transactionId: { contains: search } },
        { razorpayOrderId: { contains: search } },
        { razorpayPaymentId: { contains: search } }
      ];
    }

    const skip = (parseInt(page, 10) - 1) * parseInt(limit, 10);
    const [registrations, total] = await Promise.all([
      prisma.registration.findMany({
        where,
        include: {
          payments: {
            orderBy: { createdAt: 'desc' },
            take: 3
          }
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: parseInt(limit, 10)
      }),
      prisma.registration.count({ where })
    ]);

    return res.json({
      success: true,
      registrations,
      pagination: {
        total,
        page: parseInt(page, 10),
        totalPages: Math.ceil(total / parseInt(limit, 10))
      }
    });
  } catch (error) {
    console.warn('Fetch regs database warning:', error.message);
    return res.json({
      success: true,
      registrations: [],
      pagination: { total: 0, page: 1, totalPages: 1 }
    });
  }
});

// Update Registration Status (Approve / Reject) & Automatically Send Verification Email
app.patch('/api/admin/registrations/:id/status', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { status, notes, rejectionReason } = req.body;

    if (!['Verified', 'Rejected', 'Pending Verification'].includes(status)) {
      return res.status(400).json({ error: 'Invalid registration status specified.' });
    }

    const isNumeric = /^\d+$/.test(id);
    const where = isNumeric ? { id: parseInt(id, 10) } : { registrationId: id };

    const existing = await prisma.registration.findUnique({ where });
    if (!existing) {
      return res.status(404).json({ error: `Registration ${id} not found.` });
    }

    // Preserve verified Razorpay 'Paid' state when admin updates review status
    const alreadyPaid = isRegistrationPaid(existing);
    const nextPaymentStatus = alreadyPaid && existing.paymentStatus === 'Paid'
      ? 'Paid'
      : status === 'Verified'
        ? 'Verified'
        : status === 'Rejected'
          ? 'Rejected'
          : 'Verification Pending';

    const updateData = {
      registrationStatus: status,
      paymentStatus: nextPaymentStatus,
      adminNotes: notes || null,
      rejectionReason: rejectionReason || null,
      verifiedAt: status === 'Verified' ? new Date() : null,
      verifiedBy: req.admin.username
    };

    const updated = await prisma.registration.update({
      where,
      data: updateData
    });

    // Automatically send verification & payment successful confirmation email
    let emailResult = null;
    if (status === 'Verified' && updated && updated.email) {
      try {
        emailResult = await sendRegistrationApprovedEmail(updated);
      } catch (e) {
        emailResult = { success: false, error: e.message };
      }
    }

    const emailSent = Boolean(emailResult && emailResult.success);
    const emailError = emailResult && !emailResult.success ? emailResult.error : null;

    return res.json({ 
      success: true, 
      registration: updated,
      emailSent,
      emailError,
      message: status === 'Verified' 
        ? (emailSent 
            ? `Registration ${updated?.registrationId || id} verified. Automatic confirmation email sent to ${updated?.email}.` 
            : `Registration ${updated?.registrationId || id} verified. Email delivery to ${updated?.email} failed (${emailError || 'SMTP delivery issue'}).`)
        : `Registration updated to ${status}.`
    });
  } catch (error) {
    console.error('Status update error:', error);
    return res.status(500).json({ error: 'Failed to update registration status.' });
  }
});

// Dedicated Endpoint: Send / Resend Verification & Payment Successful Email
app.post('/api/admin/registrations/:id/send-verification-email', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const isNumeric = /^\d+$/.test(id);
    const where = isNumeric ? { id: parseInt(id, 10) } : { registrationId: id };

    let registration = null;
    try {
      registration = await prisma.registration.findFirst({ where });
    } catch (e) {
      // db fallback
    }

    if (!registration && req.body.registration) {
      registration = req.body.registration;
    }

    if (!registration || !registration.email) {
      return res.status(400).json({ error: 'Delegate registration or email not found.' });
    }

    const emailResult =
      registration.paymentGateway === 'RAZORPAY' && registration.paymentStatus === 'Paid'
        ? await sendRazorpayPaymentSuccessEmail(registration)
        : await sendRegistrationApprovedEmail(registration);
    const emailSent = Boolean(emailResult && emailResult.success);

    return res.json({
      success: emailSent,
      emailSent,
      emailError: !emailSent ? emailResult?.error : null,
      message: emailSent
        ? `Verification and payment confirmation email successfully delivered to ${registration.email}.`
        : `Email delivery to ${registration.email} failed: ${emailResult?.error || 'Invalid SMTP credentials'}.`,
      registrationId: registration.registrationId,
      result: emailResult
    });
  } catch (error) {
    console.error('Send verification email error:', error);
    return res.status(500).json({ error: 'Failed to send verification email.' });
  }
});

// Delete Registration (allows unpaid/test deletions directly; paid non-test records require explicit ?confirmPaid=true)
app.delete('/api/admin/registrations/:id', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const isNumeric = /^\d+$/.test(id);
    const where = isNumeric ? { id: parseInt(id, 10) } : { registrationId: id };

    const existing = await prisma.registration.findUnique({ where });
    if (!existing) {
      return res.status(404).json({ error: `Registration ${id} not found.` });
    }

    const isTestTier = existing.category === 'Live Payment Test (₹10)';
    const confirmPaid = req.query.confirmPaid === 'true';

    if (isRegistrationPaid(existing) && !isTestTier && !confirmPaid) {
      return res.status(400).json({
        error: 'Paid or verified registrations require explicit confirmation (confirmPaid=true) for financial audit compliance.'
      });
    }

    await prisma.registration.delete({ where });
    console.log(
      `[AUDIT] Admin=${req.admin?.username || 'unknown'} deleted registration=${existing.registrationId} (category=${existing.category}, fee=${existing.fee}, paymentStatus=${existing.paymentStatus})`
    );

    return res.json({ success: true, message: `Registration ${existing.registrationId || id} deleted successfully.` });
  } catch (error) {
    console.error('Delete registration error:', error);
    return res.status(500).json({ error: 'Failed to delete registration.' });
  }
});

// Export Registrations: Excel
app.get('/api/admin/registrations/export/excel', authenticateAdmin, async (req, res) => {
  try {
    const registrations = await prisma.registration.findMany({
      orderBy: { createdAt: 'desc' }
    });

    const buffer = await exportToExcel(registrations);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="TNSCON_2027_Registrations.xlsx"');
    return res.send(buffer);
  } catch (error) {
    console.error('Excel export error:', error);
    return res.status(500).json({ error: 'Failed to export Excel.' });
  }
});

// Export Registrations: CSV
app.get('/api/admin/registrations/export/csv', authenticateAdmin, async (req, res) => {
  try {
    const registrations = await prisma.registration.findMany({
      orderBy: { createdAt: 'desc' }
    });

    const buffer = exportToCSV(registrations);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="TNSCON_2027_Registrations.csv"');
    return res.send(buffer);
  } catch (error) {
    console.error('CSV export error:', error);
    return res.status(500).json({ error: 'Failed to export CSV.' });
  }
});

// Export Registrations: Regxperts format
app.get('/api/admin/registrations/export/regxperts', authenticateAdmin, async (req, res) => {
  try {
    const registrations = await prisma.registration.findMany({
      orderBy: { createdAt: 'asc' }
    });

    const buffer = exportToRegxperts(registrations);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="TNSCON_2027_Regxperts_Roster.csv"');
    return res.send(buffer);
  } catch (error) {
    console.error('Regxperts export error:', error);
    return res.status(500).json({ error: 'Failed to export Regxperts format.' });
  }
});

// List Abstracts
app.get('/api/admin/abstracts', authenticateAdmin, async (req, res) => {
  try {
    const { category, specialty, status, search } = req.query;
    const where = {};

    if (category && category !== 'All') where.category = category;
    if (specialty && specialty !== 'All') where.specialty = specialty;
    if (status && status !== 'All') where.status = status;

    if (search) {
      where.OR = [
        { submissionId: { contains: search } },
        { title: { contains: search } },
        { presentingAuthorName: { contains: search } },
        { presentingAuthorEmail: { contains: search } },
        { presentingAuthorInstitution: { contains: search } }
      ];
    }

    const abstracts = await prisma.abstractSubmission.findMany({
      where,
      orderBy: { createdAt: 'desc' }
    });

    return res.json({ success: true, abstracts });
  } catch (error) {
    console.warn('Fetch abstracts database warning:', error.message);
    return res.json({ success: true, abstracts: [] });
  }
});

// Update Abstract Status
app.patch('/api/admin/abstracts/:id/status', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { status, reviewerNotes } = req.body;

    const isNumeric = /^\d+$/.test(id);
    const where = isNumeric ? { id: parseInt(id, 10) } : { submissionId: id };

    const updated = await prisma.abstractSubmission.update({
      where,
      data: {
        status,
        reviewerNotes,
        reviewedAt: new Date(),
        reviewedBy: req.admin.username
      }
    });

    return res.json({ success: true, abstract: updated });
  } catch (error) {
    console.error('Update abstract error:', error);
    return res.status(500).json({ error: 'Failed to update abstract status.' });
  }
});

// Delete Abstract
app.delete('/api/admin/abstracts/:id', authenticateAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const isNumeric = /^\d+$/.test(id);
    const where = isNumeric ? { id: parseInt(id, 10) } : { submissionId: id };

    try {
      await prisma.abstractSubmission.delete({ where });
    } catch (e) {
      console.warn('Prisma delete abstract fallback/not found in DB:', e.message);
    }

    return res.json({ success: true, message: `Abstract ${id} deleted successfully.` });
  } catch (error) {
    console.error('Delete abstract error:', error);
    return res.status(500).json({ error: 'Failed to delete abstract.' });
  }
});

// Export Abstracts Excel
app.get('/api/admin/abstracts/export/excel', authenticateAdmin, async (req, res) => {
  try {
    const abstracts = await prisma.abstractSubmission.findMany({
      orderBy: { createdAt: 'desc' }
    });

    const buffer = await exportAbstractsToExcel(abstracts);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="TNSCON_2027_Abstracts.xlsx"');
    return res.send(buffer);
  } catch (error) {
    console.error('Abstract export error:', error);
    return res.status(500).json({ error: 'Failed to export abstracts.' });
  }
});

// Conference Settings & Discrepancies Management
const handleGetSettings = async (req, res) => {
  try {
    const settings = await prisma.conferenceSetting.findMany();
    const settingsMap = {};
    settings.forEach(s => {
      settingsMap[s.key] = s.value;
    });

    // Provide sensible defaults if not yet set in database
    const finalSettings = {
      abstractDestination: settingsMap.abstractDestination || 'INTERNAL', // 'INTERNAL' or 'EXTERNAL'
      externalAbstractUrl: settingsMap.externalAbstractUrl || 'https://www.tnscon2027hyd.com',
      flagNeurovasconDiscrepancy: false,
      ePosterOrientationPolicy: settingsMap.ePosterOrientationPolicy || 'WIDESCREEN_16_9',
      registrationOpen: settingsMap.registrationOpen !== 'false',
      abstractsOpen: settingsMap.abstractsOpen !== 'false',
      ...settingsMap
    };

    return res.json({ success: true, settings: finalSettings });
  } catch (error) {
    console.error('Get settings error:', error);
    return res.json({
      success: true,
      settings: {
        abstractDestination: 'INTERNAL',
        externalAbstractUrl: 'https://www.tnscon2027hyd.com',
        flagNeurovasconDiscrepancy: false,
        ePosterOrientationPolicy: 'WIDESCREEN_16_9',
        registrationOpen: true,
        abstractsOpen: true
      }
    });
  }
};

app.get('/api/settings', handleGetSettings);
app.get('/api/admin/settings', handleGetSettings);

app.post('/api/admin/settings', authenticateAdmin, async (req, res) => {
  try {
    const entries = Object.entries(req.body);
    for (const [key, value] of entries) {
      await prisma.conferenceSetting.upsert({
        where: { key },
        update: { value: String(value) },
        create: { key, value: String(value) }
      });
    }
    return res.json({ success: true, message: 'Settings saved successfully.' });
  } catch (error) {
    console.error('Save settings error:', error);
    return res.status(500).json({ error: 'Failed to save settings.' });
  }
});

app.post('/api/admin/payments/reconcile', authenticateAdmin, async (req, res) => {
  try {
    const olderThanMinutes = Number(req.body?.olderThanMinutes ?? 5);
    const limit = Number(req.body?.limit ?? 25);
    const summary = await reconcilePendingPayments({
      db: prisma,
      emailSender: sendRazorpayPaymentSuccessEmail,
      olderThanMinutes: Number.isFinite(olderThanMinutes) ? olderThanMinutes : 5,
      limit: Number.isFinite(limit) ? limit : 25
    });
    return res.json({ success: true, summary });
  } catch (error) {
    console.error('Payment reconciliation error:', error);
    return res.status(500).json({ error: error.message || 'Payment reconciliation failed.' });
  }
});

// Cron-triggered Payment Reconciliation (for platforms like Hostinger lsnode that stop idle processes)
app.post('/api/cron/reconcile', async (req, res) => {
  const configuredSecret = (process.env.CRON_SECRET || '').trim();
  if (!configuredSecret) {
    return res.status(503).json({ error: 'CRON_SECRET is not configured on this server.' });
  }

  const headerSecret = req.headers['x-cron-secret'] ||
    (req.headers['authorization']?.startsWith('Bearer ') ? req.headers['authorization'].slice(7) : '');
  const supplied = String(headerSecret || '').trim();

  const expectedBuf = Buffer.from(configuredSecret, 'utf8');
  const suppliedBuf = Buffer.from(supplied, 'utf8');
  if (expectedBuf.length !== suppliedBuf.length || !crypto.timingSafeEqual(expectedBuf, suppliedBuf)) {
    return res.status(401).json({ error: 'Invalid cron secret.' });
  }

  try {
    const olderThanMinutes = Number(req.body?.olderThanMinutes ?? 5);
    const limit = Number(req.body?.limit ?? 25);
    const summary = await reconcilePendingPayments({
      db: prisma,
      emailSender: sendRazorpayPaymentSuccessEmail,
      olderThanMinutes: Number.isFinite(olderThanMinutes) ? olderThanMinutes : 5,
      limit: Number.isFinite(limit) ? limit : 25
    });
    return res.json({ success: true, summary });
  } catch (error) {
    console.error('Cron payment reconciliation error:', error);
    return res.status(500).json({ error: error.message || 'Payment reconciliation failed.' });
  }
});

// Centralized Error Handling Middleware (Catches Multer, validation, and runtime errors)
app.use((err, req, res, next) => {
  if (err.name === 'MulterError') {
    return res.status(400).json({ error: `Upload error: ${err.message}` });
  }
  if (err) {
    return res.status(400).json({ error: err.message || 'An unexpected request error occurred.' });
  }
  next();
});

// Start Server when executed directly
if (process.env.DISABLE_AUTO_LISTEN !== 'true') {
  app.listen(PORT, async () => {
    const rzpCfg = getRazorpayConfig();
    console.log(`[TNSCON 2027 API] Server running on port ${PORT}`);
    console.log(`[RAZORPAY] Gateway mode: ${rzpCfg.mode.toUpperCase()} | Configured: ${Boolean(rzpCfg.keyId && rzpCfg.keySecret)}`);
    await seedDefaultAdmin();

    // Background payment reconciliation & receipt email retry every 10 minutes
    const reconcileTimer = setInterval(async () => {
      try {
        const summary = await reconcilePendingPayments({
          db: prisma,
          emailSender: sendRazorpayPaymentSuccessEmail,
          olderThanMinutes: 5,
          limit: 20
        });
        if (summary.reconciledCount > 0 || summary.emailsRetried > 0) {
          console.log('[RECONCILE JOB]', JSON.stringify(summary));
        }
      } catch (err) {
        console.warn('[RECONCILE JOB WARNING]:', err.message);
      }
    }, 10 * 60 * 1000);
    if (typeof reconcileTimer.unref === 'function') {
      reconcileTimer.unref();
    }
  });
}

export { app };
export default app;
