# Faster Vagha booking saves

This update applies to the existing project with the Paid lock, verified booking
changes and 24-hour sign-in limit. It keeps the same Firebase project, web app
URL, sheet layout and triggers. No new dependency is required.

## Install

1. Keep copies of the current files. Extract the ZIP over the project root, next
   to `index.html`. The ZIP contains the changed files only.
2. In the existing Apps Script project, replace the contents of **Code.gs**,
   **Emails.gs** and **Automations.gs** together. Keep your current Firebase key
   if it differs. Keep **EmailTemplates.gs** and **Reminders.gs** as they are.
   Avoid creating second copies of the functions.
3. Save and choose **Deploy → Manage deployments → Edit → New version → Deploy**
   for the existing web app. Its URL should stay the same. No setup function or
   new trigger is needed.
4. Publish the updated `frontend/` files and `sw.js` together. Reload the site
   or close and reopen the installed app. The new service worker uses v11. The
   automated tests and this guide can stay in your repository.

## Check actual speed

After signing in, open the booking page with `?timing=1` at the end of its URL,
for example `index.html?timing=1`. The line under the title reports the elapsed
time between submitting a change and verifying it, including any wait behind a
previous save. It never shows names, credentials or phone numbers. Remove the
query parameter to hide the display.

- **1 request** means the browser verified the result from the save response.
- **2 requests** means a separate lookup checked the result. This can happen
  after a lost response, a cross-origin restriction or an old deployment. If it
  happens every time, check the deployed version and reload the site. The count
  measures calls to the Apps Script web app. It excludes redirects, Firebase
  token refreshes and the initial list load.
- If the app cannot verify a change, reload and check the booking before
  retrying. A failed response can still mean the change was stored.

Use a test sheet and synthetic records for practice. Leave email blank for a
no-mail check. Confirm a date while Pending, mark the test booking Paid, reload
and verify that it stays Paid. The Paid lock is permanent in the app. For a
useful comparison, time several saves and compare typical times for payments,
registrations with no email and registrations with email separately.

## Email timing

The default `DEFER_BOOKING_EMAILS = false` keeps immediate delivery attempts. A
payment change never sends an email or scans the log. Other saves that trigger
notifications still wait for the first delivery attempt if enabled.

For shorter waits on registrations with email, first verify that the existing
`runEmailAutomation` trigger runs successfully every five minutes. In
`Emails.gs`, change **only** `var DEFER_BOOKING_EMAILS = false;` to
`var DEFER_BOOKING_EMAILS = true;`, save and deploy a new version. This queues
registration, confirmation, rescheduling and cancellation emails for the next
worker run. Delivery can take longer if the worker is busy, disabled, delayed or
out of quota. The worker skips obsolete messages. For example, confirming a new
booking before the next run can skip the earlier registration email. Reminders
and thank-you schedules stay the same.

## Offline comparison

The same simulated workflow started with 100 active bookings, 500 archived
bookings and 1,000 email log entries. The figures below count cells returned by
reads in the simulation, including verification. Email was enabled. They
describe the amount of data read, not a guaranteed speedup in seconds.

| Operation                | Previous | Updated, direct response | Updated, recovery read |
| ------------------------ | -------: | -----------------------: | ---------------------: |
| Mark Paid                |   29,463 |                      648 |                  1,284 |
| Register with email      |   90,234 |                    1,736 |                  2,373 |
| Confirm a date           |   90,318 |                    1,748 |                  2,385 |
| Edit details             |   60,831 |                    1,748 |                  2,385 |
| Cancel confirmed booking |  101,202 |                      649 |                  1,274 |

The scheduled worker now reads the archive ID column once per run. It fetches
individual archived records only as needed. Booking changes and email sends
still use the shared lock, so a busy run can delay a save. Overlapping profile
changes from different managers can still overwrite one another.

Run `npm test` with Node.js 24 from the root for the offline checks. To roll
back, restore all three script sources together and redeploy the prior version,
then restore the matching website files. The sheet needs no migration.
