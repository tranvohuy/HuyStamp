// Shared by the owner and member editors only. The viewer never receives the
// recovery file or a Drive URL. PDF access requires a separate owner grant.
function deadline_(expires) {
  if (expires!==null && (!Number.isSafeInteger(expires) || expires<=Date.now() || expires>8640000000000000)) {
    throw Error('Choose a future expiration or leave it blank for no expiration.');
  }
  return expires;
}

function savedPreviewUrl_(track) {
  try {
    const f = Drive.Files.get(track.recovery,{fields:'ownedByMe,shared,trashed,mimeType,size,appProperties'});
    if (!f.ownedByMe || f.shared!==false || f.trashed || f.mimeType!=='application/json' ||
        f.appProperties?.inkLink!==track.token || !(Number(f.size)<=1024)) return '';
    const saved = JSON.parse(DriveApp.getFileById(track.recovery).getBlob().getDataAsString('UTF-8'));
    if (saved.token!==track.token || typeof saved.secret!=='string' || !/^[a-f0-9]{64}$/.test(saved.secret)) return '';
    return deploymentUrl_('VIEWER')+'#'+track.token+'.'+saved.secret;
  } catch (_) {
    return ''; // Keep revocation controls available even if recovery fails.
  }
}

function trashPreviewFile_(id,token,tag) {
  try {
    const file = Drive.Files.get(id,{fields:'ownedByMe,appProperties,trashed,mimeType'});
    if (file.trashed) return true;
    const type = tag==='inkLink' ? 'application/json' : 'application/octet-stream';
    if (!file.ownedByMe || file.mimeType!==type || file.appProperties?.[tag]!==token) return false;
    Drive.Files.update({trashed:true},id,null,{fields:'id'});
    return true;
  } catch (_) { return false; }
}

function createPagePreview(id,modified,packets,secret,expires,replaceLegacy) {
  const f = ownedCopy_(id);
  const manager = actor_();
  const relay = ownerEmail_();
  const viewerUrl = deploymentUrl_('VIEWER');
  const owner = f.owners[0].permissionId;
  deadline_(expires);
  if (securityState_().sharing) throw Error('Sharing is paused by the administrator.');
  if (typeof secret!=='string' || !/^[0-9a-f]{64}$/.test(secret)) throw Error('Refresh HuyStamp before sharing.');
  if (!Array.isArray(packets) || packets.length<1 || packets.length>200 ||
      packets.some(p=>typeof p!=='string' || p.length<64 || p.length%4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(p))) {
    throw Error('Invalid preview pages.');
  }
  const pages=packets.length;
  const data=JSON.stringify(packets);
  if (data.length>12582912) throw Error('Preview exceeds 12 MB.');
  if (!modified || f.modifiedTime !== modified) throw Error('The PDF changed. Refresh before creating a link.');
  const access = sharingDetails_(f);
  if (!access.canPreview || (access.tracking && (!access.tracking.legacy || access.tracking.token!==replaceLegacy))) {
    throw Error('Refresh and check viewer access first.');
  }
  ensureOwnerClock_();
  const token = Utilities.getUuid();
  const suffix = token.slice(0,8);
  const metadata = {name:'HuyStamp encrypted preview '+suffix+'.bin',parents:['root'],
    mimeType:'application/octet-stream',appProperties:{inkPreview:token}};
  const blob = Utilities.newBlob(data,metadata.mimeType,metadata.name);
  const file = Drive.Files.create(metadata,blob,{fields:'id'});
  let recovery, retired;
  try {
    // A separate private file keeps the secret out of Script Properties and the relay.
    const meta = {name:'HuyStamp private link '+suffix+'.json',parents:['root'],
      mimeType:'application/json',appProperties:{inkLink:token}};
    recovery = Drive.Files.create(meta,Utilities.newBlob(JSON.stringify({token,secret}),meta.mimeType,meta.name),
      {fields:'id,ownedByMe,shared'});
    if (!recovery.ownedByMe || recovery.shared!==false) throw Error('Cannot confirm that the saved link is private.');
    if (manager !== relay) {
      Drive.Permissions.create({type:'user',role:'reader',emailAddress:relay},file.id,{sendNotificationEmail:false});
    }
    const latest = ownedCopy_(id);
    if (latest.modifiedTime!==modified || latest.owners[0].permissionId!==owner || !sharingDetails_(latest).canPreview) {
      throw Error('The PDF or access changed. Refresh and try again.');
    }
    retired=lock_(()=>{
      const store = PropertiesService.getScriptProperties();
      const share = JSON.parse(store.getProperty('share:'+id) || 'null');
      const prior = JSON.parse(store.getProperty('track:'+id) || 'null');
      const matches = prior ? prior.version===2 && prior.token===replaceLegacy && prior.owner===owner &&
        prior.manager===manager : !replaceLegacy;
      if (!matches || share?.version!==2 || (!share.readers.length && !share.requestMode) || share.manager!==manager || share.owner!==owner) {
        throw Error('Access changed. Refresh and try again.');
      }
      if (securityState_().sharing || actor_()!==manager) throw Error('Sharing is paused.');
      const track = {version:3,owner,manager,token,file:file.id,recovery:recovery.id,pages,modified,checkedAt:Date.now(),
        share:share.token,enabled:true,epoch:Utilities.getUuid(),expires:deadline_(expires)};
      store.setProperty('preview:'+token,id);
      try {
        store.setProperty('track:'+id,JSON.stringify(track));
      } catch(err) {
        store.deleteProperty('preview:'+token);
        throw err;
      }
      return prior;
    });
  } catch (err) {
    trashPreviewFile_(file.id,token,'inkPreview');
    if (recovery) trashPreviewFile_(recovery.id,token,'inkLink');
    throw err;
  }
  // The previous token no longer matches the current record, even if cleanup fails.
  let cleaned=true;
  if (retired) {
    try { PropertiesService.getScriptProperties().deleteProperty('preview:'+retired.token); }
    catch (_) { cleaned=false; }
    cleaned=trashPreviewFile_(retired.file,retired.token,'inkPreview') && cleaned;
  }
  return {url:viewerUrl+'#'+token+'.'+secret,expires,cleaned};
}

// Called under the script lock. Remove authorization before attempting Drive cleanup.
function removeDownloadGrant_(store,id,track,grant) {
  const file=track.download.file;
  track.download.grants=track.download.grants.filter(g=>g!==grant);
  if (!track.download.grants.length) delete track.download;
  store.setProperty('track:'+id,JSON.stringify(track));
  return track.download ? null : {file,token:track.token};
}

function setViewerDownload(id,permissionId,token,enabled,payload) {
  const f=ownedCopy_(id);
  const manager=actor_();
  const access=sharingDetails_(f);
  const viewer=access.permissions.find(p=>p.type==='preview' && p.removable===permissionId);
  const current=access.tracking;
  if (typeof enabled!=='boolean' || !viewer || !current || current.legacy || current.token!==token ||
      viewer.canDownload===enabled) throw Error('Viewer access changed. Refresh and try again.');
  const checkSource=file=>{
    if (!file.capabilities?.canDownload || file.modifiedTime!==f.modifiedTime ||
        file.owners[0].permissionId!==f.owners[0].permissionId || !access.canPreview || !current.active) {
      throw Error('Check the PDF and enable sharing before allowing downloads.');
    }
  };
  if (enabled) checkSource(f);
  let created, retired;
  try {
    if (enabled && !current.hasDownload) {
      // AES-GCM adds a 12-byte IV and a 16-byte tag. The filename and PDF key are wrapped separately.
      const size=Number(f.size);
      if (!(size>0 && size<=LIMIT_) || payload?.modified!==f.modifiedTime ||
          typeof payload.packet!=='string' || payload.packet.length!==4*Math.ceil((size+28)/3) ||
          typeof payload.wrapped!=='string' || payload.wrapped.length<80 || payload.wrapped.length>2048 ||
          [payload.packet,payload.wrapped].some(p=>p.length%4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(p))) {
        throw Error('Unable to prepare this PDF. Refresh and try again.');
      }
      const meta={name:'HuyStamp encrypted download '+token.slice(0,8)+'.bin',parents:['root'],
        mimeType:'application/octet-stream',appProperties:{inkDownload:token}};
      created=Drive.Files.create(meta,Utilities.newBlob(payload.packet,meta.mimeType,meta.name),
        {fields:'id,ownedByMe,shared'});
      if (!created.ownedByMe || created.shared!==false) throw Error('Cannot confirm private storage.');
      if (access.usesRelay) {
        Drive.Permissions.create({type:'user',role:'reader',emailAddress:access.relay},created.id,{sendNotificationEmail:false});
      }
      const latest=ownedCopy_(id);
      checkSource(latest);
      if (!sharingDetails_(latest).canPreview) throw Error('PDF access changed. Refresh and try again.');
    }
    retired=lock_(()=>{
      const store=PropertiesService.getScriptProperties();
      const track=JSON.parse(store.getProperty('track:'+id) || 'null');
      const share=invitations_(store,f,manager);
      const grant=share.grants[viewer.label];
      if (track?.version!==3 || track.token!==token || track.owner!==share.owner || track.manager!==manager ||
          track.share!==share.token || !grant || 'preview:'+grant!==permissionId || !share.readers.includes(viewer.label) ||
          downloadAllowed_(track,grant)===enabled) throw Error('Viewer access changed. Refresh and try again.');
      if (!enabled) return removeDownloadGrant_(store,id,track,grant);
      const controls=securityState_();
      if (controls.sharing || controls.downloads) throw Error('Downloads are paused by the administrator.');
      if (!previewOpen_(track) || track.epoch!==current.epoch || track.modified!==f.modifiedTime ||
          !!track.download!==current.hasDownload) throw Error('Sharing changed. Refresh and try again.');
      if (created) track.download={file:created.id,size:payload.packet.length,wrapped:payload.wrapped,grants:[]};
      track.download.grants.push(grant);
      store.setProperty('track:'+id,JSON.stringify(track));
    });
  } catch (err) {
    if (created) trashPreviewFile_(created.id,token,'inkDownload');
    throw err;
  }
  if (retired) trashPreviewFile_(retired.file,retired.token,'inkDownload');
  note_(f,enabled?'downloadEnabled':'downloadDisabled',viewer.label);
  return accessDetails(id);
}

function updateSharing(id,token,epoch,enabled,expires) {
  const f=ownedCopy_(id);
  const manager=actor_();
  if (typeof enabled!=='boolean') throw Error('Invalid sharing setting.');
  if (enabled) {
    deadline_(expires);
    const access=accessDetails(id);
    if (access.review || !access.tracking?.url) throw Error('Check your private link file and PDF access first.');
  }
  lock_(()=>{
    const store=PropertiesService.getScriptProperties();
    const track=JSON.parse(store.getProperty('track:'+id) || 'null');
    if (track?.version!==3 || track.token!==token || track.epoch!==epoch ||
        track.owner!==f.owners[0].permissionId || track.manager!==manager) {
      throw Error('Sharing changed. Refresh and try again.');
    }
    if (enabled) {
      if (securityState_().sharing) throw Error('Sharing is paused by the administrator.');
      const share=invitations_(store,f,manager);
      if (track.invalid || track.modified!==f.modifiedTime || track.share!==share.token) {
        throw Error('This preview is outdated. Refresh to review sharing.');
      }
      track.expires=deadline_(expires);
      delete track.issue;
      track.checkedAt=Date.now();
    }
    track.enabled=enabled;
    // Old email codes and sessions must never reactivate after a pause or expiry.
    track.epoch=Utilities.getUuid();
    store.setProperty('track:'+id,JSON.stringify(track));
  });
  return accessDetails(id);
}

function stopPagePreview(id,token) {
  const f = ownedCopy_(id);
  return retirePreview_(id,token,actor_(),f.owners[0].permissionId);
}

function retirePreview_(id,token,manager,owner) {
  const track = lock_(()=>{
    const store = PropertiesService.getScriptProperties();
    const prior = JSON.parse(store.getProperty('track:'+id) || 'null');
    if (!prior || !token || prior.owner!==owner || prior.manager!==manager ||
        prior.token!==token) throw Error('Preview changed. Refresh and try again.');
    const share=JSON.parse(store.getProperty('share:'+id) || 'null');
    if (share?.manager===manager && share.owner===owner && share.requestMode) store.deleteProperty('viewInbox:'+share.requestMode);
    store.deleteProperty('track:'+id);
    store.deleteProperty('preview:'+prior.token);
    return prior;
  });
  const removed=trashPreviewFile_(track.file,track.token,'inkPreview');
  const downloadRemoved=!track.download || trashPreviewFile_(track.download.file,track.token,'inkDownload');
  const recoveryRemoved=!track.recovery || trashPreviewFile_(track.recovery,track.token,'inkLink');
  return downloadRemoved && removed && recoveryRemoved;
}

function clearPageActivity(id) {
  clearActivity_(id,'pages:');
}

function clearDownloadActivity(id) {
  clearActivity_(id,'downloads:');
}

function clearDeniedActivity(id) {
  clearActivity_(id,'denied:');
}

function clearActivity_(id,prefix) {
  const f = ownedCopy_(id);
  const lock=LockService.getUserLock();
  lock.waitLock(10000);
  try {
    lock_(()=>{
      const store = PropertiesService.getScriptProperties();
      const log = JSON.parse(store.getProperty(prefix+id) || 'null');
      if (log?.owner===f.owners[0].permissionId) store.deleteProperty(prefix+id);
    });
  } finally { lock.releaseLock(); }
}
