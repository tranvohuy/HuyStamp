import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {randomUUID,X509Certificate} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {chromium} from 'playwright-core';
import {PDFDocument,PDFName,PDFHexString} from 'pdf-lib';
import {gmail,installation} from './installation.mjs';
import {generateIdentity,signDocument,verifyImport} from '../src/pki.mjs';

const user=gmail('member');
const read=file=>readFileSync(file,'utf8');
const out='tmp/pdfs';
mkdirSync(out,{recursive:true});
function mockDrive(){
  const files=[];
  const emails=new Set([user,gmail('second')]);
  let active=user, saved;
  const current=()=>({getEmail:()=>active});
  const api={
    ScriptApp:{
      AuthMode:{FULL:'FULL'},AuthorizationStatus:{REQUIRED:'REQUIRED'},
      getAuthorizationInfo:(mode,scopes)=>{
        assert.equal(mode,'FULL');
        assert.deepEqual([...scopes],['https://www.googleapis.com/auth/drive.readonly']);
        return {getAuthorizationStatus:()=>api.needsRead?'REQUIRED':'NOT_REQUIRED',
          getAuthorizationUrl:()=>{throw Error('Do not use a project authorization URL');}};
      }
    },
    Session:{getActiveUser:current,getEffectiveUser:current},
    PropertiesService:{getScriptProperties:()=>({getProperty:key=>{
      if (Object.hasOwn(installation,key)) return installation[key];
      if (key==='security:v1') return null;
      assert.equal(key,'user:'+active);
      return emails.has(active)?JSON.stringify({email:active,status:'approved'}):null;
    }})},
    LockService:{getUserLock:()=>({waitLock(){},releaseLock(){}})},
    Utilities:{
      sleep:()=>{},
      newBlob:body=>({getDataAsString:()=>body,getBytes:()=>Buffer.from(body)}),
      base64Decode:text=>Buffer.from(text,'base64')
    },

    Drive:{Files:{
      list:({q,pageToken})=>{
        assert.ok(q.includes("'me' in owners"));
        const parent=q.match(/'([\w-]+)' in parents/)?.[1];
        const term=q.match(/name contains '([^']*)'/)?.[1];
        const results=files.filter(f=>f.owner===active && !f.trashed &&
          (!parent || f.parents.includes(parent)) && (!term || f.name.startsWith(term)) &&
          (!q.includes('inkstampKey') || f.appProperties?.inkstampKey==='v1'));
        const limit=api.pageSize || 60,start=Number(pageToken || 0);
        return {files:results.slice(start,start+limit).map(f=>({...f})),
          nextPageToken:results.length>start+limit?String(start+limit):''};
      },
      get:id=>({...files.find(f=>f.id===id)}),
      update:(meta,id,media)=>{
        assert.equal(media,null);
        const f=files.find(f=>f.id===id && f.owner===active);
        Object.assign(f,meta,{version:String(Number(f.version)+1)});
        return {...f};
      },
      create:(meta,blob)=>{
        if(meta.mimeType==='application/pdf'){
          saved=blob.getBytes();
          return {name:meta.name,id:'savedFile001'};
        }
        assert.ok(['pending','v1'].includes(meta.appProperties.inkstampKey));
        if (meta.appProperties.inkstampKey==='v1') assert.equal(meta.name,'HuyStamp signing key.json');
        assert.equal(meta.parents[0],'root');
        const file={...meta,id:randomUUID(),version:'1',modifiedTime:new Date().toISOString(),ownedByMe:true,owner:active,shared:false,size:blob.getBytes().length,blob};
        files.push(file);
        return {...file};
      }
    }}
  };
  vm.runInNewContext(['Member','SigningKeys','DriveFiles','ViewerLink'].map(f=>read('tmp/member/'+f+'.gs')).join('\n'),api);
  api.DriveApp={getFileById:id=>({getBlob:()=>files.find(f=>f.id===id && f.owner===active).blob})};
  return {api,files,login:next=>active=next,saved:()=>saved};
}

test('Drive key access is private, per account and approval-gated',async()=>{
  const {api,files,login}=mockDrive();
  const password=randomUUID();
  const envelope=await generateIdentity(user,'Renée Kim',password);
  assert.equal(api.getSigningKey().envelope,null);
  assert.throws(()=>api.createSigningKey({...envelope,password},user,null),/Invalid/);
  api.createSigningKey(envelope,user,null);
  assert.equal(files.length,1);
  assert.throws(()=>api.createSigningKey(envelope,user,null),/already/);
  assert.equal(api.getSigningKey().envelope.certificate,envelope.certificate);
  login(gmail('second'));
  assert.equal(api.getSigningKey().envelope,null);
  await assert.rejects(signDocument(null,null,gmail('second'),envelope,password),/unlock/);
  login('viewer@example.com');
  assert.throws(()=>api.getSigningKey(),/approved/);
  assert.throws(()=>api.createSigningKey(envelope),/approved/);
  login(user);
  files[0].shared=true;
  assert.throws(()=>api.getSigningKey(),/unshared/);
  files[0].shared=false;
  files.push({...files[0]});
  assert.throws(()=>api.getSigningKey(),/unique/);
  assert.ok(!read('viewer/Requests.gs').includes('SigningKey'));
  const keyServer=read('webapp/SigningKeys.gs');
  assert.doesNotMatch(keyServer,/PropertiesService|CacheService|Logger\.|console\./);
});

test('missing Drive read permission prevents creation and offers recovery for an existing key',async()=>{
  const {api,files}=mockDrive();
  const envelope=await generateIdentity(user,'Test signer',randomUUID());
  api.needsRead=true;
  assert.equal(api.getSigningKey().authorizationRequired,true);
  assert.throws(()=>api.createSigningKey(envelope,user,null),/permission/i);
  assert.equal(files.length,0);
  api.needsRead=false;
  api.createSigningKey(envelope,user,null);
  api.needsRead=true;
  const denied=api.getSigningKey();
  assert.equal(denied.authorizationRequired,true);
  assert.equal(denied.workspaceUrl,'https://script.google.com/macros/s/'+installation.INKSTAMP_MEMBER_ID+'/exec');
  assert.equal(denied.authorizationUrl,undefined);
  assert.equal(denied.envelope,undefined);
  api.needsRead=false;
  assert.deepEqual({...api.getSigningKey().envelope},envelope);
  assert.equal(files.length,1);
});

test('key read retries check privacy and never replace a saved file or echo its contents',async()=>{
  const {api,files}=mockDrive();
  const envelope=await generateIdentity(user,'Test signer',randomUUID());
  api.createSigningKey(envelope,user,null);
  const file=files[0], original=api.DriveApp.getFileById;
  let attempts=0;
  api.DriveApp.getFileById=id=>{
    if(++attempts===1) throw Error('sensitive Drive details');
    return original(id);
  };
  assert.deepEqual({...api.getSigningKey().envelope},envelope);
  assert.equal(attempts,2);
  api.DriveApp.getFileById=()=>{throw Error('sensitive Drive details');};
  assert.throws(()=>api.getSigningKey(),err=>/Drive could not open/.test(err.message) && !/sensitive/.test(err.message));
  api.DriveApp.getFileById=()=>({getBlob:()=>{throw Error('sensitive file data');}});
  assert.throws(()=>api.getSigningKey(),err=>/Drive could not read/.test(err.message) && !/sensitive/.test(err.message));
  api.Utilities.sleep=()=>{file.shared=true;};
  assert.throws(()=>api.getSigningKey(),/unshared/);
  file.shared=false;
  api.Utilities.sleep=()=>{files.length=0;};
  assert.throws(()=>api.getSigningKey(),/changed/);
  files.push(file);
  api.DriveApp.getFileById=original;
  file.blob=api.Utilities.newBlob('sensitive invalid data');
  assert.throws(()=>api.getSigningKey(),err=>/invalid JSON/.test(err.message) && !/sensitive/.test(err.message));
  file.blob=api.Utilities.newBlob('{"version":2}');
  assert.throws(()=>api.getSigningKey(),/key format/);
  assert.match(api.getSigningKey(true).readError,/key format/);
  assert.equal(api.getSigningKey(true).envelope,undefined);
  file.shared=true;
  assert.throws(()=>api.getSigningKey(true),/unshared/);
  file.shared=false;
  file.blob=api.Utilities.newBlob('\uFEFF'+JSON.stringify(envelope));
  assert.deepEqual({...api.getSigningKey().envelope},envelope);
  assert.equal(files.length,1);
});

test('switching keys preserves the original, rejects stale updates and checks backup ownership',async()=>{
  const {api,files,login}=mockDrive();
  const password=randomUUID();
  const first=await generateIdentity(user,'First',password);
  const second=await generateIdentity(user,'Second',password);
  assert.equal((await verifyImport(first,user,password)).name,'First');
  await assert.rejects(verifyImport(first,gmail('second'),password),/unlock/);
  await assert.rejects(verifyImport(first,user,'wrong'),/unlock/);
  api.createSigningKey(first,user,null);
  const before=api.getSigningKey().revision;
  assert.throws(()=>api.createSigningKey(second,gmail('second'),before),/account/);
  assert.throws(()=>api.createSigningKey(second,user,'old'),/changed/);
  const update=api.Drive.Files.update;
  api.Drive.Files.update=(meta,id,...args)=>{
    if(id===files[0].id) throw Error('Drive failed');
    return update(meta,id,...args);
  };
  assert.throws(()=>api.createSigningKey(second,user,before),/confirm/);
  assert.equal(api.getSigningKey().envelope.certificate,first.certificate);
  api.Drive.Files.update=update;
  api.createSigningKey(second,user,before);
  assert.equal(api.getSigningKey().envelope.certificate,second.certificate);
  assert.throws(()=>api.createSigningKey(first,user,before),/changed/);
  const archive=files[0];
  assert.match(archive.name,/key archive/);
  assert.deepEqual(JSON.parse(archive.blob.getDataAsString()),first);
  assert.equal(files.filter(f=>f.appProperties.inkstampKey==='v1').length,1);
  const recent=api.listKeyBackups(user,'').files;
  const copy=recent.find(f=>f.id===archive.id);
  assert.equal(copy.active,false);
  assert.ok(!JSON.stringify(recent).includes(first.encryptedPrivateKey));
  assert.equal(api.readKeyBackup(user,copy.id,copy.revision).certificate,first.certificate);
  const current=recent.find(f=>f.active);
  assert.throws(()=>api.readKeyBackup(user,current.id,current.revision),/private JSON/);
  assert.throws(()=>api.readKeyBackup(user,copy.id,'old'),/changed/);
  archive.shared=true;
  assert.ok(!api.listKeyBackups(user,'').files.some(f=>f.id===archive.id));
  assert.throws(()=>api.readKeyBackup(user,copy.id,copy.revision),/private JSON/);
  archive.shared=false;
  archive.ownedByMe=false;
  assert.throws(()=>api.readKeyBackup(user,copy.id,copy.revision),/private JSON/);
  login('viewer@example.com');
  assert.throws(()=>api.getSigningKey(),/approved/);
});

async function signatureDetails(pdf){
  const doc=await PDFDocument.load(pdf);
  const signature=doc.getForm().getFields()[0].acroField.dict.lookup(PDFName.of('V'));
  const field=key=>signature.get(PDFName.of(key))?.decodeText();
  return {name:field('Name'),reason:field('Reason'),contact:field('ContactInfo')};
}

function verifyWithOpenSSL(pdf,email){
  const match=/\/ByteRange \[0 (\d+) (\d+) (\d+)\]/.exec(pdf.toString('latin1'));
  assert.ok(match);
  const [start,end,length]=match.slice(1).map(Number);
  assert.equal(end+length,pdf.length);
  assert.equal(pdf[start],60);
  assert.equal(pdf[end-1],62);
  const cms=Buffer.from(pdf.toString('ascii',start+1,end-1),'hex');
  const content=Buffer.concat([pdf.subarray(0,start),pdf.subarray(end)]);
  const git='C:/Program Files/Git/mingw64/bin/openssl.exe';
  const openssl=process.env.OPENSSL || (existsSync(git)?git:'openssl');
  const file=out+'/digital-content.bin';
  const verify=data=>{
    writeFileSync(file,data);
    return spawnSync(openssl,['cms','-verify','-binary','-inform','DER','-content',file,'-noverify'],
      {input:cms,maxBuffer:5*1024*1024,windowsHide:true});
  };
  const result=verify(content);
  assert.equal(result.status,0,result.error?.message||result.stderr?.toString());
  assert.deepEqual(result.stdout,content);
  if(email){
    const original=PDFHexString.fromText(email).toString();
    const replacement=PDFHexString.fromText('x'+email.slice(1)).toString();
    const offset=content.indexOf(original);
    assert.ok(offset>=0,'address must be covered by the signature');
    content.write(replacement,offset,'ascii');
  } else content[8]^=1;
  assert.notEqual(verify(content).status,0);
}

async function signingPage(t){
  const {api,files,saved,login}=mockDrive();
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome'});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1360,height:920}});
  const errors=[];
  page.setDefaultTimeout(20000);
  page.on('pageerror',err=>errors.push(err.message));
  const password=randomUUID();
  await page.exposeFunction('server',(method,args)=>{
    assert.ok(!JSON.stringify(args).includes(password),'passphrase left the browser');
    if(method==='accessDetails') return {name:'Sample signed.pdf',url:'',permissions:[],events:[]};
    return api[method](...args);
  });
  await page.addInitScript(()=>{
    window.google={script:{run:{withSuccessHandler:success=>({withFailureHandler:failure=>new Proxy({},{
      get:(_,name)=>(...args)=>window.server(name,args).then(success,failure)
    })})}}};
  });
  await page.goto(pathToFileURL('tmp/member/Index.html').href);
  return {api,files,saved,login,page,errors,password};
}

test('Drive browser marks the active key, supports search and allows local recovery',async t=>{
  const {api,files,page,password,errors}=await signingPage(t);
  api.createSigningKey(await generateIdentity(user,'Current',password),user,null);
  await page.setViewportSize({width:390,height:844});
  await page.click('#keySettings');
  await page.click('#importDrive');
  await page.locator('.keyEntry:disabled').waitFor();
  assert.match(await page.innerText('.keyEntry'),/In use/);
  assert.ok(await page.isHidden('#importSecret'));
  await page.click('#keyRoot');
  await page.fill('#keySearch','Other');
  await page.press('#keySearch','Enter');
  await page.waitForFunction(()=>!document.querySelector('.keyEntry'));
  await page.click('#keyRecent');
  await page.locator('.keyEntry:disabled').waitFor();
  await page.click('#keyBack');
  await page.click('#importLocal');
  assert.ok(await page.isVisible('#localKey'));
  assert.equal(files.length,1);
  assert.deepEqual(errors,[]);
});

test('key manager downloads encrypted JSON, replaces with confirmation and restores from Drive and computer',async t=>{
  const {api,files,page,errors,password}=await signingPage(t);
  const original=await generateIdentity(user,'Original',password);
  api.createSigningKey(original,user,null);
  await page.setViewportSize({width:390,height:844});
  await page.click('#keySettings');
  await page.waitForSelector('#backupKey');
  assert.ok(await page.locator('#cloud').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const downloading=page.waitForEvent('download');
  await page.click('#backupKey');
  const download=await downloading;
  const bytes=readFileSync(await download.path());
  assert.match(download.suggestedFilename(),/signing key backup.*\.json$/);
  assert.deepEqual(JSON.parse(bytes),original);
  await page.click('#replaceKey');
  await page.fill('#signer','Replacement');
  await page.fill('#newSecret',password);
  await page.fill('#repeatSecret',password);
  await page.click('#generateKey');
  await page.waitForSelector('#confirmKey');
  assert.equal(files.length,1);
  assert.equal(await page.textContent('#reviewSigner'),'Replacement');
  await page.click('#confirmKey');
  await page.waitForSelector('#backupKey');
  assert.equal(await page.textContent('#keyOwner'),'Replacement');
  assert.equal(files.length,2);
  await page.click('#importDrive');
  await page.click('.keyEntry:enabled');
  await page.fill('#importSecret','incorrect passphrase');
  await page.click('#importForm .primary');
  await page.getByText(/Could not unlock this backup/).waitFor();
  assert.equal(await page.inputValue('#importSecret'),'');
  assert.equal(files.length,2);
  await page.fill('#importSecret',password);
  await page.click('#importForm .primary');
  await page.waitForSelector('#confirmKey');
  await page.click('#keyBack');
  await page.waitForSelector('#backupKey');
  assert.equal(files.length,2);
  await page.click('#importDrive');
  await page.click('.keyEntry:enabled');
  await page.fill('#importSecret',password);
  await page.click('#importForm .primary');
  await page.click('#confirmKey');
  await page.waitForSelector('#backupKey');
  assert.equal(await page.textContent('#keyOwner'),'Original');
  assert.equal(files.length,3);
  await page.click('#closeCloud');
  files.length=0; // Simulate restoring a downloaded backup without an active key.
  await page.click('#keySettings');
  await page.click('#importLocal');
  const upload=buffer=>page.setInputFiles('#localKey',{name:'backup.json',mimeType:'application/json',buffer});
  await upload(Buffer.from('{"plaintext":"reject"}'));
  await page.fill('#importSecret',password);
  await page.click('#importForm .primary');
  await page.getByText(/Select an encrypted HuyStamp/).waitFor();
  assert.equal(files.length,0);
  await upload(bytes);
  await page.fill('#importSecret',password);
  await page.click('#importForm .primary');
  await page.waitForSelector('#confirmKey');
  assert.equal(files.length,0);
  await page.click('#confirmKey');
  await page.waitForSelector('#backupKey');
  assert.deepEqual({...api.getSigningKey().envelope},original);
  await page.click('#closeCloud');
  const damaged=files[0];
  damaged.blob=api.Utilities.newBlob('invalid');
  await page.click('#keySettings');
  await page.waitForSelector('#replaceKey');
  assert.ok(await page.isHidden('#backupKey'));
  assert.ok(await page.isHidden('#keyForm'));
  await page.click('#importLocal');
  await upload(bytes);
  await page.fill('#importSecret',password);
  await page.click('#importForm .primary');
  await page.click('#confirmKey');
  await page.waitForSelector('#backupKey');
  assert.equal(damaged.appProperties.inkstampKey,'archive');
  assert.equal(damaged.blob.getDataAsString(),'invalid');
  assert.deepEqual({...api.getSigningKey().envelope},original);
  assert.deepEqual(errors,[]);
});

test('browser handles missing access and a failed first read without creating another key',async t=>{
  const {api,files,page,errors,password}=await signingPage(t);
  api.needsRead=true;
  await page.click('#keySettings');
  await page.waitForSelector('#keyAuthorize');
  assert.equal(await page.getAttribute('#keyAuthorize','href'),'https://script.google.com/macros/s/'+installation.INKSTAMP_MEMBER_ID+'/exec?driveConsent=read');
  assert.equal(await page.getAttribute('#keyAuthorize','target'),'_blank');
  assert.match(await page.textContent('#keyAccess'),/do not request/i);
  assert.ok(await page.isHidden('#keyForm'));
  api.needsRead=false;
  await page.click('#retryKeyAccess');
  await page.waitForSelector('#keyForm');
  assert.equal(await page.getAttribute('#keyAuthorize','href'),null);
  await page.fill('#signer','Renée Kim');
  await page.fill('#newSecret',password);
  await page.fill('#repeatSecret',password);
  const originalRead=api.DriveApp.getFileById;
  api.DriveApp.getFileById=()=>({getBlob:()=>{throw Error('temporary failure');}});
  await page.click('#keyForm button');
  await page.getByText(/Drive could not read/).waitFor();
  assert.ok(await page.isHidden('#keyForm'));
  assert.equal(await page.textContent('#cloudTitle'),'Signing key saved in Drive');
  assert.equal(files.length,1,await page.innerText('#cloudStatus'));
  assert.equal(await page.inputValue('#newSecret'),'');
  assert.equal(await page.inputValue('#repeatSecret'),'');
  await page.click('#closeCloud');
  api.DriveApp.getFileById=originalRead;
  await page.click('#keySettings');
  await page.waitForSelector('#identitySummary');
  assert.equal(files.length,1);
  const certificate=JSON.parse(files[0].blob.getDataAsString()).certificate;
  assert.equal(await page.textContent('#fingerprint'),new X509Certificate(Buffer.from(certificate,'base64')).fingerprint256);
  assert.deepEqual(errors,[]);
});

async function resizeOpenPdf(page,width,height){
  // The viewer debounces resize and disables controls while redrawing the PDF.
  const previous=await page.locator('#page').elementHandle();
  await page.setViewportSize({width,height});
  await page.waitForFunction(canvas=>!canvas.isConnected,previous);
  await previous.dispose();
}

async function downloadPdf(page,selector='#download'){
  const transfer=page.waitForEvent('download');
  await page.click(selector);
  const file=await transfer;
  return {name:file.suggestedFilename(),bytes:readFileSync(await file.path())};
}

test('digital-only PDF stays signed across dialog and Drive saves and cannot leak to a new document',async t=>{
  const {page,api,password,saved,errors}=await signingPage(t);
  api.createSigningKey(await generateIdentity(user,'Sample',password),user,null);
  await page.click('#sample');
  await page.click('#digital');
  await page.fill('#unlockSecret',password);
  await page.click('#signForm button');
  await page.waitForSelector('#digitalResult');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#signedBadge');
  assert.equal(await page.innerText('#signedBadge'),'Digitally signed');
  assert.ok(await page.isHidden('#editingTools'));
  const signed=await downloadPdf(page);
  assert.match(signed.name,/-digitally-signed\.pdf$/);
  verifyWithOpenSSL(signed.bytes);
  await page.click('#saveDrive');
  assert.match(await page.inputValue('#saveName'),/-digitally-signed$/);
  await page.click('#saveForm button');
  await page.waitForSelector('#recipient');
  assert.deepEqual(saved(),signed.bytes);
  await page.click('#closeCloud');
  assert.deepEqual((await downloadPdf(page)).bytes,signed.bytes);
  await page.click('#closeFile');
  await page.waitForSelector('#closePrompt');
  await page.keyboard.press('Escape');
  assert.deepEqual((await downloadPdf(page)).bytes,signed.bytes);
  await page.click('#closeFile');
  await page.click('#discard');
  await page.click('#sample');
  assert.ok(await page.isHidden('#signedBadge'));
  assert.ok(await page.isDisabled('#download'));
  await page.click('#saveDrive');
  assert.match(await page.inputValue('#saveName'),/-copy$/);
  assert.deepEqual(errors,[]);
});

test('approved browser creates an encrypted key, reloads and signs the same PDF for download and Drive',async t=>{
  const {files,saved,login,page,errors,password}=await signingPage(t);
  await page.click('#keySettings');
  await page.waitForSelector('#keyForm');
  await page.fill('#signer','Renée Kim');
  await page.fill('#newSecret',password);
  await page.fill('#repeatSecret',password);
  await page.click('#keyForm button');
  await page.waitForSelector('#identitySummary');
  assert.equal(files.length,1,await page.innerText('#cloudStatus'));
  assert.equal(await page.inputValue('#newSecret'),'');
  assert.equal(await page.inputValue('#repeatSecret'),'');
  const keyFile=JSON.parse(files[0].blob.getDataAsString());
  assert.deepEqual(Object.keys(keyFile).sort(),['certificate','encryptedPrivateKey','iv','salt','version']);
  const cert=new X509Certificate(Buffer.from(keyFile.certificate,'base64'));
  assert.equal(cert.subject,'CN=Renée Kim');
  assert.equal(cert.publicKey.asymmetricKeyDetails.modulusLength,3072);
  assert.ok(cert.verify(cert.publicKey));
  assert.equal(await page.textContent('#fingerprint'),cert.fingerprint256);
  await page.reload();
  await page.click('#sample');
  await page.click('[data-mode=type]');
  await page.fill('#name','Renée Kim');
  await page.click('#add');
  await page.locator('#scroll').evaluate(el=>el.scrollTop=el.scrollHeight);
  await page.locator('#marks').click({position:{x:238,y:710}});
  await page.click('#digital');
  await page.waitForSelector('#unlockSecret');
  assert.equal(await page.isChecked('#includeSignerEmail'),false);
  assert.equal(await page.textContent('#signerEmail'),user);
  await page.screenshot({path:'tmp/sign-key.png'});
  await page.fill('#unlockSecret','this is not my passphrase');
  await page.click('#signForm button');
  await page.getByText(/Unable to unlock/).waitFor();
  assert.equal(await page.inputValue('#unlockSecret'),'');
  assert.ok(await page.isHidden('#digitalResult'));
  await page.fill('#unlockSecret',password);
  await page.click('#signForm button');
  await page.waitForSelector('#digitalResult');
  const privateDownload=page.waitForEvent('download');
  await page.click('#downloadDigital');
  const privatePdf=readFileSync(await (await privateDownload).path());
  verifyWithOpenSSL(privatePdf);
  assert.deepEqual(await signatureDetails(privatePdf),{
    name:'Renée Kim',reason:'Signed with a self-signed HuyStamp certificate',contact:undefined
  });
  assert.ok(!privatePdf.includes(user) && !privatePdf.includes(PDFHexString.fromText(user).toString().slice(1,-1)));
  await page.click('#closeCloud');
  assert.deepEqual((await downloadPdf(page)).bytes,privatePdf);
  await page.click('#larger');
  await page.locator('.mark.locked').click();
  await page.waitForSelector('#editPrompt');
  await page.click('#editPrompt [value=cancel]');
  assert.ok(await page.isHidden('#placed'));
  assert.ok(await page.isHidden('#add'));
  assert.deepEqual((await downloadPdf(page)).bytes,privatePdf);
  await resizeOpenPdf(page,375,812);
  await page.waitForSelector('#signedSummary');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:'tmp/signed-mobile.png'});
  await page.click('#editPdf');
  await page.keyboard.press('Escape');
  assert.deepEqual((await downloadPdf(page)).bytes,privatePdf);
  await resizeOpenPdf(page,1360,920);
  await page.click('#editPdf');
  await page.click('#confirmEdit');
  await page.waitForSelector('#editingTools');
  assert.ok(await page.isHidden('#signedBadge'));
  assert.equal(await page.locator('.mark').count(),1);
  const unsigned=await downloadPdf(page);
  assert.ok(!unsigned.bytes.includes('/ByteRange'));
  assert.ok(!unsigned.name.includes('digitally-signed'));
  await page.locator('.mark').press('ArrowRight');
  await page.click('#digital');
  await page.check('#includeSignerEmail');
  login(gmail('second'));
  await page.fill('#unlockSecret',password);
  await page.click('#signForm button');
  await page.getByText(/Your Google account changed/).waitFor();
  assert.ok(await page.isHidden('#digitalResult'));
  login(user);
  await page.click('#closeCloud');
  await page.click('#digital');
  await page.waitForSelector('#unlockSecret');
  assert.equal(await page.isChecked('#includeSignerEmail'),false);
  await page.check('#includeSignerEmail');
  await page.fill('#unlockSecret',password);
  await page.click('#signForm button');
  await page.waitForFunction(()=>!document.querySelector('#cloudStatus').textContent.startsWith('Signing in'));
  assert.ok(await page.isVisible('#digitalResult'),await page.innerText('#cloudStatus'));
  assert.equal(await page.inputValue('#unlockSecret'),'');
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0]);
  const dl=page.waitForEvent('download');
  await page.click('#downloadDigital');
  const path=out+'/digital.pdf';
  await (await dl).saveAs(path);
  const pdf=readFileSync(path);
  verifyWithOpenSSL(pdf,user);
  assert.deepEqual(await signatureDetails(pdf),{
    name:'Renée Kim',reason:'Signed with HuyStamp using '+user+' (self-signed certificate)',contact:user
  });
  const doc=await PDFDocument.load(pdf);
  assert.equal(doc.getForm().getFields().length,1);
  assert.equal(doc.getPageCount(),1);
  assert.equal(doc.getPage(0).node.Annots().size(),1);
  await page.click('#saveDigital');
  assert.match(await page.inputValue('#saveName'),/-digitally-signed$/);
  await page.click('#saveForm button');
  await page.waitForSelector('#recipient');
  assert.deepEqual(saved(),pdf);
  await page.click('#closeCloud');
  await page.waitForSelector('#signedSummary');
  await page.screenshot({path:'tmp/signed-desktop.png'});
  const again=await downloadPdf(page);
  assert.deepEqual(again.bytes,pdf);
  verifyWithOpenSSL(again.bytes,user);
  assert.deepEqual(errors,[]);
});
