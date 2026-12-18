import { getBookings } from '../config/state.js';
import {
  assignBooking,
  formatDateDisplay,
  getNextAvailableFriday,
  getTodayLocal,
  isDateFull,
} from '../services/service.js';
import { showToast } from './notifications.js';

let saving = false;
let selectedId = null;
let selectedDayType = null;
let isReassignFlow = false;
let onAssigned = () => {};

const modal = () => document.getElementById('modal');
const dateInput = () => document.getElementById('modalDate');
const suggestionEl = () => document.getElementById('modalSuggestion');
const dateErrorEl = () => document.getElementById('modalDateError');

export function initModal({ onSuccess }) {
  onAssigned = onSuccess;

  document.getElementById('confirmDateBtn').addEventListener('click', handleConfirm);
  document.getElementById('cancelDateBtn').addEventListener('click', closeModal);
  dateInput().addEventListener('change', validateDateChoice);
  modal().addEventListener('click', (e) => {
    if (e.target === modal()) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal().classList.contains('hidden')) closeModal();
  });
}

function isFriday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d).getDay() === 5;
}

function validateDateChoice() {
  const date = dateInput().value;
  dateErrorEl().textContent = '';

  if (!date) return;

  if (selectedDayType === 'Friday' && !isFriday(date)) {
    dateErrorEl().textContent =
      'This devotee is registered for Friday - please pick a Friday date.';
  }
}

export function openModal(id) {
  if (saving) return;
  selectedId = id;

  const booking = getBookings().find((b) => b.id === id);
  selectedDayType = booking ? booking.dayType : null;
  const isReassign = booking && booking.status === 'confirmed';
  isReassignFlow = isReassign;

  const suggestion = selectedDayType === 'Friday' ? getNextAvailableFriday() : null;

  dateInput().value = isReassign ? booking.date : suggestion || '';
  dateInput().min = getTodayLocal();
  dateErrorEl().textContent = '';

  document.getElementById('modalTitle').textContent = isReassign ? 'Reassign Date' : 'Select Date';
  document.getElementById('confirmDateBtn').textContent = isReassign
    ? 'Save New Date'
    : 'Confirm Booking';

  if (isReassign) {
    suggestionEl().textContent = 'Choose a new date for this booking.';
  } else if (suggestion) {
    suggestionEl().textContent = `Suggested next available Friday: ${suggestion}`;
  } else if (selectedDayType === 'Friday') {
    suggestionEl().textContent = 'No suggestion available — please choose a Friday manually.';
  } else {
    suggestionEl().textContent = 'Choose the confirmed date for this special-day booking.';
  }

  modal().classList.remove('hidden');
  dateInput().focus();
}

function closeModal() {
  if (saving) return;
  modal().classList.add('hidden');
  selectedId = null;
  selectedDayType = null;
  isReassignFlow = false;
}

function setSaving(busy) {
  saving = busy;
  const button = document.getElementById('confirmDateBtn');
  button.disabled = busy;
  document.getElementById('cancelDateBtn').disabled = busy;
  dateInput().disabled = busy;
  button.textContent = isReassignFlow ? 'Save New Date' : 'Confirm Booking';
  if (busy) button.textContent = 'Saving…';
}

async function handleConfirm() {
  if (saving) return;
  const date = dateInput().value;

  if (!date) {
    showToast('Please select a date.', 'error');
    return;
  }

  if (selectedDayType === 'Friday' && !isFriday(date)) {
    showToast('Please pick a Friday date.', 'error');
    return;
  }

  if (isDateFull(date, selectedId)) {
    showToast('That date is already fully booked.', 'error');
    return;
  }

  // Look up the name before assignBooking() runs, since a fresh
  // assign moves the record from the waiting list into confirmed.
  const booking = getBookings().find((b) => b.id === selectedId);
  const name = booking ? booking.name : 'Devotee';
  const wasReassign = isReassignFlow;

  dateErrorEl().textContent = '';
  setSaving(true);
  try {
    await assignBooking(selectedId, date);
  } catch (err) {
    dateErrorEl().textContent = err.message;
    return;
  } finally {
    setSaving(false);
  }
  showToast(
    wasReassign
      ? `${name}'s booking moved to ${formatDateDisplay(date)}.`
      : `${name} confirmed for ${formatDateDisplay(date)}!`,
    'success',
  );
  closeModal();
  onAssigned();
}
