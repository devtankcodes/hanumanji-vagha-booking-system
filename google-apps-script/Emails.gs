// Email log is a durable outbox. All booking mutations and workers share a script lock.
var EMAIL_LOG_HEADERS = ['EVENT_ID','BOOKING_ID','TYPE','REVISION','RECIPIENT','DEVOTEE_NAME','SEVA_TYPE','BOOKING_DATE','PREVIOUS_DATE','STATUS','ATTEMPTS','NEXT_ATTEMPT','CREATED_AT','UPDATED_AT','ERROR'];
var ENE = { TZ: 'Asia/Kolkata', ARCHIVE: 'Booking Archive', LOG: 'Email Logs', MAX_ATTEMPTS: 3 };
function props_() { return PropertiesService.getScriptProperties(); }
function withBookingLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try { return fn(); } finally { try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); } }
}
function bookingSpreadsheet_() {
  var id = props_().getProperty('VAGHA_SPREADSHEET_ID');
  if (!id) throw new Error('Run setupEmailSystem first.');
  return SpreadsheetApp.openById(id);
}
function bookingSheet_() {
  var sheet = bookingSpreadsheet_().getSheetByName(props_().getProperty('VAGHA_BOOKINGS_SHEET'));
  if (!sheet) throw new Error('Configured booking sheet not found.');
  return sheet;
}
function archiveSheet_() { return bookingSpreadsheet_().getSheetByName(ENE.ARCHIVE); }
function emailLogSheet_() { return bookingSpreadsheet_().getSheetByName(ENE.LOG); }
function todayIso_() { return Utilities.formatDate(new Date(), ENE.TZ, 'yyyy-MM-dd'); }
function timeIst_() { return Utilities.formatDate(new Date(), ENE.TZ, 'HH:mm'); }
function shiftDate_(iso, days) {
  var d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days);
  return Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
}
function validIso_(iso) {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && !isNaN(new Date(iso + 'T00:00:00Z').getTime()) && shiftDate_(iso, 0) === iso;
}
function literal_(v) { return typeof v === 'string' && /^[=+\-@']/.test(v) ? "'" + v : v; }
function writeRow_(sheet, index, row) {
  // Preserve literal text, especially phone numbers, and prevent spreadsheet formulas.
  if (index > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), Math.max(100, index - sheet.getMaxRows()));
  sheet.getRange(index, 1, 1, row.length).setValues([row.map(literal_)]);
}
function rowBooking_(row, c) {
  return { id: String(row[c.id]), name: String(row[c.name] || ''), email: String(row[c.email] || '').trim().toLowerCase(),
    date: formatCellDate(row[c.date]), seva: String(row[c.sevaType] || ''), status: String(row[c.status] || '').toLowerCase(),
    revision: String(row[c.revision] || 'legacy'), emailSent: row[c.emailSent] };
}
function getRecord_(sheet, id) {
  var values = sheet.getDataRange().getValues(), c = getColumnIndexes(values[0]);
  var index = findRowById(values, c, id);
  return index ? { sheet: sheet, index: index, row: values[index-1], cols: c, booking: rowBooking_(values[index-1], c) } : null;
}
function currentBooking_(id) {
  // Archive is authoritative if a crash left the same ID in both sheets.
  return getRecord_(archiveSheet_(), id) || getRecord_(bookingSheet_(), id);
}
function isPlausibleEmail_(v) { return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/.test(v); }
function isAlreadySent_(value) { return ['', 'no', 'false', '0', 'pending', 'failed'].indexOf(String(value || '').trim().toLowerCase()) === -1; }
function emailKey_(b, type) { return b.id + '|' + b.revision + '|' + type; }
function logRows_() { return emailLogSheet_().getDataRange().getValues(); }
function findEvent_(rows, key) {
  for (var i = 1; i < rows.length; i++) if (String(rows[i][0]) === key) return i;
  return -1;
}
function queueEvent_(b, type, previousDate, staged) {
  var key = emailKey_(b, type), rows = logRows_();
  var existing = findEvent_(rows, key);
  if (existing !== -1 && rows[existing][9] !== 'Aborted') return;
  var now = new Date(), sheet = emailLogSheet_();
  writeRow_(sheet, existing === -1 ? sheet.getLastRow()+1 : existing+1, [key,b.id,type,b.revision,b.email,b.name,b.seva,b.date,previousDate || '',staged ? 'Staged' : 'Pending',0,now,now,now,'']);
  SpreadsheetApp.flush();
}
function readEvent_(r) {
  return { id: String(r[1]), type: String(r[2]), revision: String(r[3]), email: String(r[4]), name: String(r[5]), seva: String(r[6]), date: formatCellDate(r[7]), previousDate: formatCellDate(r[8]) };
}
function setEventState_(sheet, index, row, status, error, next) {
  row[9] = status; row[11] = next || ''; row[13] = new Date(); row[14] = String(error || '').slice(0, 600);
  writeRow_(sheet, index, row);
}
function reconcileStaged_(id) {
  var sheet = emailLogSheet_(), rows = logRows_();
  for (var i = 1; i < rows.length; i++) {
    var r = rows[i];
    if (r[9] !== 'Staged' || (id != null && String(r[1]) !== String(id))) continue;
    var record = currentBooking_(r[1]);
    if (record && record.booking.revision === String(r[3]) && (r[2] !== 'Thank You' || record.booking.status === 'completed')) setEventState_(sheet,i+1,r,'Pending','',new Date());
    else setEventState_(sheet,i+1,r,'Aborted','Booking mutation did not commit.');
  }
  SpreadsheetApp.flush();
}
function eventStaleReason_(e, b, today) {
  if (!b) return 'Booking no longer exists.';
  if (b.email !== e.email) return 'Recipient changed.';
  if (e.type === 'Registration') return b.status === 'waiting' && b.revision === e.revision ? '' : 'Registration no longer pending.';
  if (b.revision !== e.revision || b.date !== e.date) return 'Booking date or revision changed.';
  if (e.type === 'Cancellation') return b.status === 'cancelled' ? '' : 'Booking is not cancelled.';
  if (e.type === 'Thank You') return b.status === 'completed' && b.date < today ? '' : 'Booking is not completed.';
  if (b.status !== 'confirmed') return 'Booking no longer confirmed.';
  if (e.type === 'Reminder') return e.date === shiftDate_(today,1) ? '' : 'Reminder is no longer for tomorrow.';
  return b.date >= today ? '' : 'Booking date has passed.';
}
function processEmailQueue_(onlyId) {
  if (props_().getProperty('VAGHA_EMAIL_ENABLED') !== 'true') return;
  var sheet = emailLogSheet_(), rows = logRows_(), today = todayIso_(), start = Date.now(), processed = 0;
  for (var i = 1; i < rows.length; i++) {
    if (processed >= 20 || Date.now()-start > 18000) break;
    var r = rows[i];
    if (onlyId != null && String(r[1]) !== String(onlyId)) continue;
    if (r[9] === 'Sending') {
      // A prior execution stopped between submission and durable logging. Never blindly resend.
      setEventState_(sheet,i+1,r,'Uncertain','Interrupted during send; inspect sender account before any manual retry.');
      continue;
    }
    if (['Pending','Retry'].indexOf(r[9]) === -1 || (r[11] && new Date(r[11]).getTime() > Date.now())) continue;
    var event = readEvent_(r), record = currentBooking_(event.id);
    var reason = eventStaleReason_(event, record && record.booking, today);
    if (reason) { setEventState_(sheet,i+1,r,'Skipped',reason); continue; }
    if (!isPlausibleEmail_(event.email)) { setEventState_(sheet,i+1,r,'Skipped',event.email ? 'Invalid email address.' : 'No email address.'); continue; }
    if (MailApp.getRemainingDailyQuota() < 1) break; // no attempt used; next worker retries when quota permits
    var message;
    try { message = buildEmail_(event); }
    catch (err) { setEventState_(sheet,i+1,r,'Failed','Template: ' + err); continue; }
    r[10] = Number(r[10] || 0) + 1; processed++;
    setEventState_(sheet,i+1,r,'Sending',''); SpreadsheetApp.flush();
    var sendError = null;
    try { MailApp.sendEmail({to:event.email,name:EMAIL_BRAND.NAME,replyTo:EMAIL_BRAND.CONTACT,subject:message.subject,body:message.body,htmlBody:message.htmlBody}); }
    catch (err) { sendError = err; }
    if (sendError) {
      var detail = String(sendError);
      var retryable = /quota|limit|too many|temporar|try again|timeout|timed out|unavailable|internal|service invoked/i.test(detail) && !/invalid|permission|authorization|not authorized/i.test(detail);
      if (retryable && r[10] < ENE.MAX_ATTEMPTS) {
        setEventState_(sheet,i+1,r,'Retry',detail,new Date(Date.now() + (r[10] === 1 ? 15 : 60)*60000));
      } else setEventState_(sheet,i+1,r,'Failed',detail);
    } else {
      setEventState_(sheet,i+1,r,'Sent',''); SpreadsheetApp.flush();
      if (event.type === 'Reminder') {
        record.sheet.getRange(record.index,record.cols.emailSent+1).setValue('Sent ' + Utilities.formatDate(new Date(),ENE.TZ,'dd/MM/yyyy HH:mm'));
      }
    }
    SpreadsheetApp.flush();
  }
}
