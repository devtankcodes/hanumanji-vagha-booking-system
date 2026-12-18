import { getBookings } from '../config/state.js';
import { updateBooking } from '../services/service.js';
import {
  capitalizeWords,
  cleanEmailInput,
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
} from '../utils/validators.js';
import { showToast } from './notifications.js';

let saving = false;
let selectedId = null;
// Email as it was when the modal opened, and the changed address the
// "Did you mean ...?" hint was already shown for (shown once per address).
let originalEmail = '';
let typoWarnedFor = '';
let onUpdated = () => {};

const modal = () => document.getElementById('editModal');
const nameInput = () => document.getElementById('editName');
const phoneInput = () => document.getElementById('editPhone');
const countryCodeInput = () => document.getElementById('editCountryCode');
const emailInput = () => document.getElementById('editEmail');
const dayTypeInput = () => document.getElementById('editDayType');
const nameError = () => document.getElementById('editNameError');
const phoneError = () => document.getElementById('editPhoneError');
const emailError = () => document.getElementById('editEmailError');

function updatePhoneMaxLength() {
  phoneInput().maxLength = getPhoneMaxLength(countryCodeInput().value);
  phoneInput().placeholder = getPhonePlaceholder(countryCodeInput().value);
}

/**
 * Wires up the Edit Devotee modal's event listeners. Call once on app
 * startup, before any call to openEditModal.
 *
 * @param {Object} params
 * @param {() => void} params.onSuccess - Called after a successful save, to refresh the list/calendar.
 */
export function initEditModal({ onSuccess }) {
  onUpdated = onSuccess;

  document.getElementById('saveEditBtn').addEventListener('click', handleSave);
  document.getElementById('cancelEditBtn').addEventListener('click', closeEditModal);
  modal().addEventListener('click', (e) => {
    if (e.target === modal()) closeEditModal();
  });
  document.addEventListener('keydown', (e) => {
    if (modal().classList.contains('hidden')) return;
    if (e.key === 'Escape') closeEditModal();
    if (
      e.key === 'Enter' &&
      (e.target === nameInput() || e.target === phoneInput() || e.target === emailInput())
    ) {
      e.preventDefault();
      handleSave();
    }
  });

  phoneInput().addEventListener('input', () => {
    phoneInput().value = cleanPhoneInput(phoneInput().value, countryCodeInput().value);
    phoneError().textContent = '';
    phoneInput().classList.remove('invalid');
  });

  emailInput().addEventListener('input', () => {
    sanitizeEmailInput(emailInput());
    emailError().textContent = '';
    emailInput().classList.remove('invalid');
  });

  // Check the address as soon as the user leaves the field, since stray
  // symbols are no longer removed automatically while typing.
  emailInput().addEventListener('blur', () => {
    const message = getEmailError(emailInput().value.trim());
    emailError().textContent = message;
    emailInput().classList.toggle('invalid', Boolean(message));
  });

  countryCodeInput().addEventListener('change', () => {
    updatePhoneMaxLength();
    phoneInput().value = cleanPhoneInput(phoneInput().value, countryCodeInput().value);
    phoneError().textContent = '';
    phoneInput().classList.remove('invalid');
  });

  nameInput().addEventListener('input', () => {
    const cursorPos = nameInput().selectionStart;
    const original = nameInput().value;
    const cleaned = cleanNameInput(original);
    const capitalized = capitalizeWords(cleaned);
    if (capitalized !== original) {
      const removedBeforeCursor =
        original.slice(0, cursorPos).length - cleanNameInput(original.slice(0, cursorPos)).length;
      nameInput().value = capitalized;
      const newPos = Math.max(0, cursorPos - removedBeforeCursor);
      nameInput().setSelectionRange(newPos, newPos);
    }
    nameError().textContent = '';
    nameInput().classList.remove('invalid');
  });
}

/**
 * Opens the Edit Devotee modal pre-filled with an existing booking's data.
 * Day type is only editable while the booking is still "waiting" (see
 * comment in service.js's updateBooking for why).
 *
 * @param {number} id - The booking id to edit.
 */
export function openEditModal(id) {
  if (saving) return;
  const booking = getBookings().find((b) => b.id === id);
  if (!booking) return;

  selectedId = id;
  document.getElementById('editSaveError').textContent = '';
  nameInput().value = booking.name;
  phoneInput().value = booking.phone;
  countryCodeInput().value = booking.countryCode || '+91';
  updatePhoneMaxLength();
  emailInput().value = cleanEmailInput(booking.email || '');
  originalEmail = emailInput().value;
  typoWarnedFor = '';
  dayTypeInput().value = booking.dayType;
  nameError().textContent = '';
  phoneError().textContent = '';
  emailError().textContent = '';
  nameInput().classList.remove('invalid');
  phoneInput().classList.remove('invalid');
  emailInput().classList.remove('invalid');

  // Day type is only editable while the booking is still waiting.
  const isWaiting = booking.status === 'waiting';
  dayTypeInput().disabled = !isWaiting;
  document.getElementById('editDayType').previousElementSibling.style.display = isWaiting
    ? ''
    : 'none';
  dayTypeInput().style.display = isWaiting ? '' : 'none';

  modal().classList.remove('hidden');
  nameInput().focus();
}

function closeEditModal() {
  if (saving) return;
  modal().classList.add('hidden');
  selectedId = null;
}

function setSaving(busy) {
  saving = busy;
  const button = document.getElementById('saveEditBtn');
  button.textContent = busy ? 'Saving…' : 'Save Changes';
  for (const field of [
    button,
    document.getElementById('cancelEditBtn'),
    nameInput(),
    phoneInput(),
    countryCodeInput(),
    emailInput(),
  ]) {
    field.disabled = busy;
  }
}

async function handleSave() {
  if (saving) return;
  const error = document.getElementById('editSaveError');
  error.textContent = '';
  const name = nameInput().value.trim();
  const phone = cleanPhoneInput(phoneInput().value, countryCodeInput().value);
  const countryCode = countryCodeInput().value;
  const email = emailInput().value.trim();
  const dayType = dayTypeInput().disabled ? undefined : dayTypeInput().value;

  let hasError = false;

  if (!name) {
    nameError().textContent = 'Enter full name.';
    nameInput().classList.add('invalid');
    hasError = true;
  } else if (!hasOnlyLetterCharacters(name)) {
    nameError().textContent = 'Name should contain only letters and spaces.';
    nameInput().classList.add('invalid');
    hasError = true;
  } else if (!isNameLongEnough(name)) {
    nameError().textContent = `Name must be at least ${NAME_MIN_LENGTH} characters.`;
    nameInput().classList.add('invalid');
    hasError = true;
  } else if (!isNameShortEnough(name)) {
    nameError().textContent = `Name must be under ${NAME_MAX_LENGTH} characters.`;
    nameInput().classList.add('invalid');
    hasError = true;
  }

  if (!phone) {
    phoneError().textContent = 'Phone number is required.';
    phoneInput().classList.add('invalid');
    hasError = true;
  } else if (!isValidPhone(phone, countryCode)) {
    phoneError().textContent = getPhoneErrorMessage(countryCode);
    phoneInput().classList.add('invalid');
    hasError = true;
  }

  const emailMessage = getEmailError(email);
  if (emailMessage) {
    emailError().textContent = emailMessage;
    emailInput().classList.add('invalid');
    hasError = true;
  } else if (email !== originalEmail) {
    // "Did you mean ...?" hint, once per changed address. An address that
    // was already saved and left untouched is never second-guessed.
    const suggestion = suggestEmailFix(email);
    if (suggestion && typoWarnedFor !== email) {
      typoWarnedFor = email;
      emailError().textContent = `Did you mean ${suggestion}? Correct it, or submit again to keep it as typed.`;
      emailInput().classList.add('invalid');
      hasError = true;
    }
  }

  if (hasError) return;

  setSaving(true);
  dayTypeInput().disabled = true;
  try {
    await updateBooking(selectedId, { name, phone, countryCode, email, dayType });
  } catch (err) {
    error.textContent = err.message;
    return;
  } finally {
    setSaving(false);
    dayTypeInput().disabled = dayType === undefined;
  }
  showToast(`${name}'s details updated.`, 'success');
  closeEditModal();
  onUpdated();
}
