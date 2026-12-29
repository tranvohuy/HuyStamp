// Editor deployments only. The viewer cannot write Drive files as a PDF owner.
// Keep a short recent history. Busy logs rotate sooner than quiet ones.
const ACTIVITY_RULES_ = {
  pages: {limit:40,keep:20,fields:['time','email','page']},
  downloads:{limit:20,keep:10,fields:['time','email','status']},
  denied:{limit:20,keep:10,fields:['time','email','reason']},
  pdf:   {limit:20,keep:10,fields:['time','account','action','recipient']}
};

function archiveSlice_(kind,raw,owner) {
  if (!raw) return [];
  const log=JSON.parse(raw);
  if (log.owner!==owner || !log.events?.length) return [];
  const rule=ACTIVITY_RULES_[kind];
  const cutoff=Date.now()-30*86400000;
  const firstOld=log.events.findIndex(e=>new Date(e.time).getTime()<cutoff);
  let keep=firstOld<0 ? log.events.length : firstOld;
  if (log.events.length>=rule.limit || raw.length>=6000) {
    keep=Math.min(keep,rule.keep,Math.floor(log.events.length/2));
  }
  return log.events.slice(keep);
}

function saveArchive_(file,batch) {
  const time=new Date().toISOString();
  const data={pdf:file.name,archivedAt:time};
  for (const [kind,events] of Object.entries(batch)) {
    data[kind==='pdf'?'sharing':kind]=events.map(event=>{
      const clean={};
      for (const field of ACTIVITY_RULES_[kind].fields) clean[field]=event[field];
      return clean;
    });
  }
  const tag=Utilities.getUuid();
  const meta={name:'HuyStamp activity '+time.replace(/[:.]/g,'-')+'.json',
    parents:['root'],mimeType:'application/json',appProperties:{inkActivity:tag}};
  const fields='id,ownedByMe,shared,trashed,mimeType,appProperties,owners(permissionId),size';
  const privateFile=f=>f?.ownedByMe && f.shared===false && !f.trashed &&
    f.owners?.[0]?.permissionId===file.owners[0].permissionId &&
    f.mimeType===meta.mimeType && f.appProperties?.inkActivity===tag;
  // Never append personal information to an existing file or a shared folder.
  const fresh=Drive.Files.create(meta,Utilities.newBlob('{}',meta.mimeType,meta.name),{fields});
  try {
    if (!privateFile(fresh)) throw Error();
    const payload=Utilities.newBlob(JSON.stringify(data,null,2),meta.mimeType,meta.name);
    const saved=Drive.Files.update({},fresh.id,payload,{fields});
    if (saved.id!==fresh.id || !privateFile(saved) || Number(saved.size)!==payload.getBytes().length) throw Error();
  } catch (_) {
    try { if (fresh.ownedByMe) Drive.Files.update({trashed:true},fresh.id,null,{fields:'id'}); } catch (_) {}
    throw Error('Private activity archive could not be verified.');
  }
}

function archiveOne_(file) {
  const store=PropertiesService.getScriptProperties();
  const owner=file.owners[0].permissionId;
  const batch={};
  for (const kind of Object.keys(ACTIVITY_RULES_)) {
    const events=archiveSlice_(kind,store.getProperty(kind+':'+file.id),owner);
    if (events.length) batch[kind]=events;
  }
  if (!Object.keys(batch).length) return false;
  saveArchive_(file,batch);
  // Drive I/O never holds the global lock. Only trim an unchanged suffix,
  // preserving new displays/denials that arrived while the upload ran.
  lock_(()=>{
    for (const [kind,events] of Object.entries(batch)) {
      const prop=kind+':'+file.id;
      const current=JSON.parse(store.getProperty(prop) || 'null');
      if (current?.owner!==owner ||
          JSON.stringify(current.events.slice(-events.length))!==JSON.stringify(events)) continue;
      current.events.splice(-events.length);
      if (current.events.length) store.setProperty(prop,JSON.stringify(current));
      else store.deleteProperty(prop);
    }
  });
  return true;
}

// A user lock serializes editors for this owner without blocking viewer calls.
function archiveActivity() {
  actor_();
  const lock=LockService.getUserLock();
  if (!lock.tryLock(100)) return {busy:true};
  try {
    const snapshot=PropertiesService.getScriptProperties().getProperties();
    const candidates=new Set();
    let owner;
    for (const [key,value] of Object.entries(snapshot)) {
      const match=/^(pages|denied|downloads|pdf):([a-zA-Z0-9_-]{8,180})$/.exec(key);
      if (!match) continue;
      if (!owner) owner=Drive.About.get({fields:'user(permissionId)'}).user.permissionId;
      if (!owner) throw Error();
      if (archiveSlice_(match[1],value,owner).length) candidates.add(match[2]);
    }
    let saved=0,failed=0;
    // Move past missing or transferred PDFs on subsequent bounded passes.
    const ids=Array.from(candidates);
    const cacheKey='activity-scan-v1';
    let start=0;
    try { start=Number(CacheService.getUserCache().get(cacheKey))%ids.length || 0; } catch (_) {}
    let examined=0;
    for (const id of ids.slice(start).concat(ids.slice(0,start))) {
      examined++;
      try {
        const file=ownedCopy_(id);
        if (file.owners[0].permissionId!==owner) continue;
        if (archiveOne_(file)) saved++;
      } catch (_) { failed++; }
      if (saved>=4 || failed>=8) break;
    }
    const more=examined<ids.length;
    if (more || start) {
      try { CacheService.getUserCache().put(cacheKey,String(more?start+examined-saved:0),600); }
      catch (_) { /* A future scan can start from the beginning. */ }
    }
    return {saved,failed,more};
  } catch (_) {
    throw Error('Could not check your private activity archives.');
  } finally { lock.releaseLock(); }
}
