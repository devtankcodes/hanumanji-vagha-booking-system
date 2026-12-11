// Offline Apps Script simulation. No network, no Google account, no real email.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
let now = Date.parse('2026-12-11T04:00:00Z');
class FakeDate extends Date { constructor(...a) { super(...(a.length?a:[now])); } static now(){return now;} }
function format(d,tz,fmt){ const f = new Intl.DateTimeFormat('en-GB',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}); const p=Object.fromEntries(f.formatToParts(d).map(x=>[x.type,x.value])); return fmt==='yyyy-MM-dd'?`${p.year}-${p.month}-${p.day}`:fmt==='HH:mm'?`${p.hour}:${p.minute}`:fmt==='dd/MM/yyyy HH:mm'?`${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`:new Intl.DateTimeFormat('en-GB',{timeZone:tz,day:'2-digit',month:'long',year:'numeric'}).format(d); }
class Sheet {
 constructor(name,rows=[]){this.name=name;this.rows=rows;}
 getName(){return this.name;} getLastRow(){return this.rows.length;} getMaxRows(){return 1000;}
 getDataRange(){return {getValues:()=>this.rows.length?this.rows.map(r=>r.slice()):[['']]};}
 setFrozenRows(){} deleteRow(i){this.rows.splice(i-1,1);}
 getRange(i,j,n,w){const s=this; return {setValues(v){v.forEach((row,k)=>{const r=s.rows[i-1+k] ||= [];row.forEach((x,l)=>r[j-1+l]=typeof x==='string'&&x.startsWith("'")?x.slice(1):x);});return this;},setValue(v){return this.setValues([[v]]);},setNumberFormat(){return this;},setFontWeight(){return this;},setBackground(){return this;},setFontColor(){return this;}};}
}
const active=new Sheet('Sheet1',[['ID','DEVOTEE_NAME','PHONE','EMAIL','BOOKING_DATE','SEVA_TYPE','STATUS','EMAIL_SENT','CREATED_AT'],[900,'Legacy','+91 9000000000','legacy@example.test','2026-12-10','Special','Confirmed','',new FakeDate()],[901,'Legacy reminder','+91 9000000001','old@example.test','2026-12-12','Special','Confirmed','Sent yesterday',new FakeDate()]]);
const sheets={'Sheet1':active}, properties={}, sent=[], triggers=[]; let seq=0, quota=100, failCount=0;
const ss={getId:()=> 'test',getActiveSheet:()=>active,getSheetByName:n=>sheets[n],getSpreadsheetTimeZone:()=> 'Asia/Kolkata',insertSheet:n=>sheets[n]=new Sheet(n)};
const ctx=vm.createContext({Date:FakeDate,console,Utilities:{formatDate:format,getUuid:()=>`rev-${++seq}`},Session:{getScriptTimeZone:()=> 'Asia/Kolkata'},SpreadsheetApp:{getActiveSpreadsheet:()=>ss,openById:()=>ss,flush(){}},PropertiesService:{getScriptProperties:()=>({getProperty:k=>properties[k]||null,setProperty:(k,v)=>properties[k]=v,setProperties:o=>Object.assign(properties,o)})},LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})},MailApp:{getRemainingDailyQuota:()=>quota,sendEmail:m=>{if(failCount){failCount--;throw Error('Service temporarily unavailable');}sent.push(m);}},ScriptApp:{getProjectTriggers:()=>triggers.slice(),deleteTrigger:t=>triggers.splice(triggers.indexOf(t),1),newTrigger:n=>({timeBased(){return this;},everyMinutes(){return this;},create(){triggers.push({getHandlerFunction:()=>n});}})},Logger:{log(){}},ContentService:{MimeType:{JSON:'json'},createTextOutput:s=>({setMimeType:()=>JSON.parse(s)})}});
for(const f of ['Code','Emails','Automation','EmailTemplates','Reminders']) vm.runInContext(fs.readFileSync(path.join(__dirname,'../google-apps-script',f+'.gs'),'utf8'),ctx);
ctx.verifyUser=()=>{};
function runAt(iso){now=Date.parse(iso);ctx.runEmailAutomation();}
function post(o){const r=ctx.doPost({postData:{contents:JSON.stringify(o)}});assert.equal(r.result,'success',r.message);return r;}
function booking(id,extra={}){return {id,name:`Devotee ${id}`,phone:`+91 ${String(id).padStart(10,'0')}`,email:`test${id}@example.test`,status:'waiting',date:'',occasion:'Special',...extra};}
function subjects(id){return sent.filter(x=>x.to===`test${id}@example.test`).map(x=>x.subject);}
function logs(id,type){return sheets['Email Logs'].rows.filter(r=>String(r[1])===String(id)&&r[2]===type);}
ctx.setupEmailSystem();ctx.setupEmailSystem();assert.equal(triggers.length,1);assert.equal(properties.VAGHA_EMAIL_ENABLED,'false');
ctx.runEmailAutomation();assert.equal(sent.length,0);assert.equal(sheets['Booking Archive'].rows[1][6],'Completed');assert.equal(logs(900,'Thank You').length,0);
ctx.enableEmailSystem();post(booking(1001));post(booking(1001));assert.deepEqual(subjects(1001),['Vagha Seva Registration Received']);
post(booking(1001,{status:'confirmed',date:'2026-12-18'}));post(booking(1001,{status:'confirmed',date:'2026-12-18',name:'Edited'}));assert.equal(subjects(1001).length,2);
post(booking(1001,{status:'confirmed',date:'2026-12-19'}));assert.equal(subjects(1001).at(-1),'Vagha Seva Booking Date Updated');
runAt('2026-12-11T16:00:00Z');assert.equal(sent.some(x=>x.to==='old@example.test'),false);
runAt('2026-12-18T15:59:00Z');assert.equal(logs(1001,'Reminder').length,0);
runAt('2026-12-18T16:00:00Z');ctx.runEmailAutomation();assert.equal(logs(1001,'Reminder').length,1);assert.equal(subjects(1001).at(-1),'Reminder: Your Vagha Seva Is Tomorrow');
runAt('2026-12-20T02:29:00Z');assert.equal(logs(1001,'Thank You').length,0);post({id:1001,action:'delete'});assert.equal(logs(1001,'Cancellation').length,0);
runAt('2026-12-20T02:30:00Z');ctx.runEmailAutomation();assert.equal(subjects(1001).at(-1),'Thank You for Your Vagha Seva');assert.equal(logs(1001,'Thank You')[0][9],'Sent');assert.equal(active.rows.some(r=>r[0]===1001),false);
assert.equal(ctx.doPost({postData:{contents:JSON.stringify(booking(1001))}}).result,'error');
post(booking(1002));post(booking(1002,{status:'confirmed',date:'2026-12-22'}));post({id:1002,action:'delete'});post({id:1002,action:'delete'});assert.equal(logs(1002,'Cancellation').length,1);assert.equal(subjects(1002).at(-1),'Vagha Seva Booking Cancelled');
post(booking(1003,{email:''}));assert.equal(logs(1003,'Registration')[0][9],'Skipped');
failCount=2;post(booking(1004));assert.equal(logs(1004,'Registration')[0][9],'Retry');now+=15*60000;ctx.runEmailAutomation();assert.equal(logs(1004,'Registration')[0][10],2);now+=60*60000;ctx.runEmailAutomation();assert.equal(logs(1004,'Registration')[0][9],'Sent');assert.equal(logs(1004,'Registration')[0][10],3);
failCount=3;post(booking(1005));now+=15*60000;ctx.runEmailAutomation();now+=60*60000;ctx.runEmailAutomation();assert.equal(logs(1005,'Registration')[0][9],'Failed');assert.equal(logs(1005,'Registration')[0][10],3);
quota=0;post(booking(1006));assert.equal(logs(1006,'Registration')[0][10],0);quota=100;ctx.runEmailAutomation();assert.equal(logs(1006,'Registration')[0][9],'Sent');
ctx.pauseEmailSystem();post(booking(1007));assert.equal(subjects(1007).length,0);ctx.enableEmailSystem();ctx.runEmailAutomation();assert.equal(subjects(1007).length,1);
ctx.pauseEmailSystem();post(booking(1008));post(booking(1008,{status:'confirmed',date:'2026-12-23'}));ctx.enableEmailSystem();ctx.runEmailAutomation();assert.equal(logs(1008,'Registration')[0][9],'Skipped');assert.equal(subjects(1008).length,1);
assert.ok(ctx.buildEmail_({type:'Registration',name:'<script>alert(1)</script>',seva:'Special',date:''}).htmlBody.includes('&lt;script&gt;'));
console.log('PASS: setup, legacy migration, six email types, duplicate requests, rescheduling, archival, cancellation, missing email, retry cap, quota, pause, stale events, HTML escaping.');
