import path from 'path';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import prisma from '../src/db.js';
import { reconcilePendingPayments } from '../src/services/paymentService.js';
import { sendRazorpayPaymentSuccessEmail } from '../src/services/emailService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, '..');

// Explicitly load server/.env if present (Hostinger Cron jobs do not always inherit lsnode web env vars)
dotenv.config({ path: path.join(serverRoot, '.env') });

async function runReconcile() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is missing in environment variables.');
  }

  const olderThanMinutes = Number(process.env.RECONCILE_OLDER_THAN_MINUTES ?? 5);
  const limit = Number(process.env.RECONCILE_BATCH_LIMIT ?? 25);

  const summary = await reconcilePendingPayments({
    db: prisma,
    emailSender: sendRazorpayPaymentSuccessEmail,
    olderThanMinutes: Number.isFinite(olderThanMinutes) ? olderThanMinutes : 5,
    limit: Number.isFinite(limit) ? limit : 25
  });

  console.log(`[CRON RECONCILE ${new Date().toISOString()}] ${JSON.stringify(summary)}`);
}

runReconcile()
  .catch((err) => {
    console.error('[CRON RECONCILE ERROR]:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
