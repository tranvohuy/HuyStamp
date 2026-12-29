let sharedPreview = null;
let savedWatermark=null,markRevision='';
function watermarkDraft() {
  return $('markEnabled').checked ? {
    text:$('markText').value.trim(), timestamp:$('markTime').checked,
    opacity:Number($('markOpacity').value), placement:$('markPlacement').value
  } : null;
}
function previewMark() {
  const draft=watermarkDraft();
  $('markOptions').hidden=!draft;
  const dirty=JSON.stringify(draft)!==JSON.stringify(savedWatermark);
  $('watermarkState').textContent=dirty?'Unsaved':savedWatermark?'On':'Off';
  $('watermarkState').classList.toggle('on',!!savedWatermark && !dirty);
  $('markActions').hidden=!dirty;
  $('markStatus').textContent=dirty ? 'Save to apply changes. Viewers will need to reopen the link for new pages.' : '';
  const canvas=$('markSample');
  const ctx=canvas.getContext('2d');
  ctx.clearRect(0,0,canvas.width,canvas.height);
  if (!draft) return;
  ctx.fillStyle='#dce3ef';
  ctx.fillRect(65,55,315,25);
  for (let i=0;i<11;i++) ctx.fillRect(65,125+i*40,i%4===3 ? 515 : 870,9);
  drawPreviewWatermark(ctx,{...draft,started:draft.timestamp ? Date.now() : null},'viewer@example.org');
}
function showMark(mark=null,revision='') {
  markRevision=revision;
  $('markEnabled').checked=!!mark;
  $('markText').value=mark?.text ?? 'CONFIDENTIAL';
  $('markTime').checked=!!mark?.timestamp;
  $('markOpacity').value=mark?.opacity ?? 12;
  $('markPlacement').value=mark?.placement ?? 'repeat';
  savedWatermark=watermarkDraft();
  previewMark();
}
$('watermarkBox').oninput=previewMark;
$('cancelMark').onclick=()=>showMark(savedWatermark,markRevision);
$('saveMark').onclick=()=>cloudAction('Saving watermark…',async()=>{
  try {
    const result=await rpc('setPreviewWatermark',managerId,markRevision,watermarkDraft());
    showMark(result.watermark,result.watermarkRevision);
    $('markStatus').textContent=savedWatermark?'Watermark saved for all viewers.':'Watermark turned off.';
    return $('markStatus').textContent;
  } catch (err) {
    $('markStatus').textContent=err.message || 'Couldn’t save this watermark. Try again.';
    throw err;
  }
});
let expiryTimer;
function resetTracking(watermark,watermarkRevision) {
  $('watermarkBox').open=false;
  showMark(watermark,watermarkRevision);
  clearTimeout(expiryTimer);
  sharedPreview = null;
  $('relayEmail').textContent = '';
  $('trackLink').value = '';
  $('deleteOptions').open = false;
  $('sharingBox').hidden = true;
  $('trackProgress').textContent = '';
  $('pageEvents').replaceChildren();
  $('deniedEvents').replaceChildren();
  $('downloadEvents').replaceChildren();
  $('downloadMail').checked=false;
  $('downloadMailStatus').textContent='';
  $('archiveNote').textContent='';
}

function showExpiry(value) {
  $('useExpiry').checked = !!value;
  const date = new Date(value || 0);
  $('expiresAt').value = value ? new Date(value-date.getTimezoneOffset()*60000).toISOString().slice(0,16) : '';
  $('useExpiry').onchange();
}
$('useExpiry').onchange=()=>{
  $('expiryDate').hidden=!$('useExpiry').checked;
  $('noExpiry').hidden=$('useExpiry').checked;
};
function readExpiry() {
  if (!$('useExpiry').checked) return null;
  const time = new Date($('expiresAt').value).getTime();
  if (!Number.isFinite(time) || time<=Date.now()) {
    $('expiresAt').focus();
    throw Error('Choose a future date and time or uncheck Set expiration.');
  }
  return time;
}

function showLinkState(track,hasViewers) {
  const expired = track.expires!==null && track.expires<=Date.now();
  const on = track.enabled && !expired;
  const editable = !track.invalid && !!track.url;
  $('linkState').textContent = track.invalid ? 'Preview out of date' :
    expired ? 'Sharing expired' : !on ? 'Sharing disabled' : !hasViewers ? 'No viewers' : 'Sharing enabled';
  $('expires').textContent = track.pages+' pages'+(track.invalid ? '' : ' · '+(track.expires===null ?
    'No expiration' : (expired?'Expired ':'Expires ')+new Date(track.expires).toLocaleString()));
  $('trackRow').hidden=!editable;
  $('trackLink').value=track.url || '';
  $('linkWarning').hidden=editable;
  $('linkWarning').textContent=track.invalid ?
    'Sharing stopped because the PDF or its access changed. Delete this link and create a new preview.' :
    'Restore the private link file ending in '+track.token.slice(0,8)+'.json in your Google Drive and keep it private, then refresh. Previously sent links may still work.';
  $('disableShare').hidden=!on;
  $('editExpiry').hidden=!editable || !on;
  $('editLink').hidden=!editable || on;
  $('saveLink').textContent=on?'Save expiration':'Enable sharing';
  $('cancelExpiry').hidden=!on;
  showExpiry(expired ? null : track.expires);
  if (on && track.expires) {
    expiryTimer=setTimeout(()=>showLinkState(track,hasViewers),Math.min(2147483647,track.expires-Date.now()+50));
  }
}

function showTracking({canPreview,tracking,relay,usesRelay,archiveStatus,pageEvents=[],deniedEvents=[],downloadEvents=[],downloadMail=false,watermark,watermarkRevision}) {
  resetTracking(watermark,watermarkRevision);
  sharedPreview=tracking;
  $('relayEmail').textContent = relay || '';
  $('relayNote').hidden = !usesRelay;
  const legacy = !!tracking?.legacy;
  const create = canPreview && !!relay && (!tracking || legacy);
  $('sharingBox').hidden = !create && !tracking;
  $('trackSetup').hidden = !create && !legacy;
  $('tracking').hidden = !tracking || legacy;
  $('deleteOptions').hidden = !tracking;
  $('startTrack').hidden = !create;
  $('legacyNote').hidden = !legacy;
  $('setupHeading').textContent = legacy ? 'Earlier 7-day link' : 'One link for this PDF';
  $('startTrack').textContent = legacy ? 'Switch to permanent link' : 'Create link';
  if (legacy) {
    $('legacyNote').textContent = (tracking.active ?
      'Active until '+new Date(tracking.expires).toLocaleString()+'. ' : 'This link is inactive. ')+
      'HuyStamp can’t recover the old link. Switching replaces it once. Send the new link to your viewers.';
  }
  $(create?'newExpiry':'existingExpiry').append($('expiryOptions'));
  if (create) showExpiry(null);
  if (tracking && !legacy) showLinkState(tracking,canPreview);
  $('archiveNote').textContent=(archiveStatus==='failed' ? 'Couldn’t archive older activity. Check Drive storage and refresh. ' :
    archiveStatus==='saved' ? 'Saved a private archive. ' : '')+
    'For older records, search your Google Drive for “activity” and the archive date. Clearing recent history leaves archives in Drive.';
  $('downloadMail').checked=downloadMail===true;
  showDownloadHistory(downloadEvents);
  $('clearDenied').hidden = !deniedEvents.length;
  for (const ev of deniedEvents) {
    row('deniedEvents',ev.email || 'Unverified account',ev.reason+' · '+new Date(ev.time).toLocaleString());
  }
  if (!deniedEvents.length) row('deniedEvents','No denied attempts recorded.','');
  $('clearPages').hidden = !pageEvents.length;
  const byEmail = new Map();
  for (const ev of pageEvents) {
    if (!byEmail.has(ev.email)) byEmail.set(ev.email,[]);
    byEmail.get(ev.email).push(ev);
  }
  for (const [email,events] of byEmail) {
    const summary = document.createElement('summary');
    const pages = [...new Set(events.map(e=>e.page))].sort((a,b)=>a-b);
    summary.textContent = email+' · '+(pages.length===1?'Page ':'Pages ')+pages.join(', ');
    const detail = document.createElement('details');
    detail.append(summary);
    for (const e of events) {
      const line = document.createElement('small');
      line.textContent = 'Page '+e.page+' · '+new Date(e.time).toLocaleString();
      detail.append(line);
    }
    row('pageEvents',detail,'Last display · '+new Date(events[0].time).toLocaleString());
  }
  if (pageEvents.length) row('pageEvents','Recent displays only','Up to 80 events per file. A display does not confirm reading.');
  else if (tracking) row('pageEvents','No page displays recorded yet','');
}

function showDownloadHistory(events) {
  $('clearDownloads').hidden=!events.length;
  if (!events.length) {
    row('downloadEvents','No recent download requests.','');
    return;
  }
  const labels={sent:'Sent',denied:'Denied',unavailable:'Unavailable'};
  const byEmail=new Map();
  for (const event of events) {
    if (!byEmail.has(event.email)) byEmail.set(event.email,[]);
    byEmail.get(event.email).push(event);
  }
  for (const [email,requests] of byEmail) {
    const detail=document.createElement('details');
    const summary=document.createElement('summary');
    const counts=document.createElement('span');
    const count=status=>requests.filter(e=>e.status===status).length;
    counts.textContent=count('sent')+' sent · '+count('denied')+' denied'+
      (count('unavailable')?' · '+count('unavailable')+' unavailable':'');
    summary.append(email,counts);
    detail.append(summary);
    for (const request of requests) {
      const line=document.createElement('small');
      line.textContent=labels[request.status]+' · '+new Date(request.time).toLocaleString();
      detail.append(line);
    }
    row('downloadEvents',detail,'Last request · '+new Date(requests[0].time).toLocaleString());
  }
  row('downloadEvents','Recent requests only','Counts cover up to 40 recent requests per PDF. Archived requests are excluded.');
}

async function encryptedDownload(file,track) {
  const [token,secret]=track.url.split('#')[1].split('.');
  if (token!==track.token || !/^[0-9a-f]{64}$/.test(secret)) throw Error('Refresh the sharing link and try again.');
  const encoder=new TextEncoder();
  async function seal(raw,data,purpose) {
    const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const additionalData=encoder.encode(purpose+':'+token);
    const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,data);
    const packet=new Uint8Array(12+ciphertext.byteLength);
    packet.set(iv);
    packet.set(new Uint8Array(ciphertext),12);
    return encodePdf(packet);
  }
  // A preview link alone cannot decrypt the .bin file. Release the wrapped key only with a download grant.
  const raw=crypto.getRandomValues(new Uint8Array(32));
  const linkKey=Uint8Array.from(secret.match(/../g),s=>parseInt(s,16));
  const info=encoder.encode(JSON.stringify({name:file.name,key:encodePdf(raw)}));
  const binary=atob(file.base64);
  const bytes=new Uint8Array(binary.length);
  for (let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
  return {modified:file.modified,wrapped:await seal(linkKey,info,'key'),packet:await seal(raw,bytes,'pdf')};
}

function changeViewerDownload(viewer,data) {
  const enable=!viewer.canDownload;
  const track=data.tracking;
  if (enable && !confirm('Allow '+viewer.label+' to download the complete PDF, including metadata and attachments? '+
      'They can keep or forward copies even after you disable downloading.'+
      (track.hasDownload ? '' : ' HuyStamp saves an encrypted copy in your Google Drive.'+
        (data.usesRelay ? ' Only the encrypted copy is shared with the administrator ('+data.relay+').' : '')))) return;
  return cloudAction(enable?'Enabling download…':'Disabling download…',async()=>{
    const payload=enable && !track.hasDownload ? await encryptedDownload(await rpc('readPdf',managerId),track) : null;
    showAccess(await rpc('setViewerDownload',managerId,viewer.removable,track.token,enable,payload));
    return enable ? 'Download enabled for '+viewer.label+'. Ask them to reopen the same link.' :
      'Download disabled for '+viewer.label+'. They can still view the preview.';
  });
}

async function encryptedPreview(file) {
  if (await ready === false) throw Error('PDF tools unavailable.');
  const job = viewer.getDocument({data:Uint8Array.from(atob(file.base64),c=>c.charCodeAt(0)),
    isEvalSupported:false,useWorkerFetch:false,BinaryDataFactory:LocalData,stopAtErrors:true});
  job.onPassword=()=>job.destroy();
  const packets=[];
  const raw=crypto.getRandomValues(new Uint8Array(32));
  const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);
  try {
    const doc=await job.promise;
    if (doc.numPages>200) throw Error('Tracked previews support up to 200 pages.');
    const canvas=document.createElement('canvas');
    let size=0;
    for (let n=1;n<=doc.numPages;n++) {
      $('trackProgress').textContent='Preparing page '+n+' of '+doc.numPages+'…';
      const page=await doc.getPage(n);
      const {width,height}=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:1600/Math.max(width,height)});
      canvas.width=Math.ceil(viewport.width);
      canvas.height=Math.ceil(viewport.height);
      await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
      const image=canvas.toDataURL('image/jpeg',0.84).split(',')[1];
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(String(n))},
        key,Uint8Array.from(atob(image),c=>c.charCodeAt(0)));
      const packet=new Uint8Array(12+ciphertext.byteLength);
      packet.set(iv);
      packet.set(new Uint8Array(ciphertext),12);
      const encoded=encodePdf(packet);
      size+=encoded.length+3;
      if (size+2>12*mb) throw Error('The encrypted preview exceeds 12 MB. Choose a smaller document.');
      packets.push(encoded);
      page.cleanup();
    }
  } finally { await job.destroy(); }
  $('trackProgress').textContent='Saving encrypted pages…';
  return {packets,secret:Array.from(raw,b=>b.toString(16).padStart(2,'0')).join('')};
}

$('startTrack').onclick=()=>cloudAction('Preparing preview…',async()=>{
  const expires=readExpiry();
  const replace=sharedPreview?.legacy ? sharedPreview.token : null;
  if (replace && !confirm('Replace the old link? It will stop working. Your viewers and history stay in place. Send viewers the new link.')) return;
  $('trackProgress').textContent='Reading PDF…';
  try {
    const file=await rpc('readPdf',managerId);
    const {packets,secret}=await encryptedPreview(file);
    const result=await rpc('createPagePreview',managerId,file.modified,packets,secret,expires,replace);
    const details=await rpc('accessDetails',managerId);
    showAccess(details);
    $('sharingBox').scrollIntoView({block:'nearest'});
    if (!result.cleaned) return 'Link created. Check your Google Drive for the old encrypted preview.';
    return details.tracking?.url ? 'Link ready. You can copy it again from Share & activity.' :
      'Link created. Refresh to check the private link file.';
  } catch(e) {
    $('trackProgress').textContent=e.message;
    throw e;
  }
});
$('copyTrack').onclick=()=>copyViewerLink($('trackLink'),'Link copied.');
$('editExpiry').onclick=()=>{
  $('editExpiry').hidden=true;
  $('editLink').hidden=false;
  $('useExpiry').focus();
};
$('cancelExpiry').onclick=()=>{
  showExpiry(sharedPreview.expires);
  $('editLink').hidden=true;
  $('editExpiry').hidden=false;
};
function changeSharing(enabled) {
  const {token,epoch}=sharedPreview;
  return cloudAction('Updating sharing…',async()=>{
    const expires=enabled ? readExpiry() : null;
    const details=await rpc('updateSharing',managerId,token,epoch,enabled,expires);
    showAccess(details);
    return enabled ? 'Sharing updated. The link stays the same. Viewers must sign in again.' :
      'Sharing disabled for everyone. Enable sharing to reuse this link.';
  });
}
$('saveLink').onclick=()=>changeSharing(true);
$('disableShare').onclick=()=>{
  if (confirm('Disable sharing for everyone? Your link, viewer list and activity will stay in place.')) changeSharing(false);
};
$('stopTrack').onclick=()=>{
  if (!confirm('Permanently delete this link? It cannot be reused. The PDF, viewer list and activity history will stay.')) return;
  cloudAction('Deleting link…',async()=>{
    const removed=await rpc('stopPagePreview',managerId,sharedPreview.token);
    showAccess(await rpc('accessDetails',managerId));
    return removed?'Link deleted.':'Link deleted. Check your Google Drive for leftover preview or link files.';
  });
};
$('downloadMail').onchange=()=>{
  const control=$('downloadMail');
  const status=$('downloadMailStatus');
  const enabled=control.checked;
  cloudAction('Saving email preference…',async()=>{
    status.textContent='Saving…';
    try {
      const saved=await rpc('setDownloadMail',managerId,enabled);
      if (saved!==enabled) throw Error();
      status.textContent=enabled?'Download emails are on.':'Download emails are off.';
    } catch (_) {
      control.checked=!enabled;
      status.textContent='Couldn’t confirm the change. Refresh to check your setting.';
    }
  });
};
$('refreshDownloads').onclick=()=>manage(managerId);
$('clearDownloads').onclick=()=>{
  if (!confirm('Clear recent download history for this PDF? Permissions, other activity and Drive archives will stay.')) return;
  cloudAction('Clearing download history…',async()=>{
    await rpc('clearDownloadActivity',managerId);
    showAccess(await rpc('accessDetails',managerId));
    return 'Download history cleared.';
  });
};
$('refreshDenied').onclick=()=>manage(managerId);
$('clearDenied').onclick=()=>{
  if (!confirm('Clear recent denied attempts? Page history and Drive archives will stay.')) return;
  cloudAction('Clearing denied attempts…',async()=>{
    await rpc('clearDeniedActivity',managerId);
    showAccess(await rpc('accessDetails',managerId));
    return 'Denied attempts cleared.';
  });
};
$('clearPages').onclick=()=>{
  if (!confirm('Clear recent page activity? Drive archives will stay.')) return;
  cloudAction('Clearing page activity…',async()=>{
    await rpc('clearPageActivity',managerId);
    showAccess(await rpc('accessDetails',managerId));
    return 'Page activity cleared.';
  });
};
