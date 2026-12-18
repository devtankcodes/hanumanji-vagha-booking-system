// Header text (row 1) of every column the script uses. Columns are found
// by these NAMES, never by position, so you can reorder columns or insert
// new ones anywhere in the sheet without touching this code. Matching is
// case-insensitive; a missing header throws a clear error.
var COLUMN_HEADERS = {
  id: 'ID',
  name: 'DEVOTEE_NAME',
  phone: 'PHONE',
  email: 'EMAIL',
  date: 'BOOKING_DATE',
  sevaType: 'SEVA_TYPE',
  status: 'STATUS',
  emailSent: 'EMAIL_SENT',
  createdAt: 'CREATED_AT',
  revision: 'NOTIFICATION_REVISION',
  archivedAt: 'ARCHIVED_AT',
  paymentStatus: 'PAYMENT_STATUS',
};

// Returns { id: 0, name: 1, ... } (0-based positions) from the header row.
function getColumnIndexes(headerRow) {
  var normalized = headerRow.map(function (h) {
    return String(h).trim().toUpperCase();
  });
  var cols = {};
  Object.keys(COLUMN_HEADERS).forEach(function (key) {
    var index = normalized.indexOf(COLUMN_HEADERS[key]);
    // During an upgrade the worker can still read the pre-payment layout.
    if (index === -1 && key !== 'paymentStatus') {
      throw new Error('Sheet is missing the "' + COLUMN_HEADERS[key] + '" column header in row 1.');
    }
    if (key === 'paymentStatus' && index !== normalized.lastIndexOf(COLUMN_HEADERS[key])) {
      throw new Error('Duplicate PAYMENT_STATUS header. Keep one payment column per tab.');
    }
    cols[key] = index;
  });
  return cols;
}

// Blank historical cells have no recorded status. Never infer payment from
// whether the manager assigned a date.
function readPaymentStatus_(value) {
  var status = String(value || '')
    .trim()
    .toLowerCase();
  return status === 'paid' || status === 'pending' ? status : '';
}

function validatePaymentStatus_(status) {
  if (status !== 'pending' && status !== 'paid') {
    throw new Error('Payment status must be Pending or Paid.');
  }
  return status;
}

// A short-lived view for one request or one locked worker pass. Never cache
// mutable rows between managers. Full rows are needed for duplicate checks.
// Payments, archives and recovery reads need only the header and the ID column.
function bookingTable_(sheet, full) {
  var rows = full ? sheet.getDataRange().getValues() : null;
  var header = rows
    ? rows[0]
    : sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0];
  var cols = getColumnIndexes(header);
  var last = rows ? rows.length : sheet.getLastRow();
  var ids = new Map();
  if (last > 1) {
    var data = rows || sheet.getRange(2, cols.id + 1, last - 1, 1).getValues();
    for (var i = rows ? 1 : 0; i < data.length; i++) {
      var value = data[i][rows ? cols.id : 0];
      if (value && !ids.has(String(value))) ids.set(String(value), i + (rows ? 1 : 2));
    }
  }
  return { sheet: sheet, header: header, cols: cols, rows: rows, ids: ids, last: last };
}

function bookingRecord_(table, index, row) {
  return {
    sheet: table.sheet,
    index: index,
    row: row,
    cols: table.cols,
    booking: rowBooking_(row, table.cols),
  };
}

// Use raw ID values (not displayed numbers) and check the ID again before
// trusting a targeted read. A row can move if somebody edits Sheets directly.
function readBookingAt_(table, index, id) {
  var row = table.sheet.getRange(index, 1, 1, table.header.length).getValues()[0];
  if (String(row[table.cols.id]) !== String(id))
    throw new Error('Booking changed. Reload the list.');
  return bookingRecord_(table, index, row);
}

function lookupBooking_(table, id) {
  var index = table.ids.get(String(id));
  if (!index) return null;
  if (table.rows) return bookingRecord_(table, index, table.rows[index - 1]);
  return readBookingAt_(table, index, id);
}

// Keep GET and verified POST responses identical. Do not include internal
// notification revisions, email log entries or authentication data.
function publicBooking_(row, cols) {
  var created = row[cols.createdAt];
  return {
    id: row[cols.id],
    name: row[cols.name],
    phone: row[cols.phone],
    email: row[cols.email] ? String(row[cols.email]).trim() : '',
    date: formatCellDate(row[cols.date]),
    dayType: row[cols.sevaType],
    status: String(row[cols.status] || '').toLowerCase(),
    paymentStatus: readPaymentStatus_(row[cols.paymentStatus]),
    createdAt: created instanceof Date ? created.toISOString() : created,
  };
}

function savedBookingResponse_(record) {
  var saved = publicBooking_(record.row, record.cols);
  return jsonResponse({
    result: 'success',
    id: saved.id,
    paymentStatus: saved.paymentStatus,
    booking: saved,
  });
}

// Called under the same lock as assignment and archival. Change only the
// payment cell, so no stale contact details or email flags get written back.
function updatePayment_(table, record, data) {
  if (!record) throw new Error('Booking not found. Reload the list.');
  var booking = record.booking;
  if (
    ['waiting', 'confirmed'].indexOf(booking.status) === -1 ||
    (booking.status === 'confirmed' && booking.date < todayIso_())
  ) {
    throw new Error('Payment can only be updated on an active booking.');
  }
  var column = record.cols.paymentStatus;
  if (column < 0) throw new Error('Run setupPaymentTracking first.');
  var next = validatePaymentStatus_(data.paymentStatus);
  var current = readPaymentStatus_(record.row[column]);
  // The sheet is authoritative. This runs after the row was read under
  // withBookingLock_, so another tab cannot undo a completed payment.
  // A repeated Paid request is still a safe no-op.
  if (current === 'paid' && next !== 'paid') {
    throw new Error('This booking is already Paid. It cannot be changed back to Pending.');
  }
  if (next !== current) {
    if (data.expectedPaymentStatus !== current) {
      throw new Error('Payment status changed. Reload the list before editing.');
    }
    record.sheet.getRange(record.index, column + 1).setValue(capitalize(next));
    SpreadsheetApp.flush();
    record = readBookingAt_(table, record.index, data.id);
    if (readPaymentStatus_(record.row[column]) !== next) {
      throw new Error('Payment did not match the saved row. Reload the list.');
    }
  }
  return savedBookingResponse_(record);
}

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    verifyUser(data.idToken);
    if (!data.id || !/^\d{1,20}$/.test(String(data.id))) throw new Error('Invalid booking ID.');
    return withBookingLock_(function () {
      // Waiting for the sheet lock can cross the 24-hour deadline. Recheck
      // before touching the sheet. The same verified token is normally cached.
      verifyUser(data.idToken);
      var ss = bookingSpreadsheet_();
      var sheet = bookingSheet_(ss);
      var archive = bookingTable_(archiveSheet_(ss), false);
      var wasArchived = archive.ids.has(String(data.id));
      var oneRow = wasArchived || data.action === 'payment' || data.action === 'delete';
      var active = bookingTable_(sheet, !oneRow);
      var record = lookupBooking_(active, data.id);
      if (wasArchived) {
        // Never allow a delayed client retry to resurrect an archived booking.
        if (record) sheet.deleteRow(record.index);
        if (data.action === 'delete') return removedBooking_(data.id, 'already archived');
        throw new Error('Booking already archived. Reload the app.');
      }
      // Payment has no email event. It must not scan, reconcile or send the email queue.
      if (data.action === 'payment') return updatePayment_(active, record, data);
      if (data.action === 'create' && record) {
        // A repeated registration or an ID collision must not edit a booking.
        throw new Error('Registration ID already exists. Check the list.');
      }
      var values = active.rows;
      var cols = active.cols;
      var previous = record && record.booking;
      if (data.action === 'delete') {
        if (!record) return removedBooking_(data.id, 'already absent');
        if (previous.status === 'confirmed' && previous.date && previous.date < todayIso_()) {
          // Older cached clients used delete to clean up completed bookings.
          // Leave them to the 8 AM worker, never send a false cancellation.
          return jsonResponse({ result: 'success', action: 'completion scheduled', id: data.id });
        }
        var cancelRevision = Utilities.getUuid();
        var cancelled = Object.assign({}, previous, {
          status: 'cancelled',
          revision: cancelRevision,
        });
        var cancelEvent =
          previous.status === 'confirmed'
            ? stageBookingEvent_(ss, cancelled, 'Cancellation', '')
            : null;
        var archivedRecord = archiveRecord_(active, archive, record, 'cancelled', cancelRevision);
        finishBookingEvent_(cancelEvent, archivedRecord);
        return removedBooking_(data.id, 'cancelled');
      }
      if (data.action && data.action !== 'create') throw new Error('Unknown action.');
      var name = String(data.name || '').trim(),
        phone = String(data.phone || '').trim();
      var email = String(data.email || '')
        .trim()
        .toLowerCase();
      var date = String(data.date || ''),
        status = String(data.status || '').toLowerCase(),
        seva = String(data.occasion || '');
      if (!name || !phone || name.length > 200 || phone.length > 50 || email.length > 254)
        throw new Error('Invalid name, phone or email.');
      if (email && !isPlausibleEmail_(email)) throw new Error('Invalid email address.');
      if (
        ['Friday', 'Special'].indexOf(seva) === -1 ||
        ['waiting', 'confirmed'].indexOf(status) === -1
      )
        throw new Error('Invalid booking status or Seva type.');
      if ((status === 'waiting' && date) || (status === 'confirmed' && !validIso_(date)))
        throw new Error('Invalid booking date.');
      if (previous && previous.status === 'confirmed' && previous.date < todayIso_())
        throw new Error('Past bookings cannot be edited.');
      if (
        previous &&
        previous.status === 'confirmed' &&
        (status !== 'confirmed' || seva !== previous.seva)
      )
        throw new Error('Confirmed Seva type/status cannot be changed.');
      if (date && date < todayIso_()) throw new Error('Booking date is in the past.');
      if (date && seva === 'Friday' && new Date(date + 'T00:00:00Z').getUTCDay() !== 5)
        throw new Error('Friday Seva requires a Friday.');
      for (var i = 1; i < values.length; i++) {
        var other = values[i];
        if (!other[cols.id] || String(other[cols.id]) === String(data.id)) continue;
        if (String(other[cols.phone]).replace(/\s/g, '') === phone.replace(/\s/g, ''))
          throw new Error('Phone already registered.');
        if (
          date &&
          String(other[cols.status]).toLowerCase() === 'confirmed' &&
          formatCellDate(other[cols.date]) === date
        )
          throw new Error('Date already booked.');
      }
      var row = record ? record.row.slice() : new Array(values[0].length).fill('');
      // Only registration can set the initial value. All subsequent contact
      // edits, assignments and retries preserve the current cell verbatim.
      if (!record && cols.paymentStatus >= 0) {
        var initial = data.paymentStatus === undefined ? 'pending' : data.paymentStatus;
        row[cols.paymentStatus] = capitalize(validatePaymentStatus_(initial));
      } else if (!record && data.paymentStatus !== undefined) {
        throw new Error('Run setupPaymentTracking first.');
      }
      var oldDate = previous ? previous.date : '';
      var eventType = !previous
        ? status === 'waiting'
          ? 'Registration'
          : 'Confirmation'
        : previous.status === 'waiting' && status === 'confirmed'
          ? 'Confirmation'
          : previous.status === 'confirmed' && date !== oldDate
            ? 'Rescheduling'
            : '';
      var revision = eventType ? Utilities.getUuid() : previous.revision;
      row[cols.id] = data.id;
      row[cols.name] = name;
      row[cols.phone] = phone;
      row[cols.email] = email;
      row[cols.date] = parseIsoDateLocal(date);
      row[cols.sevaType] = seva;
      row[cols.status] = capitalize(status);
      row[cols.createdAt] = record ? row[cols.createdAt] : new Date();
      row[cols.revision] = revision;
      if (!previous || oldDate !== date) row[cols.emailSent] = '';
      var staged = eventType
        ? stageBookingEvent_(ss, rowBooking_(row, cols), eventType, oldDate)
        : null;
      var target = record ? record.index : active.last + 1;
      writeRow_(sheet, target, row);
      if (date) sheet.getRange(target, cols.date + 1).setNumberFormat('dd/mm/yyyy');
      SpreadsheetApp.flush();
      // Verify the actual stored row while this writer still owns the lock.
      var saved = readBookingAt_(active, target, data.id);
      finishBookingEvent_(staged, saved);
      return savedBookingResponse_(saved);
    });
  } catch (error) {
    return jsonResponse({ result: 'error', message: error.toString() });
  }
}

function removedBooking_(id, action) {
  return jsonResponse({ result: 'success', id: id, action: action, removed: true });
}

function doGet(e) {
  try {
    var params = (e && e.parameter) || {};
    verifyUser(params.idToken);

    var ss = bookingSpreadsheet_();
    var active = bookingTable_(bookingSheet_(ss), !params.bookingId);
    var archive = bookingTable_(archiveSheet_(ss), false);
    var bookings = [];
    if (params.bookingId) {
      // Recovery after an interrupted save must not download all booking rows.
      var record = lookupBooking_(active, params.bookingId);
      if (record && !archive.ids.has(record.booking.id)) {
        bookings.push(publicBooking_(record.row, record.cols));
      }
    } else {
      for (var i = 1; i < active.rows.length; i++) {
        var row = active.rows[i];
        var id = row[active.cols.id];
        if (id && !archive.ids.has(String(id))) bookings.push(publicBooking_(row, active.cols));
      }
    }

    var paymentHeaders = {
      bookings: active.cols.paymentStatus >= 0,
      archive: archive.cols.paymentStatus >= 0,
    };
    return jsonResponse({
      result: 'success',
      paymentTracking: paymentHeaders.bookings && paymentHeaders.archive,
      paidIsFinal: true,
      verifiedWrites: true,
      paymentHeaders: paymentHeaders,
      bookings: bookings,
    });
  } catch (error) {
    return jsonResponse({ result: 'error', message: error.toString() });
  }
}

// Converts the app's "YYYY-MM-DD" string into a real Date built from its
// own year/month/day components (not `new Date(isoString)`, which parses
// as UTC midnight and can display a day early in timezones ahead of UTC,
// like IST). Returns "" untouched for an empty/missing date so a
// still-waiting booking's blank BOOKING DATE cell stays blank.
function parseIsoDateLocal(isoStr) {
  if (!isoStr) return '';
  var parts = String(isoStr).split('-');
  if (parts.length !== 3) return isoStr; // unexpected shape: leave as-is rather than guess
  return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
}

// Reads BOOKING DATE back out. Rows written after this fix are always a
// real Date (see parseIsoDateLocal + the setNumberFormat call in doPost),
// formatted here using the script's own timezone rather than
// toISOString() (which is UTC and would silently shift the date back a
// day for IST spreadsheets). The plain-string branch below only exists
// for rows written before this fix, which may still hold raw text like
// "2027-01-20" — editing or reassigning one of those bookings resaves it
// as a proper Date and it'll display consistently from then on.
function formatCellDate(value) {
  if (!value) return '';
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  return String(value);
}

// "waiting" -> "Waiting", "confirmed" -> "Confirmed". Used only for how
// STATUS looks in the sheet — see the comment at the doPost() call site.
function capitalize(value) {
  var str = (value || '').toString();
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

// ---------------------------------------------------------------------
// Authentication: Firebase ID token + email allowlist
// ---------------------------------------------------------------------
// The Firebase web API key identifies the project and is safe to be
// public (it is already in frontend/js/auth.js).
var FIREBASE_API_KEY = 'AIzaSyBA2EmXaFdCwMXmQYCkgcNflr1ZJ2PW5O8';

function tokenTimeSeconds_(value) {
  var seconds = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(seconds) || seconds <= 0) throw new Error('Unauthorized.');
  return seconds;
}

// The Firebase ID token's auth_time stays fixed across token renewals.
// Call this only AFTER Google has verified this exact token, or on a hit
// for its SHA-256 cache key. Decoding a JWT alone cannot authenticate it.
function checkedSessionDeadline_(idToken) {
  var claims;
  try {
    var parts = idToken.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) throw new Error();
    var payload = parts[1];
    var padded = payload + '='.repeat((4 - (payload.length % 4)) % 4);
    var bytes = Utilities.base64DecodeWebSafe(padded);
    claims = JSON.parse(Utilities.newBlob(bytes).getDataAsString());
  } catch (err) {
    throw new Error('Unauthorized.');
  }
  var now = Date.now();
  var signedIn = tokenTimeSeconds_(claims && claims.auth_time);
  var tokenExpiry = tokenTimeSeconds_(claims && claims.exp);
  if (signedIn * 1000 > now) throw new Error('Unauthorized.');
  // Reject an expired ID token even if the email is still in the verification cache.
  var deadline = Math.min(tokenExpiry, signedIn + 24 * 60 * 60) * 1000;
  if (now >= deadline) throw new Error('Session expired. Sign in again.');
  return deadline;
}

// Rejects the request unless it carries a valid Firebase ID token that
// belongs to an allowed staff email. Google verifies the token (signature,
// expiry, project); we then check the email against ALLOWED_EMAILS, a
// comma-separated list in Script Properties (Project Settings > Script
// Properties), so the list never has to live in the public repo.
// Fails closed: no allowlist configured means nobody gets in.
function verifyUser(idToken) {
  if (typeof idToken !== 'string' || !idToken) {
    throw new Error('Unauthorized.');
  }

  var allowedRaw = PropertiesService.getScriptProperties().getProperty('ALLOWED_EMAILS');
  if (!allowedRaw) {
    throw new Error('Server misconfigured: ALLOWED_EMAILS is not set in Script Properties.');
  }
  var allowed = allowedRaw.split(',').map(function (e) {
    return e.trim().toLowerCase();
  });

  var cache = CacheService.getScriptCache();
  var cacheKey =
    'u_' +
    Utilities.base64EncodeWebSafe(
      Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, idToken),
    );
  var cachedEmail = cache.get(cacheKey);
  var email = cachedEmail;

  if (!email) {
    var response = UrlFetchApp.fetch(
      'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + FIREBASE_API_KEY,
      {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({ idToken: idToken }),
        muteHttpExceptions: true,
      },
    );
    if (response.getResponseCode() !== 200) {
      throw new Error('Unauthorized.');
    }
    var users = JSON.parse(response.getContentText()).users;
    if (!users || !users[0] || !users[0].email) {
      throw new Error('Unauthorized.');
    }
    email = String(users[0].email).toLowerCase();
  }

  if (allowed.indexOf(email) === -1) {
    throw new Error('Unauthorized.');
  }
  // Recheck both deadlines on EVERY request, including cache hits. Never
  // use a timestamp sent separately by the browser or the token's issue time.
  var deadline = checkedSessionDeadline_(idToken);
  if (!cachedEmail) {
    var ttl = Math.min(300, Math.floor((deadline - Date.now()) / 1000));
    if (ttl > 0) cache.put(cacheKey, email, ttl);
  }
  return email;
}

// Run this ONCE from the editor (select it in the function dropdown, click
// Run) so Google asks you to approve the "connect to an external service"
// permission that verifyUser() needs.
function authorizeExternalRequests() {
  UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/', { muteHttpExceptions: true });
}
