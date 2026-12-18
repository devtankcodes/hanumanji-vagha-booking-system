import { getBookings, hasPaymentTracking, setBookings } from '../config/state.js';
import { capitalizeWords, normalizeEmail } from '../utils/validators.js';
import { deleteBookingFromSheet, syncBookingToSheet, syncPaymentToSheet } from './sheets-sync.js';

// Max devotees allowed on a single vagha date. Adjust to match real capacity.
export const MAX_PER_DATE = 1;

export function isPhoneAlreadyRegistered(phone, countryCode = '+91', excludeId = null) {
  return getBookings().some(
    (b) =>
      b.phone === phone &&
      (b.countryCode || '+91') === countryCode &&
      b.status !== 'cancelled' &&
      b.id !== excludeId,
  );
}

export function isDateFull(date, excludeId = null) {
  const count = getBookings().filter(
    (b) => b.status === 'confirmed' && b.date === date && b.id !== excludeId,
  ).length;
  return count >= MAX_PER_DATE;
}

const DEFAULT_PAYMENT_STATUS = 'pending';

// Keep the saved value untouched. Older sheets can supply a blank value,
// which the server still needs when checking for concurrent payment edits.
export function getDisplayPaymentStatus(booking) {
  return booking.paymentStatus === 'paid' ? 'paid' : DEFAULT_PAYMENT_STATUS;
}

function validatePaymentStatus(status) {
  if (status !== 'pending' && status !== 'paid') {
    throw new Error('Select Pending or Paid.');
  }
}

export async function addBooking({
  name,
  phone,
  countryCode = '+91',
  email = '',
  dayType,
  paymentStatus = DEFAULT_PAYMENT_STATUS,
}) {
  if (isPhoneAlreadyRegistered(phone, countryCode)) {
    throw new Error('This phone number is already registered.');
  }

  validatePaymentStatus(paymentStatus);
  const newBooking = {
    id: Date.now(),
    name: capitalizeWords(name.trim()),
    phone: phone.trim(),
    countryCode,
    email: normalizeEmail(email),
    dayType,
    status: 'waiting',
    paymentStatus: hasPaymentTracking() ? paymentStatus : '',
    date: null,
    createdAt: Date.now(),
  };

  const saved = await syncBookingToSheet(newBooking, { create: true });
  setBookings([...getBookings(), saved]);
  return saved;
}

export async function updatePaymentStatus(id, paymentStatus) {
  validatePaymentStatus(paymentStatus);
  const booking = getBookings().find((b) => b.id === id);
  if (!booking || !hasPaymentTracking()) {
    throw new Error('Payment tracking is unavailable. Reload the list.');
  }
  if (booking.paymentStatus === paymentStatus) {
    return;
  }
  if (booking.paymentStatus === 'paid') {
    throw new Error('This booking is already Paid. It cannot be changed back to Pending.');
  }
  const saved = await syncPaymentToSheet(booking, paymentStatus);
  setBookings(
    getBookings().map((b) => (b.id === id ? { ...b, paymentStatus: saved.paymentStatus } : b)),
  );
}

// Apply the verified server record to the latest list. Other bookings may
// have changed while the network request was in flight.
async function saveChanges(booking) {
  const saved = await syncBookingToSheet(booking);
  setBookings(getBookings().map((b) => (b.id === booking.id ? saved : b)));
}

export async function updateBooking(id, { name, phone, countryCode, email, dayType }) {
  const target = getBookings().find((b) => b.id === id);
  if (!target) throw new Error('Booking not found. Reload the list.');
  const effectiveCountryCode = countryCode || target.countryCode || '+91';
  if (isPhoneAlreadyRegistered(phone, effectiveCountryCode, id)) {
    throw new Error('This phone number is already registered.');
  }
  if (target.status === 'confirmed' && dayType && dayType !== target.dayType) {
    throw new Error("Day type can't be changed after a booking is confirmed.");
  }
  await saveChanges({
    ...target,
    name: name.trim(),
    phone: phone.trim(),
    countryCode: effectiveCountryCode,
    ...(email !== undefined ? { email: normalizeEmail(email) } : {}),
    ...(target.status === 'waiting' && dayType ? { dayType } : {}),
  });
}

export async function deleteBooking(id) {
  await deleteBookingFromSheet(id);
  setBookings(getBookings().filter((b) => b.id !== id));
}

export function removeCompletedBookings() {
  const today = getTodayLocal();
  const bookings = getBookings();
  const completed = bookings.filter((b) => b.status === 'confirmed' && b.date && b.date < today);

  if (completed.length === 0) return;

  setBookings(bookings.filter((b) => !completed.includes(b)));

  // UI-only cleanup. The server archives past bookings and queues thank-you
  // emails independently, even when this application is closed.
}

export async function assignBooking(id, date) {
  if (isDateFull(date, id)) {
    throw new Error('That date is already fully booked. Please pick another.');
  }

  const target = getBookings().find((b) => b.id === id);
  if (!target) throw new Error('Booking not found. Reload the list.');
  await saveChanges({ ...target, date, status: 'confirmed' });
}

export function getNextAvailableFriday() {
  const date = new Date();
  date.setHours(0, 0, 0, 0);

  for (let i = 0; i < 366; i++) {
    date.setDate(date.getDate() + 1);
    if (date.getDay() === 5) {
      const formatted = formatDate(date);
      if (!isDateFull(formatted)) {
        return formatted;
      }
    }
  }
  return null;
}

export function formatDate(date) {
  const day = date.getDate().toString().padStart(2, '0');
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const year = date.getFullYear();
  return `${year}-${month}-${day}`;
}

export function formatDateDisplay(dateStr) {
  if (!dateStr) return '';
  const [year, month, day] = dateStr.split('-');
  return `${day}-${month}-${year}`;
}

export function getTodayLocal() {
  return formatDate(new Date());
}
