// Offline regression checks for spreadsheet traffic, independent of network speed.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createFixture } = require('./mock-apps-script.cjs');

function fixtureWithTraffic() {
  const fixture = createFixture();
  fixture.ctx.setupEmailSystem();
  const counts = { opens: 0, active: 0, archive: 0, log: 0, logReads: 0 };
  const app = fixture.ctx.SpreadsheetApp;
  const open = app.openById;
  app.openById = (id) => {
    counts.opens++;
    return open(id);
  };
  for (const [key, sheet] of Object.entries({
    active: fixture.active,
    archive: fixture.sheets['Booking Archive'],
    log: fixture.sheets['Email Logs'],
  })) {
    const all = sheet.getDataRange.bind(sheet);
    const range = sheet.getRange.bind(sheet);
    sheet.getDataRange = () => {
      counts[key]++;
      return all();
    };
    sheet.getRange = (...args) => {
      const result = range(...args);
      const read = result.getValues;
      result.getValues = () => {
        if (key === 'log') counts.logReads++;
        return read();
      };
      return result;
    };
  }
  return { ...fixture, counts };
}

test('payment skips the email log and all full-sheet reads; response reflects the saved row', () => {
  const { active, post, counts, ctx } = fixtureWithTraffic();
  const response = post({
    id: 901,
    action: 'payment',
    expectedPaymentStatus: '',
    paymentStatus: 'paid',
  });
  assert.equal(response.booking.id, 901);
  assert.equal(response.booking.paymentStatus, 'paid');
  assert.equal(active.rows[2].at(-1), 'Paid');
  assert.deepEqual(counts, { opens: 1, active: 0, archive: 0, log: 0, logReads: 0 });
  const result = ctx.doGet({ parameter: { bookingId: '901' } });
  assert.equal(result.bookings.length, 1);
  assert.deepEqual(result.bookings[0], response.booking);
  assert.equal(counts.active + counts.archive + counts.log, 0);
});

test('registration uses one snapshot for duplicate checks without history scans', () => {
  const { post, booking, counts, ctx, logs } = fixtureWithTraffic();
  const result = post(booking(500, { action: 'create' }));
  assert.equal(result.booking.paymentStatus, 'pending');
  assert.equal(result.booking.status, 'waiting');
  assert.equal(logs(500, 'Registration').length, 1);
  assert.deepEqual(counts, { opens: 1, active: 1, archive: 0, log: 0, logReads: 0 });
  const conflict = ctx.doPost({
    postData: { contents: JSON.stringify(booking(501, { phone: booking(500).phone })) },
  });
  assert.match(conflict.message, /already registered/);
  assert.equal(logs(501, 'Registration').length, 0);
});

test('no extra archive reads per active booking in the email worker', () => {
  const { ctx, active, counts, sheets } = fixtureWithTraffic();
  active.rows.splice(1);
  for (let i = 1; i <= 100; i++) {
    const row = Array(active.getLastColumn()).fill('');
    row[0] = i;
    row[6] = 'Waiting';
    active.rows.push(row);
    const old = row.slice();
    old[0] = 1000 + i;
    old[6] = 'Completed';
    sheets['Booking Archive'].rows.push(old);
  }
  ctx.runEmailAutomation();
  assert.deepEqual(counts, { opens: 1, active: 1, archive: 0, log: 1, logReads: 0 });
  assert.equal(active.rows.length, 101);
});

test('a worker pass can archive, repair a duplicate, and set the reminder on the correct shifted row', () => {
  const { ctx, active, booking, post, sheets, runAt, logs, subjects } = fixtureWithTraffic();
  ctx.enableEmailSystem();
  post(booking(600, { status: 'confirmed', date: '2026-12-11', paymentStatus: 'paid' }));
  post(booking(601, { status: 'confirmed', date: '2026-12-14' }));
  post(booking(602));
  const duplicate = active.rows.find((r) => r[0] === 602).slice();
  duplicate[6] = 'Cancelled';
  sheets['Booking Archive'].rows.push(duplicate);
  runAt('2026-12-13T16:00:00Z');
  assert.equal(
    active.rows.some((r) => r[0] === 602),
    false,
  );
  assert.ok(sheets['Booking Archive'].rows.some((r) => r[0] === 600 && r.at(-1) === 'Paid'));
  assert.equal(subjects(601).length, 2);
  assert.match(active.rows.find((r) => r[0] === 601)[7], /^Sent /);
  ctx.runEmailAutomation();
  assert.equal(logs(601, 'Reminder').length, 1);
  assert.equal(logs(600, 'Thank You').length, 1);
});

test('a failed or interrupted save leaves a recoverable email event, with no duplicate delivery', () => {
  const { ctx, post, booking, active, logs, subjects } = fixtureWithTraffic();
  ctx.enableEmailSystem();
  const write = ctx.writeRow_;
  ctx.writeRow_ = (sheet, index, row) => {
    if (sheet === active) throw new Error('Interrupted');
    return write(sheet, index, row);
  };
  const result = ctx.doPost({ postData: { contents: JSON.stringify(booking(700)) } });
  assert.equal(result.result, 'error');
  ctx.writeRow_ = write;
  ctx.runEmailAutomation();
  assert.equal(logs(700, 'Registration')[0][9], 'Aborted');
  assert.equal(subjects(700).length, 0);
  const finish = ctx.finishBookingEvent_;
  ctx.finishBookingEvent_ = () => {};
  post(booking(701));
  ctx.finishBookingEvent_ = finish;
  assert.equal(logs(701, 'Registration')[0][9], 'Staged');
  ctx.runEmailAutomation();
  ctx.runEmailAutomation();
  assert.equal(subjects(701).length, 1);
});

test('background delivery leaves email off the save path and skips stale registrations', () => {
  const { ctx, booking, post, subjects, logs } = fixtureWithTraffic();
  ctx.DEFER_BOOKING_EMAILS = true;
  ctx.enableEmailSystem();
  post(booking(702));
  post(booking(703));
  post(booking(703, { status: 'confirmed', date: '2026-12-18' }));
  assert.equal(subjects(702).length + subjects(703).length, 0);
  assert.equal(logs(702, 'Registration')[0][9], 'Pending');
  ctx.runEmailAutomation();
  ctx.runEmailAutomation();
  assert.equal(subjects(702).length, 1);
  assert.equal(subjects(703).length, 1);
  assert.equal(logs(703, 'Registration')[0][9], 'Skipped');
  assert.equal(logs(703, 'Confirmation')[0][9], 'Sent');
});
