import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import prisma from '../src/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(serverRoot, '.env') });

async function runBackup() {
  const outArgIndex = process.argv.indexOf('--out');
  const outDir =
    outArgIndex !== -1 && process.argv[outArgIndex + 1]
      ? path.resolve(process.argv[outArgIndex + 1])
      : path.join(serverRoot, 'backups');

  fs.mkdirSync(outDir, { recursive: true });

  const [registrations, payments, webhookEvents, abstracts, settings] = await Promise.all([
    prisma.registration.findMany({ orderBy: { id: 'asc' } }),
    prisma.payment.findMany({ orderBy: { id: 'asc' } }),
    prisma.paymentWebhookEvent.findMany({ orderBy: { id: 'asc' } }),
    prisma.abstractSubmission.findMany({ orderBy: { id: 'asc' } }),
    prisma.conferenceSetting.findMany({ orderBy: { key: 'asc' } })
  ]);

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const payload = {
    exportedAt: new Date().toISOString(),
    counts: {
      registrations: registrations.length,
      payments: payments.length,
      webhookEvents: webhookEvents.length,
      abstracts: abstracts.length,
      settings: settings.length
    },
    registrations,
    payments,
    webhookEvents,
    abstracts,
    settings
  };

  const outFile = path.join(outDir, `tnscon2027-backup-${timestamp}.json.gz`);
  const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(payload, null, 2), 'utf8'));
  fs.writeFileSync(outFile, compressed);

  console.log(`[BACKUP] Wrote ${compressed.length} bytes to ${path.relative(serverRoot, outFile)}`);
  console.log(`[BACKUP COUNTS] ${JSON.stringify(payload.counts)}`);
}

runBackup()
  .catch((err) => {
    console.error('[BACKUP FAILED]:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
