// Shared, email-client-friendly template for the six transactional emails.
var EMAIL_BRAND = {
  NAME: 'Shree Chamatkarik Dham',
  CONTACT: 'shreechamatkarikdham@gmail.com',
  VENUE: 'A.G. Chowk, Kalawad Road, Rajkot – 360005',
  LOGO: 'https://drive.usercontent.google.com/download?id=1zCY6W6D58rQLl8xBrovPwbUbm8hoppak&export=view&authuser=0',
  MAPS: 'https://maps.app.goo.gl/4ysJ5XQeTw3BEwF27?g_st=ac',
  INSTAGRAM: 'https://www.instagram.com/shreechamatkarikdham/',
};
function escapeHtml_(value) {
  return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function emailDate_(iso) {
  if (!iso) return 'To be assigned';
  return Utilities.formatDate(new Date(iso + 'T12:00:00+05:30'), 'Asia/Kolkata', 'dd MMMM yyyy');
}
function buildEmail_(event) {
  var date = emailDate_(event.date);
  var oldDate = event.previousDate ? emailDate_(event.previousDate) : '';
  var definitions = {
    Registration: ['Vagha Seva Registration Received', 'Registration received', '#1D4ED8', 'Your registration for Vagha Seva has been received. We will notify you when your Seva date is assigned.'],
    Confirmation: ['Vagha Seva Booking Confirmed – ' + date, 'Booking confirmed', '#166534', 'We are pleased to confirm your Vagha Seva booking. Please find your scheduled Seva details below.'],
    Reminder: ['Reminder: Your Vagha Seva Is Tomorrow', 'Your Seva is tomorrow', '#92400E', 'A gentle reminder that your Vagha Seva is scheduled for tomorrow. We look forward to welcoming you.'],
    'Thank You': ['Thank You for Your Vagha Seva', 'Thank you for your Seva', '#7E22CE', 'We extend our heartfelt gratitude to you and your family for your devotion and offering of Vagha Seva to Hanumanji Maharaj.'],
    Rescheduling: ['Vagha Seva Booking Date Updated', 'Booking date updated', '#0E7490', 'Your previously assigned Seva date has changed. Please refer to the updated date below.'],
    Cancellation: ['Vagha Seva Booking Cancelled', 'Booking cancelled', '#B91C1C', 'Your Vagha Seva booking has been cancelled. The previously assigned date is no longer reserved for you. Please contact us if you have any questions.'],
  };
  var d = definitions[event.type];
  if (!d) throw new Error('Unknown email type: ' + event.type);
  var b = EMAIL_BRAND;
  var visit = ['Confirmation', 'Reminder', 'Rescheduling'].indexOf(event.type) !== -1;
  var details = [['Devotee name', event.name], ['Seva type', event.seva === 'Friday' ? 'Friday Vagha Seva' : event.seva === 'Special' ? 'Special Day Vagha' : (event.seva || 'Vagha Seva')]];
  if (event.type === 'Rescheduling') details.push(['Previous date', oldDate]);
  details.push([event.type === 'Cancellation' ? 'Cancelled Seva date' : event.type === 'Rescheduling' ? 'New Seva date' : 'Seva date', date]);
  if (visit) details.push(['Venue', b.VENUE]);
  var greeting = 'Jai Siyaram, ' + event.name + ' ji!';
  var blessing = 'May Hanumanji Maharaj bless you and your family with strength, happiness and prosperity.';
  var text = [greeting, '', d[3], '', 'YOUR SEVA DETAILS'].concat(details.map(function (r) { return r[0] + ': ' + r[1]; }));
  if (visit) text.push('', 'Directions: ' + b.MAPS);
  text.push('', blessing, '', 'For queries, reply to this email or contact ' + b.CONTACT + '.', 'Instagram: ' + b.INSTAGRAM, '', 'Jai Hanumanji Maharaj!', b.NAME, b.VENUE, 'This is an automated booking notification.');
  var rows = details.map(function (r) {
    return '<tr><td style="padding:10px 12px;border-bottom:1px solid #fed7aa;color:#57534e;font-size:13px;vertical-align:top">' + escapeHtml_(r[0]) + '</td><td align="right" style="padding:10px 12px;border-bottom:1px solid #fed7aa;color:#292524;font-size:14px;font-weight:bold;overflow-wrap:anywhere">' + escapeHtml_(r[1]) + '</td></tr>';
  }).join('');
  var button = function (url, label, solid) { return '<a href="' + escapeHtml_(url) + '" style="display:block;margin:12px 0;padding:14px;text-align:center;border:1px solid #c2410c;border-radius:8px;background:' + (solid ? '#c2410c' : '#ffffff') + ';color:' + (solid ? '#ffffff' : '#9a3412') + ';font-size:14px;font-weight:bold;text-decoration:none">' + escapeHtml_(label) + '</a>'; };
  var request = 'mailto:' + b.CONTACT + '?subject=' + encodeURIComponent('Vagha Seva date change request') + '&body=' + encodeURIComponent('Jai Siyaram,\n\nDevotee: ' + event.name + '\nCurrent date: ' + date + '\nPreferred new date: ');
  var html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>' + escapeHtml_(d[0]) + '</title></head>' +
    '<body style="margin:0;padding:0;background:#fff7ed;font-family:Arial,Helvetica,sans-serif;color:#292524"><div style="display:none;max-height:0;overflow:hidden;opacity:0">' + escapeHtml_(d[3]) + '</div>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#fff7ed"><tr><td align="center" style="padding:20px 8px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#fff;border:1px solid #fed7aa;border-radius:14px;overflow:hidden">' +
    '<tr><td align="center" style="background:#c2410c;padding:24px 12px;color:#fff"><img src="' + escapeHtml_(b.LOGO) + '" width="72" height="72" alt="Temple logo" style="display:block;border:0;border-radius:50%;margin:0 auto 12px"><div style="font-size:23px;font-weight:bold">' + b.NAME + '</div><div style="font-size:13px;line-height:22px;color:#ffedd5">Hanumanji Mandir · Rajkot</div></td></tr>' +
    '<tr><td style="padding:25px 20px;font-size:15px;line-height:1.65"><div style="font-size:12px;letter-spacing:1px;font-weight:bold;color:' + d[2] + ';text-align:center;text-transform:uppercase">' + escapeHtml_(event.type) + '</div><h1 style="font-size:25px;line-height:1.3;text-align:center;margin:8px 0 24px;color:#9a3412">' + escapeHtml_(d[1]) + '</h1><p style="font-size:18px;font-weight:bold">' + escapeHtml_(greeting) + '</p><p>' + escapeHtml_(d[3]) + '</p>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#fff7ed;border:1px solid #fed7aa;border-radius:8px"><tr><td colspan="2" style="padding:12px;font-size:12px;font-weight:bold;color:#9a3412">YOUR SEVA DETAILS</td></tr>' + rows + '</table>' +
    (visit ? button(b.MAPS, 'Get Directions', true) + button(request, 'Request Date Change', false) : '') +
    '<p>' + escapeHtml_(blessing) + '</p><p style="text-align:center;font-weight:bold;color:#9a3412">Jai Hanumanji Maharaj!</p>' + button(b.INSTAGRAM, 'Connect with us on Instagram', false) +
    '<p style="font-size:13px;color:#57534e">For queries, reply to this email or contact <a style="color:#9a3412;overflow-wrap:anywhere" href="mailto:' + b.CONTACT + '">' + b.CONTACT + '</a>.</p></td></tr>' +
    '<tr><td align="center" style="padding:20px 12px;background:#9a3412;color:#fff;font-size:13px;line-height:1.6"><strong>' + b.NAME + '</strong><br>' + escapeHtml_(b.VENUE) + '<br>Official Vagha Seva Communication<br><span style="color:#fed7aa;font-size:11px">This is an automated booking notification.</span></td></tr></table></td></tr></table></body></html>';
  return { subject: d[0], body: text.join('\n'), htmlBody: html };
}
