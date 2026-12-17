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
export const ACTIVE_SLAB = 'earlyBird';
export const SUPPORTED_CURRENCY = 'INR';
export const LIVE_TEST_CATEGORY = 'Live Payment Test (₹10)';

/**
 * Computes authoritative registration fee breakdown on the server.
 * @param {object} params
 * @param {string} params.category
 * @param {string} [params.speciality]
 * @param {boolean|string} [params.includeWorkshop]
 * @param {string} [params.slab]
 */
export function calculateRegistrationFee({
  category,
  speciality = 'Neurosurgery',
  includeWorkshop = false,
  slab = ACTIVE_SLAB
}) {
  if (category === LIVE_TEST_CATEGORY) {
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

  const categoryConfig = REGISTRATION_TARIFFS[category];
  if (!categoryConfig) {
    throw new Error(`Invalid registration category: ${category}`);
  }

  const baseFee = categoryConfig[slab];
  if (typeof baseFee !== 'number' || baseFee <= 0) {
    throw new Error(`Invalid tariff slab "${slab}" for category "${category}".`);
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
    slab,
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
