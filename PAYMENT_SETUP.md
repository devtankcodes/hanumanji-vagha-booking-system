# Payment status for Vagha bookings

Managers can confirm a date while payment is **Pending**. Use **Paid** after
receiving the full amount. Payment status is a manual record. The app does not
collect money, verify a UPI transfer, send a receipt or issue refunds.

## Upgrade a working payment system to lock Paid

1. Keep a backup of the deployed script. Copy the contents of
   `google-apps-script/Code.gs` into the **existing** Code.gs in the
   spreadsheet's Apps Script project. Keep your own Firebase configuration if it
   differs from the supplied project. Save. Do not add a second doGet or doPost.
   If you still use the optional deployment diagnostic, see below. For this
   upgrade, only **Code.gs** needs a live Apps Script update. The ZIP includes
   the previous Automations.gs for older local test projects.
2. Choose **Deploy → Manage deployments**. Select the web app matching
   `SHEET_API_URL`, click **Edit**, select **New version**, and deploy. Keep the
   same URL. Update any other active deployments that write to this spreadsheet,
   or archive unused ones after checking that nobody needs them.
3. Copy the patch into the project root and publish the included frontend files,
   index.html and sw.js together. Refresh the website. If the server has not
   confirmed the Paid lock, check the selected deployment version. A working
   installation needs no setup function, new column or new trigger.
4. On a test booking, confirm a date while Pending. Cancel an unsaved change to
   verify it stays Pending. Mark it Paid, reload and check for the locked green
   badge. The payment dialog should no longer open for it.

The lock applies to all managers using the updated web app. The app will not
issue refunds. It retains Paid on cancellation and archival. Direct spreadsheet
editing remains separate. Limit edit access to the people who maintain the
records. If a payment was entered in error, have the responsible manager verify
it and document the correction outside this workflow.

### If you use a customized Code.gs

To keep custom diagnostics or other unrelated edits, merge these two changes
into your existing payment-enabled script instead of replacing the whole file.

Inside `updatePayment_`, after reading `current` and validating `next`, before
the existing comparison or write, add this guard under the booking lock.

```js
if (current === 'paid' && next !== 'paid') {
  throw new Error(
    'This booking is already Paid. It cannot be changed back to Pending.',
  );
}
```

In the successful `doGet` JSON object, add `paidIsFinal: true,` beside
`paymentTracking`. The website uses this flag to warn about an older deployment.
Only add the flag when the server guard is present.

## If the page says payment tracking is unavailable

The booking list can load even when its response omits the payment flag. Check
the deployed URL first. The setup function works on the spreadsheet configured
in the editor. The website uses the web app URL stored in
`frontend/js/config/config.js`. These can refer to different deployments.

1. Open **Deploy → Manage deployments** in Apps Script. Compare the entire **Web
   app URL** of the updated deployment with `SHEET_API_URL` in the published
   website. If different, update the website to use your verified deployment URL
   ending in `/exec`, or update the deployment that it already uses. This ZIP
   leaves your existing `config.js` untouched.
2. If the warning continues, use the files in this ZIP as described below. After
   saving both Apps Script files, run **checkPaymentTracking** in the editor. It
   reads row 1 and logs the column number for each tab.
3. If both tabs are ready, skip setup. If a header is missing, run
   **setupPaymentTracking** once. If the editor reports a different spreadsheet,
   confirm the Apps Script project and configured sheet with the owner before
   changing anything.
4. Publish the saved script version to the deployment used by the website.
   Publish the matching frontend files together. Reload using Ctrl+Shift+R.

### Interpreting the booking response

If you use Chrome DevTools, inspect **Network → Fetch/XHR → Response** for the
request that returns the bookings. Search for `paymentTracking`. Never share the
request URL, login token, or the full booking response.

| Response     | What to check                                                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Field absent | The endpoint does not expose the new payment feature. Check the deployment URL, version and the single active `doGet` definition in `Code.gs`.                  |
| `false`      | The script cannot find `PAYMENT_STATUS` on one or both tabs. The updated response has `paymentHeaders.bookings` and `paymentHeaders.archive` to identify which. |
| `true`       | The script is ready. If the page still warns, republish the matching frontend scripts, reload, and verify you are opening the updated site.                     |

## Upgrade an existing installation

Use these steps if the temple sheet already has **Booking Archive** and **Email
Logs** and uses the email automation in this project. For a fresh installation,
follow the setup guide in [README.md](README.md). Running `setupEmailSystem()`
on a fresh installation includes payment tracking.

1. Make a backup of the spreadsheet, deployed Apps Script and website. Keep the
   existing Firebase configuration, web app URL and script properties. If the
   deployed code has changes made after this ZIP, merge those changes before
   deploying.
2. Open **Extensions → Apps Script** from the booking spreadsheet. In the
   existing script project, replace the contents of **Code.gs** and
   **Automations.gs** with the versions in the `google-apps-script` folder. If
   the second file is called **Automation.gs** in the editor, update that
   existing file. Keep only one copy of its functions. Save the project.
3. Run **checkPaymentTracking**. If a header is missing, run
   **setupPaymentTracking** once. Check for one `PAYMENT_STATUS` header in row 1
   of both the configured booking tab and **Booking Archive**. The function adds
   missing headers without setting payment values for earlier rows. It leaves
   email settings, the worker trigger and email logs alone. You can safely run
   it again.
4. In Apps Script, choose **Deploy → Manage deployments**. Edit the existing web
   app, choose **New version**, then **Deploy**. Keep the existing URL.
5. Copy the updated **index.html**, **sw.js** and **frontend/** into your
   existing project, including the new `payments.css` and `payment-dialog.js`
   files. Publish the frontend as usual. Reload the site or reopen the installed
   app. No SQL migration or new email trigger is needed.

## Manager workflow

- In **Add Devotee**, leave **Pending** selected or choose **Paid**. Adding a
  paid devotee still puts them on the waiting list.
- Assign or reassign a date as usual. The payment status stays with that
  booking.
- In **Waiting List** or **Confirmed List**, tap **Pending**. Verify the name
  and phone, choose **Paid** and press **Mark as Paid** only after receipt of
  the full payment. You can cancel before saving. A payment change alone leaves
  the date unchanged and sends no email.
- **Paid** is locked once saved in either list, including at registration. Blank
  historical cells display as Pending. Check the temple's records before asking
  anyone to pay. Opening a booking does not fill a blank cell.
- The app checks new registrations and payment changes by reading the booking
  back from Sheets. If verification fails, reload and check the record before
  trying again. A write can succeed even when the response is lost.
- Completed and cancelled bookings keep their last status in **Booking
  Archive**. They leave the active lists. Review pending payments before the
  seva ends. Archived rows cannot be updated through the app.

## Quick check

Use a test sheet and synthetic details. Leave email blank.

1. Add a devotee with **Pending**, assign a date, reload, and confirm the entry
   says **Pending** in the confirmed list.
2. Change to **Paid** and reload. Check that the date is unchanged, the sheet
   has `STATUS = Confirmed` and `PAYMENT_STATUS = Paid`, and **Email Logs**
   gained no row for the payment change.
3. Verify that the Paid badge is locked. Reassign the booking and check that the
   same status survives.
4. Try another registration. It should start at **Pending**. Check a historical
   blank cell shows **Pending**.

If the payment controls are missing, check both column headers and the deployed
version of the script. If setup reports different headers, compare the booking
and archive tabs against your backup before changing any columns.

Run `npm test` with Node.js 24 for offline regression tests. They simulate
Google Sheets, Firebase verification and mail delivery without a live account.
