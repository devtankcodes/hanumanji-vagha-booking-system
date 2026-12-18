import { getBookings } from '../config/state.js';
import {
  formatDateDisplay,
  getDisplayPaymentStatus,
  updatePaymentStatus,
} from '../services/service.js';
import { showToast } from './notifications.js';

const dialog = document.getElementById('paymentDialog');
const form = document.getElementById('paymentForm');
const choices = form.querySelector('fieldset');
const saveButton = document.getElementById('savePaymentBtn');
const cancelButton = document.getElementById('cancelPaymentBtn');
const error = document.getElementById('paymentError');
const hint = document.getElementById('paymentHint');

let selected = null;
let onSaved;

function showSelection() {
  const next = form.elements.paymentStatus.value;
  // Allow an explicit Pending save when the original sheet cell is blank.
  saveButton.disabled = !next || next === selected.paymentStatus;
  saveButton.textContent = next === 'paid' ? 'Mark as Paid' : 'Save status';
  if (next === 'paid') {
    hint.textContent =
      'Confirm you received the full payment. Once saved, Paid cannot be changed back to Pending.';
  } else if (!selected.paymentStatus) {
    hint.textContent = 'Pending is the default. Check your records before requesting payment.';
  } else {
    hint.textContent = 'You can confirm the date while payment is pending.';
  }
}

export function openPaymentDialog(id) {
  if (dialog.open) {
    return;
  }
  selected = getBookings().find((booking) => booking.id === id);
  if (!selected || selected.paymentStatus === 'paid') {
    return;
  }
  const date = selected.date ? formatDateDisplay(selected.date) : 'Waiting list';
  document.getElementById('paymentDevotee').textContent = selected.name;
  document.getElementById('paymentContext').textContent =
    `${selected.countryCode} ${selected.phone} · ${date}`;
  error.hidden = true;
  form.reset();
  form.elements.paymentStatus.value = getDisplayPaymentStatus(selected);
  showSelection();
  dialog.showModal();
}

function setBusy(busy) {
  choices.disabled = busy;
  cancelButton.disabled = busy;
  if (busy) {
    saveButton.disabled = true;
    saveButton.textContent = 'Saving…';
  } else {
    showSelection();
  }
}

async function handleSave(event) {
  event.preventDefault();
  if (saveButton.disabled || !dialog.open || !selected || selected.paymentStatus === 'paid') {
    return;
  }
  const { id, name } = selected;
  const status = form.elements.paymentStatus.value;
  error.hidden = true;
  setBusy(true);
  try {
    await updatePaymentStatus(id, status);
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
    return;
  } finally {
    setBusy(false);
  }
  dialog.close();
  onSaved(id);
  document.getElementById(`payment-${id}`)?.focus({ preventScroll: true });
  const label = status === 'paid' ? 'Paid' : 'Pending';
  showToast(`${name}’s payment marked ${label}.`);
}

export function initPaymentDialog({ onSuccess }) {
  onSaved = onSuccess;
  form.addEventListener('submit', handleSave);
  choices.addEventListener('change', showSelection);
  cancelButton.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => {
    if (choices.disabled) {
      event.preventDefault();
    }
  });
}
