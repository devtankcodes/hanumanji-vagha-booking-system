// Run with node --test. All sheets and mailboxes live only in this test process.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createFixture } = require('./mock-apps-script.cjs');

function setup() {
  const fixture = createFixture();
  const { ctx, sheets } = fixture;
  ctx.setupEmailSystem();
  const archive = sheets['Booking Archive'];
  function read(id) {
    const result = ctx.doGet({ parameter: { bookingId: id } });
    assert.equal(result.result, 'success', result.message);
    assert.ok(result.bookings.length <= 1);
    return result.bookings[0];
  }
  function reject(data, pattern) {
    const result = ctx.doPost({ postData: { contents: JSON.stringify(data) } });
    assert.equal(result.result, 'error');
    assert.match(result.message, pattern);
  }
  return { ...fixture, archive, read, reject };
}

function payment(id, expectedPaymentStatus, paymentStatus) {
  return { id, action: 'payment', expectedPaymentStatus, paymentStatus };
}

test('one-time upgrade preserves the old sheet, archive, trigger and email settings', () => {
  const { active, archive, ctx, read, triggers, properties, sheets, post } = setup();
  ctx.enableEmailSystem();
  const trigger = triggers[0];
  const config = { ...properties };
  const logs = JSON.stringify(sheets['Email Logs'].rows);
  for (const sheet of [active, archive]) {
    assert.equal(sheet.rows[0].pop(), 'PAYMENT_STATUS');
    sheet.maxColumns = sheet.rows[0].length;
  }
  const before = JSON.stringify(active.rows.slice(1));
  assert.equal(ctx.doGet({}).paymentTracking, false);
  ctx.setupPaymentTracking();
  ctx.setupPaymentTracking();
  for (const sheet of [active, archive]) {
    assert.equal(sheet.rows[0].filter((h) => h === 'PAYMENT_STATUS').length, 1);
    assert.equal(sheet.getMaxColumns(), sheet.rows[0].length);
  }
  assert.equal(JSON.stringify(active.rows.slice(1)), before);
  assert.deepEqual(properties, config);
  assert.equal(triggers.length, 1);
  assert.equal(triggers[0], trigger);
  assert.equal(JSON.stringify(sheets['Email Logs'].rows), logs);
  assert.equal(ctx.doGet({}).paymentTracking, true);
  assert.equal(read(901).paymentStatus, '');
  post(payment(901, '', 'paid'));
  assert.equal(read(901).paymentStatus, 'paid');
  assert.equal(read(901).status, 'confirmed');
  assert.equal(JSON.stringify(sheets['Email Logs'].rows), logs);
});

test('upgrade resumes after one tab and rejects duplicate or incompatible headers', () => {
  const { active, archive, ctx } = setup();
  archive.rows[0].pop();
  ctx.setupPaymentTracking();
  assert.deepEqual(archive.rows[0], active.rows[0]);
  active.rows[0].push('  payment_status  ');
  assert.throws(() => ctx.setupPaymentTracking(), /Duplicate/);
  active.rows[0].pop();
  archive.rows[0].push('EXTRA');
  assert.throws(() => ctx.setupPaymentTracking(), /headers differ/);
});

test('payment-only writes leave contacts, booking fields, reminders and notifications alone', () => {
  const { active, ctx, booking, post, read, reject, sheets, sent } = setup();
  ctx.enableEmailSystem();
  post(booking(2001));
  assert.equal(read(2001).paymentStatus, 'pending');
  const before = active.rows.at(-1).slice();
  const logs = JSON.stringify(sheets['Email Logs'].rows);
  const request = { ...payment(2001, 'pending', 'paid'), name: 'Unrelated', status: 'confirmed' };
  post(request);
  post(request);
  const expected = before.slice();
  expected[active.rows[0].indexOf('PAYMENT_STATUS')] = 'Paid';
  assert.deepEqual(active.rows.at(-1), expected);
  assert.equal(read(2001).paymentStatus, 'paid');
  assert.equal(read(2001).status, 'waiting');
  reject(payment(2001, 'paid', 'pending'), /cannot be changed back/);
  assert.equal(read(2001).paymentStatus, 'paid');
  assert.deepEqual(active.rows.at(-1), expected);
  assert.equal(JSON.stringify(sheets['Email Logs'].rows), logs);
  assert.equal(sent.length, 1);
});

test('both Pending and Paid can be confirmed, edited and reassigned without losing payment', () => {
  const { ctx, booking, post, read, subjects } = setup();
  ctx.enableEmailSystem();
  for (const [id, status, date, next] of [
    [2002, 'pending', '2026-12-18', '2026-12-25'],
    [2003, 'paid', '2026-12-19', '2026-12-26'],
  ]) {
    const registration = booking(id, { paymentStatus: status });
    post(registration);
    post({
      ...registration,
      name: 'New name',
      paymentStatus: status === 'pending' ? 'paid' : 'pending',
    });
    assert.equal(read(id).paymentStatus, status);
    const confirmed = booking(id, { status: 'confirmed', date });
    post(confirmed);
    assert.equal(read(id).status, 'confirmed');
    assert.equal(read(id).paymentStatus, status);
    post({ ...confirmed, date: next });
    assert.equal(read(id).date, next);
    assert.equal(read(id).paymentStatus, status);
    assert.equal(subjects(id).length, 3);
  }
});

test('payment errors never create a booking, change dates or clear a recorded status', () => {
  const { ctx, booking, post, read, reject } = setup();
  reject(booking(2004, { paymentStatus: 'invalid' }), /Pending or Paid/);
  assert.equal(read(2004), undefined);
  reject(payment(2004, '', 'paid'), /not found/);
  post(booking(2004, { paymentStatus: 'paid' }));
  reject(payment(2004, '', 'pending'), /cannot be changed back/);
  reject(payment(2004, 'paid', ''), /Pending or Paid/);
  reject(payment(2004, 'paid', 'refunded'), /Pending or Paid/);
  reject(payment(900, '', 'paid'), /active booking/);
  assert.equal(read(2004).paymentStatus, 'paid');
  ctx.verifyUser = () => {
    throw new Error('Unauthorized.');
  };
  reject(payment(2004, 'paid', 'pending'), /Unauthorized/);
});

test('Paid is final for waiting and confirmed bookings, including direct and stale requests', () => {
  const { ctx, active, read, booking, post, reject } = setup();
  assert.equal(ctx.doGet({}).paidIsFinal, true);
  post(booking(2011, { action: 'create', paymentStatus: 'paid' }));
  post(booking(2012, { status: 'confirmed', date: '2026-12-18', paymentStatus: 'pending' }));
  assert.equal(read(2012).paymentStatus, 'pending');
  post(payment(2012, 'pending', 'paid'));
  for (const id of [2011, 2012]) {
    const snapshot = JSON.stringify(active.rows);
    for (const previous of ['paid', 'pending', '', undefined]) {
      reject(payment(id, previous, 'pending'), /cannot be changed back/);
    }
    // Retrying the original payment after a lost response is safe.
    post(payment(id, 'pending', 'paid'));
    assert.equal(read(id).paymentStatus, 'paid');
    assert.equal(JSON.stringify(active.rows), snapshot);
  }
});

test('reassignment, lagging profile updates and cancellation never clear Paid', () => {
  const { archive, booking, post, read, reject } = setup();
  post(booking(2013));
  post(payment(2013, 'pending', 'paid'));
  post(booking(2013, { name: 'Edited', paymentStatus: 'pending' }));
  post(booking(2013, { status: 'confirmed', date: '2026-12-19', paymentStatus: 'pending' }));
  post(booking(2013, { status: 'confirmed', date: '2026-12-26' }));
  assert.equal(read(2013).paymentStatus, 'paid');
  reject(payment(2013, 'paid', 'pending'), /cannot be changed back/);
  post({ id: 2013, action: 'delete' });
  reject(payment(2013, 'paid', 'pending'), /already archived/);
  assert.equal(archive.rows.at(-1)[archive.rows[0].indexOf('PAYMENT_STATUS')], 'Paid');
});

test('cancellations and completed sevas retain payment even with reordered archive columns', () => {
  const { archive, booking, post, runAt, read, reject } = setup();
  const headers = archive.rows[0];
  headers.unshift(headers.pop());
  post(booking(2005, { paymentStatus: 'paid' }));
  post({ action: 'delete', id: 2005 });
  post(booking(2006, { status: 'confirmed', date: '2026-12-18' }));
  runAt('2026-12-19T02:31:00Z');
  for (const [id, status, paid] of [
    [2005, 'Cancelled', 'Paid'],
    [2006, 'Completed', 'Pending'],
  ]) {
    const row = archive.rows.find((r) => r[headers.indexOf('ID')] === id);
    assert.equal(row[headers.indexOf('PAYMENT_STATUS')], paid);
    assert.equal(row[headers.indexOf('STATUS')], status);
    assert.equal(read(id), undefined);
    reject(payment(id, 'pending', 'paid'), /already archived/);
  }
});

test('repeated registration never replaces another booking that has the same ID', () => {
  const { booking, post, read, reject } = setup();
  post(booking(2007, { action: 'create', paymentStatus: 'paid' }));
  const original = read(2007);
  reject(
    booking(2007, { action: 'create', name: 'Other name', paymentStatus: 'pending' }),
    /already exists/,
  );
  assert.deepEqual(read(2007), original);
});

test('payment diagnostic reads both headers and repairs only a missing header on setup', () => {
  const { ctx, active, archive, sheets, sent, triggers } = setup();
  const messages = [];
  ctx.Logger.log = (message) => messages.push(message);
  const original = JSON.stringify(sheets);
  const trigger = triggers[0];
  assert.equal(ctx.checkPaymentTracking(), true);
  assert.equal(JSON.stringify(sheets), original);
  for (const [tab, name] of [
    [active, 'bookings'],
    [archive, 'archive'],
  ]) {
    tab.rows[0].pop();
    const beforeRead = JSON.stringify(sheets);
    assert.equal(ctx.checkPaymentTracking(), false);
    assert.equal(JSON.stringify(sheets), beforeRead);
    const response = ctx.doGet({});
    assert.equal(response.paymentHeaders[name], false);
    assert.equal(response.paymentTracking, false);
    ctx.setupPaymentTracking();
    assert.equal(ctx.doGet({}).paymentTracking, true);
    assert.equal(JSON.stringify(sheets), original);
  }
  assert.equal(sent.length, 0);
  assert.equal(triggers[0], trigger);
  assert.equal(
    messages.some((message) => message.includes('+91') || message.includes('@example.test')),
    false,
  );
});

test('setup reports old Code.gs or a different spreadsheet without writing', () => {
  const { ctx, sheets } = setup();
  const before = JSON.stringify(sheets);
  const code = ctx.COLUMN_HEADERS.paymentStatus;
  delete ctx.COLUMN_HEADERS.paymentStatus;
  assert.throws(() => ctx.setupPaymentTracking(), /Code.gs is missing/);
  ctx.COLUMN_HEADERS.paymentStatus = code;
  ctx.SpreadsheetApp.getActiveSpreadsheet = () => ({ getId: () => 'different' });
  assert.throws(() => ctx.setupPaymentTracking(), /different spreadsheet/);
  assert.equal(JSON.stringify(sheets), before);
});
