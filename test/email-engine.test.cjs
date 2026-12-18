// Offline integration tests for the booking email worker.
const assert = require('node:assert/strict');
const console = require('node:console');
const { createFixture } = require('./mock-apps-script.cjs');
const {
  active,
  ctx,
  sheets,
  sent,
  triggers,
  properties,
  post,
  booking,
  logs,
  subjects,
  runAt,
  advanceMinutes,
  setFailures,
  setQuota,
} = createFixture();

ctx.setupEmailSystem();
ctx.setupEmailSystem();
assert.equal(triggers.length, 1);
assert.equal(properties.VAGHA_EMAIL_ENABLED, 'false');
ctx.runEmailAutomation();
assert.equal(sent.length, 0);
assert.equal(sheets['Booking Archive'].rows[1][6], 'Completed');
assert.equal(logs(900, 'Thank You').length, 0);
ctx.enableEmailSystem();
post(booking(1001));
post(booking(1001));
assert.deepEqual(subjects(1001), ['Vagha Seva Registration Received']);
post(booking(1001, { status: 'confirmed', date: '2026-12-18' }));
post(booking(1001, { status: 'confirmed', date: '2026-12-18', name: 'Edited' }));
assert.equal(subjects(1001).length, 2);
post(booking(1001, { status: 'confirmed', date: '2026-12-19' }));
assert.equal(subjects(1001).at(-1), 'Vagha Seva Booking Date Updated');
runAt('2026-12-11T16:00:00Z');
assert.equal(
  sent.some((x) => x.to === 'old@example.test'),
  false,
);
runAt('2026-12-18T15:59:00Z');
assert.equal(logs(1001, 'Reminder').length, 0);
runAt('2026-12-18T16:00:00Z');
ctx.runEmailAutomation();
assert.equal(logs(1001, 'Reminder').length, 1);
assert.equal(subjects(1001).at(-1), 'Reminder: Your Vagha Seva Is Tomorrow');
runAt('2026-12-20T02:29:00Z');
assert.equal(logs(1001, 'Thank You').length, 0);
post({ id: 1001, action: 'delete' });
assert.equal(logs(1001, 'Cancellation').length, 0);
runAt('2026-12-20T02:30:00Z');
ctx.runEmailAutomation();
assert.equal(subjects(1001).at(-1), 'Thank You for Your Vagha Seva');
assert.equal(logs(1001, 'Thank You')[0][9], 'Sent');
assert.equal(
  active.rows.some((r) => r[0] === 1001),
  false,
);
assert.equal(ctx.doPost({ postData: { contents: JSON.stringify(booking(1001)) } }).result, 'error');
post(booking(1002));
post(booking(1002, { status: 'confirmed', date: '2026-12-22' }));
post({ id: 1002, action: 'delete' });
post({ id: 1002, action: 'delete' });
assert.equal(logs(1002, 'Cancellation').length, 1);
assert.equal(subjects(1002).at(-1), 'Vagha Seva Booking Cancelled');
post(booking(1003, { email: '' }));
assert.equal(logs(1003, 'Registration')[0][9], 'Skipped');
setFailures(2);
post(booking(1004));
assert.equal(logs(1004, 'Registration')[0][9], 'Retry');
advanceMinutes(15);
ctx.runEmailAutomation();
assert.equal(logs(1004, 'Registration')[0][10], 2);
advanceMinutes(60);
ctx.runEmailAutomation();
assert.equal(logs(1004, 'Registration')[0][9], 'Sent');
assert.equal(logs(1004, 'Registration')[0][10], 3);
setFailures(3);
post(booking(1005));
advanceMinutes(15);
ctx.runEmailAutomation();
advanceMinutes(60);
ctx.runEmailAutomation();
assert.equal(logs(1005, 'Registration')[0][9], 'Failed');
assert.equal(logs(1005, 'Registration')[0][10], 3);
setQuota(0);
post(booking(1006));
assert.equal(logs(1006, 'Registration')[0][10], 0);
setQuota(100);
ctx.runEmailAutomation();
assert.equal(logs(1006, 'Registration')[0][9], 'Sent');
ctx.pauseEmailSystem();
post(booking(1007));
assert.equal(subjects(1007).length, 0);
ctx.enableEmailSystem();
ctx.runEmailAutomation();
assert.equal(subjects(1007).length, 1);
ctx.pauseEmailSystem();
post(booking(1008));
post(booking(1008, { status: 'confirmed', date: '2026-12-23' }));
ctx.enableEmailSystem();
ctx.runEmailAutomation();
assert.equal(logs(1008, 'Registration')[0][9], 'Skipped');
assert.equal(subjects(1008).length, 1);
assert.ok(
  ctx
    .buildEmail_({
      type: 'Registration',
      name: '<script>alert(1)</script>',
      seva: 'Special',
      date: '',
    })
    .htmlBody.includes('&lt;script&gt;'),
);
console.log(
  'PASS: setup, legacy migration, six email types, duplicate requests, rescheduling, archival, cancellation, missing email, retry cap, quota, pause, stale events, HTML escaping.',
);
