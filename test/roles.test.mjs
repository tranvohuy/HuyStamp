import {installation,gmail} from './installation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import vm from 'node:vm';
import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';

const adminEmail='admin@example.com', user=gmail('reader'), other='other@example.com';
const read = file=>readFileSync(file,'utf8');
const manifest = dir=>JSON.parse(read(dir+'/appsscript.json'));
function setup() {
  const store=new Map(Object.entries(installation)), sent=[];
  const properties = {getProperties:()=>Object.fromEntries(store),setProperty:(key,val)=>store.set(key,val),getProperty:k=>store.get(k),
    deleteProperty:k=>store.delete(k),getKeys:()=>[...store.keys()]};
  function role(dir,active,effective=active) {
    const context={
      PropertiesService:{getScriptProperties:()=>properties},
      Session:{getTemporaryActiveUserKey:()=> 'account-test',getActiveUser:()=>({getEmail:()=>active}),getEffectiveUser:()=>({getEmail:()=>effective})},
      LockService:{getUserLock:()=>({tryLock:()=>true,releaseLock(){}}),getScriptLock:()=>({waitLock(){},releaseLock(){}})},
      MailApp:{sendEmail:msg=>sent.push(msg)},Utilities:{getUuid:randomUUID,newBlob:s=>({getBytes:()=>Buffer.from(s)})},
      HtmlService:{
        createHtmlOutputFromFile:file=>({file,setTitle(){return this},addMetaTag(){return this}}),
        createHtmlOutput:text=>({text,setTitle(){return this},addMetaTag(){return this}})
      },
      Drive:{Files:{list:()=>({files:[]})}}
    };
    vm.runInNewContext(readdirSync(dir).filter(f=>f.endsWith('.gs')).map(f=>read(dir+'/'+f)).join('\n'),context);
    return context;
  }
  const admin=role('webapp',adminEmail);
  const viewer=role('tracked','',adminEmail);
  const member=role('tmp/member',user);
  const link=randomUUID(), session=randomUUID(), grant=randomUUID(), id='exampleFile001';
  store.set('share:'+id,JSON.stringify({version:2,owner:'abc',manager:adminEmail,token:'invite',readers:[user],grants:{[user]:grant}}));
  store.set('track:'+id,JSON.stringify({version:2,owner:'abc',manager:adminEmail,token:link,share:'invite',expires:Date.now()+60000,checkedAt:Date.now()}));
  store.set('preview:'+link,id);
  viewer.CacheService={getScriptCache:()=>({get:k=>k==='visit:'+session?JSON.stringify({link,email:user,grant,userKey:'account-test',until:Date.now()+60000}):null})};
  return {role,admin,viewer,member,sent,link,session,store};
}

test('Drive consent stays in the approved workspace without emailing or sharing the project',()=>{
  const {admin,member,viewer,sent,store}=setup();
  const event={parameter:{driveConsent:'read',role:'ADMIN'}};
  const prompts=[];
  let missing=true;
  const script={
    AuthMode:{FULL:'FULL'},AuthorizationStatus:{REQUIRED:'REQUIRED'},
    getAuthorizationInfo:()=>({getAuthorizationStatus:()=>missing?'REQUIRED':'NOT_REQUIRED'}),
    requireScopes:(mode,scopes)=>{
      assert.equal(mode,'FULL');
      prompts.push([...scopes]);
      if(missing) throw Error('Google consent prompt');
    }
  };
  member.ScriptApp=admin.ScriptApp=script;
  assert.match(member.doGet(event).text,/Membership required/);
  assert.equal(prompts.length,0);
  assert.equal(viewer.doGet(event).file,'Tracked');
  store.set('user:'+user,JSON.stringify({email:user,status:'approved'}));
  for(const [workspace,id] of [[member,installation.INKSTAMP_MEMBER_ID],[admin,installation.INKSTAMP_ADMIN_ID]]){
    missing=true;
    assert.equal(workspace.getSigningKey().workspaceUrl,'https://script.google.com/macros/s/'+id+'/exec');
    assert.throws(()=>workspace.doGet(event),/Google consent prompt/);
    missing=false;
    assert.match(workspace.doGet(event).text,/Drive access confirmed/);
  }
  assert.deepEqual(prompts,Array(4).fill(['https://www.googleapis.com/auth/drive.readonly']));
  assert.equal(sent.length,0);
  assert.doesNotMatch(read('webapp/SigningKeys.gs'),/getAuthorizationUrl|invalidateAuth/);
});

test('published roles separate OAuth permissions and server functions',()=>{
  const {admin,viewer,member,role}=setup();
  assert.equal(manifest('webapp').webapp.access,'MYSELF');
  assert.deepEqual(manifest('viewer').webapp,{executeAs:'USER_DEPLOYING',access:'ANYONE'});
  const driveScopes=dir=>manifest(dir).oauthScopes.filter(scope=>scope.includes('/auth/drive')).map(scope=>scope.split('/').pop()).sort();
  for(const dir of ['tmp/member','webapp']) assert.deepEqual(driveScopes(dir),['drive.file','drive.readonly']);
  assert.deepEqual(driveScopes('signin'),[]);
  assert.deepEqual(driveScopes('tracked'),['drive.readonly']);
  assert.ok(!manifest('viewer').oauthScopes.some(scope=>scope.includes('drive')));
  assert.deepEqual(manifest('tmp/member').webapp,{executeAs:'USER_ACCESSING',access:'ANYONE'});
  assert.ok(!manifest('tmp/member').oauthScopes.some(scope=>scope.includes('send_mail')));
  assert.ok(!read('tmp/member/Index.html').includes('reviewAccount'));
  assert.equal(viewer.readPdf,undefined);
  assert.equal(viewer.listAccounts,undefined);
  assert.equal(member.reviewAccount,undefined);
  assert.equal(typeof admin.setDownloadMail,'function');
  assert.equal(typeof member.setDownloadMail,'function');
  assert.equal(viewer.setDownloadMail,undefined);
  for(const role of [member,viewer]) {
    assert.equal(role.emergencyOverview,undefined);
    assert.equal(role.changeEmergency,undefined);
  }
  assert.throws(()=>role('webapp',other).changeEmergency('lockdown',''),/creator/);
  for(const dir of ['webapp','tmp/member','signin','tracked']) {
    assert.equal(manifest(dir).oauthScopes.some(s=>s.endsWith('/script.scriptapp')),dir==='webapp'||dir==='tmp/member');
  }
  assert.equal(admin.requestAccess,undefined);
  assert.throws(()=>role('webapp',other).listAccounts(),/creator/);
  assert.throws(()=>role('webapp',other).reviewAccount(user,'x','approve'),/creator/);
  assert.equal(viewer.doGet().file,'Tracked');
  assert.deepEqual(manifest('signin').oauthScopes,['https://www.googleapis.com/auth/userinfo.email']);
  assert.deepEqual(manifest('signin').webapp,{executeAs:'USER_ACCESSING',access:'ANYONE'});
  const retired=role('viewer','',adminEmail);
  assert.equal(retired.getPreview,undefined);
  assert.equal(retired.requestAccess,undefined);
  assert.ok(!read('viewer/Viewer.html').includes('drive.google.com'));
  assert.deepEqual(manifest('tracked').webapp,{executeAs:'USER_DEPLOYING',access:'ANYONE'});
  assert.equal(admin.doGet().file,'Index');
});

test('named invitation, manual approval, sign-in and immediate server-side revocation',()=>{
  const {admin,viewer,member,role,sent,link,session,store}=setup();
  assert.equal(viewer.getPreview,undefined);
  assert.throws(()=>viewer.requestAccess(link+'x',session),/sign in/);
  assert.throws(()=>viewer.requestAccess(link,other),/sign in/);
  assert.equal(sent.length,0);
  viewer.requestAccess(link,session);
  viewer.requestAccess(link,session);
  const [request]=admin.listAccounts();
  assert.equal(request.status,'pending');
  assert.equal(sent.length,1);
  assert.equal(sent[0].to,adminEmail);
  assert.match(sent[0].subject,/membership request/);
  assert.ok(member.doGet().text.includes('Request to become Member of HuyStamp'));
  assert.ok(sent[0].body.includes('?review='+request.id));
  assert.match(sent[0].subject,/^HuyStamp/);
  assert.ok(sent[0].body.includes('/'+installation.INKSTAMP_ADMIN_ID+'/exec?review='));
  assert.equal(member.doGet().file,undefined);
  assert.throws(()=>member.readPdf('exampleFile001'),/approved/);
  assert.throws(()=>admin.reviewAccount(user,'incorrect','approve'),/changed/);
  assert.equal(admin.reviewAccount(user,request.id,'approve').status,'approved');
  assert.equal(sent[1].to,user);
  assert.match(sent[1].subject,/membership has been approved/);
  assert.match(sent[1].subject,/^HuyStamp/);
  assert.ok(sent[1].body.includes('/'+installation.INKSTAMP_MEMBER_ID+'/exec'));
  assert.match(sent[1].body,/save copies to your Google Drive/);
  assert.match(sent[1].body,/Only the PDF owner can enable downloads for you/);
  assert.match(sent[1].body,/https:\/\/script.google.com\/macros\/s\/.+\/exec/);
  assert.equal(member.doGet().file,'Index');
  assert.equal(member.listPdfs('').account,user);
  assert.throws(()=>role('tmp/member',other).actor_(),/approved/);
  assert.throws(()=>role('tmp/member',user,adminEmail).actor_(),/approved/);
  assert.throws(()=>admin.reviewAccount(user,request.id,'approve'),/changed/);
  admin.reviewAccount(user,request.id,'revoke');
  assert.throws(()=>member.listPdfs(''),/approved/);
  assert.throws(()=>member.savePdf('copy','bad'),/approved/);
  assert.equal(viewer.getPreview,undefined);
  assert.equal(sent.length,2);
});

test('declined, stale and failed-mail requests stay under admin control',()=>{
  const {admin,viewer,member,link,session,store}=setup();
  viewer.MailApp.sendEmail=()=>{throw Error('quota')};
  assert.throws(()=>viewer.requestAccess(link,session),/saved/);
  const [request]=admin.listAccounts();
  assert.equal(request.mailFailed,true);
  store.delete('share:exampleFile001');
  assert.throws(()=>viewer.requestAccess(link,session),/invited/);
  assert.throws(()=>admin.reviewAccount(user,request.id,'approve'),/no longer active/);
  assert.equal(admin.reviewAccount(user,request.id,'decline').status,'declined');
  assert.throws(()=>member.actor_(),/approved/);
});

test('browser shows retired viewer notice, review email link and deliberate admin decisions',async t=>{
  const {admin,viewer,member,link,sent,session}=setup();
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome'});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:820}});
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://drive.google.com/**',route=>route.fulfill({contentType:'text/html',body:'Test PDF'}));
  await page.exposeFunction('server',(path,name,args)=> (path.endsWith('Viewer.html')?viewer:admin)[name](...args));
  await page.addInitScript(()=>{
    const runner=(success,failure)=>new Proxy({
      withSuccessHandler:fn=>runner(fn,failure),
      withFailureHandler:fn=>runner(success,fn)
    },{get:(target,name)=>target[name] || ((...args)=>window.server(location.pathname,name,args).then(success,failure))});
    window.google={script:{
      run:runner(),
      url:{getLocation:cb=>cb({parameter:Object.fromEntries(new URLSearchParams(location.search))})}
    }};
  });
  await page.goto(pathToFileURL('viewer/Viewer.html').href+'?view='+link);
  await page.getByText('This link has retired').waitFor();
  assert.equal(await page.locator('a,iframe,img').count(),0);
  viewer.requestAccess(link,session);
  const query=sent[0].body.split('?review=')[1].split('\n')[0];
  await page.goto(pathToFileURL('webapp/Index.html').href+'?review='+query);
  await page.waitForSelector('.reviewing');
  await page.waitForSelector('#storageBar');
  assert.match(await page.innerText('#storageCard'),/KB used .*KB free/);
  await page.click('#refreshStorage');
  await page.waitForSelector('#storageBar');
  await page.screenshot({path:'tmp/review.png'});
  await page.setViewportSize({width:375,height:740});
  await page.locator('#storageCard').scrollIntoViewIfNeeded();
  assert.ok(await page.evaluate(()=>document.getElementById('cloud').scrollWidth<=document.getElementById('cloud').clientWidth));
  await page.screenshot({path:'tmp/storage-phone.png'});
  await page.setViewportSize({width:1280,height:820});
  assert.equal(member.doGet().file,undefined);
  await page.getByText('Approve & email',{exact:true}).click();
  assert.equal(member.doGet().file,undefined);
  await page.getByText('Confirm approve & email',{exact:true}).click();
  await page.waitForSelector('#approved section');
  assert.equal(member.doGet().file,'Index');
  await page.getByText('Revoke',{exact:true}).click();
  await page.getByText('Confirm revoke',{exact:true}).click();
  await page.getByText('No members yet').waitFor();
  assert.equal(member.doGet().file,undefined);
  assert.deepEqual(errors,[]);
});

test('storage estimates use UTF-8 bytes and return only admin aggregates',()=>{
  const {admin,member,viewer,role,store}=setup();
  assert.equal(viewer.storageSummary,undefined);
  assert.equal(member.storageSummary,undefined);
  assert.throws(()=>role('webapp',other).storageSummary(),/creator/);
  const raw=JSON.stringify({name:'日本語',secret:'private-value'});
  store.set('pages:demo',raw);
  store.set('downloads:demo',raw);
  const result=admin.storageSummary();
  assert.equal(result.capacity,500*1024);
  assert.equal(result.activity,Buffer.byteLength('pages:demo'+raw+'downloads:demo'+raw));
  assert.equal(result.used,[...store].reduce((n,[k,v])=>n+Buffer.byteLength(k+v),0));
  assert.equal(result.used,result.activity+result.sharing+result.other);
  assert.ok(Object.values(result).every(Number.isSafeInteger));
});
