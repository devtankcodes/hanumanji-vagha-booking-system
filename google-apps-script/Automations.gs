function paymentTabs_() {
  if (
    typeof COLUMN_HEADERS === 'undefined' ||
    COLUMN_HEADERS.paymentStatus !== 'PAYMENT_STATUS' ||
    typeof updatePayment_ !== 'function' ||
    typeof readPaymentStatus_ !== 'function'
  ) {
    throw new Error('Code.gs is missing the payment update. Replace Code.gs before running setup.');
  }
  var ss = bookingSpreadsheet_();
  var bound = SpreadsheetApp.getActiveSpreadsheet();
  if (bound && bound.getId() !== ss.getId()) {
    throw new Error(
      'This editor is linked to a different spreadsheet than VAGHA_SPREADSHEET_ID. Check the project before changing any sheet.',
    );
  }
  var tabs = [bookingSheet_(), archiveSheet_()];
  if (!tabs[1]) throw new Error('Booking Archive is missing. Check the configured spreadsheet.');
  return tabs;
}

// Run in the Apps Script editor. Reads headers only. Never logs devotee data,
// tokens, spreadsheet IDs or the web app URL.
function checkPaymentTracking() {
  var tabs = paymentTabs_();
  var missing = [];
  tabs.forEach(function (tab) {
    var header = tab.getRange(1, 1, 1, Math.max(1, tab.getLastColumn())).getValues()[0];
    var column = getColumnIndexes(header).paymentStatus;
    if (!(column >= 0)) missing.push(tab.getName());
    Logger.log(
      tab.getName() +
        ' | PAYMENT_STATUS ' +
        (column >= 0 ? 'in column ' + (column + 1) : 'missing'),
    );
  });
  if (missing.length) {
    Logger.log('Missing header on ' + missing.join(', ') + '. Run setupPaymentTracking once.');
    return false;
  }
  Logger.log(
    'Both tabs are ready. If the website still warns, compare its SHEET_API_URL with the active deployment and check the deployed Code.gs version.',
  );
  return true;
}

// Upgrade an existing installation without touching email settings, queued
// messages, triggers or any historical booking values. Safe to run again.
function setupPaymentTracking() {
  return withBookingLock_(function () {
    ensurePaymentColumns_(paymentTabs_());
    if (!checkPaymentTracking())
      throw new Error('Could not verify the payment headers after setup.');
  });
}

function ensurePaymentColumns_(sheets) {
  // Check both layouts before writing either. An interrupted upgrade can
  // safely resume when only one of the tabs already has PAYMENT_STATUS.
  var headers = sheets.map(function (sheet) {
    var row = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0];
    getColumnIndexes(row);
    return row.map(function (value) {
      return String(value).trim().toUpperCase();
    });
  });
  var layouts = headers.map(function (row) {
    return row
      .filter(function (value) {
        return value !== COLUMN_HEADERS.paymentStatus;
      })
      .sort();
  });
  if (
    layouts.some(function (row) {
      return JSON.stringify(row) !== JSON.stringify(layouts[0]);
    })
  ) {
    throw new Error('Booking and archive headers differ. Align the existing columns first.');
  }
  sheets.forEach(function (sheet, i) {
    if (headers[i].indexOf(COLUMN_HEADERS.paymentStatus) !== -1) return;
    var last = headers[i].length;
    if (last >= sheet.getMaxColumns()) sheet.insertColumnAfter(last);
    sheet
      .getRange(1, last + 1)
      .setValue(COLUMN_HEADERS.paymentStatus)
      .setFontWeight('bold')
      .setBackground('#c2410c')
      .setFontColor('#ffffff');
  });
  SpreadsheetApp.flush();
}

// Run once in the bound spreadsheet after selecting the original booking tab.
function setupEmailSystem() {
  return withBookingLock_(function () {
    var p = props_(),
      ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) throw new Error('Open Apps Script from the booking spreadsheet.');
    if (Session.getScriptTimeZone() !== ENE.TZ || ss.getSpreadsheetTimeZone() !== ENE.TZ)
      throw new Error('Set both script and spreadsheet time zones to Asia/Kolkata.');
    var configured = p.getProperty('VAGHA_BOOKINGS_SHEET');
    var active = configured ? ss.getSheetByName(configured) : ss.getActiveSheet();
    if (!active || [ENE.ARCHIVE, ENE.LOG].indexOf(active.getName()) !== -1)
      throw new Error('Select the original bookings tab first.');
    var headers = active.getDataRange().getValues()[0];
    var normalized = headers.map(function (x) {
      return String(x).trim().toUpperCase();
    });
    Object.keys(COLUMN_HEADERS)
      .filter(function (k) {
        return ['revision', 'archivedAt', 'paymentStatus'].indexOf(k) === -1;
      })
      .forEach(function (k) {
        if (normalized.indexOf(COLUMN_HEADERS[k]) === -1)
          throw new Error('Missing header ' + COLUMN_HEADERS[k]);
      });
    ['NOTIFICATION_REVISION', 'ARCHIVED_AT'].forEach(function (h) {
      if (normalized.indexOf(h) === -1) {
        headers.push(h);
        normalized.push(h);
      }
    });
    active.getRange(1, 1, 1, headers.length).setValues([headers]);
    var archive = ss.getSheetByName(ENE.ARCHIVE);
    var existingArchive = archive && archive.getLastRow() > 0;
    ensurePaymentColumns_(existingArchive ? [active, archive] : [active]);
    headers = active.getDataRange().getValues()[0];
    if (!existingArchive) archive = ensureSheet_(ss, ENE.ARCHIVE, headers);
    var log = ensureSheet_(ss, ENE.LOG, EMAIL_LOG_HEADERS);
    // Keep ISO dates in the log as text to avoid locale-driven date parsing.
    log.getRange('H:I').setNumberFormat('@');
    log.getRange('A:D').setNumberFormat('@');
    var archiveCols = getColumnIndexes(archive.getDataRange().getValues()[0]);
    archive
      .getRange(2, archiveCols.date + 1, Math.max(1, archive.getMaxRows() - 1), 1)
      .setNumberFormat('dd/mm/yyyy');
    p.setProperties({ VAGHA_SPREADSHEET_ID: ss.getId(), VAGHA_BOOKINGS_SHEET: active.getName() });
    if (!p.getProperty('VAGHA_EMAIL_START_DATE'))
      p.setProperty('VAGHA_EMAIL_START_DATE', todayIso_());
    if (!p.getProperty('VAGHA_EMAIL_ENABLED')) p.setProperty('VAGHA_EMAIL_ENABLED', 'false');
    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (['sendTomorrowReminder', 'runEmailAutomation'].indexOf(t.getHandlerFunction()) !== -1)
        ScriptApp.deleteTrigger(t);
    });
    ScriptApp.newTrigger('runEmailAutomation').timeBased().everyMinutes(5).create();
    Logger.log(
      'Setup complete. Active sheet: %s. Sending enabled: %s. Remaining quota: %s.',
      active.getName(),
      p.getProperty('VAGHA_EMAIL_ENABLED'),
      MailApp.getRemainingDailyQuota(),
    );
  });
}
function ensureSheet_(ss, name, headers) {
  var s = ss.getSheetByName(name) || ss.insertSheet(name);
  if (s.getLastRow() === 0) {
    s.getRange(1, 1, 1, headers.length)
      .setValues([headers])
      .setFontWeight('bold')
      .setBackground('#c2410c')
      .setFontColor('#ffffff');
    s.setFrozenRows(1);
  } else {
    var existing = s.getDataRange().getValues()[0];
    if (
      existing.length !== headers.length ||
      existing.some(function (h, i) {
        return String(h).trim().toUpperCase() !== String(headers[i]).trim().toUpperCase();
      })
    )
      throw new Error(
        'Header mismatch in ' + name + '. Back up and align columns before continuing.',
      );
  }
  return s;
}
function archiveRecord_(active, archive, record, status, revision) {
  var id = record.booking.id;
  if (archive.ids.has(id)) throw new Error('Booking already archived. Reload the app.');
  var row = record.row.slice();
  row[record.cols.status] = capitalize(status);
  row[record.cols.revision] = revision;
  row[record.cols.archivedAt] = new Date();

  if (active.header.length !== archive.header.length) throw new Error('Archive schema mismatch.');
  var names = active.header.map(function (name) {
    return String(name).trim().toUpperCase();
  });
  var mapped = archive.header.map(function (header) {
    var pos = names.indexOf(String(header).trim().toUpperCase());
    if (pos < 0) throw new Error('Archive schema mismatch.');
    return row[pos];
  });
  var target = archive.last + 1;
  writeRow_(archive.sheet, target, mapped);
  SpreadsheetApp.flush();
  // Keep the original until the archive copy is present and verified.
  var saved = readBookingAt_(archive, target, id);
  if (saved.booking.revision !== revision || saved.booking.status !== status) {
    throw new Error('Check the booking archive before trying again.');
  }
  archive.ids.set(id, target);
  archive.last = target;
  active.sheet.deleteRow(record.index);
  SpreadsheetApp.flush();
  return saved;
}

function runEmailAutomation() {
  return withBookingLock_(function () {
    // All indexes are local to this lock. Nothing carries over to another save.
    var ss = bookingSpreadsheet_();
    var active = bookingTable_(bookingSheet_(ss), true);
    var archive = bookingTable_(archiveSheet_(ss), false);
    var queue = emailQueue_(ss);
    var archived = new Map();
    function lookup(id) {
      var key = String(id);
      if (!archive.ids.has(key)) return lookupBooking_(active, key);
      if (!archived.has(key)) archived.set(key, lookupBooking_(archive, key));
      return archived.get(key);
    }
    reconcileStaged_(queue, lookup);
    var today = todayIso_(),
      tomorrow = shiftDate_(today, 1),
      time = timeIst_();
    var startDate = props_().getProperty('VAGHA_EMAIL_START_DATE');
    var removed = false;
    // Work backwards so each stored row number is valid until it is processed.
    for (var i = active.rows.length - 1; i >= 1; i--) {
      var row = active.rows[i],
        id = row[active.cols.id];
      if (!id) continue;
      if (archive.ids.has(String(id))) {
        active.sheet.deleteRow(i + 1);
        removed = true;
        continue;
      }
      if (String(row[active.cols.status]).toLowerCase() !== 'confirmed') continue;
      var record = bookingRecord_(active, i + 1, row),
        b = record.booking;
      if (!validIso_(b.date)) continue;
      if (b.date < today && time >= '08:00') {
        if (b.date >= startDate) queueWorkerEvent_(queue, b, 'Thank You', true);
        archived.set(b.id, archiveRecord_(active, archive, record, 'completed', b.revision));
        removed = true;
      } else if (b.date === tomorrow && time >= '21:30' && !isAlreadySent_(b.emailSent)) {
        queueWorkerEvent_(queue, b, 'Reminder', false);
      }
    }
    // Rebuild once after deletions so reminder flags never use shifted row numbers.
    if (removed) active = bookingTable_(active.sheet, true);
    reconcileStaged_(queue, lookup);
    processEmailQueue_(queue, lookup);
  });
}

function checkEmailSetup() {
  var ss = bookingSpreadsheet_();
  Logger.log(
    'Booking tab: %s | Archive: %s | Log: %s | Script TZ: %s | Sheet TZ: %s | Enabled: %s | Quota: %s',
    bookingSheet_().getName(),
    archiveSheet_().getName(),
    emailLogSheet_().getName(),
    Session.getScriptTimeZone(),
    ss.getSpreadsheetTimeZone(),
    props_().getProperty('VAGHA_EMAIL_ENABLED'),
    MailApp.getRemainingDailyQuota(),
  );
  Logger.log(
    'Worker triggers owned by current account: %s',
    ScriptApp.getProjectTriggers().filter(function (t) {
      return t.getHandlerFunction() === 'runEmailAutomation';
    }).length,
  );
}
function enableEmailSystem() {
  withBookingLock_(function () {
    checkEmailSetup();
    props_().setProperty('VAGHA_EMAIL_ENABLED', 'true');
  });
}
function pauseEmailSystem() {
  withBookingLock_(function () {
    props_().setProperty('VAGHA_EMAIL_ENABLED', 'false');
  });
}
// Set VAGHA_TEST_EMAIL in Script Properties to your own address. Sends six real test emails only there.
function sendEmailTemplateTests() {
  var recipient = props_().getProperty('VAGHA_TEST_EMAIL');
  if (!isPlausibleEmail_(recipient))
    throw new Error('Set VAGHA_TEST_EMAIL to your own test address in Script Properties.');
  if (MailApp.getRemainingDailyQuota() < 6)
    throw new Error('At least 6 recipients of quota are required.');
  ['Registration', 'Confirmation', 'Reminder', 'Thank You', 'Rescheduling', 'Cancellation'].forEach(
    function (type) {
      var msg = buildEmail_({
        type: type,
        name: 'Test Devotee',
        seva: 'Friday',
        date: type === 'Registration' ? '' : shiftDate_(todayIso_(), 1),
        previousDate: todayIso_(),
      });
      MailApp.sendEmail({
        to: recipient,
        name: EMAIL_BRAND.NAME,
        replyTo: EMAIL_BRAND.CONTACT,
        subject: '[TEST] ' + msg.subject,
        body: msg.body,
        htmlBody: msg.htmlBody,
      });
    },
  );
}
