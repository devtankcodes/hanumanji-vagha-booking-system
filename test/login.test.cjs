// Run the login page's inline module with in-memory controls and no real Firebase connection.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { registerHooks } = require('node:module');
const { test } = require('node:test');

const html = fs.readFileSync(require.resolve('../login.html'), 'utf8');
const source = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];

function control(disabled) {
  return {
    disabled,
    value: '',
    textContent: '',
    addEventListener(name, listener) {
      this[name] = listener;
    },
    remove() {},
    prepend() {},
    setAttribute() {},
    removeAttribute() {},
  };
}

async function loadLogin(t, available) {
  const fields = Object.fromEntries(
    Array.from(html.matchAll(/<[^<>]+\bid="([^"]+)"[^>]*>/g), ([tag, id]) => [
      id,
      control(/\bdisabled\b/.test(tag)),
    ]),
  );
  const redirects = [];
  globalThis.document = {
    getElementById: (id) => fields[id],
    createElement: () => control(false),
  };
  globalThis.window = { location: { replace: (url) => redirects.push(url) } };
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === './frontend/js/auth.js') {
        if (!available) throw new Error('Offline');
        const stub = 'export function redirectIfLoggedIn(){} export async function login(){}';
        return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(stub)}` };
      }
      return next(specifier, context);
    },
  });
  t.after(() => {
    hook.deregister();
    delete globalThis.document;
    delete globalThis.window;
  });
  await import(`data:text/javascript,${encodeURIComponent(source)}#${available}`);
  return { fields, redirects };
}

test('login cannot include credentials in a native form submission', () => {
  assert.match(html, /<form\b[^>]*\bid="loginForm"[^>]*method="post"/);
  for (const id of ['email', 'password']) {
    const tag = html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))[0];
    assert.match(tag, /\bdisabled\b/);
    assert.doesNotMatch(tag, /\sname\s*=/i);
  }
  assert.match(html, /<button\b[^>]*id="loginBtn"[^>]*disabled/);
});

test('a failed authentication import keeps credentials and submit disabled', async (t) => {
  const { fields, redirects } = await loadLogin(t, false);
  assert.equal(fields.loginBtn.disabled, true);
  assert.equal(fields.email.disabled, true);
  assert.equal(fields.password.disabled, true);
  assert.match(fields.error.textContent, /reload/i);
  let prevented = false;
  await fields.loginForm.submit({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.deepEqual(redirects, []);
});

test('a loaded authentication module enables the form and handles sign-in', async (t) => {
  const { fields, redirects } = await loadLogin(t, true);
  assert.equal(fields.loginBtn.disabled, false);
  assert.equal(fields.email.disabled, false);
  assert.equal(fields.password.disabled, false);
  let prevented = false;
  await fields.loginForm.submit({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.deepEqual(redirects, ['index.html']);
});
