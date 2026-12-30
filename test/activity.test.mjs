import {installation,gmail} from './installation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {chromium} from 'playwright-core';

const id='exampleFile001',manager=gmail('normal'),email=gmail('reader');
function setup(asAdmin=false){
  const actor=asAdmin ? installation.INKSTAMP_OWNER_EMAIL : manager;
  const store=new Map(Object.entries(installation)),cache=new Map(),sent=[];
  const file={id,name:'Invoice.pdf',mimeType:'application/pdf',ownedByMe:true,owners:[{permissionId:'normal'}],
    appProperties:{inkstamp:'1'},capabilities:{canDownload:true},size:8000,modifiedTime:'v1',
    downloadRestrictions:{itemDownloadRestriction:{restrictedForReaders:true}}};
  const files={[id]:file};
  let permission;
  const triggers=[];
  const common={
    ScriptApp:{getProjectTriggers:()=>triggers,deleteTrigger:t=>triggers.splice(triggers.indexOf(t),1),
      newTrigger:name=>({timeBased(){return this},everyMinutes(n){assert.equal(n,15);return this},
        create(){triggers.push({getHandlerFunction:()=>name})}})},
    Session:{getActiveUser:()=>({getEmail:()=>actor}),getEffectiveUser:()=>({getEmail:()=>actor})},
    PropertiesService:{getScriptProperties:()=>({getProperties:()=>Object.fromEntries(store),getProperty:k=>store.get(k),setProperty:(k,v)=>store.set(k,v),deleteProperty:k=>store.delete(k)})},
    CacheService:{getScriptCache:()=>({get:k=>cache.get(k),put:(k,v)=>cache.set(k,v),remove:k=>cache.delete(k)})},
    LockService:{getUserLock:()=>({tryLock:()=>true,waitLock(){},releaseLock(){}}),getScriptLock:()=>({waitLock(){},releaseLock(){}})},
    MailApp:{sendEmail:m=>sent.push(m)},
    Utilities:{getUuid:randomUUID,base64Encode:b=>Buffer.from(b).toString('base64'),base64Decode:s=>Buffer.from(s,'base64'),
      newBlob:b=>({getBytes:()=>Buffer.from(b),getDataAsString:()=>String(b)})},
    DriveApp:{getFileById:k=>({getBlob:()=>files[k].blob})},
    Drive:{About:{get:()=>({user:{permissionId:'normal'}})},Files:{
      get:k=>files[k],list:()=>({files:[file]}),
      create:(meta,blob)=>{
        const type=meta.appProperties.inkLink?'recovery':meta.appProperties.inkDownload?'download':'sidecar';
        let key=type;
        while(files[key]) key=type+Object.keys(files).length+'-'+randomUUID();
        return files[key]={...meta,blob,id:key,ownedByMe:true,shared:false,owners:file.owners,size:blob.getBytes().length};
      },
      update:(data,k,blob)=>Object.assign(files[k],data,blob?{blob,size:blob.getBytes().length}:{})
    },Permissions:{list:()=>({permissions:permission?[permission]:[]}),remove:()=>{permission=null;},
      create:(p,k,opts)=>{assert.equal(p.role,'reader');assert.equal(p.emailAddress,'admin@example.com');
        assert.ok(files[k].appProperties.inkPreview || files[k].appProperties.inkDownload);assert.equal(opts.sendNotificationEmail,false);}}}
  };
  function role(dir){
    const env={...common};
    vm.runInNewContext(readdirSync(dir).filter(f=>f.endsWith('.gs')).map(f=>readFileSync(dir+'/'+f,'utf8')).join('\n'),env);
    return env;
  }
  const editor=role(asAdmin?'webapp':'tmp/member'),viewer=role('tracked');
  store.set('user:'+manager,JSON.stringify({status:'approved',email:manager}));
  editor.grantView(id,email);
  const identity=role('signin');
  let account=email;
  const login=address=>{
    account=address;
    viewer.Session={getTemporaryActiveUserKey:()=> 'key-'+account};
    identity.Session={...viewer.Session,getActiveUser:()=>({getEmail:()=>account}),getEffectiveUser:()=>({getEmail:()=>account})};
  };
  login(email);
  const start=(link,address=email)=>{
    login(address);
    const {flow,verifier,url}=viewer.beginGoogleSignIn(link);
    assert.equal(url,'https://script.google.com/macros/s/'+installation.INKSTAMP_SIGNIN_ID+'/exec?flow='+flow);
    assert.equal(identity.confirmGoogle_(flow),'ok');
    return (notice='download-history-v1',markNotice='watermark-v1')=>viewer.finishGoogleSignIn(link,flow,verifier,notice,markNotice);
  };
  const open=(link,address)=>start(link,address)();
  const admin=role('webapp');
  const owner=()=>({getEmail:()=>installation.INKSTAMP_OWNER_EMAIL});
  admin.Session={getActiveUser:owner,getEffectiveUser:owner};
  return {editor,viewer,identity,sent,store,cache,files,login,start,open,admin};
}
const secret='a'.repeat(64);
const packets=['A','B','C'].map(c=>c.repeat(120));
const make=(editor,expires=null,old=null)=>editor.createPagePreview(id,'v1',packets,secret,expires,old).url.split('#')[1].split('.')[0];

test('watermark settings are owner-only, scoped to each PDF and tied to the verified session',()=>{
  const {editor,viewer,files,store,start,open,link,payload,toggle}=downloadFixture();
  const options={text:'Internal use',opacity:12,placement:'repeat',timestamp:true};
  const save=(rev,mark)=>editor.setPreviewWatermark(id,rev,mark);
  assert.equal(viewer.setPreviewWatermark,undefined);
  assert.equal(editor.accessDetails(id).watermark,null);
  const initial=open(link);
  assert.equal(initial.watermark,undefined);
  files[id].ownedByMe=false;
  assert.throws(()=>save('',options),/owner/);
  files[id].ownedByMe=true;
  for (const invalid of [{text:'x'.repeat(49)},{text:'bad\nlabel'},{timestamp:'true'},{opacity:0},{placement:'url'}]) {
    assert.throws(()=>save('',{...options,...invalid}),/watermark/);
  }
  toggle(email,true,payload);
  const old=editor.accessDetails(id).tracking;
  const staleTab=start(link);
  const {watermarkRevision:rev}=save('',{...options,email:'spoof',started:0});
  assert.throws(()=>staleTab('download-history-v1',''),/expired/);
  assert.throws(()=>viewer.getPage(link,initial.session,1),/sign in/);
  assert.throws(()=>save('',null),/changed/);
  assert.deepEqual({...editor.accessDetails(id).watermark},options);
  assert.equal(editor.accessDetails(id).tracking.url,old.url);
  const otherId='exampleFile002';
  files[otherId]={...files[id],id:otherId};
  assert.equal(editor.accessDetails(otherId).watermark,null);
  const other=gmail('secondperson');
  assert.throws(()=>open(link,other),/denied/);
  editor.setViewRequests(id,true);
  assert.equal(open(link,other).watermark,undefined);
  editor.grantView(id,other);
  const before=Date.now();
  const first=open(link);
  assert.equal(first.email,email);
  assert.equal(first.canDownload,true);
  assert.ok(first.watermark.started>=before && first.watermark.started<=Date.now());
  assert.equal(viewer.getPage(link,first.session,1),packets[0]);
  assert.equal(viewer.getDownload(link,first.session).packet,payload.packet);
  const second=open(link,other);
  assert.equal(second.email,other);
  assert.equal(second.canDownload,false);
  assert.ok(!JSON.stringify(second).includes(email));
  assert.equal(second.watermark.text,options.text);
  assert.equal(viewer.getPage(link,second.session,1),packets[0]);
  const changed=save(rev,{...options,text:'',timestamp:false,placement:'center'});
  assert.throws(()=>viewer.getPage(link,second.session,2),/sign in/);
  assert.equal(open(link).watermark.started,null);
  assert.ok(!store.get('track:'+id).includes('Internal use'));
  editor.stopPagePreview(id,link);
  const replacement=make(editor);
  assert.equal(open(replacement).watermark.placement,'center');
  save(changed.watermarkRevision,null);
  assert.equal(open(replacement).watermark,undefined);
  assert.equal(editor.accessDetails(id).watermark,null);
});

function downloadFixture() {
  const fixture=setup();
  const {editor,files}=fixture;
  const link=make(editor);
  const payload={modified:'v1',wrapped:'A'.repeat(128),packet:'B'.repeat(4*Math.ceil((files[id].size+28)/3))};
  const permission=address=>editor.accessDetails(id).permissions.find(p=>p.label===address).removable;
  const toggle=(address,enabled,data=null)=>editor.setViewerDownload(id,permission(address),link,enabled,data);
  return {...fixture,link,payload,permission,toggle};
}

test('scheduled checks suspend changed originals and retain history until the owner retires the link',()=>{
  for (const change of [{trashed:true},{ownedByMe:false},{modifiedTime:'v2'},{shared:true},null]) {
    const {editor,admin,viewer,link,files,store,open,payload,toggle}=downloadFixture();
    toggle(email,true,payload);
    const {session}=open(link);
    viewer.pageDisplayed(link,session,1);
    const original=files[id];
    if (change) files[id]={...original,...change};
    else delete files[id];
    // The trigger may execute from the admin HEAD but must use its creator's identity.
    const clock=admin.auditSharedFiles_;
    admin.Session=editor.Session;
    clock();
    assert.throws(()=>viewer.getPage(link,session,1),/denied/);
    assert.throws(()=>viewer.getDownload(link,session),/denied/);
    assert.throws(()=>open(link),/denied/);
    const dashboard=editor.securityDashboard();
    assert.equal(dashboard.rows[0].status,'Suspended');
    if (!change || change.ownedByMe===false || change.trashed) assert.ok(!dashboard.rows[0].name.includes(original.name));
    files[id]=original;
    assert.equal(editor.securityDashboard().rows[0].status,'Suspended');
    assert.throws(()=>open(link),/denied/);
    delete files[id];
    assert.throws(()=>editor.retireSecurityLink(id,'wrong'),/changed/);
    assert.equal(editor.retireSecurityLink(id,link),true);
    assert.ok(files.sidecar.trashed && files.recovery.trashed && files.download.trashed);
    assert.ok(store.has('pages:'+id) && store.has('share:'+id));
    assert.equal(store.has('preview:'+link),false);
    editor.auditSharedFiles_();
    assert.equal(editor.ScriptApp.getProjectTriggers().length,0);
  }
});

test('only a deliberate resume after restoring the same private PDF can re-enable sharing',()=>{
  const {editor,viewer,files,link,open}=downloadFixture();
  const before=open(link).session;
  editor.auditSharedFiles_();
  assert.ok(editor.securityDashboard().rows[0].automaticAt);
  files[id].trashed=true;
  editor.auditSharedFiles_();
  assert.throws(()=>viewer.getPage(link,before,1),/denied/);
  files[id].trashed=false;
  assert.equal(editor.securityDashboard().rows[0].status,'Suspended');
  assert.throws(()=>open(link),/denied/);
  const pending=editor.accessDetails(id).tracking;
  assert.equal(pending.enabled,false);
  assert.equal(editor.updateSharing(id,link,pending.epoch,true,null).tracking.active,true);
  assert.throws(()=>viewer.getPage(link,before,1),/denied/);
  assert.ok(open(link).session);
  files[id].modifiedTime='v3';
  editor.auditSharedFiles_();
  const changed=editor.accessDetails(id).tracking;
  assert.equal(changed.invalid,true);
  assert.throws(()=>editor.updateSharing(id,link,changed.epoch,true,null),/private link/);
});

test('dashboard is owner scoped, verifies old links and rejects stale source checks',()=>{
  const {editor,viewer,admin,link,store,open,toggle,payload}=downloadFixture();
  toggle(email,true,payload);
  const session=open(link).session;
  for(let i=0;i<3;i++) assert.throws(()=>open(link,gmail('denied')),/denied/);
  const data=editor.securityDashboard();
  assert.equal(data.rows[0].denied,3);
  assert.equal(data.rows[0].downloads,1);
  assert.equal(data.rows[0].viewers,1);
  assert.equal(data.rows[0].name,'Invoice.pdf');
  assert.equal(editor.ScriptApp.getProjectTriggers().length,1);
  assert.equal(admin.securityDashboard().rows.length,0);
  assert.equal(admin.emergencyOverview().grants,1);
  for(const secretValue of [id,email,link,'Invoice.pdf',secret]) {
    assert.ok(!JSON.stringify(admin.emergencyOverview()).includes(secretValue));
  }
  assert.throws(()=>admin.retireSecurityLink(id,link),/changed/);
  assert.equal(viewer.securityDashboard,undefined);
  const track=JSON.parse(store.get('track:'+id));
  delete track.checkedAt;
  store.set('track:'+id,JSON.stringify(track));
  assert.throws(()=>open(link),/denied/);
  editor.startOwnerChecks_();
  assert.ok(open(link).session);
  viewer.Date={now:()=>Date.now()+3600001};
  assert.throws(()=>viewer.getPage(link,session,1),/denied/);
  assert.throws(()=>viewer.getDownload(link,session),/denied/);
  editor.Drive.About.get=()=>({user:{permissionId:'different'}});
  assert.equal(editor.securityDashboard().rows.length,0);
  assert.throws(()=>editor.retireSecurityLink(id,link),/changed/);
});

test('emergency controls isolate workspaces, end sign-ins and sessions, and preserve grants on resume',()=>{
  const {editor,viewer,admin,link,store,files,open,start,toggle,payload}=downloadFixture();
  toggle(email,true,payload);
  const original=store.get('track:'+id);
  const set=action=>admin.changeEmergency(action,admin.emergencyOverview().revision);
  assert.equal(editor.changeEmergency,undefined);
  assert.equal(viewer.changeEmergency,undefined);
  assert.throws(()=>admin.changeEmergency('bogus',''),/Unknown/);
  const first=open(link).session;
  const pending=start(link);
  set('sessions');
  assert.throws(()=>admin.changeEmergency('resume',''),/changed/);
  assert.throws(()=>pending(),/denied/);
  assert.throws(()=>viewer.checkViewerSession(link,first),/denied/);
  const second=open(link).session;
  const get=viewer.Drive.Files.get;
  viewer.Drive.Files.get=(key,...args)=>{
    if(key==='download') set('downloads');
    return get(key,...args);
  };
  assert.throws(()=>viewer.getDownload(link,second),/unavailable/);
  viewer.Drive.Files.get=get;
  assert.equal(open(link).canDownload,false);
  assert.equal(viewer.getPage(link,second,1),packets[0]);
  set('sharing');
  assert.throws(()=>open(link),/denied/);
  assert.ok(editor.actor_());
  set('resume');
  assert.throws(()=>viewer.getPage(link,second,1),/denied/);
  assert.equal(open(link).canDownload,true);
  set('members');
  assert.throws(()=>editor.getSigningKey(),/suspended/);
  assert.throws(()=>editor.securityDashboard(),/suspended/);
  assert.throws(()=>open(link),/denied/);
  set('lockdown');
  assert.equal(admin.actor_(),installation.INKSTAMP_OWNER_EMAIL);
  assert.deepEqual(['sharing','members','downloads'].map(k=>admin.emergencyOverview()[k]),[true,true,true]);
  set('resume');
  assert.equal(store.get('track:'+id),original);
  assert.equal(open(link).canDownload,true);
  files[id].trashed=true;
  editor.auditSharedFiles_();
  set('lockdown');
  set('resume');
  assert.throws(()=>open(link),/denied/);
});

test('Security on a phone shows owner files, supports lockdown and keeps controls out of member pages',async t=>{
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome'});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:375,height:812}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>d.accept());
  let api;
  await page.exposeFunction('server',(name,args)=>api[name](...args));
  await page.addInitScript(()=>{
    const runner=(ok,fail)=>new Proxy({withSuccessHandler:fn=>runner(fn,fail),withFailureHandler:fn=>runner(ok,fn)},
      {get:(o,k)=>o[k]||((...args)=>window.server(k,args).then(ok,fail))});
    window.google={script:{run:runner(),url:{getLocation:cb=>cb({parameter:{}})}}};
  });
  for (const admin of [true,false]){
    const fixture=setup(admin);
    api=fixture.editor;
    const deadline=admin?null:Date.now()+86400000;
    make(api,deadline);
    assert.equal(api.securityDashboard().rows[0].expires,admin?'never':deadline);
    assert.equal(JSON.parse(fixture.store.get('track:'+id)).expires,deadline);
    await page.goto(pathToFileURL((admin?'webapp':'tmp/member')+'/Index.html').href);
    await page.click('#security');
    await page.getByText('Invoice.pdf',{exact:true}).waitFor();
    const label=await page.innerText('#securityRows');
    assert.match(label,admin?/No expiration/:/Expires \d/);
    assert.doesNotMatch(label,/Invalid Date/);
    assert.equal(await page.locator('#emergencyMount button').count(),admin?5:0);
    assert.ok(await page.locator('#cloud').evaluate(e=>e.scrollWidth<=e.clientWidth));
    await page.screenshot({path:'tmp/security-'+(admin?'admin':'member')+'.png'});
    if (admin) {
      await page.getByRole('button',{name:'Emergency lockdown'}).click();
      await page.getByText(/Paused across HuyStamp/).waitFor();
      await page.getByRole('button',{name:'Resume operations'}).click();
      await page.getByText('No emergency restrictions').waitFor();
    }
    delete fixture.files[id];
    await page.click('#refreshSecurity');
    await page.getByText('Suspended',{exact:true}).waitFor();
    await page.locator('#securityRows button.danger').click();
    await page.getByText('You have no shared links.').waitFor();
    assert.ok(!fixture.store.has('track:'+id));
  }
  assert.deepEqual(errors,[]);
});

test('view requests require opt-in and verified sign-in, email only the owner and approve preview only',()=>{
  const {editor,viewer,files,store,sent,open,login}=setup();
  const link=make(editor);
  const guest=gmail('guest');
  assert.equal(editor.accessDetails(id).requestsEnabled,false);
  assert.throws(()=>open(link,guest),/Access denied/);
  assert.throws(()=>viewer.requestView(randomUUID()),/unavailable/);
  assert.equal(viewer.reviewViewRequest,undefined);
  assert.equal(viewer.setViewRequests,undefined);
  assert.equal(viewer.openViewRequest,undefined);
  assert.throws(()=>editor.setViewRequests(id,'true'),/Invalid/);
  editor.setViewRequests(id,true);
  const offer=open(link,guest);
  assert.deepEqual(Object.keys(offer).sort(),['email','ticket']);
  assert.equal(offer.email,guest);
  assert.equal(editor.accessDetails(id).deniedEvents[0].reason,'Not on the viewer list');
  assert.throws(()=>viewer.getPage(link,offer.ticket,1),/sign in/);
  assert.throws(()=>viewer.getDownload(link,offer.ticket),/sign in/);
  assert.throws(()=>viewer.requestAccess(link,offer.ticket),/sign in/);
  assert.equal(sent.length,0);
  login(email);
  assert.throws(()=>viewer.requestView(offer.ticket),/unavailable/);
  login(guest);
  assert.equal(viewer.requestView(offer.ticket,email).pending,true);
  assert.throws(()=>viewer.requestView(offer.ticket),/unavailable/);
  assert.equal(viewer.requestView(open(link,guest).ticket).pending,true);
  assert.equal(sent.length,1);
  assert.equal(sent[0].to,manager);
  assert.ok(sent[0].body.includes(guest));
  assert.ok(sent[0].body.includes('/'+installation.INKSTAMP_MEMBER_ID+'/exec?viewRequest='));
  for(const value of [link,offer.ticket,secret,id,files[id].name]) assert.ok(!sent[0].body.includes(value));
  const route=sent[0].body.split('?viewRequest=')[1].split('\n')[0];
  const {details,requestId}=editor.openViewRequest(route);
  assert.equal(details.pendingViews[0].email,guest);
  assert.equal(details.permissions.length,1);
  assert.ok(open(link,guest).ticket);
  assert.throws(()=>editor.reviewViewRequest(id,requestId,'other'),/Choose/);
  files[id].ownedByMe=false;
  for(const call of [()=>editor.setViewRequests(id,false),()=>editor.openViewRequest(route),
    ()=>editor.reviewViewRequest(id,requestId,'approve')]) assert.throws(call,/owner/);
  files[id].ownedByMe=true;
  const result=editor.reviewViewRequest(id,requestId,'approve');
  assert.equal(result.pendingViews.length,0);
  assert.equal(result.events[0].action,'viewApproved');
  assert.equal(result.permissions[1].label,guest);
  assert.equal(result.permissions[1].canDownload,false);
  assert.ok(!store.has('user:'+guest));
  assert.throws(()=>editor.reviewViewRequest(id,requestId,'approve'),/changed/);
  assert.throws(()=>editor.openViewRequest(route),/available/);
  const visit=open(link,guest);
  assert.equal(viewer.getPage(link,visit.session,1),packets[0]);
  assert.throws(()=>viewer.getDownload(link,visit.session),/unavailable/);
  editor.setViewRequests(id,false);
  assert.equal(viewer.getPage(link,visit.session,1),packets[0]);
});

test('view requests support a link without invitations, rejection, duplicate suppression and safe cancellation',()=>{
  const {editor,viewer,open,store,sent}=setup();
  editor.revokeView(id,editor.accessDetails(id).permissions[0].removable);
  assert.equal(editor.setViewRequests(id,true).canPreview,true);
  const link=make(editor);
  const ask=()=>viewer.requestView(open(link).ticket);
  ask();
  const first=editor.accessDetails(id).pendingViews[0];
  const result=editor.reviewViewRequest(id,first.id,'reject');
  assert.equal(result.permissions.length,0);
  assert.equal(result.pendingViews.length,0);
  assert.equal(result.events[0].action,'viewRejected');
  assert.throws(ask,/24 hours/);
  assert.equal(sent.length,1);
  const other=gmail('other');
  viewer.requestView(open(link,other).ticket);
  const second=editor.accessDetails(id).pendingViews[0];
  const stale=open(link,other).ticket;
  const disabled=editor.setViewRequests(id,false);
  assert.equal(disabled.pendingViews.length,0);
  assert.throws(()=>open(link,other),/denied/);
  assert.throws(()=>editor.reviewViewRequest(id,second.id,'approve'),/changed|sharing/);
  editor.setViewRequests(id,true);
  assert.throws(()=>viewer.requestView(stale),/unavailable/);
  assert.equal(editor.accessDetails(id).pendingViews.length,0);
  assert.ok(![...store.keys()].some(key=>key.startsWith('viewInbox:')));
  const pending=open(link,other).ticket;
  editor.updateSharing(id,link,editor.accessDetails(id).tracking.epoch,false,null);
  assert.throws(()=>viewer.requestView(pending),/denied/);
  assert.throws(()=>open(link,other),/denied/);
  editor.updateSharing(id,link,editor.accessDetails(id).tracking.epoch,true,null);
  viewer.MailApp.sendEmail=()=>{throw Error('mail quota');};
  ask();
  assert.equal(editor.accessDetails(id).pendingViews.length,1);
  const ticket=open(link,other).ticket;
  editor.stopPagePreview(id,link);
  assert.throws(()=>viewer.requestView(ticket),/denied/);
  assert.equal(editor.accessDetails(id).pendingViews.length,0);
  assert.equal(sent.length,2);
});

test('superadmin-owned requests use the private admin review URL and expire independently of sharing',()=>{
  const {editor,viewer,sent,open,store}=setup(true);
  const link=make(editor);
  editor.setViewRequests(id,true);
  const who=gmail('outside');
  viewer.requestView(open(link,who).ticket);
  assert.equal(sent[0].to,installation.INKSTAMP_OWNER_EMAIL);
  assert.ok(sent[0].body.includes('/'+installation.INKSTAMP_ADMIN_ID+'/exec?viewRequest='));
  const route=sent[0].body.split('?viewRequest=')[1].split('\n')[0];
  const result=editor.openViewRequest(route);
  assert.equal(result.details.pendingViews.length,1);
  const key='viewInbox:'+route.split('.')[0];
  const inbox=JSON.parse(store.get(key));
  inbox.items[0].time-=8*86400000;
  store.set(key,JSON.stringify(inbox));
  assert.throws(()=>editor.openViewRequest(route),/available/);
  assert.throws(()=>editor.reviewViewRequest(id,result.requestId,'approve'),/changed/);
  assert.equal(editor.accessDetails(id).pendingViews.length,0);
  assert.equal(open(link).pages,3);
  assert.ok(open(link,who).ticket);
});

test('view requests cannot cross files or restore a manually revoked invitation',()=>{
  const {editor,viewer,files,sent,open}=setup();
  const other='otherExample002';
  files[other]={...files[id],id:other,name:'Second.pdf'};
  const link=make(editor);
  const who=gmail('outside');
  editor.setViewRequests(id,true);
  viewer.requestView(open(link,who).ticket);
  const request=editor.accessDetails(id).pendingViews[0];
  assert.equal(editor.accessDetails(other).requestsEnabled,false);
  assert.equal(editor.accessDetails(other).pendingViews.length,0);
  assert.throws(()=>editor.reviewViewRequest(other,request.id,'approve'),/sharing/);
  const details=editor.grantView(id,who);
  assert.equal(details.pendingViews.length,0);
  editor.revokeView(id,details.permissions.find(p=>p.label===who).removable);
  assert.throws(()=>editor.reviewViewRequest(id,request.id,'approve'),/changed/);
  assert.ok(open(link,who).ticket);
  assert.equal(sent.length,1);
});

test('expired view tickets and changed files cannot grant access',()=>{
  const {editor,viewer,open,files,sent,store}=setup();
  editor.setViewRequests(id,true);
  const link=make(editor);
  const outsider=gmail('guest');
  const ticket=open(link,outsider).ticket;
  viewer.Date={now:()=>Date.now()+610000};
  assert.throws(()=>viewer.requestView(ticket),/unavailable/);
  viewer.Date=Date;
  assert.equal(sent.length,0);
  const waiting=open(link,outsider).ticket;
  const approved=store.get('user:'+manager);
  store.delete('user:'+manager);
  assert.throws(()=>viewer.requestView(waiting),/denied/);
  store.set('user:'+manager,approved);
  viewer.requestView(open(link,outsider).ticket);
  const request=editor.accessDetails(id).pendingViews[0];
  files[id].modifiedTime='v2';
  assert.throws(()=>editor.reviewViewRequest(id,request.id,'approve'),/sharing/);
  assert.equal(editor.accessDetails(id).permissions.length,1);
  assert.throws(()=>open(link,outsider),/denied/);
});

test('download permission defaults off, is invitation-specific and never gives the viewer a Drive identifier',()=>{
  const {editor,viewer,files,link,payload,permission,toggle,open,login,store}=downloadFixture();
  const second=gmail('second');
  editor.grantView(id,second);
  const first=open(link);
  assert.equal(first.canDownload,false);
  assert.equal(files.download,undefined);
  assert.throws(()=>viewer.getDownload(link,first.session),/unavailable/);
  const grant=permission(email);
  files[id].ownedByMe=false;
  assert.throws(()=>editor.setViewerDownload(id,grant,link,true,payload),/owner/);
  files[id].ownedByMe=true;
  assert.throws(()=>editor.setViewerDownload(id,grant,link,'true',payload),/changed/);
  assert.throws(()=>editor.setViewerDownload(id,grant,randomUUID(),true,payload),/changed/);
  assert.throws(()=>toggle(email,true,{...payload,modified:'old'}),/prepare/);
  const access=toggle(email,true,payload);
  assert.deepEqual(Array.from(access.permissions,p=>p.canDownload),[true,false]);
  assert.equal(access.events[0].action,'downloadEnabled');
  assert.equal(open(link).canDownload,true);
  const result=viewer.getDownload(link,first.session);
  assert.deepEqual(Object.keys(result).sort(),['packet','wrapped']);
  assert.equal(result.packet,payload.packet);
  assert.ok(!store.get('track:'+id).includes(payload.packet));
  const other=open(link,second);
  assert.equal(other.canDownload,false);
  assert.throws(()=>viewer.getDownload(link,other.session,grant),/unavailable/);
  assert.throws(()=>viewer.getDownload(link,first.session),/sign in/);
  toggle(second,true);
  assert.equal(viewer.getDownload(link,other.session).wrapped,payload.wrapped);
  assert.equal(toggle(email,false).events[0].action,'downloadDisabled');
  assert.equal(viewer.getDownload(link,other.session).wrapped,payload.wrapped);
  login(email);
  assert.throws(()=>viewer.getDownload(link,first.session),/unavailable/);
  assert.equal(viewer.getPage(link,first.session,1),packets[0]);
  toggle(email,true);
  editor.revokeView(id,grant);
  editor.grantView(id,email);
  assert.throws(()=>editor.setViewerDownload(id,grant,link,true,null),/changed/);
  assert.throws(()=>viewer.getDownload(link,first.session),/denied/);
  assert.equal(open(link).canDownload,false);
  editor.revokeView(id,permission(second));
  assert.equal(files.download.trashed,true);
  assert.ok(!files[id].trashed && !files.sidecar.trashed);
  assert.equal(editor.accessDetails(id).tracking.hasDownload,false);
});

test('download history records only verified requests, isolates viewers and owners and clears independently',()=>{
  const {editor,viewer,files,link,payload,toggle,open,start,login,store}=downloadFixture();
  const second=gmail('second');
  editor.grantView(id,second);
  toggle(email,true,payload);
  const events=()=>editor.accessDetails(id).downloadEvents;
  assert.equal(viewer.clearDownloadActivity,undefined);
  assert.equal(events().length,0);
  const previous=start(link)('old');
  assert.equal(previous.canDownload,false);
  assert.throws(()=>viewer.getDownload(link,previous.session),/sign in/);
  const first=open(link);
  const other=open(link,second);
  assert.throws(()=>viewer.getDownload(link,first.session),/sign in/);
  assert.throws(()=>viewer.getDownload(link,randomUUID()),/sign in/);
  assert.throws(()=>viewer.getDownload(randomUUID(),other.session),/sign in/);
  assert.equal(events().length,0);
  const before=Date.now();
  assert.throws(()=>viewer.getDownload(link,other.session,email,'sent'),/unavailable/);
  login(email);
  viewer.pageDisplayed(link,first.session,1);
  for(let i=0;i<2;i++) viewer.getDownload(link,first.session,second,'denied');
  assert.deepEqual(Array.from(events(),e=>[e.email,e.status]),[[email,'sent'],[email,'sent'],[second,'denied']]);
  for(const e of events()){
    assert.deepEqual(Object.keys(e).sort(),['email','status','time']);
    assert.ok(e.time>=before && e.time<=Date.now());
  }
  const key='downloads:'+id;
  for(const value of [first.session,link,payload.packet,payload.wrapped]) assert.ok(!store.get(key).includes(value));
  assert.equal(editor.accessDetails(id).deniedEvents.length,0);
  const owner=files[id].owners[0].permissionId;
  files[id].ownedByMe=false;
  assert.throws(()=>editor.clearDownloadActivity(id),/owner/);
  files[id].ownedByMe=true;
  files[id].owners[0].permissionId='another-owner';
  assert.equal(events().length,0);
  editor.clearDownloadActivity(id);
  files[id].owners[0].permissionId=owner;
  assert.equal(events().length,3);
  editor.clearDownloadActivity(id);
  assert.equal(events().length,0);
  assert.equal(editor.accessDetails(id).pageEvents.length,1);
  assert.equal(editor.accessDetails(id).events[0].action,'downloadEnabled');
  assert.equal(viewer.getDownload(link,first.session).packet,payload.packet);
  assert.equal(events().length,1);
});

test('download history is bounded, archived privately and required for a PDF release',()=>{
  const {editor,viewer,files,link,payload,toggle,open,store}=downloadFixture();
  toggle(email,true,payload);
  const {session}=open(link);
  const key='downloads:'+id;
  const get=()=>viewer.getDownload(link,session);
  const set=store.set.bind(store);
  store.set=(k,v)=>{if(k===key)throw Error('private storage details');return set(k,v);};
  assert.throws(get,/^Error: Download unavailable\.$/);
  store.set=set;
  for(let i=0;i<45;i++) get();
  assert.equal(editor.accessDetails(id).downloadEvents.length,40);
  assert.ok(Buffer.byteLength(store.get(key))<=8000);
  const log=JSON.parse(store.get(key));
  log.events[39].private=secret;
  store.set(key,JSON.stringify(log));
  assert.equal(editor.archiveActivity().saved,1);
  const archive=Object.values(files).find(x=>x.appProperties?.inkActivity);
  assert.equal(archive.shared,false);
  const raw=archive.blob.getDataAsString();
  const records=JSON.parse(raw).downloads;
  assert.equal(records.length,30);
  assert.ok(records.every(e=>e.email===email && e.status==='sent' && Number.isInteger(e.time)));
  for(const value of [link,secret,session,payload.wrapped,id]) assert.ok(!raw.includes(value));
  assert.equal(editor.accessDetails(id).downloadEvents.length,10);
  editor.clearDownloadActivity(id);
  assert.equal(archive.blob.getDataAsString(),raw);
});

test('download emails are opt-in per file and only go to the verified owner for each release',()=>{
  const {editor,viewer,files,sent,store,link,payload,toggle,open}=downloadFixture();
  const other='anotherFile002';
  files[other]={...files[id],id:other,name:'Other.pdf'};
  const stranger=gmail('stranger');
  assert.equal(editor.accessDetails(id).downloadMail,false);
  assert.equal(viewer.setDownloadMail,undefined);
  assert.throws(()=>editor.setDownloadMail(id,'true'),/Invalid/);
  files[id].ownedByMe=false;
  assert.throws(()=>editor.setDownloadMail(id,true),/owner/);
  files[id].ownedByMe=true;
  toggle(email,true,payload);
  const {session}=open(link);
  const download=()=>viewer.getDownload(link,session,stranger);
  download();
  assert.equal(sent.length,0);
  assert.equal(editor.setDownloadMail(id,true,stranger,'spoof.pdf'),true);
  assert.equal(editor.accessDetails(id).downloadMail,true);
  assert.equal(editor.accessDetails(other).downloadMail,false);
  assert.equal(sent.length,0);
  assert.equal(viewer.getPage(link,session,1),packets[0]);
  viewer.pageDisplayed(link,session,1);
  assert.equal(sent.length,0);
  for(let i=1;i<=2;i++){
    const response=download();
    assert.deepEqual(Object.keys(response).sort(),['packet','wrapped']);
    assert.equal(sent.length,i);
    const message=sent.at(-1);
    assert.deepEqual(Object.keys(message).sort(),['body','subject','to']);
    assert.equal(message.to,manager);
    const event=editor.accessDetails(id).downloadEvents[0];
    assert.equal(event.status,'sent');
    for(const field of [files[id].name,email,'UTC',new Date(event.time).toISOString().replace('T',' ').slice(0,19)])
      assert.ok(message.body.includes(field));
    for(const value of [stranger,'spoof.pdf',id,link,session,secret,payload.packet,payload.wrapped,'https://'])
      assert.ok(!JSON.stringify(message).includes(value));
  }
  editor.clearDownloadActivity(id);
  assert.equal(editor.accessDetails(id).downloadMail,true);
  assert.equal(editor.setDownloadMail(id,false),false);
  assert.equal(store.has('downloadMail:'+id),false);
  download();
  assert.equal(sent.length,2);
});

test('download alerts skip failed or revoked requests and a mail error cannot disrupt the PDF',()=>{
  const {editor,viewer,sent,store,files,link,payload,toggle,open}=downloadFixture();
  editor.setDownloadMail(id,true);
  const {session}=open(link);
  const get=()=>viewer.getDownload(link,session);
  assert.throws(get,/unavailable/);
  toggle(email,true,payload);
  files.download.trashed=true;
  assert.throws(get,/unavailable/);
  files.download.trashed=false;
  const key='downloadMail:'+id;
  const setting=store.get(key);
  for(const bad of ['{',JSON.stringify({...JSON.parse(setting),owner:'other'}),
      JSON.stringify({...JSON.parse(setting),manager:gmail('other')})]){
    store.set(key,bad);
    assert.equal(editor.accessDetails(id).downloadMail,false);
    assert.equal(get().packet,payload.packet);
  }
  store.set(key,setting);
  const original=files.download.blob;
  files.download.blob={getDataAsString:()=>{editor.setDownloadMail(id,false);return original.getDataAsString();}};
  get();
  editor.setDownloadMail(id,true);
  files.download.blob={getDataAsString:()=>{toggle(email,false);return original.getDataAsString();}};
  assert.throws(get,/unavailable/);
  assert.equal(sent.length,0);
  toggle(email,true,payload);
  let attempts=0;
  viewer.MailApp.sendEmail=()=>{attempts++;throw Error('Mail quota exceeded');};
  assert.equal(get().packet,payload.packet);
  assert.equal(attempts,1);
  assert.equal(editor.accessDetails(id).downloadEvents[0].status,'sent');
});

test('expired downloads and stale owner actions cannot grant more access',()=>{
  const {editor,viewer,files,link,payload,toggle,open,store,permission}=downloadFixture();
  const grant=permission(email);
  const create=editor.Drive.Files.create;
  editor.Drive.Files.create=(meta,blob)=>{
    const created=create(meta,blob);
    editor.revokeView(id,grant);
    editor.grantView(id,email);
    return created;
  };
  assert.throws(()=>toggle(email,true,payload),/changed/);
  assert.equal(files.download.trashed,true);
  assert.equal(open(link).canDownload,false);
  editor.Drive.Files.create=create;
  toggle(email,true,payload);
  const deadline=Date.now()+600000;
  const track=JSON.parse(store.get('track:'+id));
  editor.updateSharing(id,link,track.epoch,true,deadline);
  const {session}=open(link);
  assert.equal(viewer.getDownload(link,session).packet,payload.packet);
  viewer.Date={now:()=>deadline+1};
  assert.throws(()=>viewer.getDownload(link,session),/sign in|denied/);
});

test('download requires live access before and after Drive reads, even with an open session',()=>{
  const {editor,viewer,files,link,payload,toggle,open,store}=downloadFixture();
  toggle(email,true,payload);
  const {session}=open(link);
  const get=()=>viewer.getDownload(link,session);
  for(const f of [files.download,files.sidecar]){
    f.trashed=true;
    assert.throws(get,/Download unavailable/);
    f.trashed=false;
  }
  files.download.appProperties.inkDownload=randomUUID();
  assert.throws(get,/Download unavailable/);
  files.download.appProperties.inkDownload=link;
  const member=store.get('user:'+manager);
  store.delete('user:'+manager);
  assert.throws(get,/Access denied/);
  store.set('user:'+manager,member);
  const original=files.download.blob;
  files.download.blob={getDataAsString:()=>{toggle(email,false);return original.getDataAsString();}};
  assert.throws(get,/Download unavailable/);
  assert.deepEqual(Array.from(editor.accessDetails(id).downloadEvents,e=>e.status),
    ['denied','denied','unavailable','unavailable','unavailable']);
  assert.equal(files.download.trashed,true);
  toggle(email,true,payload);
  const track=JSON.parse(store.get('track:'+id));
  editor.updateSharing(id,link,track.epoch,false,null);
  assert.throws(get,/Access denied/);
  editor.updateSharing(id,link,editor.accessDetails(id).tracking.epoch,true,null);
  assert.throws(get,/Access denied/);
  const next=open(link);
  assert.equal(next.canDownload,true);
  files[id].modifiedTime='v2';
  assert.ok(editor.accessDetails(id).tracking.invalid);
  assert.throws(()=>viewer.getDownload(link,next.session),/Access denied/);
  assert.equal(editor.stopPagePreview(id,link),true);
  assert.equal(files[track.download.file].trashed,true);
});

test('verified viewer sessions, bounded logs, owner-only report, revocation and cleanup',()=>{
  const {editor,viewer,sent,store,files,open,start}=setup();
  const link=make(editor);
  assert.equal(viewer.readPdf,undefined);
  assert.equal(viewer.accessDetails,undefined);
  assert.equal(viewer.createPagePreview,undefined);
  assert.equal(viewer.sendPageCode,undefined);
  assert.equal(viewer.confirmPageCode,undefined);
  assert.throws(()=>open(link,gmail('different')),/Access denied/);
  assert.throws(()=>viewer.beginGoogleSignIn(id+'.'+link),/full/);
  const redeem=start(link);
  const result=redeem();
  assert.equal(sent.length,0);
  assert.equal(result.email,email);
  assert.deepEqual(Object.keys(result).sort(),['canDownload','email','pages','session','until']);
  const {session}=result;
  assert.equal(viewer.getPage(link,session,2),'B'.repeat(120));
  assert.throws(()=>viewer.getPage(link,session,0),/Invalid/);
  assert.throws(()=>viewer.getPage(link,session,4),/Invalid/);
  assert.throws(()=>viewer.getPage(link,'bogus',1),/sign in/);
  assert.throws(redeem,/expired/);
  assert.throws(()=>viewer.pageDisplayed(link,'fake',1),/sign in/);
  for(const bad of [0,-1,1.5,'2',4]) assert.throws(()=>viewer.pageDisplayed(link,session,bad),/Invalid/);
  for(let i=0;i<90;i++) viewer.pageDisplayed(link,session,i%3+1);
  viewer.pageDisplayed(link,session,3);
  const events=editor.accessDetails(id).pageEvents;
  assert.equal(events.length,80);
  assert.deepEqual(Array.from(events.slice(0,3),e=>e.page),[3,2,1]);
  assert.equal(events[0].email,email);
  files[id].ownedByMe=false;
  for(const fn of ['accessDetails','clearPageActivity','clearDeniedActivity','stopPagePreview']) assert.throws(()=>editor[fn](id),/owner/);
  files[id].ownedByMe=true;
  editor.grantView(id,gmail('second'));
  editor.revokeView(id,editor.accessDetails(id).permissions[0].removable);
  assert.throws(()=>viewer.getPage(link,session,1),/invited/);
  editor.grantView(id,email);
  assert.throws(()=>viewer.getPage(link,session,1),/invited/);
  assert.throws(()=>viewer.pageDisplayed(link,session,1),/invited/);
  assert.equal(editor.stopPagePreview(id,link),true);
  assert.equal(files.sidecar.trashed,true);
  assert.ok(!files[id].trashed);
  assert.ok(store.has('pages:'+id));
  editor.clearPageActivity(id);
  assert.equal(editor.accessDetails(id).pageEvents.length,0);
});

test('denied sign-ins are owner-bound, recorded once, bounded and separate from displays',()=>{
  const {editor,viewer,start,open,store,files}=setup();
  const link=make(editor);
  const denied=()=>editor.accessDetails(id).deniedEvents;
  const pending=viewer.beginGoogleSignIn(link);
  assert.equal(viewer.finishGoogleSignIn(link,pending.flow,pending.verifier).pending,true);
  assert.throws(()=>open(randomUUID()),/Access denied/);
  assert.equal(denied().length,0);
  const attempt=start(link,gmail('different'));
  assert.throws(attempt,e=>/Access denied/.test(e.message) && !e.message.includes('viewer list'));
  assert.throws(attempt,/expired/);
  assert.equal(denied().length,1);
  const event=denied()[0];
  assert.deepEqual(Object.keys(event).sort(),['email','reason','time']);
  assert.equal(event.email,gmail('different'));
  assert.equal(event.reason,'Not on the viewer list');
  assert.ok(Number.isSafeInteger(event.time));
  assert.equal(editor.accessDetails(id).pageEvents.length,0);
  const {session}=open(link);
  viewer.pageDisplayed(link,session,1);
  assert.equal(denied().length,1);
  const epoch=editor.accessDetails(id).tracking.epoch;
  editor.updateSharing(id,link,epoch,false,null);
  assert.throws(()=>open(link),/Access denied/);
  assert.equal(denied()[0].reason,'Sharing disabled');
  assert.equal(denied()[1].email,gmail('different'));
  for(let i=0;i<45;i++) assert.throws(()=>open(link,gmail('guest'+i)),/Access denied/);
  assert.equal(denied().length,40);
  assert.equal(denied()[0].email,gmail('guest44'));
  assert.ok(!store.get('denied:'+id).includes(link));
  assert.equal(viewer.clearDeniedActivity,undefined);
  editor.stopPagePreview(id,link);
  assert.throws(()=>open(link),/Access denied/);
  assert.equal(denied()[0].email,gmail('guest44'));
  files[id].owners[0].permissionId='other';
  assert.equal(denied().length,0);
  editor.clearDeniedActivity(id);
  files[id].owners[0].permissionId='normal';
  assert.equal(denied().length,40);
  editor.clearDeniedActivity(id);
  assert.equal(denied().length,0);
  assert.equal(editor.accessDetails(id).pageEvents.length,1);
});

test('account mismatch, pending sign-in expiry, mismatched encrypted file and changed original fail closed',()=>{
  const {viewer,editor,identity,cache,files,login,open,store}=setup();
  const link=make(editor);
  const {flow,verifier}=viewer.beginGoogleSignIn(link);
  assert.equal(viewer.finishGoogleSignIn(link,flow,verifier).pending,true);
  login(gmail('other'));
  assert.equal(identity.confirmGoogle_(flow),'mismatch');
  assert.throws(()=>viewer.finishGoogleSignIn(link,flow,verifier),/expired/);
  login(email);
  assert.equal(identity.confirmGoogle_(flow),'ok');
  assert.equal(identity.confirmGoogle_(flow),'expired');
  assert.throws(()=>viewer.finishGoogleSignIn(link,flow,'bad'),/expired/);
  assert.throws(()=>viewer.finishGoogleSignIn(randomUUID(),flow,verifier),/expired/);
  cache.clear();
  assert.throws(()=>viewer.finishGoogleSignIn(link,flow,verifier),/expired/);
  const {session}=open(link);
  login(gmail('other'));
  assert.throws(()=>viewer.getPage(link,session,1),/sign in/);
  login(email);
  files.sidecar.appProperties={};
  assert.throws(()=>viewer.getPage(link,session,1),/unavailable/);
  files[id].modifiedTime='v2';
  assert.equal(editor.accessDetails(id).tracking.active,false);
  assert.equal(JSON.parse(store.get('track:'+id)).expires,0);
  assert.throws(()=>viewer.getPage(link,session,1),/invited/);
  assert.equal(editor.stopPagePreview(id,link),false);
  assert.ok(!files.sidecar.trashed);
});

test('watermark editor and preview personalize both page orientations without changing the shared file',async t=>{
  const {editor,viewer,files,identity,login}=setup();
  const pdf=await PDFDocument.create();
  for (const size of [[400,550],[550,400]]) pdf.addPage(size).drawText('Sample document',{x:25,y:size[1]-50});
  files[id].blob=editor.Utilities.newBlob(await pdf.save());
  files[id].size=files[id].blob.getBytes().length;
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome'});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:375,height:800}});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.exposeFunction('server',(path,name,args)=>(path.endsWith('Tracked.html')?viewer:editor)[name](...args));
  await page.addInitScript(()=>{
    window.open=url=>{window.authUrl=url;};
    const runner=(ok,fail)=>new Proxy({withSuccessHandler:fn=>runner(fn,fail),withFailureHandler:fn=>runner(ok,fn)},
      {get:(o,k)=>o[k]||((...args)=>window.server(location.pathname,k,args).then(ok,fail))});
    window.google={script:{run:runner(),url:{getLocation:cb=>cb({parameter:{},hash:location.hash.slice(1)})}}};
    window.drawn=[];
    const fill=CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText=function(...args){
      if(this.canvas.id==='sheet') window.drawn.push([args[0],this.globalAlpha,this.canvas.hidden]);
      return fill.apply(this,args);
    };
  });
  const manage=async()=>{
    await page.goto(pathToFileURL('tmp/member/Index.html').href);
    await page.click('#myFiles');
    await page.locator('#files').getByRole('button',{name:'Share & activity',exact:true}).click();
    await page.click('#watermarkBox summary');
  };
  await manage();
  assert.equal(await page.isChecked('#markEnabled'),false);
  await page.click('#startTrack');
  await page.waitForSelector('#trackLink');
  const url=await page.inputValue('#trackLink');
  const snapshot=files.sidecar.blob.getDataAsString();
  const show=async address=>{
    login(address);
    await page.goto(pathToFileURL('tracked/Tracked.html').href+url.slice(url.indexOf('#')));
    assert.match(await page.innerText('#watermarkNotice'),/Gmail address and sign-in time/);
    await page.click('#googleSignIn');
    const auth=new URL(await page.evaluate(()=>window.authUrl));
    assert.equal(identity.confirmGoogle_(auth.searchParams.get('flow')),'ok');
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.waitForSelector('#sheet');
    return page.evaluate(()=>window.drawn);
  };
  assert.deepEqual(await show(email),[]);
  const pixels=()=>page.locator('#sheet').evaluate(el=>el.toDataURL());
  const plain=await pixels();
  await manage();
  await page.check('#markEnabled');
  assert.equal(await page.innerText('#watermarkState'),'Unsaved');
  assert.equal(await page.inputValue('#markText'),'CONFIDENTIAL');
  assert.equal(await page.inputValue('#markOpacity'),'12');
  assert.equal(await page.inputValue('#markPlacement'),'repeat');
  assert.ok(!await page.isChecked('#markTime'));
  await page.check('#markTime');
  await page.locator('#watermarkBox').scrollIntoViewIfNeeded();
  assert.ok(await page.locator('#cloud').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.screenshot({path:'tmp/watermark-settings.png'});
  await page.click('#saveMark');
  await page.locator('#watermarkState').filter({hasText:'On'}).waitFor();
  const first=await show(email);
  assert.ok(first.filter(([text])=>text===email).length>1);
  assert.ok(first.every(([,alpha,hidden])=>Math.abs(alpha-0.12)<0.001 && hidden));
  const stamp=first.find(([text])=>text.endsWith(' UTC'))[0];
  assert.ok((await pixels())!==plain);
  await page.screenshot({path:'tmp/watermark-page.png'});
  await page.click('#zoom');
  await page.click('#next');
  await page.waitForSelector('#sheet[aria-label="PDF page 2"]');
  const next=await page.evaluate(n=>window.drawn.slice(n),first.length);
  assert.ok(next.some(([text])=>text===email) && next.some(([text])=>text===stamp));
  const second=gmail('secondperson');
  editor.grantView(id,second);
  await manage();
  assert.ok(await page.isChecked('#markEnabled'));
  await page.fill('#markText','Internal review');
  await page.selectOption('#markPlacement','center');
  await page.selectOption('#markOpacity','30');
  await page.uncheck('#markTime');
  await page.click('#saveMark');
  await page.locator('#markStatus').filter({hasText:'Watermark saved'}).waitFor();
  const marks=await show(second);
  assert.deepEqual(marks.map(([text])=>text),['Internal review',second]);
  assert.ok(Math.abs(marks[0][1]-0.3)<0.001);
  await manage();
  await page.uncheck('#markEnabled');
  await page.click('#cancelMark');
  assert.ok(await page.isChecked('#markEnabled'));
  await page.uncheck('#markEnabled');
  await page.click('#saveMark');
  await page.locator('#watermarkState').filter({hasText:'Off'}).waitFor();
  assert.deepEqual(await show(email),[]);
  assert.ok((await pixels())===plain);
  assert.equal(editor.accessDetails(id).tracking.url,url);
  assert.equal(files.sidecar.blob.getDataAsString(),snapshot);
  assert.deepEqual(errors,[]);
});

// The only persistent link is the fixed public source URL in About. No
// document URL, referrer or preview parameters may appear in that link.
async function checkViewerLinks(page){
  assert.deepEqual(await page.locator('a').evaluateAll(links=>links.map(a=>[
    a.closest('#aboutPanel #githubRelease')?.id,a.href,a.target,a.rel,a.referrerPolicy
  ])),[['githubRelease','https://github.com/tranvohuy/HuyStamp','_blank','noopener noreferrer','no-referrer']]);
  assert.equal(await page.locator('img,iframe,object,embed,[download]').count(),0);
}

test('owner enables PDF download, viewer skips page 2 and owner sees only displayed pages',async t=>{
  const {editor,viewer,files,identity,sent,open,login}=setup();
  const pdf=await PDFDocument.create();
  for(let i=1;i<=3;i++) pdf.addPage([400,550]).drawText('Page '+i,{x:30,y:490});
  files[id].blob=editor.Utilities.newBlob(await pdf.save());
  files[id].size=files[id].blob.getBytes().length;
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome'});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:960,height:820}});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.exposeFunction('server',(path,name,args)=>(path.endsWith('Tracked.html')?viewer:editor)[name](...args));
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copied=value;}}});
    const runner=(ok,fail)=>new Proxy({withSuccessHandler:fn=>runner(fn,fail),withFailureHandler:fn=>runner(ok,fn)},
      {get:(o,k)=>o[k]||((...args)=>window.server(location.pathname,k,args).then(ok,fail))});
    window.google={script:{run:runner(),url:{getLocation:cb=>cb({parameter:Object.fromEntries(new URLSearchParams(location.search)),hash:location.hash.slice(1)})}}};
  });
  const manage=async()=>{
    await page.goto(pathToFileURL('tmp/member/Index.html').href);
    await page.click('#myFiles');
    await page.waitForSelector('#files .fileRow');
    await page.click('#refreshFiles');
    await page.waitForSelector('#files .fileRow');
    await page.click('#checkArchives');
    await page.locator('#archiveSummary').filter({hasText:'No older activity'}).waitFor();
    assert.ok(await page.evaluate(()=>document.getElementById('cloud').scrollWidth<=document.getElementById('cloud').clientWidth));
    assert.doesNotMatch(await page.innerText('#files'),/Invalid Date/);
    await page.screenshot({path:'tmp/files-activity.png'});
    await page.locator('#files').getByRole('button',{name:'Share & activity',exact:true}).click();
  };
  await manage();
  assert.equal(await page.isChecked('#useExpiry'),false);
  const alerts=page.getByRole('checkbox',{name:'Email me when someone downloads this PDF'});
  assert.equal(await alerts.isChecked(),false);
  await alerts.check();
  await page.getByText('Download emails are on.').waitFor();
  await page.click('#startTrack');
  await page.waitForSelector('#trackLink');
  const link=await page.inputValue('#trackLink');
  assert.ok(link.includes('/'+installation.INKSTAMP_VIEWER_ID+'/exec#'));
  assert.equal(await page.textContent('#relayEmail'),installation.INKSTAMP_OWNER_EMAIL);
  assert.match(link,/#[-0-9a-f]{36}\.[0-9a-f]{64}$/);
  assert.ok(!link.includes(id) && !link.includes('sidecar') && !link.includes('?'));
  assert.ok(!files.sidecar.blob.getBytes().includes('/9j/'));
  await manage();
  await page.waitForSelector('#trackLink');
  assert.equal(await page.inputValue('#trackLink'),link);
  assert.ok(await alerts.isChecked());
  await page.getByRole('button',{name:'Copy link',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.copied),link);
  assert.match(await page.innerText('#expires'),/No expiration/);
  await page.click('#editExpiry');
  await page.check('#useExpiry');
  const deadline = '2040-06-12T13:30';
  await page.fill('#expiresAt',deadline);
  await page.click('#saveLink');
  await page.getByText(/Sharing updated/).waitFor();
  assert.equal(editor.accessDetails(id).tracking.expires,new Date(deadline).getTime());
  await page.click('#editExpiry');
  await page.uncheck('#useExpiry');
  await page.click('#saveLink');
  await page.locator('#expires').filter({hasText:'No expiration'}).waitFor();
  page.once('dialog',dialog=>dialog.accept());
  await page.click('#disableShare');
  await page.getByRole('button',{name:'Enable sharing'}).click();
  await page.getByText('Sharing enabled',{exact:true}).waitFor();
  assert.equal(await page.inputValue('#trackLink'),link);
  const enable=page.getByRole('button',{name:'Enable download',exact:true});
  page.once('dialog',dialog=>dialog.dismiss());
  await enable.click();
  assert.equal(files.download,undefined);
  page.once('dialog',dialog=>dialog.accept());
  await enable.click();
  await page.getByRole('button',{name:'Disable download',exact:true}).waitFor();
  assert.equal(await page.inputValue('#trackLink'),link);
  assert.ok(!files.download.blob.getDataAsString().includes(files[id].blob.getBytes().toString('base64')));
  await page.goto(pathToFileURL('tracked/Tracked.html').href+link.slice(link.indexOf('#')));
  assert.ok(await page.isHidden('#downloadPdf'));
  await page.click('#helpButton');
  assert.equal(await page.getAttribute('#viewTab','aria-selected'),'true');
  await page.click('#showAccessGuide');
  assert.equal(await page.innerText('#guideAction'),'Return to Google sign-in');
  await page.click('#guideAction');
  assert.equal(await page.locator('#gate input').count(),0);
  const consent=page.locator('#gate small');
  assert.equal(await consent.innerText(),
    'By continuing, you agree to share your Gmail address with the app owner. '+
    'HuyStamp records the time and reason for denied access, and which pages you display for at least one second and when. '+
    'The PDF owner can see your Gmail address, the time of each download request and whether it was sent, denied or unavailable. '+
    'The owner can also receive email alerts for sent downloads. '+
    'Older activity may be saved in the owner’s Google Drive.');
  const emphasis=consent.locator('strong');
  assert.equal(await emphasis.innerText(),'your Gmail address');
  assert.ok(await emphasis.evaluate(el=>Number(getComputedStyle(el).fontWeight)>=700));
  await page.evaluate(()=>{window.open=url=>{window.opened=url;};});
  await page.getByRole('button',{name:'Continue with Google'}).click();
  const authUrl=new URL(await page.evaluate(()=>window.opened));
  assert.equal(authUrl.hash,'');
  assert.equal([...authUrl.searchParams.keys()].join(','),'flow');
  assert.equal(identity.confirmGoogle_(authUrl.searchParams.get('flow')),'ok');
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  assert.equal(sent.length,0);
  await page.waitForSelector('#sheet');
  await checkViewerLinks(page);
  assert.equal(await page.locator('canvas').count(),1);
  assert.ok(!(await page.content()).includes('drive.google.com'));
  await page.click('#helpButton');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.getAttribute('#signTab','aria-selected'),'true');
  await page.click('#aboutTab');
  assert.ok(await page.isVisible('#aboutPanel'));
  assert.equal(await page.inputValue('#page'),'1');
  await page.waitForTimeout(1150);
  assert.equal(editor.accessDetails(id).pageEvents.length,0);
  await page.keyboard.press('Escape');
  await page.screenshot({path:'tmp/tracked.png'});
  await page.waitForTimeout(1350);
  await page.click('#next');
  await page.click('#next');
  await page.waitForTimeout(1350);
  assert.deepEqual(Array.from(editor.accessDetails(id).pageEvents,e=>e.page),[3,1]);
  await page.setViewportSize({width:375,height:740});
  const fitsPhone=button=>button.evaluate(el=>{
    const rect=el.getBoundingClientRect();
    return rect.width>0 && rect.left>=0 && rect.right<=innerWidth && el.scrollWidth<=el.clientWidth;
  });
  assert.ok(await fitsPhone(page.locator('#ask')));
  assert.ok(await fitsPhone(page.locator('#downloadPdf')));
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#downloadPdf')]);
  assert.equal(download.suggestedFilename(),files[id].name);
  assert.equal(sent.length,1);
  assert.equal(sent.shift().to,manager);
  assert.deepEqual(readFileSync(await download.path()),files[id].blob.getBytes());
  await checkViewerLinks(page);
  await page.screenshot({path:'tmp/member-request-phone.png'});
  await page.click('#helpButton');
  await page.click('#accessTab');
  const label='Request to become Member of HuyStamp';
  assert.equal(await page.innerText('#ask'),label);
  assert.equal(await page.innerText('#guideAction'),label);
  assert.ok(await fitsPhone(page.locator('#guideAction')));
  assert.equal(sent.length,0);
  page.once('dialog',dialog=>dialog.dismiss());
  await page.click('#guideAction');
  assert.equal(sent.length,0);
  await page.click('#helpButton');
  await page.click('#accessTab');
  page.once('dialog',dialog=>dialog.accept());
  await page.click('#guideAction');
  await page.locator('#ask').filter({hasText:'Membership request submitted'}).waitFor();
  assert.equal(sent.length,1);
  await page.click('#helpButton');
  await page.click('#accessTab');
  assert.ok(await page.isVisible('#guidePending'));
  assert.ok(await page.isHidden('#guideAction'));
  await page.click('#guideClose');
  await manage();
  await page.waitForSelector('#copyTrack');
  assert.equal(await page.inputValue('#trackLink'),link);
  await page.screenshot({path:'tmp/permanent-phone.png'});
  await page.getByRole('button',{name:'Disable download',exact:true}).click();
  await enable.waitFor();
  assert.equal(files.download.trashed,true);
  assert.equal(await page.inputValue('#trackLink'),link);
  await page.click('#editExpiry');
  await page.check('#useExpiry');
  assert.ok(await page.evaluate(()=>document.getElementById('cloud').scrollWidth<=document.getElementById('cloud').clientWidth));
  await page.click('#cancelExpiry');
  await page.getByText(email+' · Pages 1, 3').click();
  await page.locator('#pageEvents').scrollIntoViewIfNeeded();
  await page.screenshot({path:'tmp/page-activity.png'});
  assert.ok(await alerts.isChecked());
  await page.locator('#downloadMailBox').scrollIntoViewIfNeeded();
  await page.screenshot({path:'tmp/download-email-phone.png'});
  assert.ok(await page.locator('#downloadMailBox').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await alerts.uncheck();
  await page.getByText('Download emails are off.').waitFor();
  assert.equal(editor.accessDetails(id).downloadMail,false);
  const report=page.locator('#downloadEvents');
  assert.match(await report.innerText(),/1 sent · 0 denied/);
  const token=link.split('#')[1].split('.')[0];
  assert.throws(()=>viewer.getDownload(token,open(token).session),/unavailable/);
  await page.click('#refreshDownloads');
  await report.getByText('1 sent · 1 denied').click();
  assert.equal(await report.locator('details small').count(),2);
  assert.match(await report.innerText(),/Denied · [^\n]+[\s\S]+Sent · /);
  assert.doesNotMatch(await report.innerText(),/Invalid Date/);
  assert.ok(await report.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await report.scrollIntoViewIfNeeded();
  await page.screenshot({path:'tmp/download-history-phone.png'});
  page.once('dialog',dialog=>dialog.accept());
  await page.click('#clearDownloads');
  await report.getByText('No recent download requests.').waitFor();
  assert.equal(editor.accessDetails(id).downloadEvents.length,0);
  const outsider=gmail('uninvited');
  assert.throws(()=>open(link.split('#')[1].split('.')[0],outsider),/Access denied/);
  await page.click('#refreshDenied');
  await page.locator('#deniedEvents').filter({hasText:outsider}).waitFor();
  assert.match(await page.innerText('#deniedEvents'),/Not on the viewer list/);
  await page.locator('#clearDenied').scrollIntoViewIfNeeded();
  await page.screenshot({path:'tmp/denied-phone.png'});
  page.once('dialog',dialog=>dialog.accept());
  await page.click('#clearDenied');
  await page.locator('#deniedEvents').filter({hasText:'No denied attempts recorded'}).waitFor();
  assert.equal(editor.accessDetails(id).pageEvents.length,2);
  // Even on the same device and URL, a fresh sign-in after disabling returns to preview only.
  login(email);
  await page.goto(pathToFileURL('tracked/Tracked.html').href+link.slice(link.indexOf('#')));
  await page.evaluate(()=>{window.open=url=>{window.opened=url;};});
  await page.click('#googleSignIn');
  const again=new URL(await page.evaluate(()=>window.opened));
  assert.equal(identity.confirmGoogle_(again.searchParams.get('flow')),'ok');
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.waitForSelector('#sheet');
  assert.ok(await page.isHidden('#downloadPdf'));
  await checkViewerLinks(page);
  // Exercise the complete request and review flow on a phone, including the emailed deep link.
  await manage();
  await page.waitForSelector('#copyTrack');
  assert.equal(await page.isChecked('#enableViewRequests'),false);
  await page.check('#enableViewRequests');
  await page.waitForSelector('#viewInbox');
  const signInAs=async address=>{
    login(address);
    await page.goto(pathToFileURL('tracked/Tracked.html').href+link.slice(link.indexOf('#')));
    await page.evaluate(()=>{window.open=url=>{window.opened=url;};});
    await page.click('#googleSignIn');
    const url=new URL(await page.evaluate(()=>window.opened));
    assert.equal(identity.confirmGoogle_(url.searchParams.get('flow')),'ok');
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  };
  await signInAs(outsider);
  await page.waitForSelector('#requestView');
  assert.ok(await page.isHidden('#sheet'));
  assert.ok(await page.isHidden('#downloadPdf'));
  assert.ok(!((await page.innerText('body')).includes(files[id].name)));
  await page.screenshot({path:'tmp/request-view-phone.png'});
  await page.click('#requestView');
  await page.locator('#requestResult').filter({hasText:'Request pending'}).waitFor();
  const route=sent.at(-1).body.split('?viewRequest=')[1].split('\n')[0];
  await page.goto(pathToFileURL('tmp/member/Index.html').href+'?viewRequest='+route);
  await page.waitForSelector('#pendingViews .reviewing');
  assert.equal(await page.textContent('#savedName'),files[id].name);
  assert.ok((await page.innerText('#pendingViews')).includes(outsider));
  assert.ok(await page.locator('#cloud').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.screenshot({path:'tmp/review-view-phone.png'});
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Approve',exact:true}).click();
  await page.locator('#people').filter({hasText:outsider}).waitFor();
  await page.uncheck('#enableViewRequests');
  await page.waitForSelector('#viewInbox',{state:'hidden'});
  await signInAs(outsider);
  await page.waitForSelector('#sheet');
  assert.ok(await page.isHidden('#downloadPdf'));
  await page.goto('about:blank');
  await signInAs(gmail('another'));
  await page.locator('#error').filter({hasText:'Access denied'}).waitFor();
  assert.ok(await page.isHidden('#requestView'));
  assert.deepEqual(errors,[]);
});

test('only viewer operations are public and no Drive error details reach a reader',()=>{
  const {editor,viewer,files,open,store}=setup();
  const publicNames=Object.keys(viewer).filter(k=>typeof viewer[k]==='function'&&!k.endsWith('_')).sort();
  assert.deepEqual(publicNames,['beginGoogleSignIn','checkViewerSession','doGet','finishGoogleSignIn','getDownload','getPage','pageDisplayed','requestAccess','requestView']);
  const link=make(editor);
  const {session}=open(link);
  const get=viewer.Drive.Files.get;
  viewer.Drive.Files.get=()=>{throw Error('Drive file '+id+' private location sidecar');};
  assert.throws(()=>viewer.getPage(link,session,1),e=>e.message==='Preview unavailable. Ask the owner for a new invitation.');
  viewer.Drive.Files.get=get;
  const normal=store.get('user:'+manager);
  store.delete('user:'+manager);
  assert.throws(()=>viewer.getPage(link,session,1),/invited/);
  store.set('user:'+manager,normal);
  const sidecar=files.sidecar.blob;
  files.sidecar.blob={getDataAsString:()=>{
    editor.revokeView(id,editor.accessDetails(id).permissions[0].removable);
    return sidecar.getDataAsString();
  }};
  assert.throws(()=>viewer.getPage(link,session,1),/invited/);
});

test('expired previews and previous invitation sessions cannot be used to open a page',()=>{
  const {editor,viewer,store,open}=setup();
  const link=make(editor);
  const {session}=open(link);
  const live=JSON.parse(store.get('track:'+id));
  store.set('track:'+id,JSON.stringify({...live,expires:Date.now()-1}));
  assert.throws(()=>viewer.getPage(link,session,1),/invited/);
  store.set('track:'+id,JSON.stringify({...live,version:1}));
  assert.throws(()=>viewer.getPage(link,session,1),/invited/);
  assert.throws(()=>viewer.getPage(id+'.'+link,session,1),/sign in/);
});

test('permanent link survives viewer, expiration and sharing changes without restoring old sessions',()=>{
  const {editor,viewer,store,start,open,login,sent,files}=setup();
  const link=make(editor);
  const details=()=>editor.accessDetails(id).tracking;
  const url=details().url;
  assert.ok(url.endsWith('#'+link+'.'+secret));
  assert.ok(![...store.values()].join('').includes(secret));
  assert.ok(!files.sidecar.blob.getDataAsString().includes(secret));
  assert.equal(files.recovery.shared,false);
  assert.equal(details().expires,null);
  assert.equal(viewer.updateSharing,undefined);
  assert.throws(()=>make(editor),/Refresh/);
  const signIn=address=>open(link,address);
  const settings=(on,expires)=>editor.updateSharing(id,link,details().epoch,on,expires).tracking;
  const first=signIn(email);
  assert.ok(first.until>Date.now() && first.until<=Date.now()+7200000);
  const other=gmail('second');
  editor.grantView(id,other);
  const second=signIn(other);
  assert.equal(details().url,url);
  editor.revokeView(id,editor.accessDetails(id).permissions[0].removable);
  assert.throws(()=>viewer.getPage(link,first.session,1),/sign in/);
  assert.equal(viewer.getPage(link,second.session,1),packets[0]);
  editor.revokeView(id,editor.accessDetails(id).permissions[0].removable);
  assert.equal(details().active,false);
  assert.equal(details().url,url);
  editor.grantView(id,email);
  assert.equal(details().active,true);
  assert.equal(details().url,url);
  login(email);
  assert.throws(()=>viewer.getPage(link,first.session,1),/invited/);
  const current=signIn(email);
  const pending=start(link);
  const epoch=details().epoch;
  assert.equal(settings(false,null).active,false);
  assert.throws(()=>editor.updateSharing(id,link,epoch,true,null),/changed/);
  assert.throws(()=>viewer.getPage(link,current.session,1),/invited/);
  assert.throws(()=>open(link),/invited/);
  assert.equal(sent.length,0);
  for (const bad of [0,-1,Date.now()-1,'never',NaN,Infinity,undefined]) {
    assert.throws(()=>settings(true,bad),/expiration/);
  }
  const expires=Date.now()+300000;
  assert.equal(settings(true,expires).url,url);
  assert.throws(pending,/expired/);
  assert.throws(()=>viewer.getPage(link,current.session,1),/invited/);
  assert.equal(signIn(email).until,expires);
  assert.equal(settings(true,null).url,url);
  assert.ok(signIn(email).until>expires);
  assert.equal(editor.stopPagePreview(id,link),true);
  assert.ok(files.recovery.trashed && files.sidecar.trashed);
  assert.equal(editor.accessDetails(id).permissions.length,1);
});

test('a shared, missing or mismatched recovery file cannot supply a link or block revocation',()=>{
  const {editor,files}=setup();
  const link=make(editor);
  const valid=files.recovery;
  for (const change of [{trashed:true},{ownedByMe:false},{shared:true},{appProperties:{}},
    {blob:{getDataAsString:()=>JSON.stringify({token:'incorrect',secret})}}]) {
    files.recovery={...valid,...change};
    assert.equal(editor.accessDetails(id).tracking.url,'');
  }
  delete files.recovery;
  const track=editor.accessDetails(id).tracking;
  assert.equal(track.url,'');
  assert.equal(editor.updateSharing(id,link,track.epoch,false,null).tracking.active,false);
  files.recovery=valid;
  assert.ok(editor.accessDetails(id).tracking.url);
});

test('older links retain their deadline until a confirmed one-time replacement succeeds',()=>{
  const {editor,viewer,store,files,open,start}=setup();
  const old=randomUUID(),expires=Date.now()+500000;
  const share=JSON.parse(store.get('share:'+id));
  const legacy={version:2,manager,owner:share.owner,token:old,file:'legacy',pages:1,modified:'v1',share:share.token,expires};
  files.legacy={...files[id],mimeType:'application/octet-stream',appProperties:{inkPreview:old}};
  store.set('track:'+id,JSON.stringify(legacy));
  store.set('preview:'+old,id);
  const tracking=()=>editor.accessDetails(id).tracking;
  assert.equal(tracking().legacy,true);
  assert.equal(tracking().expires,expires);
  const visit=open(old);
  assert.equal(visit.until,expires);
  viewer.pageDisplayed(old,visit.session,1);
  assert.throws(()=>make(editor,null,randomUUID()),/Refresh/);
  const create=editor.Drive.Files.create;
  editor.Drive.Files.create=(meta,blob)=>{
    const file=create(meta,blob);
    if (meta.appProperties.inkLink) file.shared=true;
    return file;
  };
  assert.throws(()=>make(editor,null,old),/private/);
  assert.equal(tracking().token,old);
  assert.ok(!files.legacy.trashed);
  assert.ok(files.sidecar.trashed && files.recovery.trashed);
  editor.Drive.Files.create=create;
  const link=make(editor,null,old);
  assert.notEqual(link,old);
  assert.equal(tracking().expires,null);
  assert.equal(tracking().active,true);
  assert.equal(editor.accessDetails(id).pageEvents.length,1);
  assert.equal(files.legacy.trashed,true);
  assert.throws(()=>editor.stopPagePreview(id,old),/changed/);
  assert.throws(()=>viewer.getPage(old,visit.session,1),/invited/);
  assert.equal(store.has('preview:'+old),false);
});

test('expiration is enforced at session creation, renewal and page load even without an owner refresh',()=>{
  const {editor,viewer,identity,store,open}=setup();
  const expiry=Date.now()+600000;
  const link=make(editor,expiry);
  const session=open(link);
  assert.equal(session.until,expiry);
  const before=editor.accessDetails(id).tracking;
  viewer.Date={now:()=>expiry+1};
  assert.throws(()=>viewer.getPage(link,session.session,1),/sign in/);
  assert.throws(()=>viewer.active_(link,email),/invited/);
  identity.Date=editor.Date=viewer.Date;
  assert.throws(()=>open(link),/Access denied/);
  assert.equal(editor.accessDetails(id).deniedEvents[0].reason,'Link expired');
  assert.equal(editor.accessDetails(id).tracking.active,false);
  const after=editor.updateSharing(id,link,before.epoch,true,null);
  assert.equal(after.tracking.url,before.url);
  assert.equal(after.tracking.active,true);
  assert.throws(()=>viewer.getPage(link,session.session,1),/sign in/);
  assert.ok(open(link).until>expiry);
  assert.ok(!store.get('track:'+id).includes(secret));
});

test('Gmail is taken from Google only and old email-code sessions cannot be reused',()=>{
  const {editor,viewer,identity,cache,store,login}=setup();
  const link=make(editor);
  const spoof='reader@example.com';
  const legacy=randomUUID();
  cache.set('visit:'+legacy,JSON.stringify({link,email,until:Date.now()+100000,grant:JSON.parse(store.get('share:'+id)).grants[email]}));
  assert.throws(()=>viewer.getPage(link,legacy,1),/sign in/);
  for (const address of [spoof,'',email+'.invalid']) {
    login(address);
    const {flow,verifier}=viewer.beginGoogleSignIn(link);
    assert.equal(identity.confirmGoogle_(flow),'gmail');
    assert.throws(()=>viewer.finishGoogleSignIn(link,flow,verifier,email),/Gmail/);
  }
  const denials=editor.accessDetails(id).deniedEvents;
  assert.equal(denials.length,3);
  assert.ok(denials.every(e=>e.email==='' && e.reason==='Gmail account required'));
  login(email);
  const challenge=viewer.beginGoogleSignIn(link);
  identity.Session.getEffectiveUser=()=>({getEmail:()=>manager});
  assert.equal(identity.confirmGoogle_(challenge.flow),'gmail');
  viewer.Session.getTemporaryActiveUserKey=()=> '';
  assert.throws(()=>viewer.beginGoogleSignIn(link),/Sign in/);
});

test('encrypted page window avoids repeat blob reads, handles eviction and checks live version, ownership and revocation',()=>{
  const {editor,viewer,open,files,store}=setup();
  const pages=[packets[0],'C'.repeat(216000),packets[2]];
  const link=editor.createPagePreview(id,'v1',pages,secret,null,null).url.split('#')[1].split('.')[0];
  const {session}=open(link);
  files.sidecar.version='1';
  const entries=new Map();
  const userCache={
    putAll(data,ttl){
      assert.equal(ttl,180);
      for(const [key,value] of Object.entries(data)){
        assert.ok(value.length<=90002);
        entries.set(key,value);
      }
    },
    get:k=>entries.get(k),getAll:keys=>Object.fromEntries(keys.map(k=>[k,entries.get(k)]))
  };
  viewer.CacheService.getUserCache=()=>userCache;
  const original=viewer.DriveApp.getFileById;
  let reads=0;
  viewer.DriveApp.getFileById=k=>{reads++;return original(k);};
  const page=n=>viewer.getPage(link,session,n);
  assert.equal(page(1),pages[0]);
  assert.equal(page(2),pages[1]);
  assert.equal(page(3),pages[2]);
  assert.equal(reads,1);
  assert.equal(entries.size,5);
  assert.ok(!JSON.stringify([...entries]).includes(secret));
  entries.delete('preview-v1:'+link+':1:1:1');
  assert.equal(page(2),pages[1]);
  assert.equal(reads,2);
  files.sidecar.version='2';
  files.sidecar.blob=editor.Utilities.newBlob(JSON.stringify(packets));
  assert.equal(page(2),packets[1]);
  assert.equal(reads,3);
  files.sidecar.trashed=true;
  assert.throws(()=>page(2),/unavailable/);
  files.sidecar.trashed=false;
  files.sidecar.owners=[{permissionId:'different'}];
  assert.throws(()=>page(2),/unavailable/);
  files.sidecar.owners=files[id].owners;
  const get=userCache.get;
  userCache.get=k=>{
    store.delete('share:'+id);
    return get(k);
  };
  assert.throws(()=>page(2),/Access denied/);
  assert.equal(reads,3);
});

test('only the current PDF owner archives older events, with concurrent writes preserved and secrets excluded',()=>{
  const {editor,viewer,files,store,open,login}=setup();
  assert.equal(viewer.archiveActivity,undefined);
  const link=make(editor);
  const {session}=open(link);
  for(let i=0;i<42;i++) viewer.pageDisplayed(link,session,1+i%3);
  for(let i=0;i<20;i++) assert.throws(()=>open(link,gmail('other'+i)),/Access denied/);
  login(email);
  const history=JSON.parse(store.get('pdf:'+id));
  history.events.push({...history.events[0],time:'2020-01-01T00:00:00.000Z',extra:secret});
  store.set('pdf:'+id,JSON.stringify(history));
  const unrelated='pages:anotherFile001';
  const otherLog=JSON.stringify({owner:'different',events:[{time:1,email:gmail('private')}]});
  store.set(unrelated,otherLog);
  const archives=()=>Object.values(files).filter(x=>x.appProperties?.inkActivity);
  const update=editor.Drive.Files.update;
  editor.Drive.Files.update=(meta,key,blob,opts)=>{
    if(blob) viewer.pageDisplayed(link,session,2);
    return update(meta,key,blob,opts);
  };
  assert.equal(editor.archiveActivity().saved,1);
  assert.equal(archives().length,1);
  const [archive]=archives();
  assert.equal(archive.shared,false);
  assert.equal(archive.parents[0],'root');
  const raw=archive.blob.getDataAsString();
  for(const sensitive of [secret,link,session,id,gmail('private'),'https://']) assert.ok(!raw.includes(sensitive));
  const data=JSON.parse(raw);
  assert.equal(data.pages.length,22);
  assert.equal(data.denied.length,10);
  assert.equal(data.sharing.length,1);
  assert.equal(data.pdf,files[id].name);
  const details=editor.accessDetails(id);
  assert.equal(details.pageEvents.length,21);
  assert.equal(details.deniedEvents.length,10);
  assert.equal(details.events.length,1);
  assert.equal(store.get(unrelated),otherLog);
  assert.equal(editor.archiveActivity().saved,0);
  assert.equal(archives().length,1);
});

test('archive rejects shared destinations, changed ownership, upload errors and unauthorized callers without trimming',()=>{
  const {editor,files,store}=setup();
  const log=JSON.stringify({owner:'normal',events:[{time:1,email,page:1}]});
  store.set('pages:'+id,log);
  files[id].ownedByMe=false;
  assert.equal(editor.archiveActivity().failed,1);
  files[id].ownedByMe=true;
  const create=editor.Drive.Files.create;
  editor.Drive.Files.create=(meta,blob)=>Object.assign(create(meta,blob),{shared:true});
  assert.equal(editor.archiveActivity().failed,1);
  assert.equal(files.sidecar.blob.getDataAsString(),'{}');
  assert.equal(files.sidecar.trashed,true);
  editor.Drive.Files.create=create;
  editor.Drive.Files.update=()=>{throw Error('private file details');};
  assert.equal(editor.accessDetails(id,true).archiveStatus,'failed');
  assert.equal(store.get('pages:'+id),log);
  store.delete('user:'+manager);
  assert.throws(()=>editor.archiveActivity(),/approved/);
});

test('private saved list cache separates accounts, refresh, searches and revoked memberships',()=>{
  const {editor,store}=setup();
  let data=null,calls=0;
  editor.CacheService.getUserCache=()=>({
    get:()=>data,put:(key,value,ttl)=>{assert.equal(ttl,30);data=value;},remove:()=>{data=null;}
  });
  const list=editor.Drive.Files.list;
  editor.Drive.Files.list=options=>{calls++;return list(options);};
  const saved=()=>editor.listPdfs('','',true);
  assert.equal(saved().account,manager);
  assert.equal(saved().cached,true);
  assert.equal(calls,1);
  data=JSON.stringify({account:gmail('different'),files:[{name:'another account'}]});
  assert.equal(saved().files[0].name,'Invoice.pdf');
  editor.listPdfs('','',true,true);
  editor.listPdfs('Invoice','',true);
  editor.listPdfs('','',false);
  assert.equal(calls,5);
  editor.savePdf('Copy',Buffer.from('%PDF-1.7').toString('base64'));
  assert.equal(data,null);
  saved();
  store.delete('user:'+manager);
  assert.throws(saved,/approved/);
});

test('bounded archive checks continue past deleted PDFs and never transfer activity to a new owner',()=>{
  const {editor,store,files}=setup();
  let cursor;
  editor.CacheService.getUserCache=()=>({get:()=>cursor,put:(_,value)=>{cursor=value;}});
  const old=JSON.stringify({owner:'normal',events:[{time:1,email,page:1}]});
  for(let i=0;i<8;i++) store.set('pages:missingFile'+i,old);
  store.set('pages:'+id,old);
  const first=editor.archiveActivity();
  assert.equal(first.failed,8);
  assert.equal(first.more,true);
  assert.equal(editor.archiveActivity().saved,1);
  assert.ok(!store.has('pages:'+id));
  store.set('pages:'+id,old);
  files[id].owners[0].permissionId='new-owner';
  assert.equal(editor.accessDetails(id,true).pageEvents.length,0);
  assert.equal(store.get('pages:'+id),old);
});
