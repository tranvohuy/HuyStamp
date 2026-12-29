// Owner-only original checks. No original is shared with the preview deployment.
// Installable clock triggers run under their creator, even in the administrator HEAD.
function ensureOwnerClock_() {
  const lock=LockService.getUserLock();
  lock.waitLock(10000);
  try {
    if (!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='auditSharedFiles_')) {
      ScriptApp.newTrigger('auditSharedFiles_').timeBased().everyMinutes(15).create();
    }
  } finally { lock.releaseLock(); }
}

function ownerTracks_(account) {
  const snapshot=PropertiesService.getScriptProperties().getProperties();
  const records=[];
  for (const [key,value] of Object.entries(snapshot)) {
    if (!/^track:[a-zA-Z0-9_-]{8,180}$/.test(key)) continue;
    const track=JSON.parse(value);
    if (track.manager===account) records.push({id:key.slice(6),track});
  }
  if (!records.length) return [];
  const owner=Drive.About.get({fields:'user(permissionId)'}).user?.permissionId;
  if (!owner) throw Error('Could not confirm your Drive identity.');
  return records.filter(r=>r.track.owner===owner);
}

function startOwnerChecks_() {
  try {
    const account=actor_();
    const records=ownerTracks_(account);
    if (!records.length) return;
    ensureOwnerClock_();
    // Existing links need a first successful check on upgrade.
    checkOriginals_(records.filter(r=>!sourceFresh_(r.track)),false);
  } catch (_) {
    // The security panel must remain available even if scheduling fails.
    console.warn('Open Security to review automatic original checks.');
  }
}

function auditSharedFiles_() {
  const account=Session.getEffectiveUser().getEmail().trim().toLowerCase();
  if (!account) return;
  if (account!==ownerEmail_()) {
    const member=JSON.parse(PropertiesService.getScriptProperties().getProperty('user:'+account) || 'null');
    if (!gmail_(account) || member?.email!==account || member.status!=='approved' || securityState_().members) return;
  }
  const records=ownerTracks_(account);
  if (!records.length) {
    for (const t of ScriptApp.getProjectTriggers()) {
      if (t.getHandlerFunction()==='auditSharedFiles_') ScriptApp.deleteTrigger(t);
    }
    return;
  }
  checkOriginals_(records,false,true);
}

function inspectOriginal_(id,track,report) {
  let file;
  try {
    file=Drive.Files.get(id,{fields:'id,ownedByMe,owners(permissionId),trashed,mimeType,modifiedTime,appProperties,shared'+(report?',name':'')});
  } catch (_) { return {issue:'Missing or inaccessible original',retry:true}; }
  if (!file || file.trashed) return {issue:'Missing or trashed original',retry:true};
  if (!file.ownedByMe || file.owners?.[0]?.permissionId!==track.owner) return {issue:'Ownership changed'};
  if (file.mimeType!=='application/pdf' || file.appProperties?.inkstamp!=='1') return {issue:'Original replaced'};
  const result={manageable:true,name:report?file.name:''};
  if (file.shared===true) result.issue='Shared outside HuyStamp';
  else if (file.shared!==false) {
    // Drive may omit the flag. Inspect every permissions page in that case.
    try {
      let pageToken;
      do {
        const page=Drive.Permissions.list(id,{fields:'nextPageToken,permissions(role,deleted)',pageToken});
        if ((page.permissions || []).some(p=>!p.deleted && p.role!=='owner')) {
          result.issue='Shared outside HuyStamp';
          break;
        }
        pageToken=page.nextPageToken;
      } while (pageToken);
    } catch (_) { result.issue='Cannot verify Drive privacy'; result.retry=true; }
  }
  if (!result.issue && (!file.modifiedTime || file.modifiedTime!==track.modified)) result.issue='Original changed';
  return result;
}

// Drive reads stay outside the global lock. Do not overwrite a replacement link,
// a later check or permission changes made while the read was in flight.
function checkOriginals_(records,report,automatic=false) {
  const store=PropertiesService.getScriptProperties();
  const rows=[];
  for (const {id,track:before} of records) {
    if (!report && (before.invalid || !previewOpen_(before))) continue;
    const started=Date.now();
    const result=inspectOriginal_(id,before,report);
    const row=lock_(()=>{
      const track=JSON.parse(store.getProperty('track:'+id) || 'null');
      if (!track || track.token!==before.token || track.owner!==before.owner || track.manager!==before.manager) return;
      const share=JSON.parse(store.getProperty('share:'+id) || 'null');
      const matches=share?.version===2 && share.manager===track.manager && share.owner===track.owner && share.token===track.share;
      const issue=result.issue || (!matches ? 'Sharing record changed' : '');
      if (!track.invalid && (track.checkedAt || 0)<=started && track.epoch===before.epoch) {
        if (issue) {
          // A temporary Drive failure pauses the link. Only the owner can
          // explicitly re-enable it after the identical private file is verified.
          track.invalid=!(matches && result.retry && track.version===3);
          track.enabled=false;
          track.issue=issue;
          track.epoch=Utilities.getUuid();
        } else {
          track.checkedAt=started;
          if (automatic) track.automaticAt=started;
        }
        store.setProperty('track:'+id,JSON.stringify(track));
      }
      if (!report) return;
      const denied=JSON.parse(store.getProperty('denied:'+id) || 'null');
      const viewers=matches ? share.readers : [];
      return {id,name:result.name || 'Unavailable PDF · '+track.token.slice(0,8),token:track.token,
        manageable:!!result.manageable,issue:issue || (track.invalid?track.issue || 'Outdated preview':
          track.issue?'Review the restored PDF before enabling sharing':''),
        automaticAt:track.automaticAt || null,
        // Use an explicit display value so a missing nested null cannot become an invalid date.
        expires:track.expires===null?'never':track.expires,checkedAt:track.checkedAt || null,viewers:viewers.length,
        downloads:viewers.filter(email=>downloadAllowed_(track,share.grants[email])).length,
        denied:denied?.owner===track.owner ? denied.events.length : 0,
        requests:!!(matches && share.requestMode),status:track.invalid || track.issue?'Suspended':
          track.expires!==null && track.expires<=Date.now()?'Expired':!previewOpen_(track)?'Disabled':
          !sourceFresh_(track)?'Check overdue':!viewers.length?'No viewers':'Active'};
    });
    if (row) rows.push(row);
  }
  return rows;
}

function securityDashboard() {
  const account=actor_();
  const records=ownerTracks_(account);
  let scheduled=false;
  if (records.length) {
    try { ensureOwnerClock_(); scheduled=true; } catch (_) { /* Show warning in panel. */ }
  }
  const rows=checkOriginals_(records,true);
  const {sharing,downloads}=securityState_();
  return {rows,scheduled,sharing,downloads};
}

// A missing or transferred original cannot pass ownedCopy_. Match BOTH stable
// Drive owner ID and current account against the original invitation instead.
function retireSecurityLink(id,token) {
  const manager=actor_();
  const owner=Drive.About.get({fields:'user(permissionId)'}).user?.permissionId;
  if (!owner || typeof id!=='string' || !/^[a-zA-Z0-9_-]{8,180}$/.test(id)) throw Error('Cannot confirm ownership.');
  return retirePreview_(id,token,manager,owner);
}
