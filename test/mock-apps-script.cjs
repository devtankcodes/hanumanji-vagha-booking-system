// Offline Apps Script simulation. No network, no Google account, no real email.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const console = require('node:console');
function format(d, tz, fmt) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  if (fmt === 'yyyy-MM-dd') {
    return `${p.year}-${p.month}-${p.day}`;
  }
  if (fmt === 'HH:mm') {
    return `${p.hour}:${p.minute}`;
  }
  if (fmt === 'dd/MM/yyyy HH:mm') {
    return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
  }
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(d);
}
class Sheet {
  constructor(name, rows = []) {
    this.name = name;
    this.rows = rows;
  }
  getName() {
    return this.name;
  }
  getLastRow() {
    return this.rows.length;
  }
  getLastColumn() {
    return Math.max(0, ...this.rows.map((row) => row.length));
  }
  getMaxRows() {
    return 1000;
  }
  getMaxColumns() {
    return this.maxColumns || 26;
  }
  insertColumnAfter(last) {
    assert.equal(last, this.getMaxColumns());
    this.maxColumns = last + 1;
  }
  getDataRange() {
    return { getValues: () => (this.rows.length ? this.rows.map((r) => r.slice()) : [['']]) };
  }
  setFrozenRows() {}
  deleteRow(i) {
    this.rows.splice(i - 1, 1);
  }
  getRange(i, j, height = 1, width = 1) {
    const s = this;
    return {
      getValues() {
        return Array.from({ length: height }, (_, y) =>
          Array.from({ length: width }, (_, x) => s.rows[i - 1 + y]?.[j - 1 + x] ?? ''),
        );
      },
      setValues(v) {
        v.forEach((row, k) => {
          const r = (s.rows[i - 1 + k] ||= []);
          row.forEach((value, offset) => {
            r[j - 1 + offset] =
              typeof value === 'string' && value.startsWith("'") ? value.slice(1) : value;
          });
        });
        return this;
      },
      setValue(v) {
        return this.setValues([[v]]);
      },
      setNumberFormat() {
        return this;
      },
      setFontWeight() {
        return this;
      },
      setBackground() {
        return this;
      },
      setFontColor() {
        return this;
      },
    };
  }
}
function makeBookingSheet(FakeDate) {
  return new Sheet('Sheet1', [
    [
      'ID',
      'DEVOTEE_NAME',
      'PHONE',
      'EMAIL',
      'BOOKING_DATE',
      'SEVA_TYPE',
      'STATUS',
      'EMAIL_SENT',
      'CREATED_AT',
    ],
    [
      900,
      'Legacy',
      '+91 9000000000',
      'legacy@example.test',
      '2026-12-10',
      'Special',
      'Confirmed',
      '',
      new FakeDate(),
    ],
    [
      901,
      'Legacy reminder',
      '+91 9000000001',
      'old@example.test',
      '2026-12-12',
      'Special',
      'Confirmed',
      'Sent yesterday',
      new FakeDate(),
    ],
  ]);
}

function loadScript({ FakeDate, ss, properties, triggers, sent, mail }) {
  let seq = 0;
  const ctx = vm.createContext({
    Date: FakeDate,
    console,
    Utilities: { formatDate: format, getUuid: () => `rev-${++seq}` },
    Session: { getScriptTimeZone: () => 'Asia/Kolkata' },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss, flush() {} },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => properties[k] || null,
        setProperty(k, v) {
          properties[k] = v;
        },
        setProperties: (o) => Object.assign(properties, o),
      }),
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    MailApp: {
      getRemainingDailyQuota: () => mail.quota,
      sendEmail: (m) => {
        if (mail.failCount) {
          mail.failCount--;
          throw Error('Service temporarily unavailable');
        }
        sent.push(m);
      },
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger: (n) => ({
        timeBased() {
          return this;
        },
        everyMinutes() {
          return this;
        },
        create() {
          triggers.push({ getHandlerFunction: () => n });
        },
      }),
    },
    Logger: { log() {} },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (s) => ({ setMimeType: () => JSON.parse(s) }),
    },
  });
  for (const f of ['Code', 'Emails', 'Automations', 'EmailTemplates', 'Reminders']) {
    vm.runInContext(fs.readFileSync(require.resolve(`../google-apps-script/${f}.gs`), 'utf8'), ctx);
  }
  ctx.verifyUser = () => {};
  return ctx;
}

function booking(id, extra = {}) {
  return {
    id,
    name: `Devotee ${id}`,
    phone: `+91 ${String(id).padStart(10, '0')}`,
    email: `test${id}@example.test`,
    status: 'waiting',
    date: '',
    occasion: 'Special',
    ...extra,
  };
}

function createFixture() {
  let now = Date.parse('2026-12-11T04:00:00Z');
  class FakeDate extends Date {
    constructor(...a) {
      super(...(a.length ? a : [now]));
    }
    static now() {
      return now;
    }
  }
  const active = makeBookingSheet(FakeDate);
  const sheets = { Sheet1: active },
    properties = {},
    sent = [],
    triggers = [];
  const mail = { quota: 100, failCount: 0 };
  const ss = {
    getId: () => 'test',
    getActiveSheet: () => active,
    getSheetByName: (n) => sheets[n],
    getSpreadsheetTimeZone: () => 'Asia/Kolkata',
    insertSheet(n) {
      sheets[n] = new Sheet(n);
      return sheets[n];
    },
  };
  const ctx = loadScript({ FakeDate, ss, properties, triggers, sent, mail });
  function runAt(iso) {
    now = Date.parse(iso);
    ctx.runEmailAutomation();
  }
  function post(o) {
    const r = ctx.doPost({ postData: { contents: JSON.stringify(o) } });
    assert.equal(r.result, 'success', r.message);
    return r;
  }
  function subjects(id) {
    return sent.filter((x) => x.to === `test${id}@example.test`).map((x) => x.subject);
  }
  function logs(id, type) {
    return sheets['Email Logs'].rows.filter((r) => String(r[1]) === String(id) && r[2] === type);
  }

  return {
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
    advanceMinutes(minutes) {
      now += minutes * 60000;
    },
    setFailures(n) {
      mail.failCount = n;
    },
    setQuota(n) {
      mail.quota = n;
    },
  };
}
module.exports = { createFixture };
