import writeXlsxFile from 'write-excel-file/node';

/**
 * Prevents spreadsheet formula injection (CSV/Excel cells starting with =, +, -, @, \t, \r).
 */
export function sanitizeSpreadsheetCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  const str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function escapeCsvField(value) {
  const safe = sanitizeSpreadsheetCell(value);
  const str = String(safe);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function rowsToCsvBuffer(rows) {
  if (!rows.length) {
    return Buffer.from('', 'utf-8');
  }
  const headers = Object.keys(rows[0]);
  const lines = [
    headers.map(escapeCsvField).join(','),
    ...rows.map((row) => headers.map((h) => escapeCsvField(row[h])).join(','))
  ];
  return Buffer.from(lines.join('\r\n'), 'utf-8');
}

async function rowsToXlsxBuffer(rows, sheetName) {
  const headers = rows.length ? Object.keys(rows[0]) : ['No Records'];
  const headerRow = headers.map((h) => ({
    value: h,
    fontWeight: 'bold'
  }));
  const dataRows = rows.map((row) =>
    headers.map((h) => {
      const val = sanitizeSpreadsheetCell(row[h]);
      if (typeof val === 'number') {
        return { type: Number, value: val };
      }
      return { type: String, value: String(val) };
    })
  );

  const data = [headerRow, ...dataRows];
  const output = await writeXlsxFile(data, {
    sheet: sheetName
  });
  return Buffer.from(await output.toBuffer());
}

/**
 * Standard Conference Registration Excel Export
 */
export const exportToExcel = async (registrations) => {
  const rows = registrations.map((reg) => {
    const fullName = `${reg.title || ''} ${reg.firstName} ${reg.lastName || ''}`.trim();
    return {
      'Registration ID': reg.registrationId,
      'Name': fullName,
      'Designation': reg.designation || 'Consultant',
      'Medical Council No': reg.medicalCouncilNo || 'N/A',
      'Institution / Hospital': reg.hospital,
      'Phone / Mobile': reg.mobile,
      'Email': reg.email,
      'Category': reg.category,
      'Speciality': reg.speciality || 'Neurosurgery',
      'Neurology CME (12 March)': reg.speciality === 'Neurology' ? (reg.attendNeurologyCme || 'Yes') : 'N/A',
      'Registration Fee (INR)': Number(reg.fee) || 0,
      'Payment Gateway': reg.paymentGateway || 'MANUAL',
      'Transaction ID / UTR': reg.transactionId || '',
      'Razorpay Order ID': reg.razorpayOrderId || '',
      'Razorpay Payment ID': reg.razorpayPaymentId || '',
      'Payment Method': reg.paymentMethod || '',
      'Payment Status': reg.paymentStatus,
      'Registration Status': reg.registrationStatus,
      'Paid At': reg.paidAt ? new Date(reg.paidAt).toLocaleString('en-IN') : '',
      'City': reg.city || '',
      'State': reg.state || '',
      'Verified At': reg.verifiedAt ? new Date(reg.verifiedAt).toLocaleString('en-IN') : 'Pending',
      'Verified By': reg.verifiedBy || 'Pending',
      'Registered Date': new Date(reg.createdAt).toLocaleDateString('en-IN')
    };
  });

  return rowsToXlsxBuffer(rows, 'TNSCON_2027_Registrations');
};

/**
 * Standard CSV Export
 */
export const exportToCSV = (registrations) => {
  const rows = registrations.map((reg) => {
    const fullName = `${reg.title || ''} ${reg.firstName} ${reg.lastName || ''}`.trim();
    return {
      'Registration ID': reg.registrationId,
      'Name': fullName,
      'Phone': reg.mobile,
      'Email': reg.email,
      'Hospital': reg.hospital,
      'Category': reg.category,
      'Speciality': reg.speciality || 'Neurosurgery',
      'Neurology CME Attendance': reg.speciality === 'Neurology' ? (reg.attendNeurologyCme || 'Yes') : 'N/A',
      'Amount': reg.fee,
      'Payment Gateway': reg.paymentGateway || 'MANUAL',
      'Transaction ID': reg.transactionId || '',
      'Razorpay Order ID': reg.razorpayOrderId || '',
      'Razorpay Payment ID': reg.razorpayPaymentId || '',
      'Payment Method': reg.paymentMethod || '',
      'Payment Status': reg.paymentStatus,
      'Registration Status': reg.registrationStatus,
      'Registration Date': new Date(reg.createdAt).toLocaleDateString('en-IN')
    };
  });

  return rowsToCsvBuffer(rows);
};

/**
 * Regxperts Compatible Spot Registration / Scan Roster Export
 */
export const exportToRegxperts = (registrations) => {
  const rows = registrations.map((reg) => {
    const fullName = `${reg.title ? reg.title.toUpperCase() + ' ' : ''}${reg.firstName} ${reg.lastName || ''}`.trim().toUpperCase();
    return {
      'RegID': reg.registrationId,
      'Name': fullName,
      'Email': reg.email,
      'Phone': reg.mobile,
      'Category': reg.category,
      'Speciality': reg.speciality || 'Neurosurgery',
      'NeurologyCME': reg.speciality === 'Neurology' ? (reg.attendNeurologyCme || 'Yes') : 'N/A',
      'KitbagCollected': reg.registrationStatus === 'Verified' ? 'NO' : 'HOLD',
      'FoodLogs': ''
    };
  });

  return rowsToCsvBuffer(rows);
};

/**
 * Scientific Committee Abstract Export
 */
export const exportAbstractsToExcel = async (abstracts) => {
  const rows = abstracts.map((abs) => ({
    'Submission ID': abs.submissionId,
    'Category': abs.category,
    'Specialty': abs.specialty,
    'Sub-Topic': abs.subTopic,
    'Title': abs.title,
    'Word Count': Number(abs.wordCount) || 0,
    'Presenting Author': `${abs.presentingAuthorTitle || ''} ${abs.presentingAuthorName}`.trim(),
    'Designation': abs.presentingAuthorDesignation || '',
    'Institution': abs.presentingAuthorInstitution,
    'Email': abs.presentingAuthorEmail,
    'Phone': abs.presentingAuthorPhone,
    'Resident Presenter': abs.isResident ? 'Yes (Letter Attached)' : 'No',
    'Co-Authors': abs.coAuthors || '',
    'Status': abs.status,
    'Reviewer Notes': abs.reviewerNotes || '',
    'Submitted On': new Date(abs.createdAt).toLocaleString('en-IN')
  }));

  return rowsToXlsxBuffer(rows, 'Abstract_Submissions');
};
