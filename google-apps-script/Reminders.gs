// Compatibility entry points for old deployments. All delivery is handled by Emails.gs.
function setupDailyReminderTrigger() { setupEmailSystem(); }
function sendTomorrowReminder() { runEmailAutomation(); }
function checkReminderSetup() { checkEmailSetup(); }
function testSendReminderNow() { throw new Error('Disabled for safety. Use sendEmailTemplateTests with a test address instead.'); }
