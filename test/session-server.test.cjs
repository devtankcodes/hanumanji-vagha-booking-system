// No real user, credentials, HTTP requests, spreadsheet or mail. The mock
// identity service accepts only the exact strings explicitly issued here.
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const { createFixture } = require('./mock-apps-script.cjs');

const code = fs.readFileSync(require.resolve('../google-apps-script/Code.gs'), 'utf8');
const day = 86400;
function server() {
  const { ctx, active, properties, advanceMinutes } = createFixture();
  ctx.setupEmailSystem();
  // The shared booking fixture stubs authentication. Restore the production verifier.
  vm.runInContext(code, ctx);
  const staff = 'staff@example.test';
  properties.ALLOWED_EMAILS = staff;
  const trusted = new Set();
  const cache = new Map();
  const ttl = [];
  const checks = [];
  Object.assign(ctx.Utilities, {
    DigestAlgorithm: { SHA_256: 'sha256' },
    computeDigest: (algorithm, text) => createHash(algorithm).update(text).digest(),
    base64EncodeWebSafe: (bytes) => bytes.toString('base64url'),
    base64DecodeWebSafe: (value) => Buffer.from(value, 'base64url'),
    newBlob: (bytes) => ({ getDataAsString: () => bytes.toString('utf8') }),
  });
  // Deliberately retain cached emails even past their TTL to check the guard.
  ctx.CacheService = {
    getScriptCache: () => ({
      get: (key) => cache.get(key),
      put(key, value, duration) {
        ttl.push(duration);
        cache.set(key, value);
      },
    }),
  };
  ctx.UrlFetchApp = {
    fetch(_url, options) {
      const { idToken } = JSON.parse(options.payload);
      checks.push(idToken);
      return {
        getResponseCode: () => (trusted.has(idToken) ? 200 : 401),
        getContentText: () => JSON.stringify({ users: [{ email: staff }] }),
      };
    },
  };
  const now = ctx.Date.now() / 1000;
  function issue(overrides = {}) {
    const claims = { auth_time: now, iat: now, exp: now + 3600, ...overrides };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const token = `stub.${payload}.test`;
    trusted.add(token);
    return token;
  }
  const read = (idToken) => ctx.doGet({ parameter: { idToken, auth_time: now } });
  const write = (idToken) =>
    ctx.doPost({
      postData: {
        contents: JSON.stringify({
          idToken,
          id: 901,
          action: 'payment',
          expectedPaymentStatus: '',
          paymentStatus: 'paid',
        }),
      },
    });
  return { ctx, active, properties, advanceMinutes, issue, now, read, write, checks, ttl };
}

test('cached access stops at 24 hours on both reads and writes', () => {
  const { now, issue, read, write, active, advanceMinutes, ttl, checks } = server();
  const idToken = issue({ auth_time: now - day + 60 });
  assert.equal(read(idToken).result, 'success');
  assert.deepEqual(ttl, [60]);
  const before = JSON.stringify(active.rows);
  advanceMinutes(1);
  assert.match(read(idToken).message, /Session expired/);
  assert.match(write(idToken).message, /Session expired/);
  assert.equal(checks.length, 1);
  assert.equal(JSON.stringify(active.rows), before);
});

test('a just-renewed token cannot reset the 24-hour session', () => {
  const { now, issue, read, write } = server();
  const renewed = issue({ auth_time: now - day, iat: now, exp: now + 3600 });
  assert.match(read(renewed).message, /Session expired/);
  assert.match(write(renewed).message, /Session expired/);
  assert.equal(read(issue()).result, 'success');
});

test('a booking waiting for the write lock is checked again before any changes', () => {
  const { ctx, active, now, issue, advanceMinutes, write } = server();
  const before = JSON.stringify(active.rows);
  const token = issue({ auth_time: now - day + 10 });
  ctx.LockService.getScriptLock = () => ({
    waitLock() {
      advanceMinutes(0.25);
    },
    releaseLock() {},
  });
  assert.match(write(token).message, /Session expired/);
  assert.equal(JSON.stringify(active.rows), before);
});

test('valid staff can save a payment, and removing access takes effect on cache hits', () => {
  const { issue, write, read, properties, checks } = server();
  const token = issue();
  assert.equal(write(token).result, 'success');
  assert.equal(read(token).bookings.find((b) => b.id === 901).paymentStatus, 'paid');
  assert.equal(checks.length, 1);
  properties.ALLOWED_EMAILS = 'another@example.test';
  assert.match(read(token).message, /Unauthorized/);
});

test('missing or invalid time claims, failed verification and expired tokens fail closed', () => {
  const { issue, now, read, advanceMinutes } = server();
  for (const value of [undefined, null, 'no-time', 0, now + 100]) {
    assert.match(read(issue({ auth_time: value })).message, /Unauthorized/);
  }
  assert.match(read(issue({ exp: undefined })).message, /Unauthorized/);
  assert.match(read(`${issue()}-untrusted`).message, /Unauthorized/);
  const token = issue({ exp: now + 60 });
  assert.equal(read(token).result, 'success');
  advanceMinutes(1);
  assert.match(read(token).message, /Session expired/);
  assert.equal(read(issue({ auth_time: now, iat: now + 60, exp: now + 3660 })).result, 'success');
});

test('decimal timestamp strings keep the same verified deadline', () => {
  const { issue, now, read, advanceMinutes } = server();
  const token = issue({ auth_time: String(now - day + 60), exp: String(now + 3600) });
  assert.equal(read(token).result, 'success');
  advanceMinutes(1);
  assert.match(read(token).message, /Session expired/);
});
