// Run the real client services and Apps Script together without network access.
// The mock transport returns an opaque POST, just like the deployed frontend sees.
const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const { URL } = require('node:url');
const { test } = require('node:test');
const { createFixture } = require('./mock-apps-script.cjs');

async function mockClient(t) {
  let time = 1800000000000;
  t.mock.method(Date, 'now', () => ++time);
  const fixture = createFixture();
  const { ctx, active } = fixture;
  ctx.setupEmailSystem();
  ctx.verifyUser = (token) => assert.equal(token, 'test-token');
  const auth = registerHooks({
    load(url, context, next) {
      if (url.endsWith('/frontend/js/auth.js')) {
        return {
          format: 'module',
          shortCircuit: true,
          source: 'export async function getIdToken() {return "test-token";}',
        };
      }
      return next(url, context);
    },
  });
  t.after(() => auth.deregister());
  const state = await import('../frontend/js/config/state.js');
  const service = await import('../frontend/js/services/service.js');
  const mock = {
    failNextWrite: false,
    failNextRead: false,
    oldServer: false,
    allowReversal: false,
  };
  const writes = [];
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (options.method === 'POST') {
      assert.equal(options.mode, 'no-cors');
      writes.push(JSON.parse(options.body));
      if (!mock.failNextWrite) {
        ctx.doPost({ postData: { contents: options.body } });
      }
      mock.failNextWrite = false;
      return { type: 'opaque' };
    }
    const params = Object.fromEntries(new URL(url).searchParams);
    assert.equal(options.cache, 'no-store');
    reads.push(params);
    if (mock.failNextRead) {
      mock.failNextRead = false;
      throw new Error('No connection');
    }
    const response = ctx.doGet({ parameter: params });
    if (mock.omitBookings) delete response.bookings;
    if (mock.oldServer) {
      delete response.paymentTracking;
    }
    if (mock.allowReversal) {
      delete response.paidIsFinal;
    }
    return { ok: true, json: async () => response };
  });
  return { state, service, active, reads, writes, mock, fixture };
}
test('client verifies registrations and payments and keeps the previous state on failure', async (t) => {
  const { state, service, active, reads, writes, mock } = await mockClient(t);
  await state.loadBookingsFromSheet();
  assert.equal(state.hasPaymentTracking(), true);
  const get = (id) => state.getBookings().find((row) => row.id === id);
  assert.equal(get(901).paymentStatus, '');
  const details = { name: 'Asha Patel', phone: '9876543210', dayType: 'Friday' };
  const { id } = await service.addBooking(details);
  assert.equal(get(id).paymentStatus, 'pending');
  assert.equal(writes.at(-1).action, 'create');
  assert.equal(reads.at(-1).bookingId, String(id));
  await assert.rejects(service.addBooking(details), /already registered/);
  await assert.rejects(service.updatePaymentStatus(id, 'invalid'), /Pending or Paid/);
  mock.failNextWrite = true;
  await assert.rejects(service.updatePaymentStatus(id, 'paid'), /Could not verify/);
  assert.equal(get(id).paymentStatus, 'pending');
  mock.failNextRead = true;
  await assert.rejects(service.updatePaymentStatus(id, 'paid'), /Could not verify/);
  assert.equal(get(id).paymentStatus, 'pending');
  // The last write landed even though the verification request failed.
  await state.loadBookingsFromSheet();
  assert.equal(get(id).paymentStatus, 'paid');
  const savedWrites = writes.length;
  await assert.rejects(service.updatePaymentStatus(id, 'pending'), /cannot be changed back/);
  await service.updatePaymentStatus(id, 'paid');
  assert.equal(writes.length, savedWrites);
  assert.equal(get(id).paymentStatus, 'paid');
  await service.updatePaymentStatus(901, 'paid');
  assert.equal(get(901).paymentStatus, 'paid');
  assert.deepEqual(Object.keys(writes.at(-1)).sort(), [
    'action',
    'expectedPaymentStatus',
    'id',
    'idToken',
    'paymentStatus',
  ]);
  const beforeEdits = writes.length;
  await service.updateBooking(id, { ...details, name: 'Updated Name' });
  await service.assignBooking(id, '2026-12-18');
  const second = await service.addBooking({
    ...details,
    phone: '9999912345',
    paymentStatus: 'paid',
  });
  assert.equal(writes.length, beforeEdits + 3);
  assert.ok(writes.slice(beforeEdits, -1).every((write) => !('paymentStatus' in write)));
  await state.loadBookingsFromSheet();
  assert.equal(get(id).name, 'Updated Name');
  assert.equal(get(id).paymentStatus, 'paid');
  assert.equal(get(id).status, 'confirmed');
  assert.equal(get(id).date, '2026-12-18');
  assert.equal(second.status, 'waiting');
  assert.equal(second.paymentStatus, 'paid');
  await assert.rejects(service.updatePaymentStatus(second.id, 'pending'), /cannot be changed back/);
  mock.failNextWrite = true;
  const count = active.rows.length;
  await assert.rejects(service.addBooking({ ...details, phone: '9999912346' }), /Could not verify/);
  assert.equal(active.rows.length, count);
  assert.equal(
    state.getBookings().some((row) => row.phone === '9999912346'),
    false,
  );
});

test('the app detects a deployment without the Paid lock and older payment backends', async (t) => {
  const { state, service, active, mock } = await mockClient(t);
  await state.loadBookingsFromSheet();
  const { id } = await service.addBooking({
    name: 'Demo Booking',
    phone: '9999912310',
    paymentStatus: 'paid',
    dayType: 'Friday',
  });
  assert.equal(state.getPaymentNotice(), '');
  mock.allowReversal = true;
  await state.loadBookingsFromSheet();
  assert.match(state.getPaymentNotice(), /Paid lock/);
  assert.equal(state.getBookings().find((item) => item.id === id).paymentStatus, 'paid');
  mock.allowReversal = false;
  const column = active.rows[0].pop();
  await state.loadBookingsFromSheet();
  assert.equal(state.hasPaymentTracking(), false);
  assert.match(state.getPaymentNotice(), /row 1 of the bookings tab/);
  active.rows[0].push(column);
  await state.loadBookingsFromSheet();
  assert.equal(state.hasPaymentTracking(), true);
  assert.equal(state.getPaymentNotice(), '');
  mock.oldServer = true;
  await state.loadBookingsFromSheet();
  assert.equal(state.hasPaymentTracking(), false);
  assert.match(state.getPaymentNotice(), /did not return the payment flag/);
  assert.doesNotMatch(state.getPaymentNotice(), /test-token|idToken|https:/);
  await assert.rejects(service.updatePaymentStatus(id, 'pending'), /unavailable/);
});

test('an outdated page cannot set Pending if another manager just recorded Paid', async (t) => {
  const { state, service, active } = await mockClient(t);
  await state.loadBookingsFromSheet();
  const row = active.rows.find((r) => r[0] === 901);
  const col = active.rows[0].indexOf('PAYMENT_STATUS');
  row[col] = 'Paid';
  await assert.rejects(service.updatePaymentStatus(901, 'pending'), /already Paid/);
  await state.loadBookingsFromSheet();
  assert.equal(row[col], 'Paid');
  assert.equal(state.getBookings().find((b) => b.id === 901).paymentStatus, 'paid');
});

test('a competing confirmation cannot produce a false success or move the waiting entry', async (t) => {
  const { state, service, fixture } = await mockClient(t);
  const { booking, post } = fixture;
  post(booking(31, { email: '', idToken: 'test-token' }));
  await state.loadBookingsFromSheet();
  const target = () => state.getBookings().find((b) => b.id === 31);
  const date = '2040-03-09';
  post(booking(32, { email: '', idToken: 'test-token', status: 'confirmed', date }));
  const saving = service.assignBooking(31, date);
  assert.equal(target().status, 'waiting');
  await assert.rejects(saving, /Could not verify/);
  assert.equal(target().status, 'waiting');
  assert.equal(target().date, null);
  await service.assignBooking(31, '2040-03-16');
  assert.equal(target().date, '2040-03-16');
  assert.equal(target().status, 'confirmed');
  assert.equal(target().paymentStatus, 'pending');
  await assert.rejects(service.assignBooking(31, date), /Could not verify/);
  assert.equal(target().date, '2040-03-16');
});

test('failed changes and missing read-back data do not remove or relabel a booking', async (t) => {
  const { state, service, mock } = await mockClient(t);
  await state.loadBookingsFromSheet();
  const details = {
    name: 'Demo Name',
    phone: '9999912340',
    dayType: 'Friday',
    paymentStatus: 'paid',
  };
  const { id } = await service.addBooking(details);
  const target = () => state.getBookings().find((b) => b.id === id);
  mock.failNextWrite = true;
  await assert.rejects(
    service.updateBooking(id, { ...details, name: 'Other Name' }),
    /Could not verify/,
  );
  assert.equal(target().name, 'Demo Name');
  mock.failNextRead = true;
  await assert.rejects(service.assignBooking(id, '2040-03-09'), /Could not verify/);
  assert.equal(target().status, 'waiting');
  await state.loadBookingsFromSheet();
  assert.equal(target().status, 'confirmed');
  assert.equal(target().paymentStatus, 'paid');
  mock.failNextWrite = true;
  await assert.rejects(service.deleteBooking(id), /Could not verify/);
  assert.ok(target());
  mock.failNextWrite = true;
  mock.omitBookings = true;
  await assert.rejects(service.deleteBooking(id), /Could not verify/);
  assert.ok(target());
  mock.omitBookings = false;
  await service.deleteBooking(id);
  assert.equal(target(), undefined);
  await state.loadBookingsFromSheet();
  assert.equal(target(), undefined);
});
