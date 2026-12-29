// Runs as the deployer. Never accept a Drive preview ID from the client.
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Tracked')
    .setTitle('HuyStamp · Page activity')
    .addMetaTag('viewport','width=device-width, initial-scale=1');
}

function locked_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// Called under the script lock only when redeeming a completed Google sign-in.
// Keep denials separate so they cannot displace page displays.
function recordDenial_(store,id,owner,email,reason) {
  const prop='denied:'+id;
  let log=JSON.parse(store.getProperty(prop) || 'null');
  if (log?.owner!==owner) log={owner,events:[]};
  log.events.unshift({email,reason,time:Date.now()});
  log.events.length=Math.min(40,log.events.length);
  while (Utilities.newBlob(JSON.stringify(log)).getBytes().length>8000) log.events.pop();
  store.setProperty(prop,JSON.stringify(log));
}

function active_(link,email,{grant,epoch,generation='',signIn=false,onDenied,allowRequest=false}={}) {
  const store = PropertiesService.getScriptProperties();
  const error = Error('Access denied. Use the invited Gmail account or ask the owner to check sharing.');
  if (typeof link!=='string' || !/^[a-f0-9-]{36}$/i.test(link)) throw error;
  const id = store.getProperty('preview:'+link);
  if (!id) throw error;
  const track = JSON.parse(store.getProperty('track:'+id) || 'null');
  if (!track?.owner || track.token!==link) throw error;
  const logDenial=reason=>{
    if (signIn) {
      try { recordDenial_(store,id,track.owner,gmail_(email)?email:'',reason); }
      catch (_) { console.warn('Unable to save a denied sign-in.'); }
    }
  };
  const deny=(reason,failure=error)=>{
    logDenial(reason);
    if (onDenied) onDenied(store,id,track.owner);
    throw failure;
  };
  if (!gmail_(email)) deny('Gmail account required');
  const controls=securityState_();
  if (controls.sharing || (controls.members && track.manager!==ownerEmail_())) deny('Sharing paused');
  if (controls.generation!==generation) deny('Session ended');
  if (!previewOpen_(track)) {
    if (track.invalid) deny('Preview unavailable');
    if (track.enabled===false) deny('Sharing disabled');
    if (Number.isSafeInteger(track.expires) && track.expires<=Date.now()) deny('Link expired');
    deny('Preview unavailable');
  }
  if (!sourceFresh_(track)) deny('Original needs verification');
  const share = JSON.parse(store.getProperty('share:'+id) || 'null');
  if (share?.version!==2 || share.manager!==track.manager || share.owner!==track.owner ||
      share.token!==track.share) deny('Preview unavailable');
  if (track.manager!==ownerEmail_()) {
    const manager=JSON.parse(store.getProperty('user:'+track.manager) || 'null');
    if (manager?.status!=='approved' || manager.email!==track.manager) deny('Preview unavailable');
  }
  if (signIn && track.epoch!==epoch) deny('Access changed',Error('Sign-in expired. Continue with Google again.'));
  if (!share.readers.includes(email) || !share.grants[email]) {
    if (allowRequest && share.requestMode && !share.readers.includes(email) && track.version===3 &&
        track.epoch===epoch && email!==track.manager) {
      logDenial('Not on the viewer list');
      return {track,id,store,requestMode:share.requestMode};
    }
    deny('Not on the viewer list');
  }
  if (grant!==undefined && (track.epoch!==epoch || grant!==share.grants[email])) deny('Access changed');
  return {track,id,store,controls,grant:share.grants[email],watermark:share.watermark,
    watermarkRevision:share.watermarkRevision || ''};
}

function sessionFor_(link,session) {
  if (typeof session!=='string' || !/^[a-f0-9-]{36}$/i.test(session)) throw Error('Please sign in again.');
  const cache=CacheService.getScriptCache();
  const key='visit:'+session;
  const visit=JSON.parse(cache.get(key) || 'null');
  if (!visit || !visit.userKey || visit.userKey!==Session.getTemporaryActiveUserKey() || visit.until<=Date.now() || visit.link!==link || !visit.grant) throw Error('Reopen the link and sign in again.');
  return {visit,key,cache};
}

function visit_(link,session,page) {
  const {visit,key,cache}=sessionFor_(link,session);
  const access=active_(link,visit.email,{grant:visit.grant,epoch:visit.epoch,generation:visit.generation});
  if ((visit.watermarkRevision || '')!==access.watermarkRevision) throw Error('Reopen the link and sign in again.');
  if (arguments.length>2 && (!Number.isInteger(page) || page<1 || page>access.track.pages)) throw Error('Invalid page.');
  return {...access,visit,key,cache};
}

// The viewer tab keeps the verifier and the PDF key. Only an opaque, one-use
// challenge travels to the separate Google-authorized sign-in deployment.
function beginGoogleSignIn(link) {
  if (typeof link!=='string' || !/^[a-f0-9-]{36}$/.test(link)) throw Error('Open the full shared link.');
  const userKey=Session.getTemporaryActiveUserKey();
  if (!userKey) throw Error('Sign in to Google, then reopen the link.');
  const flow=Utilities.getUuid();
  const verifier=Utilities.getUuid();
  const store=PropertiesService.getScriptProperties();
  const id=store.getProperty('preview:'+link);
  const track=id && JSON.parse(store.getProperty('track:'+id) || 'null');
  const until=Date.now()+600000;
  const url=deploymentUrl_('SIGNIN')+'?flow='+flow;
  CacheService.getScriptCache().put('google:'+flow,JSON.stringify({
    link,userKey,verifier,until,epoch:track?.epoch,generation:securityState_().generation
  }),600);
  return {url,flow,verifier,until};
}

function finishGoogleSignIn(link,flow,verifier,notice,watermarkNotice) {
  const error=Error('Sign-in expired. Continue with Google again.');
  if (typeof flow!=='string' || !/^[a-f0-9-]{36}$/.test(flow)) throw error;
  const cache=CacheService.getScriptCache();
  const key='google:'+flow;
  const userKey=Session.getTemporaryActiveUserKey();
  const read=()=>{
    const entry=JSON.parse(cache.get(key) || 'null');
    if (!entry || !userKey || entry.userKey!==userKey || entry.link!==link ||
        entry.verifier!==verifier || entry.until<=Date.now()) throw error;
    return entry;
  };
  if (!read().state) return {pending:true};
  return locked_(()=>{
    const entry=read();
    cache.remove(key);
    if (entry.state!=='ok' && entry.state!=='gmail') throw error;
    const email=entry.state==='ok' ? entry.email : '';
    const {track,grant,requestMode,watermark,watermarkRevision,controls}=active_(link,email,
      {signIn:true,epoch:entry.epoch,generation:entry.generation,allowRequest:true});
    if (requestMode) {
      // This short-lived ticket only permits a request. It is never a viewer session.
      const ticket=Utilities.getUuid();
      cache.put('requestView:'+ticket,JSON.stringify({link,email,userKey,requestMode,epoch:entry.epoch,generation:entry.generation,
        until:Date.now()+600000}),600);
      return {ticket,email};
    }
    if (!grant) throw error;
    // An old preview tab cannot display the watermark or its privacy notice.
    if (watermark && watermarkNotice!=='watermark-v1') throw error;
    const session=Utilities.getUuid();
    const started=Date.now();
    const until=Math.min(track.expires ?? Infinity,started+7200000);
    // Older tabs can still view pages. Require the updated notice before logging downloads.
    const downloadNotice=notice==='download-history-v1';
    cache.put('visit:'+session,JSON.stringify({email,grant,link,until,epoch:track.epoch,generation:controls.generation,userKey,downloadNotice,watermarkRevision}),7200);
    const result={session,pages:track.pages,until,email,canDownload:!controls.downloads && downloadNotice && downloadAllowed_(track,grant)};
    if (watermark) result.watermark={text:watermark.text,opacity:watermark.opacity,
      placement:watermark.placement,started:watermark.timestamp ? started : null};
    return result;
  });
}

// Only ciphertext is cached. A live Drive check supplies the current file
// version on every request. Neither a cache hit nor a cache key grants access.
function cachedPacket_(prefix) {
  if (!prefix) return null;
  try {
    const cache=CacheService.getUserCache();
    const first=cache.get(prefix);
    if (!first) return null;
    const count=Number(first.slice(0,2));
    if (!Number.isInteger(count) || count<1 || count>20) return null;
    let packet=first.slice(2);
    if (count>1) {
      const keys=Array.from({length:count-1},(_,i)=>prefix+':'+(i+1));
      const parts=cache.getAll(keys);
      if (keys.some(k=>!parts[k])) return null;
      packet+=keys.map(k=>parts[k]).join('');
    }
    return packet;
  } catch (_) { return null; }
}

function cacheWindow_(prefix,packets,index) {
  if (!prefix) return;
  try {
    const entries={};
    let budget=20;
    // Warm a small window in one write. Leave room under the 100 KB item limit.
    for (let i=index;i<Math.min(packets.length,index+12);i++) {
      const data=packets[i];
      if (typeof data!=='string' || !data.length || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) continue;
      const count=Math.ceil(data.length/90000);
      if (count>budget) continue;
      const key=prefix+i;
      entries[key]=String(count).padStart(2,'0')+data.slice(0,90000);
      for (let n=1;n<count;n++) entries[key+':'+n]=data.slice(n*90000,(n+1)*90000);
      budget-=count;
      if (!budget) break;
    }
    if (budget<20) CacheService.getUserCache().putAll(entries,180);
  } catch (_) { /* Cache eviction or quota must not block a valid read. */ }
}

// The storage ID is selected only from server records. Never return Drive exceptions to the browser.
function previewFile_(track) {
  const f=Drive.Files.get(track.file,{fields:'version,trashed,mimeType,size,appProperties,owners(permissionId)'});
  if (f.trashed || f.mimeType!=='application/octet-stream' || !(Number(f.size)<=12582912) ||
      f.appProperties?.inkPreview!==track.token || f.owners?.[0]?.permissionId!==track.owner) throw Error();
  return f;
}

// Called under the script lock. Store only the server-verified account, time and outcome.
function recordDownload_(store,id,owner,email,status) {
  try {
    const prop='downloads:'+id;
    let log=JSON.parse(store.getProperty(prop) || 'null');
    if (log?.owner!==owner) log={owner,events:[]};
    const time=Date.now();
    log.events.unshift({email,time,status});
    log.events.length=Math.min(40,log.events.length);
    while (Utilities.newBlob(JSON.stringify(log)).getBytes().length>8000) log.events.pop();
    store.setProperty(prop,JSON.stringify(log));
    return time;
  } catch (_) {
    // Do not release the PDF without recording it or expose storage details to a viewer.
    throw Error('Download unavailable.');
  }
}

// Check the same verified session before and after Drive I/O. Only the final check
// may record a release. A denial at either check stops the request immediately.
function downloadAccess_(link,session,expectedFile,available) {
  const {visit}=sessionFor_(link,session);
  if (!visit.downloadNotice || !gmail_(visit.email)) throw Error('Reopen the link and sign in again.');
  const denied=(store,id,owner)=>recordDownload_(store,id,owner,visit.email,'denied');
  const {track,grant,store,id,controls}=active_(link,visit.email,
    {grant:visit.grant,epoch:visit.epoch,generation:visit.generation,onDenied:denied});
  if (controls.downloads || !downloadAllowed_(track,grant) || (expectedFile && track.download.file!==expectedFile)) {
    denied(store,id,track.owner);
    throw Error('Download unavailable.');
  }
  if (expectedFile) {
    const time=recordDownload_(store,id,track.owner,visit.email,available?'sent':'unavailable');
    if (!available) throw Error('Download unavailable.');
    const setting=downloadMailSetting_(store,id,track.owner,track.manager);
    if (setting) return {track,mail:{to:track.manager,name:setting.name,email:visit.email,time}};
  }
  return {track};
}

// Send once per logged release, outside the lock. Never expose mail details to viewers.
function notifyDownload_({to,name,email,time}) {
  try {
    MailApp.sendEmail({
      to,subject:'HuyStamp · PDF download',
      body:['HuyStamp sent “'+name+'” to the verified viewer '+email+' for download.',
        'Request time (UTC) '+new Date(time).toISOString().replace('T',' ').slice(0,19)+'.',
        'HuyStamp cannot confirm whether the viewer saved the file.',
        'To stop these emails, open Your files → Share & activity → Download history for this PDF and uncheck “Email me when someone downloads this PDF”.'].join('\n\n')
    });
  } catch (_) {
    console.warn('Unable to send a download notification.');
  }
}

function getDownload(link,session) {
  const {track}=locked_(()=>downloadAccess_(link,session));
  const download=track.download;
  let packet;
  try {
    // Trashing the preview also stops downloads, even if a download copy remains.
    previewFile_(track);
    const f=Drive.Files.get(download.file,{fields:'trashed,mimeType,size,appProperties,owners(permissionId)'});
    if (f.trashed || f.mimeType!=='application/octet-stream' || Number(f.size)!==download.size ||
        f.appProperties?.inkDownload!==link || f.owners?.[0]?.permissionId!==track.owner) throw Error();
    packet=DriveApp.getFileById(download.file).getBlob().getDataAsString('UTF-8');
    if (packet.length!==download.size) throw Error();
  } catch (_) {
    packet=null;
  }
  const {mail}=locked_(()=>downloadAccess_(link,session,download.file,!!packet));
  if (mail) notifyDownload_(mail);
  return {packet,wrapped:download.wrapped};
}

function checkViewerSession(link,session) {
  const {controls,track,grant,visit}=visit_(link,session);
  return {download:!controls.downloads && visit.downloadNotice && downloadAllowed_(track,grant)};
}

function getPage(link,session,page) {
  const {track}=visit_(link,session,page);
  let packet;
  try {
    const f=previewFile_(track);
    const prefix=f.version ? 'preview-v1:'+track.token+':'+f.version+':' : '';
    packet=cachedPacket_(prefix && prefix+(page-1));
    if (!packet) {
      const packets=JSON.parse(DriveApp.getFileById(track.file).getBlob().getDataAsString('UTF-8'));
      if (!Array.isArray(packets) || packets.length!==track.pages) throw Error();
      packet=packets[page-1];
      cacheWindow_(prefix,packets,page-1);
    }
    if (typeof packet!=='string' || !/^[a-zA-Z0-9+/]+={0,2}$/.test(packet)) throw Error();
  } catch (_) {
    throw Error('Preview unavailable. Ask the owner for a new invitation.');
  }
  // Recheck after Drive I/O in case the owner revoked a viewer in the meantime.
  visit_(link,session,page);
  return packet;
}

function pageDisplayed(link,session,page) {
  return locked_(()=>{
    const {store,id,track,visit,cache,key}=visit_(link,session,page);
    const now=Date.now();
    if (visit.last === page && now-visit.lastTime<900) return;
    const prop = 'pages:'+id;
    let log = JSON.parse(store.getProperty(prop) || 'null');
    if (!log || log.owner !== track.owner) log = {owner:track.owner,events:[]};
    log.events.unshift({email:visit.email,page,time:now});
    log.events.length = Math.min(80,log.events.length);
    while (Utilities.newBlob(JSON.stringify(log)).getBytes().length > 8000) log.events.pop();
    store.setProperty(prop,JSON.stringify(log));
    visit.last = page;
    visit.lastTime = now;
    cache.put(key,JSON.stringify(visit),7200);
  });
}
