import {
  getBookings,
  getPaymentNotice,
  hasPaymentTracking,
  loadBookingsFromSheet,
} from './config/state.js';
import {
  addBooking,
  deleteBooking,
  isPhoneAlreadyRegistered,
  removeCompletedBookings,
} from './services/service.js';
import { onSaveTiming } from './services/sheets-sync.js';
import { initCalendar, refreshCalendar } from './ui/calendar.js';
import { initEditModal, openEditModal } from './ui/edit-modal.js';
import { initModal, openModal } from './ui/modal.js';
import { confirmDialog, showToast } from './ui/notifications.js';
import { initPaymentDialog, openPaymentDialog } from './ui/payment-dialog.js';
import { appendWaiting, refreshPayment, render } from './ui/ui.js';
import {
  capitalizeWords,
  cleanNameInput,
  cleanPhoneInput,
  getEmailError,
  getPhoneErrorMessage,
  getPhoneMaxLength,
  getPhonePlaceholder,
  hasOnlyLetterCharacters,
  isNameLongEnough,
  isNameShortEnough,
  isValidPhone,
  NAME_MAX_LENGTH,
  NAME_MIN_LENGTH,
  sanitizeEmailInput,
  suggestEmailFix,
} from './utils/validators.js';

const pendingRemovals = new Set();
const form = document.getElementById('bookingForm');
const addBtn = document.getElementById('addBtn');
const addError = document.getElementById('addError');
const paymentField = document.getElementById('addPayment');
const paidNote = document.getElementById('addPaidNote');
const nameInput = document.getElementById('name');
const phoneInput = document.getElementById('phone');
const countryCodeInput = document.getElementById('countryCode');
const emailInput = document.getElementById('email');
const dayTypeInput = document.getElementById('dayType');
const nameError = document.getElementById('nameError');
const phoneError = document.getElementById('phoneError');
const emailError = document.getElementById('emailError');

const listHandlers = {
  onAssign: handleAssign,
  onDelete: handleDelete,
  onEdit: handleEdit,
  onPayment: openPaymentDialog,
  pendingRemovals,
};

function refreshLists() {
  render(listHandlers);
}

// An opt-in local timing check for the deployed site. No identities, tokens
// or booking details are displayed or sent to an analytics service.
if (new URLSearchParams(globalThis.location?.search).get('timing') === '1') {
  const output = document.createElement('p');
  output.setAttribute('role', 'status');
  output.textContent = 'Save timing is on. The next verified save will appear here.';
  document.getElementById('setupNotice').after(output);
  onSaveTiming(({ duration, requests }) => {
    const mode = requests === 1 ? '1 request' : '2 requests (recovery read)';
    output.textContent = `Last verified save · ${(duration / 1000).toFixed(2)} s · ${mode}`;
  });
}

function refresh() {
  refreshLists();
  refreshCalendar();
}

function setFieldError(input, errorEl, message) {
  errorEl.textContent = message;
  input.classList.toggle('invalid', Boolean(message));
}

// The email the "Did you mean ...?" hint was already shown for. Showing it
// once per address keeps it a hint, not a wall: submitting the same
// address again keeps it as typed.
let typoWarnedFor = '';

function clearFieldErrors() {
  setFieldError(nameInput, nameError, '');
  setFieldError(phoneInput, phoneError, '');
  setFieldError(emailInput, emailError, '');
}

async function handleSubmit(e) {
  e.preventDefault();
  if (addBtn.disabled) {
    return;
  }
  addError.hidden = true;
  clearFieldErrors();

  const name = nameInput.value.trim();
  const countryCode = countryCodeInput.value;
  const phone = cleanPhoneInput(phoneInput.value, countryCode);
  const email = emailInput.value.trim();
  const dayType = dayTypeInput.value;
  const paymentStatus = form.elements.paymentStatus.value;

  let hasError = false;

  if (!name) {
    setFieldError(nameInput, nameError, 'Enter full name.');
    hasError = true;
  } else if (!hasOnlyLetterCharacters(name)) {
    setFieldError(nameInput, nameError, 'Name should contain only letters and spaces.');
    hasError = true;
  } else if (!isNameLongEnough(name)) {
    setFieldError(nameInput, nameError, `Name must be at least ${NAME_MIN_LENGTH} characters.`);
    hasError = true;
  } else if (!isNameShortEnough(name)) {
    setFieldError(nameInput, nameError, `Name must be under ${NAME_MAX_LENGTH} characters.`);
    hasError = true;
  }

  if (!phone) {
    setFieldError(phoneInput, phoneError, 'Phone number is required.');
    hasError = true;
  } else if (!isValidPhone(phone, countryCode)) {
    setFieldError(phoneInput, phoneError, getPhoneErrorMessage(countryCode));
    hasError = true;
  } else if (isPhoneAlreadyRegistered(phone, countryCode)) {
    setFieldError(phoneInput, phoneError, 'This phone number is already registered.');
    hasError = true;
  }

  const emailMessage = getEmailError(email);
  if (emailMessage) {
    setFieldError(emailInput, emailError, emailMessage);
    hasError = true;
  } else {
    const suggestion = suggestEmailFix(email);
    if (suggestion && typoWarnedFor !== email) {
      typoWarnedFor = email;
      setFieldError(
        emailInput,
        emailError,
        `Did you mean ${suggestion}? Correct it, or submit again to keep it as typed.`,
      );
      hasError = true;
    }
  }

  if (hasError) return;

  setSaving(true);
  try {
    const saved = await addBooking({ name, phone, countryCode, email, dayType, paymentStatus });
    showToast(`${name} added to the waiting list.`, 'success');
    resetRegistrationForm();
    if (!appendWaiting(saved, listHandlers)) refreshLists();
  } catch (err) {
    addError.textContent = err.message;
    addError.hidden = false;
  } finally {
    setSaving(false);
  }
}

function resetRegistrationForm() {
  form.reset();
  typoWarnedFor = '';
  updatePhoneMaxLength();
  clearFieldErrors();
}

function updateAddPaymentNotice() {
  const paid = hasPaymentTracking() && form.elements.paymentStatus.value === 'paid';
  paidNote.hidden = !paid;
  addBtn.textContent = paid ? 'Add and mark as Paid' : 'Add Devotee';
}

function setSaving(saving) {
  for (const control of form.elements) {
    control.disabled = saving;
  }
  paymentField.disabled = !hasPaymentTracking() || saving;
  if (saving) {
    addBtn.textContent = 'Saving…';
  } else {
    updateAddPaymentNotice();
  }
}

function handleAssign(id) {
  openModal(id);
}

function handleEdit(id) {
  openEditModal(id);
}

async function handleDelete(id) {
  if (pendingRemovals.has(id)) return;
  const booking = getBookings().find((b) => b.id === id);
  const label = booking ? booking.name : 'this devotee';

  const question =
    booking?.status === 'confirmed'
      ? `Cancel ${label}'s booking? A cancellation email will be queued if an email address is on file.`
      : `Delete ${label}'s registration?`;
  const notice =
    booking?.paymentStatus === 'paid'
      ? ' This booking is marked Paid. Archiving it will not issue a refund.'
      : '';
  const confirmed = await confirmDialog(question + notice);
  if (!confirmed) return;

  pendingRemovals.add(id);
  refreshLists();
  try {
    await deleteBooking(id);
  } catch (err) {
    showToast(err.message, 'error');
    return;
  } finally {
    pendingRemovals.delete(id);
    refreshLists();
  }
  showToast(`${label}'s booking removed from this list.`, 'success');
  refreshCalendar();
}

function updatePhoneMaxLength() {
  phoneInput.maxLength = getPhoneMaxLength(countryCodeInput.value);
  phoneInput.placeholder = getPhonePlaceholder(countryCodeInput.value);
}

phoneInput.addEventListener('input', () => {
  phoneInput.value = cleanPhoneInput(phoneInput.value, countryCodeInput.value);
  setFieldError(phoneInput, phoneError, '');
});

emailInput.addEventListener('input', () => {
  sanitizeEmailInput(emailInput);
  setFieldError(emailInput, emailError, '');
});

// Check the address as soon as the user leaves the field, since stray
// symbols are no longer removed automatically while typing.
emailInput.addEventListener('blur', () => {
  setFieldError(emailInput, emailError, getEmailError(emailInput.value.trim()));
});

countryCodeInput.addEventListener('change', () => {
  updatePhoneMaxLength();
  phoneInput.value = cleanPhoneInput(phoneInput.value, countryCodeInput.value);
  setFieldError(phoneInput, phoneError, '');
});

updatePhoneMaxLength();

nameInput.addEventListener('input', () => {
  const cursorPos = nameInput.selectionStart;
  const original = nameInput.value;
  const cleaned = cleanNameInput(original);
  const capitalized = capitalizeWords(cleaned);
  if (capitalized !== original) {
    // Characters may have been stripped before the cursor, so shift the
    // cursor back by however many were removed rather than pinning it
    // to the original position (which could now be past the new end).
    const removedBeforeCursor =
      original.slice(0, cursorPos).length - cleanNameInput(original.slice(0, cursorPos)).length;
    nameInput.value = capitalized;
    const newPos = Math.max(0, cursorPos - removedBeforeCursor);
    nameInput.setSelectionRange(newPos, newPos);
  }
  setFieldError(nameInput, nameError, '');
});

form.addEventListener('submit', handleSubmit);
paymentField.addEventListener('change', updateAddPaymentNotice);

initModal({ onSuccess: refresh });
initEditModal({ onSuccess: refresh });
initPaymentDialog({
  onSuccess(id) {
    if (!refreshPayment(id, openPaymentDialog)) refreshLists();
  },
});
initCalendar();

// The Google Sheet is the source of truth, so the app has to fetch it
// once before anything meaningful can be shown. addBtn is disabled for
// the duration so a devotee can't be added while the initial list is
// still unknown (avoids a confusing duplicate-looking entry once the
// real data arrives).
async function init() {
  const notice = document.getElementById('setupNotice');

  try {
    await loadBookingsFromSheet();
  } catch (err) {
    console.error('Failed to load bookings from Google Sheets:', err);
    notice.textContent =
      'Could not load the list from Google Sheets. Check your connection and reload.';
    notice.hidden = false;
    addBtn.textContent = 'Reload to try again';
    return;
  }

  paymentField.hidden = !hasPaymentTracking();
  if (getPaymentNotice() || !hasPaymentTracking()) {
    notice.textContent = getPaymentNotice() || 'Check the payment setup and reload the website.';
    notice.hidden = false;
  }
  setSaving(false);

  removeCompletedBookings();
  refresh();
}

init();

// Collapse/expand for the Add Devotee form, Confirmed List and Waiting List.
// Purely a display toggle on the <ul> — it doesn't touch getBookings()
// or re-render anything, so it's unaffected by (and unaffected-by-safe
// from) refresh() rebuilding the list contents after every mutation.
function setupCollapsibleSection(toggleId, listId) {
  const toggle = document.getElementById(toggleId);
  const list = document.getElementById(listId);
  if (!toggle || !list) return;

  toggle.addEventListener('click', () => {
    const isExpanded = toggle.getAttribute('aria-expanded') === 'true';
    toggle.setAttribute('aria-expanded', String(!isExpanded));
    toggle.closest('.card').classList.toggle('is-collapsed', isExpanded);
  });
}

setupCollapsibleSection('addToggle', 'bookingForm');
setupCollapsibleSection('confirmedToggle', 'confirmedList');
setupCollapsibleSection('waitingToggle', 'waitingList');
