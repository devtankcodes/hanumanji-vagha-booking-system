// Exercise the real auth module using a simulated clock and in-memory Firebase.
const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const { test } = require('node:test');
const { setImmediate } = require('node:timers/promises');
const { Event, EventTarget } = globalThis;

const start = Date.UTC(2026, 11, 18, 4, 30);
const hour = 60 * 60 * 1000;
const day = 24 * hour;
let instance = 0;

async function browser(t, age = 0) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start + age });
  const state = { redirects: [], signOuts: 0, hidden: false, since: start };
  const user = {
    uid: 'staff',
    async getIdTokenResult() {
      return {
        token: 'test-only',
        claims: { auth_time: state.since / 1000, iat: Date.now() / 1000 },
      };
    },
  };
  const auth = { currentUser: user };
  function observe(_auth, listener) {
    state.notify = () => listener(auth.currentUser);
    return () => {};
  }
  const api = {
    initializeApp: () => ({}),
    getAuth: () => auth,
    onAuthStateChanged: observe,
    onIdTokenChanged: observe,
    signInWithEmailAndPassword: async () => ({ user }),
    signOut: async () => {
      state.signOuts++;
      auth.currentUser = null;
      await state.notify();
    },
  };
  const page = new EventTarget();
  const tab = new EventTarget();
  page.documentElement = {
    classList: {
      add: () => {
        state.hidden = true;
      },
    },
  };
  const location = { replace: (url) => state.redirects.push(url) };
  Object.assign(globalThis, { document: page, window: tab, location, mockFirebase: api });

  const id = ++instance;
  const source = `export const { ${Object.keys(api).join(', ')} } = globalThis.mockFirebase;`;
  const hook = registerHooks({
    resolve(name, context, next) {
      if (name.startsWith('https://www.gstatic.com/firebasejs/')) {
        return {
          shortCircuit: true,
          url: `data:text/javascript,${encodeURIComponent(source)}#${id}`,
        };
      }
      return next(name, context);
    },
  });
  t.after(() => {
    hook.deregister();
    for (const key of ['document', 'window', 'location', 'mockFirebase']) delete globalThis[key];
  });
  const client = await import(`../frontend/js/auth.js?session-test=${id}`);
  async function open() {
    const ready = client.waitForUser();
    await state.notify();
    assert.equal(await ready, user);
  }
  return { client, state, user, auth, open, page, tab };
}

test('an idle tab stays signed in until exactly 24 hours after login', async (t) => {
  const { state, open } = await browser(t);
  await open();
  t.mock.timers.tick(day - 1);
  assert.equal(state.signOuts, 0);
  t.mock.timers.tick(1);
  assert.equal(state.hidden, true);
  await setImmediate();
  assert.equal(state.signOuts, 1);
  assert.deepEqual(state.redirects, ['login.html']);
});

test('reopening, renewing a token and using the app do not extend the login', async (t) => {
  const { state, open, client, tab } = await browser(t, 23 * hour);
  await open();
  t.mock.timers.tick(hour - 1000);
  await state.notify();
  tab.dispatchEvent(new Event('focus'));
  assert.equal(await client.getIdToken(), 'test-only');
  t.mock.timers.tick(1000);
  assert.equal(state.signOuts, 1);
  await assert.rejects(client.getIdToken(), /Sign in again/);
});

test('an expired saved user stays on login without a redirect loop', async (t) => {
  const { state, client } = await browser(t, day);
  client.redirectIfLoggedIn();
  await state.notify();
  assert.equal(state.signOuts, 1);
  assert.deepEqual(state.redirects, []);
});

test('an expired session never unlocks the booking page on reload', async (t) => {
  const { state, client } = await browser(t, day + 1);
  let opened = false;
  client.requireAuth(() => {
    opened = true;
  });
  await state.notify();
  assert.equal(opened, false);
  assert.equal(state.hidden, true);
  assert.equal(state.signOuts, 1);
});

test('a suspended page checks its deadline on return without waiting for a delayed timer', async (t) => {
  const { state, open, page } = await browser(t);
  await open();
  t.mock.timers.setTime(start + day + hour);
  assert.equal(state.signOuts, 0);
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(state.hidden, true);
  assert.equal(state.signOuts, 1);
});

test('an API token cannot be returned if the deadline passes during a refresh', async (t) => {
  const { client, open, state, user } = await browser(t, day - 1);
  await open();
  const read = user.getIdTokenResult;
  user.getIdTokenResult = () => {
    t.mock.timers.setTime(start + day);
    return read();
  };
  await assert.rejects(client.getIdToken(), /Session expired/);
  assert.equal(state.signOuts, 1);
});

test('a genuine new sign-in gets a new deadline and manual logout still works', async (t) => {
  const { client, state, open } = await browser(t, day - 1000);
  await open();
  state.since = Date.now();
  await state.notify();
  t.mock.timers.tick(2000);
  assert.equal(state.signOuts, 0);
  await client.logout();
  assert.equal(state.signOuts, 1);
  assert.deepEqual(state.redirects, ['login.html']);
});

test('Firebase sign-out in another tab locks the page and clears the pending timer', async (t) => {
  const { state, open, auth } = await browser(t);
  await open();
  auth.currentUser = null;
  await state.notify();
  t.mock.timers.tick(day);
  assert.equal(state.hidden, true);
  assert.equal(state.signOuts, 0);
  assert.deepEqual(state.redirects, ['login.html']);
});

test('an open login page still accepts a saved session before its deadline', async (t) => {
  const { state, client } = await browser(t, 20 * hour);
  client.redirectIfLoggedIn();
  await state.notify();
  assert.equal(state.signOuts, 0);
  assert.deepEqual(state.redirects, ['index.html']);
});

test('a missing original sign-in time cannot be replaced by a recent token issue time', async (t) => {
  const { state, client, user } = await browser(t);
  user.getIdTokenResult = async () => ({ claims: { iat: start / 1000 } });
  let opened = false;
  client.requireAuth(() => {
    opened = true;
  });
  await state.notify();
  assert.equal(opened, false);
  assert.equal(state.signOuts, 1);
});

test('decimal text in the Firebase web claim uses the same sign-in time', async (t) => {
  const { state, open, user } = await browser(t, day - 1000);
  user.getIdTokenResult = async () => ({ claims: { auth_time: String(start / 1000) } });
  await open();
  assert.equal(state.signOuts, 0);
  t.mock.timers.tick(1000);
  assert.equal(state.signOuts, 1);
});
