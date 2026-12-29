import {installation,gmail} from './installation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {PDFDocument} from 'pdf-lib';
import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';

const id = 'exampleFile001', owner = 'admin@example.com', reader = gmail('reader');
const bytes = Buffer.from('%PDF-1.7').toString('base64');
function setup() {
  let email = owner, permission, stored, props = {...installation}, file;
  const principal = () => ({getEmail:()=>email});
  const env = {
    Session:{getActiveUser:principal,getEffectiveUser:()=>({getEmail:()=>owner})},
    PropertiesService:{getScriptProperties:()=>({getProperties:()=>({...props}),getProperty:key=>props[key],setProperty:(k,v)=>props[k]=v,deleteProperty:k=>delete props[k],getKeys:()=>Object.keys(props)})},
    LockService:{getUserLock:()=>({tryLock:()=>true,releaseLock(){}}),getScriptLock:()=>({waitLock(){},releaseLock(){}})},
    Utilities:{
      getUuid:()=> 'uniqueToken',
      base64Encode:data=>Buffer.from(data).toString('base64'),base64Decode:s=>Buffer.from(s,'base64'),
      newBlob:data=>({getBytes:()=>Buffer.from(data)})
    },
    DriveApp:{getFileById:key=>{assert.equal(key,id);return {getBlob:()=>stored};}},
    Drive:{
      Files:{
        list:()=>({files:[env.Drive.Files.get(id)]}),
        get:key=>{
          if (key!==id || (email!==owner && email!==permission?.emailAddress)) throw Error('Denied');
          return {...file,ownedByMe:email===owner};
        },
        update:(data,key,media,opts)=>{
          assert.equal(key,id);
          assert.equal(media,null);
          assert.ok(opts.fields.includes('downloadRestrictions'));
          assert.equal(data.downloadRestrictions.itemDownloadRestriction.restrictedForReaders,true);
          Object.assign(file,data);
          return file;
        },
        create:(data,blob)=>{
          stored = blob;
          file = {...data,id,owners:[{permissionId:'stable-owner'}],size:blob.getBytes().length,
            capabilities:{canDownload:true},modifiedTime:new Date().toISOString()};
          return {id,name:data.name};
        }
      },
      Permissions:{
        list:()=>({permissions:permission?[permission]:[]}),
        create:()=>assert.fail('Preview viewers must never get a Drive grant'),
        remove:(key,pid)=>{
          assert.equal(key,id);
          assert.equal(pid,'viewer');
          permission = null;
        }
      }
    }
  };
  vm.runInNewContext(['Admin','Archive','DriveFiles','ViewerLink'].map(n=>readFileSync('webapp/'+n+'.gs','utf8')).join('\n'),env);
  return {api:env,login:next=>email=next};
}

test('only the creator can open the editor or call the Drive endpoints, even after a viewer grant',() => {
  const {api,login} = setup();
  login('');
  assert.throws(()=>api.listPdfs(''),/creator/);
  login(owner);
  assert.throws(()=>api.savePdf('bad','not PDF'),/PDF/);
  assert.equal(api.savePdf('test.pdf',bytes).name,'test.pdf');
  assert.equal(api.listPdfs('',null,true).files[0].manage,true);
  assert.equal(api.readPdf(id).base64,bytes);
  assert.equal(api.accessDetails(id).canPreview,false);
  assert.throws(()=>api.grantView(id,owner),/another/);
  for (const invalid of ['viewer@example.org',gmail('test+tag'),gmail('test')+'.invalid']) {
    assert.throws(()=>api.grantView(id,invalid),/Gmail/);
  }
  const details = api.grantView(id,reader);
  assert.equal(details.canPreview,true);
  assert.equal(details.url,undefined);
  assert.equal(details.restricted,true);
  assert.equal(details.permissions[0].label,reader);
  for (const account of ['other@example.com',reader,'']) {
    login(account);
    assert.throws(()=>api.listPdfs(''),/creator/);
    assert.throws(()=>api.savePdf('forged',bytes),/creator/);
    assert.throws(()=>api.readPdf(id),/creator/);
    assert.throws(()=>api.accessDetails(id),/creator/);
    assert.throws(()=>api.protectViewers(id),/creator/);
    assert.throws(()=>api.revokeView(id,'viewer'),/creator/);
    assert.throws(()=>api.grantView(id,'other@example.com'),/creator/);
  }
  assert.equal(api.reportPdfEvent,undefined);
  login(owner);
  const events = api.accessDetails(id).events;
  assert.equal(events[0].account,owner);
  assert.equal(events[0].recipient,reader);
  assert.equal(events[0].action,'invited');
  assert.throws(()=>api.revokeView(id,'wrong-id'),/unavailable/);
  const revoked = api.revokeView(id,details.permissions[0].removable);
  assert.equal(revoked.permissions.length,0);
  assert.equal(revoked.events[0].action,'removed');
  assert.equal(revoked.canPreview,false);
});

test('legacy viewers can be protected, broader access and unconfirmed settings block links',()=>{
  const {api}=setup();
  api.savePdf('legacy.pdf',bytes);
  const update=api.Drive.Files.update;
  api.Drive.Files.update=()=>({});
  assert.throws(()=>api.grantView(id,reader),/could not confirm/);
  assert.equal(api.accessDetails(id).permissions.length,0);
  api.Drive.Files.update=update;
  api.Drive.Permissions.list=()=>({permissions:[{id:'legacy',type:'user',role:'reader',emailAddress:reader}]});
  assert.equal(api.accessDetails(id).canPreview,false);
  assert.equal(api.protectViewers(id).canPreview,false);
  assert.throws(()=>api.grantView(id,reader),/Drive access/);
  for(const p of [{type:'anyone',role:'reader'},{type:'group',role:'reader'},{type:'user',role:'writer'}]) {
    api.Drive.Permissions.list=()=>({permissions:[p]});
    assert.equal(api.accessDetails(id).canPreview,false);
    assert.throws(()=>api.grantView(id,reader),/Drive access/);
  }
});

test('private UI imports, saves, invites only to private previews and shows sharing history',async t=>{
  const {api} = setup();
  const doc = await PDFDocument.create();
  doc.addPage([600,720]);
  api.savePdf('sample',Buffer.from(await doc.save()).toString('base64'));
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome'});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1280,height:850},timezoneId:'Asia/Ho_Chi_Minh'});
  await page.clock.setFixedTime(new Date('2026-12-24T18:05:09Z'));
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror',err=>errors.push(err.message));
  await page.exposeFunction('server',(name,args)=>api[name](...args));
  await page.addInitScript(() => {
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copied=value;}}});
    window.google = {script:{
      run:{withSuccessHandler:success=>({withFailureHandler:failure=>new Proxy({},{
        get:(_,name)=>(...args)=>window.server(name,args).then(success,failure)
      })})},
      url:{getLocation:cb=>cb({parameter:Object.fromEntries(new URLSearchParams(location.search))})}
    }};
  });
  const home = pathToFileURL('webapp/Index.html').href;
  await page.goto(home);
  await page.screenshot({path:'tmp/home-drive.png'});
  await page.click('#openDrive');
  await page.locator('#files').getByText('Open',{exact:true}).click();
  await page.click('#saveDrive');
  assert.match(await page.innerText('#savePanel'),/your Google Drive/);
  assert.equal(await page.textContent('#savePreview'),'sample-copy-2026-12-25_01-05-09.pdf');
  await page.click('#closeCloud');
  await page.click('[data-mode=type]');
  await page.fill('#name','Test Name');
  await page.click('#add');
  await page.click('#saveDrive');
  assert.equal(await page.textContent('#savePreview'),'sample-signed-2026-12-25_01-05-09.pdf');
  await page.fill('#saveName','Custom-2024-01-01_00-00-00.pdf');
  assert.equal(await page.textContent('#savePreview'),'Custom-2026-12-25_01-05-09.pdf');
  await page.clock.setFixedTime(new Date('2026-12-24T18:06:11Z'));
  await page.click('#saveForm button');
  await page.waitForSelector('#recipient');
  assert.equal(await page.innerText('#cloudTitle'),'Saved to your Google Drive');
  assert.equal(await page.textContent('#savedName'),'Custom-2026-12-25_01-06-11.pdf');
  await page.fill('#recipient',reader);
  await page.click('#grantForm button');
  await page.getByRole('button',{name:'Remove',exact:true}).waitFor();
  assert.equal(await page.locator('#directLink,#viewLink,#copyDirect,#copyLink').count(),0);
  assert.ok(await page.isVisible('#startTrack'));
  assert.equal(await page.locator('#sharedPanel').count(),0);
  await page.screenshot({path:'tmp/sharing.png'});
  await page.goto(home);
  await page.click('#myFiles');
  await page.locator('#files').getByRole('button',{name:'Share & activity',exact:true}).click();
  await page.getByText(/Invited to preview/).waitFor();
  await page.click('#people button');
  await page.getByText('Confirm removal').click();
  await page.getByText('Only you have access').waitFor();
  assert.ok(await page.isHidden('#startTrack'));
  assert.deepEqual(errors,[]);
});
