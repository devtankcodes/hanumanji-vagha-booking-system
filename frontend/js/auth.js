import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  onIdTokenChanged,
  signInWithEmailAndPassword,
  signOut,
} from 'https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js';

// Paste your config from Firebase Console → Project settings → Your apps → Web app
const firebaseConfig = {
  apiKey: 'AIzaSyBA2EmXaFdCwMXmQYCkgcNflr1ZJ2PW5O8',
  authDomain: 'vagha-management-system.firebaseapp.com',
  projectId: 'vagha-management-system',
  storageBucket: 'vagha-management-system.firebasestorage.app',
  messagingSenderId: '472311964185',
  appId: '1:472311964185:web:3f171c8e6d61996a82c088',
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Log in with email and password
export function login(email, password) {
  return signInWithEmailAndPassword(auth, email, password);
}

// The sign-in time stays fixed when Firebase refreshes the ID token.
// Only a new sign-in starts another 24 hours. Apps Script checks this independently.
const SESSION_MS = 24 * 60 * 60 * 1000;
let expiresAt = null;
let timer;
let leaving = false;

function sessionDeadline(result) {
  // SDKs can expose the same numeric claim as a number or decimal text.
  const raw = result?.claims?.auth_time;
  const seconds = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return 0;
  const deadline = seconds * 1000 + SESSION_MS;
  return Number.isSafeInteger(deadline) ? deadline : 0;
}

async function leaveBookingPage(clearSession) {
  if (leaving) return;
  leaving = true;
  clearTimeout(timer);
  // Hide any records immediately, including while Firebase clears its local session.
  document.documentElement.classList.add('auth-pending');
  try {
    if (clearSession) await signOut(auth);
  } catch {
    // The page must stay locked even if the browser fails to clear its storage.
  } finally {
    location.replace('login.html');
  }
}

export function logout() {
  return leaveBookingPage(true);
}

function checkDeadline() {
  if (leaving) return false;
  if (expiresAt !== null && Date.now() >= expiresAt) {
    void logout();
    return false;
  }
  return true;
}

function scheduleExpiry() {
  clearTimeout(timer);
  if (expiresAt === null || !checkDeadline()) return;
  const remaining = expiresAt - Date.now();
  timer = setTimeout(scheduleExpiry, Math.min(remaining, SESSION_MS));
}

// A suspended tab may run its timeout late. Recheck the same deadline on return.
function checkOnReturn() {
  if (!document.hidden) scheduleExpiry();
}

// Keep watching after startup so a sign-out also hides already-open booking pages.
export function requireAuth(onReady) {
  let loadedUid;
  let revision = 0;
  window.addEventListener('pageshow', checkOnReturn);
  window.addEventListener('focus', checkOnReturn);
  document.addEventListener('visibilitychange', checkOnReturn);

  const stop = onIdTokenChanged(auth, async (user) => {
    const request = ++revision;
    if (leaving) return;
    if (!user) {
      await leaveBookingPage(false);
      return;
    }
    if (loadedUid && loadedUid !== user.uid) {
      // Never leave one manager's records open under a different account.
      document.documentElement.classList.add('auth-pending');
      location.reload();
      return;
    }

    let result;
    try {
      result = await user.getIdTokenResult();
    } catch {
      // A network failure must not reset the clock or sign out an active manager.
      if (request === revision && !loadedUid) await leaveBookingPage(false);
      return;
    }
    if (request !== revision || user !== auth.currentUser || leaving) return;
    expiresAt = sessionDeadline(result);
    scheduleExpiry();
    if (!leaving && !loadedUid) {
      loadedUid = user.uid;
      onReady?.(user);
    }
  });

  return () => {
    revision++;
    stop();
    clearTimeout(timer);
    window.removeEventListener('pageshow', checkOnReturn);
    window.removeEventListener('focus', checkOnReturn);
    document.removeEventListener('visibilitychange', checkOnReturn);
  };
}

// On the login page, discard an expired saved session in place. Redirecting it
// straight back to the booking page would cause a redirect loop.
export function redirectIfLoggedIn(target = 'index.html') {
  return onAuthStateChanged(auth, async (user) => {
    if (!user) return;
    try {
      const result = await user.getIdTokenResult();
      if (user !== auth.currentUser) return;
      if (Date.now() >= sessionDeadline(result)) {
        await signOut(auth);
        return;
      }
      location.replace(target);
    } catch {
      // Keep the sign-in form available if the saved session cannot be checked.
    }
  });
}

// The protected page stays hidden until the original sign-in time is checked.
export function waitForUser() {
  return new Promise((resolve) => requireAuth(resolve));
}

export async function getIdToken() {
  const user = auth.currentUser;
  if (!user || !checkDeadline()) throw new Error('Sign in again.');
  const result = await user.getIdTokenResult();
  // A token refresh can finish after the deadline or after a change of account.
  if (leaving || user !== auth.currentUser) throw new Error('Sign in again.');
  if (Date.now() >= sessionDeadline(result) || !checkDeadline()) {
    await logout();
    throw new Error('Session expired. Sign in again.');
  }
  return result.token;
}
