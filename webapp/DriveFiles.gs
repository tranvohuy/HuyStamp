// Each editor build supplies its own server-side actor_ check. Never trust client identities.
const LIMIT_ = 20 * 1024 * 1024;
const FILE_FIELDS_ = 'id,name,mimeType,trashed,size,ownedByMe,modifiedTime,capabilities(canDownload),appProperties,owners(permissionId)';

function file_(id) {
  actor_();
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{8,180}$/.test(id)) throw Error('Invalid Drive file link.');
  let f;
  try {
    f = Drive.Files.get(id,{fields:FILE_FIELDS_+',downloadRestrictions',supportsAllDrives:true});
  } catch (_) {
    throw Error('This PDF is unavailable. Check the Google account you signed in with and ask the owner for access.');
  }
  if (f.trashed || f.mimeType !== 'application/pdf') throw Error('This PDF is unavailable.');
  return f;
}

function ownedCopy_(id) {
  const f = file_(id);
  if (!f.ownedByMe || !f.appProperties || f.appProperties.inkstamp !== '1' ||
      !f.owners || !f.owners[0].permissionId) {
    throw Error('Only the owner of a HuyStamp copy can manage it.');
  }
  return f;
}

// Cache just the default list of HuyStamp copies in the current user's
// private cache. All actions on a file still call file_ or ownedCopy_.
function listPdfs(query, token, savedOnly, refresh) {
  const account = actor_();
  const name = String(query || '').trim().slice(0,120).replace(/\\/g,'\\\\').replace(/'/g,"\\'");
  const key='my-copies-v1';
  const cacheable=savedOnly===true && !name && !token;
  if (cacheable && !refresh) {
    try {
      const hit=JSON.parse(CacheService.getUserCache().get(key) || 'null');
      if (hit?.account===account) return {...hit,cached:true};
    } catch (_) { /* Fall through to Drive. */ }
  }
  let q = "trashed = false and mimeType = 'application/pdf'";
  if (name) q += " and name contains '" + name + "'";
  if (savedOnly) q += " and 'me' in owners and appProperties has { key='inkstamp' and value='1' }";
  const options = {q:q,spaces:'drive',orderBy:'modifiedTime desc',pageSize:25,
    fields:'nextPageToken,files(' + FILE_FIELDS_ + ')'};
  if (token) options.pageToken = String(token);
  const result = Drive.Files.list(options);
  const listing={account:account,next:result.nextPageToken || '',files:(result.files || []).map(f => ({
    id:f.id,name:f.name,size:Number(f.size || 0),modified:f.modifiedTime,
    manage:!!(f.ownedByMe && f.appProperties && f.appProperties.inkstamp === '1'),
    readable:!!f.capabilities.canDownload
  }))};
  if (cacheable) {
    try { CacheService.getUserCache().put(key,JSON.stringify(listing),30); }
    catch (_) { /* Listing is still usable. */ }
  }
  return listing;
}

function savePdf(name, base64) {
  actor_();
  if (typeof base64 !== 'string' || base64.length > Math.ceil(LIMIT_/3)*4 ||
      !base64.startsWith('JVBERi0')) throw Error('Provide a PDF up to 20 MB.');
  const bytes = Utilities.base64Decode(base64);
  if (bytes.length > LIMIT_) throw Error('This PDF exceeds HuyStamp’s 20 MB limit.');
  const title = String(name || '').replace(/[\x00-\x1f\\/]/g,' ').replace(/\.pdf$/i,'').trim().slice(0,180);
  if (!title) throw Error('Enter a file name.');
  const metadata = {name:title+'.pdf',mimeType:'application/pdf',appProperties:{inkstamp:'1'}};
  const blob = Utilities.newBlob(bytes,metadata.mimeType,metadata.name);
  const created = Drive.Files.create(metadata,blob,{fields:'id,name'});
  try { CacheService.getUserCache().remove('my-copies-v1'); } catch (_) { /* Expires in 30 seconds. */ }
  return {id:created.id,name:created.name};
}

function readPdf(id) {
  const f = file_(id);
  if (!f.capabilities.canDownload) throw Error('The owner disabled downloads and import for this file.');
  if (!f.size || Number(f.size) > LIMIT_) throw Error('Choose a PDF up to 20 MB.');
  const bytes = DriveApp.getFileById(id).getBlob().getBytes();
  if (bytes.length > LIMIT_) throw Error('This PDF exceeds 20 MB.');
  return {name:f.name,modified:f.modifiedTime,base64:Utilities.base64Encode(bytes)};
}

function lock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function history_(id) {
  const value = PropertiesService.getScriptProperties().getProperty('pdf:'+id);
  return value ? JSON.parse(value) : null;
}

function note_(f,action,recipient) {
  const account = actor_();
  const owner = f.owners && f.owners[0] && f.owners[0].permissionId;
  return lock_(() => {
    const previous = history_(f.id);
    const history = previous && previous.owner === owner ? previous : {owner:owner,events:[]};
    history.events.unshift({time:new Date().toISOString(),account:account,action:action,recipient:recipient || ''});
    history.events.length = Math.min(40,history.events.length);
    while (Utilities.newBlob(JSON.stringify(history)).getBytes().length > 8000) history.events.pop();
    PropertiesService.getScriptProperties().setProperty('pdf:'+f.id,JSON.stringify(history));
    return true;
  });
}

function viewersRestricted_(file) {
  const rule = file.downloadRestrictions?.itemDownloadRestriction;
  return !!(rule?.restrictedForReaders || rule?.restrictedForWriters);
}

function restrictViewers_(file) {
  if (viewersRestricted_(file)) return;
  const updated = Drive.Files.update({
    downloadRestrictions:{itemDownloadRestriction:{restrictedForReaders:true}}
  },file.id,null,{fields:'id,downloadRestrictions'});
  if (!viewersRestricted_(updated)) throw Error('Drive could not confirm view-only protection. No link was issued.');
}

function accessDetails(id,rotate) {
  const f = ownedCopy_(id);
  let archiveStatus='';
  if (rotate===true) {
    const lock=LockService.getUserLock();
    if (lock.tryLock(100)) {
      try { if (archiveOne_(f)) archiveStatus='saved'; }
      catch (_) { archiveStatus='failed'; }
      finally { lock.releaseLock(); }
    }
  }
  const details = sharingDetails_(f);
  details.archiveStatus=archiveStatus;
  const track = details.tracking;
  if (track && !track.legacy && !track.invalid) {
    // Fetch the owner's private copy outside the script lock. Never expose its Drive ID.
    const record = JSON.parse(PropertiesService.getScriptProperties().getProperty('track:'+id) || 'null');
    if (record?.token===track.token && record.owner===f.owners[0].permissionId && record.manager===actor_()) {
      track.url = savedPreviewUrl_(record);
    }
  }
  return details;
}

function sharingDetails_(f) {
  const id = f.id;
  const history = history_(id);
  const permissions = [];
  let token;
  do {
    const options = {fields:'nextPageToken,permissions(id,type,emailAddress,role,deleted)',pageSize:100};
    if (token) options.pageToken = token;
    const data = Drive.Permissions.list(id,options);
    (data.permissions || []).forEach(p => {
      if (!p.deleted && p.role !== 'owner') permissions.push({
        type:p.type,role:p.role,label:p.emailAddress || p.type,
        removable:p.type==='user' && p.role==='reader' ? p.id : ''
      });
    });
    token = data.nextPageToken;
  } while (token);
  const restricted = viewersRestricted_(f);
  // A HuyStamp invitation is never a Drive permission. Require a private original.
  const review = !!permissions.length;
  const owner = f.owners[0].permissionId;
  const manager = actor_();
  const relay = ownerEmail_();
  return lock_(()=>{
    const store = PropertiesService.getScriptProperties();
    const pages = JSON.parse(store.getProperty('pages:'+id) || 'null');
    const denied = JSON.parse(store.getProperty('denied:'+id) || 'null');
    const downloads = JSON.parse(store.getProperty('downloads:'+id) || 'null');
    const track = JSON.parse(store.getProperty('track:'+id) || 'null');
    const share = invitations_(store,f,manager);
    const ours = track && track.owner===owner && track.manager===manager;
    const legacy = track?.version===2;
    if (ours && (track.modified!==f.modifiedTime || review || track.share!==share.token ||
        (legacy && !share.readers.length))) {
      // Never silently reactivate an outdated snapshot.
      track.expires = 0;
      track.invalid = true;
      track.issue=review?'Shared outside HuyStamp':'Original or sharing changed';
      track.enabled = false;
      store.setProperty('track:'+id,JSON.stringify(track));
    } else if (ours && !track.invalid && (!track.checkedAt || !sourceFresh_(track))) {
      track.checkedAt=Date.now();
      store.setProperty('track:'+id,JSON.stringify(track));
    }
    const requestsEnabled=!!share.requestMode;
    const active = !!(ours && (share.readers.length || requestsEnabled) && previewOpen_(track));
    const pending=ours && requestsEnabled ? viewInbox_(store,share.requestMode,id,track).items
      .filter(r=>!r.rejected && !share.readers.includes(r.email)) : [];
    const invited = share.readers.map(label=>({type:'preview',role:'preview',label,
      canDownload:!!ours && downloadAllowed_(track,share.grants[label]),removable:'preview:'+share.grants[label]}));
    return {name:f.name,relay,usesRelay:manager!==relay,permissions:[...permissions,...invited],restricted,review,
      canPreview:!review && (invited.length>0 || requestsEnabled),requestsEnabled,pendingViews:pending,
      watermark:share.watermark || null,watermarkRevision:share.watermarkRevision || '',
      pageEvents:pages?.owner===owner ? pages.events : [],
      deniedEvents:denied?.owner===owner ? denied.events : [],
      downloadEvents:downloads?.owner===owner ? downloads.events : [],
      downloadMail:!!downloadMailSetting_(store,id,owner,manager),
      tracking:ours ? {hasDownload:!!track.download?.file,expires:track.expires,pages:track.pages,active,token:track.token,legacy,
        enabled:previewOpen_(track),invalid:!!track.invalid,epoch:track.epoch || ''} : null,
      events:history && history.owner===owner ? history.events : []};
  });
}

// Per PDF, independent of viewer grants, history and link replacement.
// Derive both the destination and filename on the server.
function setDownloadMail(id,enabled) {
  const f=ownedCopy_(id);
  const manager=actor_();
  if (typeof enabled!=='boolean') throw Error('Invalid notification setting.');
  return lock_(()=>{
    const store=PropertiesService.getScriptProperties();
    const key='downloadMail:'+id;
    if (enabled) {
      const name=f.name.replace(/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,255) || 'PDF';
      store.setProperty(key,JSON.stringify({enabled:true,owner:f.owners[0].permissionId,manager,name}));
    } else {
      store.deleteProperty(key);
    }
    return enabled;
  });
}

// Keep the preference with the PDF's invitations so replacing a link preserves it.
// Only display options belong here. The viewer identity comes from Google sign-in.
function setPreviewWatermark(id,revision,options) {
  const f=ownedCopy_(id);
  const manager=actor_();
  let mark=null;
  if (options!==null) {
    const invalid=Error('Check the watermark text and display options.');
    if (!options || typeof options.text!=='string' || options.text.length>48 ||
        /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(options.text) ||
        typeof options.timestamp!=='boolean' || ![12,20,30].includes(options.opacity) ||
        !['repeat','center'].includes(options.placement)) throw invalid;
    mark={text:options.text.trim(),timestamp:options.timestamp,opacity:options.opacity,placement:options.placement};
  }
  return lock_(()=>{
    const store=PropertiesService.getScriptProperties();
    const share=invitations_(store,f,manager);
    if ((share.watermarkRevision || '')!==revision) throw Error('Watermark changed. Refresh and try again.');
    if (JSON.stringify(share.watermark || null)!==JSON.stringify(mark)) {
      if (mark) share.watermark=mark;
      else delete share.watermark;
      share.watermarkRevision=Utilities.getUuid();
      const value=JSON.stringify(share);
      if (Utilities.newBlob(value).getBytes().length>8000) throw Error('Not enough space for these settings. Shorten the label or reduce the viewer list.');
      store.setProperty('share:'+id,value);
    }
    return {watermark:share.watermark || null,watermarkRevision:share.watermarkRevision || ''};
  });
}

function invitations_(store,f,manager) {
  const prior = JSON.parse(store.getProperty('share:'+f.id) || 'null');
  const owner = f.owners[0].permissionId;
  return prior?.version===2 && prior.owner===owner && prior.manager===manager ? prior :
    {version:2,owner,manager,readers:[],grants:{},token:Utilities.getUuid()};
}

// Owners can still restrict previous Drive grants while migrating them.
function protectViewers(id) {
  const f = ownedCopy_(id);
  restrictViewers_(f);
  return accessDetails(id);
}

function setViewRequests(id,enabled) {
  const f=ownedCopy_(id);
  const manager=actor_();
  if (typeof enabled!=='boolean') throw Error('Invalid view request setting.');
  if (enabled) {
    const details=sharingDetails_(f);
    if (details.review || details.tracking?.invalid) throw Error('Review file sharing before enabling requests.');
    restrictViewers_(f);
  }
  lock_(()=>{
    const store=PropertiesService.getScriptProperties();
    const share=invitations_(store,f,manager);
    if (!!share.requestMode===enabled) return;
    const previous=share.requestMode;
    if (enabled) share.requestMode=Utilities.getUuid();
    else delete share.requestMode;
    store.setProperty('share:'+id,JSON.stringify(share));
    if (previous) store.deleteProperty('viewInbox:'+previous);
  });
  return accessDetails(id);
}

// Resolving an emailed review URL is read-only. The route contains no file ID or preview secret.
function openViewRequest(route) {
  const manager=actor_();
  const unavailable=Error('This request is no longer available. Check your account or refresh Sharing & activity.');
  if (typeof route!=='string' || !/^[a-f0-9-]{36}\.[a-f0-9-]{36}$/.test(route)) throw unavailable;
  const [mode,requestId]=route.split('.');
  const store=PropertiesService.getScriptProperties();
  const inbox=JSON.parse(store.getProperty('viewInbox:'+mode) || 'null');
  if (!inbox || inbox.manager!==manager) throw unavailable;
  const f=ownedCopy_(inbox.file);
  if (f.owners[0].permissionId!==inbox.owner || invitations_(store,f,manager).requestMode!==mode) throw unavailable;
  const details=accessDetails(f.id);
  if (!details.pendingViews.some(r=>r.id===requestId)) throw unavailable;
  return {id:f.id,details,requestId};
}

function addPreviewReader_(store,id,share,address) {
  if (share.readers.includes(address)) throw Error('This account already has access.');
  share.readers.push(address);
  share.grants[address]=Utilities.getUuid();
  const value=JSON.stringify(share);
  if (Utilities.newBlob(value).getBytes().length>8000) throw Error('This file has reached its viewer limit.');
  store.setProperty('share:'+id,value);
}

function reviewViewRequest(id,requestId,decision) {
  const f=ownedCopy_(id);
  const manager=actor_();
  if (decision!=='approve' && decision!=='reject') throw Error('Choose Approve or Reject.');
  const approve=decision==='approve';
  if (approve) {
    const access=sharingDetails_(f);
    if (access.review || !access.tracking?.active) throw Error('Check sharing before approving.');
    restrictViewers_(f);
  }
  const address=lock_(()=>{
    const store=PropertiesService.getScriptProperties();
    const share=invitations_(store,f,manager);
    const track=JSON.parse(store.getProperty('track:'+id) || 'null');
    const changed=Error('View request changed. Refresh and try again.');
    if (!share.requestMode || track?.version!==3 || track.owner!==share.owner ||
        track.manager!==manager || track.share!==share.token) throw changed;
    const inbox=viewInbox_(store,share.requestMode,id,track);
    const request=inbox.items.find(r=>r.id===requestId && !r.rejected);
    if (!request || !gmail_(request.email) || request.email===manager ||
        share.readers.includes(request.email)) throw changed;
    if (approve) {
      if (!previewOpen_(track) || track.modified!==f.modifiedTime ||
          store.getProperty('preview:'+track.token)!==id) throw changed;
      addPreviewReader_(store,id,share,request.email);
      inbox.items=inbox.items.filter(r=>r.id!==requestId);
    } else {
      request.rejected=Date.now();
    }
    store.setProperty('viewInbox:'+share.requestMode,JSON.stringify(inbox));
    return request.email;
  });
  note_(f,approve?'viewApproved':'viewRejected',address);
  return accessDetails(id);
}

function grantView(id,email) {
  const f = ownedCopy_(id);
  const manager = actor_();
  const address = String(email || '').trim().toLowerCase();
  if (!gmail_(address) || address===manager) {
    throw Error('Enter another person’s primary Gmail address without a plus tag.');
  }
  if (sharingDetails_(f).review) throw Error('Remove existing Drive access before inviting preview viewers.');
  restrictViewers_(f);
  lock_(()=>{
    const store = PropertiesService.getScriptProperties();
    const share = invitations_(store,f,manager);
    addPreviewReader_(store,id,share,address);
    if (share.requestMode) {
      const key='viewInbox:'+share.requestMode;
      const inbox=JSON.parse(store.getProperty(key) || 'null');
      if (inbox?.file===id && inbox.owner===share.owner && inbox.manager===manager) {
        inbox.items=inbox.items.filter(r=>r.email!==address);
        store.setProperty(key,JSON.stringify(inbox));
      }
    }
  });
  note_(f,'invited',address);
  return accessDetails(id);
}

function revokeView(id,permissionId) {
  const f = ownedCopy_(id);
  const current = sharingDetails_(f).permissions.find(p=>p.removable && p.removable===permissionId);
  if (!current) throw Error('This viewer permission is unavailable.');
  if (current.type==='preview') {
    const manager=actor_();
    const retired=lock_(()=>{
      const store = PropertiesService.getScriptProperties();
      const share = invitations_(store,f,manager);
      if ('preview:'+share.grants[current.label]!==permissionId) throw Error('Refresh and try again.');
      const grant=share.grants[current.label];
      share.readers = share.readers.filter(r=>r!==current.label);
      delete share.grants[current.label];
      // Retain the invitation set identity even when the last viewer is removed.
      store.setProperty('share:'+id,JSON.stringify(share));
      const track=JSON.parse(store.getProperty('track:'+id) || 'null');
      if (track?.manager===manager && track.owner===share.owner && track.share===share.token && downloadAllowed_(track,grant)) {
        return removeDownloadGrant_(store,id,track,grant);
      }
    });
    if (retired) trashPreviewFile_(retired.file,retired.token,'inkDownload');
  } else {
    Drive.Permissions.remove(id,permissionId);
  }
  note_(f,'removed',current.label);
  return accessDetails(id);
}
