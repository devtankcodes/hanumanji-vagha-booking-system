// Email log is a durable outbox. All booking mutations and workers share a script lock.
var EMAIL_LOG_HEADERS = [
  'EVENT_ID',
  'BOOKING_ID',
  'TYPE',
  'REVISION',
  'RECIPIENT',
  'DEVOTEE_NAME',
  'SEVA_TYPE',
  'BOOKING_DATE',
  'PREVIOUS_DATE',
  'STATUS',
  'ATTEMPTS',
  'NEXT_ATTEMPT',
  'CREATED_AT',
  'UPDATED_AT',
  'ERROR',
];
var ENE = {
  TZ: 'Asia/Kolkata',
  ARCHIVE: 'Booking_Archive',
  LOG: 'Email_Logs',
  MAX_ATTEMPTS: 3,
};
function props_() {
  return PropertiesService.getScriptProperties();
}
function withBookingLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    return fn();
  } finally {
    try {
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
  }
}
function bookingSpreadsheet_() {
  var id = props_().getProperty('VAGHA_SPREADSHEET_ID');
  if (!id) throw new Error('Run setupEmailSystem first.');
  return SpreadsheetApp.openById(id);
}
function bookingSheet_(ss) {
  var sheet = (ss || bookingSpreadsheet_()).getSheetByName(
    props_().getProperty('VAGHA_BOOKINGS_SHEET'),
  );
  if (!sheet) throw new Error('Configured booking sheet not found.');
  return sheet;
}
function archiveSheet_(ss) {
  return (ss || bookingSpreadsheet_()).getSheetByName(ENE.ARCHIVE);
}
function emailLogSheet_(ss) {
  return (ss || bookingSpreadsheet_()).getSheetByName(ENE.LOG);
}
function todayIso_() {
  return Utilities.formatDate(new Date(), ENE.TZ, 'yyyy-MM-dd');
}
function timeIst_() {
  return Utilities.formatDate(new Date(), ENE.TZ, 'HH:mm');
}
function shiftDate_(iso, days) {
  var d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
}
function validIso_(iso) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(iso) &&
    !isNaN(new Date(iso + 'T00:00:00Z').getTime()) &&
    shiftDate_(iso, 0) === iso
  );
}
function literal_(v) {
  return typeof v === 'string' && /^[=+\-@']/.test(v) ? "'" + v : v;
}
function writeRow_(sheet, index, row) {
  // Preserve literal text, especially phone numbers, and prevent spreadsheet formulas.
  if (index > sheet.getMaxRows())
    sheet.insertRowsAfter(sheet.getMaxRows(), Math.max(100, index - sheet.getMaxRows()));
  sheet.getRange(index, 1, 1, row.length).setValues([row.map(literal_)]);
}
function rowBooking_(row, c) {
  return {
    id: String(row[c.id]),
    name: String(row[c.name] || ''),
    email: String(row[c.email] || '')
      .trim()
      .toLowerCase(),
    date: formatCellDate(row[c.date]),
    seva: String(row[c.sevaType] || ''),
    status: String(row[c.status] || '').toLowerCase(),
    revision: String(row[c.revision] || 'legacy'),
    emailSent: row[c.emailSent],
  };
}
function isPlausibleEmail_(v) {
  return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/.test(v);
}
function isAlreadySent_(value) {
  return (
    ['', 'no', 'false', '0', 'pending', 'failed'].indexOf(
      String(value || '')
        .trim()
        .toLowerCase(),
    ) === -1
  );
}
function emailKey_(b, type) {
  return b.id + '|' + b.revision + '|' + type;
}
function eventRow_(b, type, previousDate, staged) {
  var now = new Date();
  return [
    emailKey_(b, type),
    b.id,
    type,
    b.revision,
    b.email,
    b.name,
    b.seva,
    b.date,
    previousDate || '',
    staged ? 'Staged' : 'Pending',
    0,
    now,
    now,
    now,
    '',
  ];
}

// Interactive events always receive a fresh revision UUID under the booking
// lock. A retry with the same booking state creates no new event. Append one
// durable row without scanning thousands of unrelated historical messages.
function stageBookingEvent_(ss, booking, type, previousDate) {
  var sheet = emailLogSheet_(ss);
  var index = sheet.getLastRow() + 1;
  var row = eventRow_(booking, type, previousDate, true);
  writeRow_(sheet, index, row);
  SpreadsheetApp.flush();
  return { sheet: sheet, index: index, row: row };
}

// Scheduled reminders and thank-yous reuse a revision. Index their unique
// keys once per worker pass to avoid duplicate sends after a restart.
function emailQueue_(ss) {
  var sheet = emailLogSheet_(ss);
  var rows = sheet.getDataRange().getValues();
  var positions = new Map();
  for (var i = 1; i < rows.length; i++) positions.set(String(rows[i][0]), i);
  return { sheet: sheet, rows: rows, positions: positions };
}
function queueWorkerEvent_(queue, booking, type, staged) {
  var key = emailKey_(booking, type);
  var pos = queue.positions.get(key);
  if (pos !== undefined && queue.rows[pos][9] !== 'Aborted') return;
  if (pos === undefined) pos = queue.rows.length;
  var row = eventRow_(booking, type, '', staged);
  writeRow_(queue.sheet, pos + 1, row);
  queue.rows[pos] = row;
  queue.positions.set(key, pos);
  if (staged) SpreadsheetApp.flush();
}

function readEvent_(r) {
  return {
    id: String(r[1]),
    type: String(r[2]),
    revision: String(r[3]),
    email: String(r[4]),
    name: String(r[5]),
    seva: String(r[6]),
    date: formatCellDate(r[7]),
    previousDate: formatCellDate(r[8]),
  };
}
function setEventState_(sheet, index, row, status, error, next) {
  row[9] = status;
  row[11] = next || '';
  row[13] = new Date();
  row[14] = String(error || '').slice(0, 600);
  writeRow_(sheet, index, row);
}
function reconcileStaged_(queue, lookup) {
  for (var i = 1; i < queue.rows.length; i++) {
    var r = queue.rows[i];
    if (r[9] !== 'Staged') continue;
    var record = lookup(r[1]);
    var committed =
      record &&
      record.booking.revision === String(r[3]) &&
      (r[2] !== 'Thank You' || record.booking.status === 'completed');
    if (committed) setEventState_(queue.sheet, i + 1, r, 'Pending', '', new Date());
    else setEventState_(queue.sheet, i + 1, r, 'Aborted', 'Booking mutation did not commit.');
  }
}
function eventStaleReason_(e, b, today) {
  if (!b) return 'Booking no longer exists.';
  if (b.email !== e.email) return 'Recipient changed.';
  if (e.type === 'Registration')
    return b.status === 'waiting' && b.revision === e.revision
      ? ''
      : 'Registration no longer pending.';
  if (b.revision !== e.revision || b.date !== e.date) return 'Booking date or revision changed.';
  if (e.type === 'Cancellation') return b.status === 'cancelled' ? '' : 'Booking is not cancelled.';
  if (e.type === 'Thank You')
    return b.status === 'completed' && b.date < today ? '' : 'Booking is not completed.';
  if (b.status !== 'confirmed') return 'Booking no longer confirmed.';
  if (e.type === 'Reminder')
    return e.date === shiftDate_(today, 1) ? '' : 'Reminder is no longer for tomorrow.';
  return b.date >= today ? '' : 'Booking date has passed.';
}
// Set this to true only if delivery on the existing five-minute worker is
// preferred. The default keeps the original immediate notification timing.
var DEFER_BOOKING_EMAILS = false;

function finishBookingEvent_(staged, record) {
  if (!staged) return;
  try {
    var row = staged.row;
    // If the save is uncertain, let the scheduled reconciliation check it.
    if (!record || record.booking.revision !== String(row[3])) return;
    if (props_().getProperty('VAGHA_EMAIL_ENABLED') === 'true' && !DEFER_BOOKING_EMAILS) {
      var outcome = deliverEvent_(staged.sheet, staged.index, row, record, todayIso_());
      if (outcome !== 'quota') return;
    }
    setEventState_(staged.sheet, staged.index, row, 'Pending', '', new Date());
  } catch (err) {
    // A committed booking must not be reported as failed if mail is unavailable.
    console.error('Email processing deferred to the scheduled worker.');
  }
}

function processEmailQueue_(queue, lookup) {
  if (props_().getProperty('VAGHA_EMAIL_ENABLED') !== 'true') return;
  var today = todayIso_(),
    start = Date.now(),
    processed = 0;
  for (var i = 1; i < queue.rows.length; i++) {
    if (processed >= 20 || Date.now() - start > 18000) break;
    var row = queue.rows[i];
    if (row[9] === 'Sending') {
      setEventState_(
        queue.sheet,
        i + 1,
        row,
        'Uncertain',
        'Interrupted during send. Inspect the sender account before any manual retry.',
      );
      continue;
    }
    if (
      ['Pending', 'Retry'].indexOf(row[9]) === -1 ||
      (row[11] && new Date(row[11]).getTime() > Date.now())
    )
      continue;
    var outcome = deliverEvent_(queue.sheet, i + 1, row, lookup(row[1]), today);
    if (outcome === 'quota') break;
    if (outcome === 'attempted') processed++;
  }
}

// Same validation, delivery and retry policy for an immediate or queued send.
function deliverEvent_(sheet, index, row, record, today) {
  var event = readEvent_(row);
  var reason = eventStaleReason_(event, record && record.booking, today);
  if (!reason && !isPlausibleEmail_(event.email)) {
    reason = event.email ? 'Invalid email address.' : 'No email address.';
  }
  if (reason) {
    setEventState_(sheet, index, row, 'Skipped', reason);
    return 'skipped';
  }
  if (MailApp.getRemainingDailyQuota() < 1) return 'quota';
  var message;
  try {
    message = buildEmail_(event);
  } catch (err) {
    setEventState_(sheet, index, row, 'Failed', 'Template: ' + err);
    return 'failed';
  }
  row[10] = Number(row[10] || 0) + 1;
  setEventState_(sheet, index, row, 'Sending', '');
  // Never issue a send until the in-flight status is durable.
  SpreadsheetApp.flush();
  var sendError = null;
  try {
    MailApp.sendEmail({
      to: event.email,
      name: EMAIL_BRAND.NAME,
      replyTo: EMAIL_BRAND.CONTACT,
      subject: message.subject,
      body: message.body,
      htmlBody: message.htmlBody,
    });
  } catch (err) {
    sendError = err;
  }
  if (sendError) {
    var detail = String(sendError);
    var retryable =
      /quota|limit|too many|temporar|try again|timeout|timed out|unavailable|internal|service invoked/i.test(
        detail,
      ) && !/invalid|permission|authorization|not authorized/i.test(detail);
    if (retryable && row[10] < ENE.MAX_ATTEMPTS) {
      setEventState_(
        sheet,
        index,
        row,
        'Retry',
        detail,
        new Date(Date.now() + (row[10] === 1 ? 15 : 60) * 60000),
      );
    } else setEventState_(sheet, index, row, 'Failed', detail);
  } else {
    setEventState_(sheet, index, row, 'Sent', '');
    if (event.type === 'Reminder') {
      SpreadsheetApp.flush();
      record.sheet
        .getRange(record.index, record.cols.emailSent + 1)
        .setValue('Sent ' + Utilities.formatDate(new Date(), ENE.TZ, 'dd/MM/yyyy HH:mm'));
    }
  }
  // The shared lock flushes the last change before release. A subsequent
  // delivery also flushes before it sends, preserving interruption safety.
  return 'attempted';
}
