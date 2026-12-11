import { getBookings, loadBookingsFromSheet } from './config/state.js';
import { addBooking, deleteBooking, removeCompletedBookings } from './services/service.js';
import { initCalendar, refreshCalendar } from './ui/calendar.js';
import { initEditModal, openEditModal } from './ui/edit-modal.js';
import { initModal, openModal } from './ui/modal.js';
import { confirmDialog, showToast } from './ui/notifications.js';
import { render } from './ui/ui.js';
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

const form = document.getElementById('bookingForm');
const nameInput = document.getElementById('name');
const phoneInput = document.getElementById('phone');
const countryCodeInput = document.getElementById('countryCode');
const emailInput = document.getElementById('email');
const dayTypeInput = document.getElementById('dayType');
const nameError = document.getElementById('nameError');
const phoneError = document.getElementById('phoneError');
const emailError = document.getElementById('emailError');

function refresh() {
  render({ onAssign: handleAssign, onDelete: handleDelete, onEdit: handleEdit });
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

function handleSubmit(e) {
  e.preventDefault();
  clearFieldErrors();

  const name = nameInput.value.trim();
  const phone = cleanPhoneInput(phoneInput.value);
  const countryCode = countryCodeInput.value;
  const email = emailInput.value.trim();
  const dayType = dayTypeInput.value;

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

  try {
    addBooking({ name, phone, countryCode, email, dayType });
    showToast(`${name} added to the waiting list.`, 'success');
    form.reset();
    typoWarnedFor = '';
    countryCodeInput.value = '+91';
    updatePhoneMaxLength();
    clearFieldErrors();
    refresh();
  } catch (err) {
    setFieldError(phoneInput, phoneError, err.message);
  }
}

function handleAssign(id) {
  openModal(id);
}

function handleEdit(id) {
  openEditModal(id);
}

async function handleDelete(id) {
  const booking = getBookings().find((b) => b.id === id);
  const label = booking ? booking.name : 'this devotee';

  const confirmed = await confirmDialog(
    booking?.status === 'confirmed'
      ? `Cancel ${label}'s booking? A cancellation email will be queued if an email address is on file.`
      : `Delete ${label}'s registration?`,
  );
  if (!confirmed) return;

  deleteBooking(id);
  showToast(`${label}'s booking removed from this list.`, 'success');
  refresh();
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

initModal({ onSuccess: refresh });
initEditModal({ onSuccess: refresh });
initCalendar();

// The Google Sheet is the source of truth, so the app has to fetch it
// once before anything meaningful can be shown. addBtn is disabled for
// the duration so a devotee can't be added while the initial list is
// still unknown (avoids a confusing duplicate-looking entry once the
// real data arrives).
async function init() {
  const addBtn = document.getElementById('addBtn');
  addBtn.disabled = true;
  addBtn.textContent = 'Loading…';

  try {
    await loadBookingsFromSheet();
  } catch (err) {
    console.error('Failed to load bookings from Google Sheets:', err);
    showToast(
      "Couldn't load the devotee list from Google Sheets. Check your connection and reload.",
      'error',
    );
  }

  addBtn.disabled = false;
  addBtn.textContent = 'Add Devotee';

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
