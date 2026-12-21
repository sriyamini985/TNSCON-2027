/**
 * Authoritative Server-Side Registration Tariff Calculator
 * Mirrors official TNSCON 2027 tariffs (in INR, excluding 18% GST).
 * Never trust frontend-supplied fee totals.
 */

export const REGISTRATION_TARIFFS = {
  Delegate: {
    earlyBird: 6500,
    regular: 8000,
    spot: 10000,
    workshopAvailable: true,
    workshopFee: 6000
  },
  Resident: {
    earlyBird: 4500,
    regular: 5500,
    spot: 6500,
    workshopAvailable: true,
    workshopFee: 6000
  },
  'Accompanying Person': {
    earlyBird: 4000,
    regular: 5000,
    spot: 6000,
    workshopAvailable: false,
    workshopFee: 0
  }
};

export const GST_RATE = 0.18;
export const SUPPORTED_CURRENCY = 'INR';
export const LIVE_TEST_CATEGORY = 'Live Payment Test (₹10)';

// Slab deadlines in IST (+05:30)
const EARLY_BIRD_END_MS = Date.parse('2027-01-15T23:59:59+05:30');
const REGULAR_END_MS = Date.parse('2027-02-25T23:59:59+05:30');

/**
 * Resolves the active registration slab based on IST date (or explicit override).
 */
export function getActiveSlab(nowMs = Date.now()) {
  const override = (process.env.ACTIVE_SLAB_OVERRIDE || '').trim();
  if (['earlyBird', 'regular', 'spot'].includes(override)) {
    return override;
  }
  if (nowMs <= EARLY_BIRD_END_MS) return 'earlyBird';
  if (nowMs <= REGULAR_END_MS) return 'regular';
  return 'spot';
}

export const ACTIVE_SLAB = 'earlyBird';

export function getTariffSchedule(nowMs = Date.now()) {
  const activeSlab = getActiveSlab(nowMs);
  const categories = Object.entries(REGISTRATION_TARIFFS).map(([name, cfg]) => ({
    name,
    activeFee: cfg[activeSlab],
    slabs: {
      earlyBird: cfg.earlyBird,
      regular: cfg.regular,
      spot: cfg.spot
    },
    workshopAvailable: cfg.workshopAvailable,
    workshopFee: cfg.workshopFee
  }));

  if (process.env.ENABLE_TEST_PAYMENT_TIER === 'true') {
    categories.push({
      name: LIVE_TEST_CATEGORY,
      activeFee: 10,
      slabs: { earlyBird: 10, regular: 10, spot: 10 },
      workshopAvailable: false,
      workshopFee: 0,
      isTestTier: true
    });
  }

  return {
    activeSlab,
    gstRate: GST_RATE,
    currency: SUPPORTED_CURRENCY,
    categories
  };
}

/**
 * Computes authoritative registration fee breakdown on the server.
 */
export function calculateRegistrationFee({
  category,
  speciality = 'Neurosurgery',
  includeWorkshop = false,
  slab,
  date
}) {
  if (category === LIVE_TEST_CATEGORY) {
    if (process.env.ENABLE_TEST_PAYMENT_TIER !== 'true') {
      throw new Error('Live ₹10 test tier is disabled in production.');
    }
    const normalizedSpeciality = speciality === 'Neurology' ? 'Neurology' : 'Neurosurgery';
    return {
      category,
      speciality: normalizedSpeciality,
      slab: 'test',
      includeWorkshop: false,
      baseFee: 10,
      workshopFee: 0,
      subtotalFee: 10,
      gstFee: 0,
      fee: 10,
      amountPaise: 1000,
      currency: SUPPORTED_CURRENCY
    };
  }

  const effectiveSlab = slab || getActiveSlab(date);
  const categoryConfig = REGISTRATION_TARIFFS[category];
  if (!categoryConfig) {
    throw new Error(`Invalid registration category: ${category}`);
  }

  const baseFee = categoryConfig[effectiveSlab];
  if (typeof baseFee !== 'number' || baseFee <= 0) {
    throw new Error(`Invalid tariff slab "${effectiveSlab}" for category "${category}".`);
  }

  const normalizedSpeciality = speciality === 'Neurology' ? 'Neurology' : 'Neurosurgery';
  const wantsWorkshop = includeWorkshop === true || includeWorkshop === 'true';

  if (wantsWorkshop && (!categoryConfig.workshopAvailable || normalizedSpeciality !== 'Neurosurgery')) {
    throw new Error('Hands-on Neurosurgery workshop add-on is only available for Neurosurgery Delegate/Resident registrations.');
  }

  const workshopFee = wantsWorkshop ? categoryConfig.workshopFee : 0;
  const subtotalFee = baseFee + workshopFee;
  const gstFee = Math.round(subtotalFee * GST_RATE);
  const totalFee = subtotalFee + gstFee;
  const amountPaise = Math.round(totalFee * 100);

  return {
    category,
    speciality: normalizedSpeciality,
    slab: effectiveSlab,
    includeWorkshop: wantsWorkshop,
    baseFee,
    workshopFee,
    subtotalFee,
    gstFee,
    fee: totalFee,
    amountPaise,
    currency: SUPPORTED_CURRENCY
  };
}
