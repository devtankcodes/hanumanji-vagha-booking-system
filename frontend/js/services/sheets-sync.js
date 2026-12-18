import { getIdToken } from '../auth.js';
import { CONFIG } from '../config/config.js';

// Apps Script's ContentService redirects to a one-time URL. Keep the POST
// simple (text/plain, no custom headers) so it can be read without preflight.
// One user action sends at most one mutation, even if the response is lost.
async function sendToSheet(payload) {
  const idToken = await getIdToken();
  try {
    const response = await fetch(CONFIG.SHEET_API_URL, {
      method: 'POST',
      mode: 'cors',
      redirect: 'follow',
      credentials: 'omit',
      signal: AbortSignal.timeout?.(30000),
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...payload, idToken }),
    });
    if (!response.ok || response.type === 'opaque') return null;
    return await response.json();
  } catch {
    // The write may already be durable. Check the row instead of posting again.
    return null;
  }
}

// Only display recognized business errors. Server internals never belong in the UI.
function saveError(message, fallback) {
  const detail = String(message || '').replace(/^Error:\s*/, '');
  if (detail === 'Date already booked.')
    return 'Date already booked. Reload and choose another date.';
  if (detail === 'Phone already registered.') return 'This phone number is already registered.';
  if (detail.includes('already Paid'))
    return 'This booking is already Paid. Reload to see the locked status.';
  if (detail.startsWith('Session expired.') || detail === 'Unauthorized.')
    return 'Sign in again to save changes.';
  if (detail.startsWith('Booking already archived.'))
    return 'This booking is archived. Reload the list.';
  if (detail.startsWith('Registration ID already exists.'))
    return 'Registration already exists. Reload the list.';
  if (detail.startsWith('Payment status changed.'))
    return 'Payment status changed. Reload the list before editing.';
  return fallback;
}

let timingListener;
export function onSaveTiming(listener) {
  timingListener = listener;
}

function reportTiming(started, requests) {
  if (!timingListener) return;
  try {
    timingListener({ duration: performance.now() - started, requests });
  } catch {
    // A diagnostic display must never turn a confirmed save into an error.
  }
}

// Preserve save order within this tab. A rejection must not block the next save.
let writeQueue = Promise.resolve();
function postToSheet(payload, operation) {
  const started = performance.now();
  const task = writeQueue.then(async () => {
    const reply = await sendToSheet(payload);
    const failure = `Could not verify the ${operation}. Reload and check the list before trying again.`;
    if (reply?.result === 'error') throw new Error(saveError(reply.message, failure));
    const direct = reply?.result === 'success' && String(reply.id) === String(payload.id);
    const removed = direct && payload.action === 'delete' && reply.removed === true;
    const row =
      direct && payload.action !== 'delete' && String(reply.booking?.id) === String(payload.id)
        ? reply.booking
        : null;
    let saved;
    if (!removed) {
      saved = await verifySavedBooking(payload, failure, row);
    }
    reportTiming(started, removed || row ? 1 : 2);
    return saved;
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

async function verifySavedBooking(payload, failure, row) {
  let saved;
  if (row && payload.action !== 'delete') {
    saved = normalizeBooking(row);
  } else {
    // Older deployments, blocked responses and transport failures use a
    // single authenticated recovery read restricted to this booking ID.
    try {
      const { bookings } = await fetchBookingsFromSheet(payload.id);
      saved = bookings.find((b) => String(b.id) === String(payload.id));
    } catch {
      throw new Error(failure);
    }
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
  if (create) {
    payload.action = 'create';
    if (booking.paymentStatus) payload.paymentStatus = booking.paymentStatus;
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

// Fetch the active list at startup, or one record during recovery.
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
