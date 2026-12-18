import { getIdToken } from '../auth.js';
import { CONFIG } from '../config/config.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendToSheet(payload, { attempt = 1 } = {}) {
  try {
    const idToken = await getIdToken();
    await fetch(CONFIG.SHEET_API_URL, {
      method: 'POST',
      mode: 'no-cors',
      signal: AbortSignal.timeout?.(30000),
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...payload, idToken }),
    });
  } catch (err) {
    // Preserve the existing retry policy for non-payment writes. A registration
    // or payment may have landed even when its response was lost.
    if (payload.paymentStatus === undefined && attempt <= CONFIG.SHEET_SYNC_MAX_RETRIES) {
      await sleep(CONFIG.SHEET_SYNC_RETRY_DELAY_MS);
      return sendToSheet(payload, { attempt: attempt + 1 });
    }
    console.error(`Google Sheet sync failed after ${attempt} attempts:`, err);
  }
}

// A no-cors response cannot tell us whether Apps Script accepted a change.
// Keep each write and its read-back together before starting the next write.
let writeQueue = Promise.resolve();
function postToSheet(payload, operation) {
  const task = writeQueue.then(async () => {
    await sendToSheet(payload);
    return verifySavedBooking(payload, operation);
  });
  writeQueue = task.catch(() => {});
  return task;
}

function matchesBooking(saved, payload) {
  return (
    saved.name === payload.name.trim() &&
    (saved.countryCode + saved.phone).replace(/\s/g, '') === payload.phone.replace(/\s/g, '') &&
    saved.email === payload.email.trim().toLowerCase() &&
    saved.dayType === payload.occasion &&
    saved.status === payload.status &&
    (saved.date || '') === payload.date
  );
}

async function verifySavedBooking(payload, operation) {
  const failure = `Could not verify the ${operation}. Reload and check the list before trying again.`;
  let saved;
  try {
    const { bookings } = await fetchBookingsFromSheet(payload.id);
    saved = bookings.find((b) => String(b.id) === String(payload.id));
  } catch {
    throw new Error(failure);
  }
  // A cancellation succeeds in the UI only after the active record has gone.
  if (payload.action === 'delete') {
    if (saved) throw new Error(failure);
    return;
  }
  if (!saved) throw new Error(failure);
  const paymentOnly = payload.action === 'payment';
  if (paymentOnly && saved.paymentStatus === 'paid' && payload.paymentStatus === 'pending') {
    throw new Error('This booking is already Paid. Reload to see the locked status.');
  }
  if (payload.paymentStatus !== undefined && saved.paymentStatus !== payload.paymentStatus) {
    throw new Error(failure);
  }
  if (!paymentOnly && !matchesBooking(saved, payload)) throw new Error(failure);
  return saved;
}

export function syncPaymentToSheet(booking, paymentStatus) {
  return postToSheet(
    {
      action: 'payment',
      id: booking.id,
      expectedPaymentStatus: booking.paymentStatus,
      paymentStatus,
    },
    'payment change',
  );
}

export function syncBookingToSheet(booking, { create = false } = {}) {
  const payload = {
    id: booking.id,
    name: booking.name,
    // Space after the country code for readability in the sheet, e.g.
    // "+91 9876543210" instead of "+919876543210".
    phone:
      booking.countryCode === '+'
        ? `+${booking.phone}`
        : `${booking.countryCode || '+91'} ${booking.phone}`,
    date: booking.date || '',
    occasion: booking.dayType || '',
    status: booking.status || '',
    createdAt: booking.createdAt || null,
    email: booking.email || '',
  };
  // A profile edit or date change must never overwrite a payment from another device.
  if (create && booking.paymentStatus) {
    payload.action = 'create';
    payload.paymentStatus = booking.paymentStatus;
  }
  return postToSheet(payload, create ? 'registration' : 'booking update');
}

export function deleteBookingFromSheet(id) {
  return postToSheet({ id, action: 'delete' }, 'removal');
}

// Country codes offered in the Add Devotee form (see the #countryCode
// <select> in index.html). Longest-first so a search for a matching
// prefix below never stops early at a shorter code that happens to
// also match (none currently overlap, but this keeps it correct even
// if a code sharing a prefix is added later).
const KNOWN_COUNTRY_CODES = [
  '+971',
  '+966',
  '+965',
  '+974',
  '+968',
  '+973',
  '+27',
  '+91',
  '+65',
  '+61',
  '+44',
  '+1',
];

// The sheet stores phone as one merged string (e.g. "+919876543210") since
// that's simplest for a human glancing at the spreadsheet. The app's data
// model needs country code and number as separate fields, so this splits
// it back apart on the way in.
function splitPhone(combined) {
  const str = String(combined || '').trim();
  for (const code of KNOWN_COUNTRY_CODES) {
    if (str.startsWith(code)) {
      // Strip the code, then any space(s) left behind before the number.
      return { countryCode: code, phone: str.slice(code.length).replace(/^\s+/, '') };
    }
  }
  // Keep the "+" on unrecognized international numbers. Only a local
  // number with no international prefix should inherit India's code.
  if (str.startsWith('+')) {
    return { countryCode: '+', phone: str.slice(1).trim() };
  }
  return { countryCode: '+91', phone: str };
}

function normalizeBooking(row) {
  const { countryCode, phone } = splitPhone(row.phone);
  return {
    id: row.id,
    name: row.name || '',
    phone,
    countryCode,
    email: row.email || '',
    dayType: row.dayType || 'Friday',
    status: row.status || 'waiting',
    paymentStatus: ['pending', 'paid'].includes(row.paymentStatus) ? row.paymentStatus : '',
    date: row.date || null,
    createdAt: row.createdAt || null,
  };
}

// "Missing" identifies an older endpoint. A boolean false means the updated
// handler ran but didn't find the required headers on both tabs.
function paymentSetupNotice(data, url) {
  if (data.paymentTracking === true) {
    return data.paidIsFinal === true
      ? ''
      : 'The server has not confirmed the Paid lock. Deploy the updated Code.gs to the active web app.';
  }
  const deployment = url.pathname.match(/\/s\/([a-zA-Z0-9_-]+)\/exec\/?$/)?.[1];
  const suffix = deployment ? ` (…${deployment.slice(-10)}/exec)` : '';
  if (typeof data.paymentTracking !== 'boolean') {
    return `The web app${suffix} did not return the payment flag. Match SHEET_API_URL in config.js to the deployment with the updated Code.gs.`;
  }
  const missing = [];
  if (data.paymentHeaders?.bookings === false) {
    missing.push('the bookings tab');
  }
  if (data.paymentHeaders?.archive === false) {
    missing.push('Booking Archive');
  }
  if (missing.length) {
    return `PAYMENT_STATUS is missing from row 1 of ${missing.join(' and ')}. Run setupPaymentTracking in the script linked to this spreadsheet.`;
  }
  return `The web app${suffix} could not find PAYMENT_STATUS on both tabs. Check row 1 of the configured bookings tab and Booking Archive.`;
}

// Fetches every devotee row from the sheet and maps it back into the
// app's booking shape. Unlike postToSheet, this is a plain GET (no
// no-cors) so the response can actually be read — Apps Script Web Apps
// deployed with "Anyone" access serve GET responses with the necessary
// headers for this to work cross-origin. If you see a CORS error in the
// browser console instead of data, double-check the deployment's access
// setting is "Anyone", not "Anyone with Google account".
export async function fetchBookingsFromSheet(bookingId) {
  const idToken = await getIdToken();
  const url = new URL(CONFIG.SHEET_API_URL);
  url.searchParams.set('idToken', idToken);
  if (bookingId != null) {
    url.searchParams.set('bookingId', bookingId);
  }
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout?.(30000) });

  if (!response.ok) {
    throw new Error(`Sheet request failed (HTTP ${response.status}).`);
  }

  const data = await response.json();
  if (data.result !== 'success') {
    throw new Error(data.message || 'Unknown error loading bookings from Google Sheets.');
  }

  // A malformed response must never count as proof of a deletion.
  if (!Array.isArray(data.bookings) || data.bookings.some((row) => !row?.id)) {
    throw new Error('Invalid booking list received from Google Sheets.');
  }
  return {
    bookings: data.bookings.map(normalizeBooking),
    paymentTracking: data.paymentTracking === true,
    paymentNotice: paymentSetupNotice(data, url),
  };
}
