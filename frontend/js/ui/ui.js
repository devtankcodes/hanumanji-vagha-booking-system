import { getBookings, hasPaymentTracking } from '../config/state.js';
import { formatDateDisplay, getDisplayPaymentStatus, getTodayLocal } from '../services/service.js';
import { getWhatsAppLink } from '../services/whatsapp.js';
import { icons } from '../utils/icons.js';
import { isValidPhone } from '../utils/validators.js';

// Parse only the app's own SVG icons. Booking data is always added as text.
const iconTemplates = new Map();

function makeIcon(name, className) {
  if (!iconTemplates.has(name)) {
    const doc = new DOMParser().parseFromString(icons[name], 'text/html');
    iconTemplates.set(name, doc.body.firstElementChild);
  }
  const span = document.createElement('span');
  span.className = className;
  span.append(document.importNode(iconTemplates.get(name), true));
  return span;
}

function makeEmptyState(message) {
  const item = document.createElement('li');
  item.className = 'empty-state';
  item.textContent = message;
  return item;
}

/**
 * Returns the id of the confirmed booking with the soonest upcoming date,
 * or null if there are no upcoming confirmed bookings. Used to apply the
 * "next up" highlight in the Confirmed List.
 *
 * Uses getTodayLocal() (not toISOString/UTC) — the rest of the app
 * standardized on local-time date comparisons to avoid the date rolling
 * back a day for IST users; this must stay consistent with that.
 */
function getNextUpcomingId(confirmed) {
  const today = getTodayLocal();
  // render() has already sorted the confirmed list by date.
  return confirmed.find((b) => b.date >= today)?.id ?? null;
}

function buildPhoneRow(item) {
  const row = document.createElement('p');
  row.className = 'entry-phone';

  const code = item.countryCode || '+91';
  const number = String(item.phone ?? '').trim();
  const display = code === '+' ? `+${number}` : `${code} ${number}`;
  // Ignore visual separators only. Never truncate a stored number to make it dialable.
  const digits = number.replace(/[\s()-]/g, '');
  if (!/^\+[1-9]\d{0,2}$/.test(code) || !isValidPhone(digits, code)) {
    row.textContent = number ? display : 'Phone unavailable';
    return row;
  }

  const link = document.createElement('a');
  link.className = 'phone-link';
  link.href = `tel:${code}${digits}`;
  link.setAttribute('aria-label', `Call ${item.name} at ${display}`);
  link.append(makeIcon('phone', 'meta-icon'), display);
  row.append(link);
  return row;
}

function buildPaymentControl(item, onPayment) {
  const status = getDisplayPaymentStatus(item);
  const paid = status === 'paid';
  const control = document.createElement(paid ? 'span' : 'button');
  control.id = `payment-${item.id}`;
  control.className = 'payment-button';
  control.dataset.status = status;
  const caption = document.createElement('span');
  caption.textContent = 'Payment';
  const value = document.createElement('span');
  value.className = 'payment-badge';
  if (paid) {
    // Restore focus after the dialog closes without creating a new tab stop.
    control.tabIndex = -1;
    control.setAttribute('role', 'group');
    control.setAttribute('aria-label', `Payment for ${item.name}, Paid and locked`);
    control.title = 'Payment locked. Paid cannot be changed back to Pending.';
    value.append(makeIcon('checkCircle', 'btn-icon'), 'Paid', makeIcon('lock', 'btn-icon'));
  } else {
    control.type = 'button';
    control.setAttribute('aria-haspopup', 'dialog');
    control.setAttribute('aria-label', `Payment for ${item.name}, Pending. Change payment status`);
    value.append(makeIcon('clock', 'btn-icon'), 'Pending', makeIcon('chevronDown', 'btn-icon'));
    control.addEventListener('click', () => onPayment(item.id));
  }
  control.append(caption, value);
  return control;
}

function buildEntry(item, { showDate, actions, highlight, onPayment, removing }) {
  const entry = document.createElement('div');
  entry.className = `entry${highlight ? ' entry-next' : ''}`;

  const info = document.createElement('div');
  info.className = 'entry-info';

  const name = document.createElement('strong');
  name.textContent = item.name; // textContent: safe, no HTML injection

  const meta = document.createElement('p');
  meta.className = 'entry-meta';
  if (showDate) {
    meta.append(
      makeIcon('calendar', 'meta-icon'),
      `${formatDateDisplay(item.date)} • ${item.dayType}`,
    );
  } else {
    meta.textContent = item.dayType;
  }

  info.append(name, meta, buildPhoneRow(item));

  const actionsWrap = document.createElement('div');
  actionsWrap.className = 'entry-actions';
  actionsWrap.append(...actions);

  entry.append(info);
  if (removing) {
    const message = document.createElement('span');
    message.setAttribute('role', 'status');
    message.textContent = 'Removing…';
    entry.append(message);
    return entry;
  }
  if (hasPaymentTracking()) {
    entry.classList.add('has-payment');
    entry.append(buildPaymentControl(item, onPayment));
  }
  entry.append(actionsWrap);
  return entry;
}

function makeButton(label, className, onClick, iconName) {
  const btn = document.createElement('button');
  btn.className = className;
  btn.type = 'button';
  const text = document.createElement('span');
  text.className = 'btn-label';
  text.textContent = label;
  btn.append(makeIcon(iconName, 'btn-icon'), text);
  btn.addEventListener('click', onClick);
  return btn;
}

function waitingEntry(item, { onAssign, onDelete, onEdit, onPayment, pendingRemovals }) {
  const li = document.createElement('li');
  li.appendChild(
    buildEntry(item, {
      showDate: false,
      onPayment,
      removing: pendingRemovals.has(item.id),
      highlight: false,
      actions: [
        makeButton('Edit', 'edit-btn', () => onEdit(item.id), 'edit'),
        makeButton('Assign', 'assign-btn', () => onAssign(item.id), 'assign'),
        makeButton('Delete', 'delete-btn', () => onDelete(item.id), 'delete'),
      ],
    }),
  );
  return li;
}

// A registration adds one waiting entry. Preserve the other rows, focus and calendar.
export function appendWaiting(item, handlers) {
  const list = document.getElementById('waitingList');
  const counter = document.getElementById('waitingCount');
  const count = getBookings().filter((b) => b.status === 'waiting').length;
  if (item.status !== 'waiting' || Number(counter.textContent) !== count - 1) return false;
  if (count === 1) list.replaceChildren();
  list.appendChild(waitingEntry(item, handlers));
  counter.textContent = count;
  return true;
}

// Replace just the affected control so Paid keeps its read-only semantics.
export function refreshPayment(id, onPayment) {
  const previous = document.getElementById(`payment-${id}`);
  const item = getBookings().find((b) => b.id === id);
  if (!previous?.replaceWith || !item || !hasPaymentTracking()) return false;
  previous.replaceWith(buildPaymentControl(item, onPayment));
  return true;
}

/**
 * Renders both the Waiting List and Confirmed List into the DOM from
 * current storage state after a load, edit, assignment or removal.
 *
 * @param {Object} handlers
 * @param {(id: number) => void} handlers.onAssign - Opens the assign/reassign modal.
 * @param {(id: number) => void} handlers.onDelete - Deletes a booking (with confirmation).
 * @param {(id: number) => void} handlers.onEdit - Opens the edit modal.
 * @param {Set<number>} handlers.pendingRemovals - Bookings awaiting removal.
 * @param {(id: number) => void} handlers.onPayment - Opens the payment dialog.
 */
export function render(handlers) {
  const { onAssign, onDelete, onPayment, pendingRemovals } = handlers;
  const waitingContainer = document.getElementById('waitingList');
  const confirmedContainer = document.getElementById('confirmedList');
  const waitingCount = document.getElementById('waitingCount');
  const confirmedCount = document.getElementById('confirmedCount');

  const bookings = getBookings();
  const waiting = bookings.filter((b) => b.status === 'waiting');
  const confirmed = bookings
    .filter((b) => b.status === 'confirmed')
    .sort((a, b) => (a.date > b.date ? 1 : -1));

  const nextUpcomingId = getNextUpcomingId(confirmed);

  waitingContainer.replaceChildren();
  confirmedContainer.replaceChildren();
  waitingCount.textContent = waiting.length;
  confirmedCount.textContent = confirmed.length;

  if (waiting.length === 0) {
    waitingContainer.append(makeEmptyState('No one is waiting right now.'));
  }
  waiting.forEach((item) => {
    waitingContainer.appendChild(waitingEntry(item, handlers));
  });

  if (confirmed.length === 0) {
    confirmedContainer.append(makeEmptyState('No confirmed bookings yet.'));
  }
  confirmed.forEach((item) => {
    const li = document.createElement('li');
    li.appendChild(
      buildEntry(item, {
        showDate: true,
        onPayment,
        removing: pendingRemovals.has(item.id),
        highlight: item.id === nextUpcomingId,
        actions: [
          makeButton(
            'WhatsApp',
            'whatsapp-btn',
            () => window.open(getWhatsAppLink(item), '_blank'),
            'whatsapp',
          ),
          makeButton('Reassign', 'assign-btn', () => onAssign(item.id), 'reassign'),
          makeButton('Delete', 'delete-btn', () => onDelete(item.id), 'delete'),
        ],
      }),
    );
    confirmedContainer.appendChild(li);
  });
}
