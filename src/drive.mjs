const hosted = !!window.google?.script?.run;
let savedOnly = false, nextToken = '', managerId = '', pending = false;

function rpc(method,...args) {
  return new Promise((resolve,reject) => {
    google.script.run.withSuccessHandler(resolve).withFailureHandler(reject)[method](...args);
  });
}

function panel(name,title) {
  for (const id of ['filesPanel','savePanel','accessPanel','adminPanel','digitalPanel','securityPanel']) if ($(id)) $(id).hidden = id !== name;
  $('cloudTitle').textContent = title;
  $('cloudStatus').textContent = '';
  if (!$('cloud').open) $('cloud').showModal();
  $('cloud').scrollTop = 0;
}

async function cloudAction(label,fn) {
  if (pending) return;
  pending = true;
  $('cloudStatus').textContent = label;
  const controls = $('cloud').querySelectorAll('input,button,select');
  controls.forEach(c => { c.inert = true; });
  try {
    const result = await fn();
    $('cloudStatus').textContent = result || '';
  } catch(err) {
    $('cloudStatus').textContent = err.message || 'Drive request failed. Try again.';
  } finally {
    controls.forEach(c => { c.inert = false; });
    pending = false;
  }
}
$('cloud').oncancel = e => { if (pending) e.preventDefault(); };
$('closeCloud').onclick = () => $('cloud').close();
$('cloud').onclose = () => {
  clearDigital();
  $('securityRows').replaceChildren();
  resetTracking();
  for (const id of ['people','events','files','pendingViews']) $(id).replaceChildren();
  for (const id of ['recipient','query','saveName']) $(id).value = '';
  for (const id of ['protectPanel','reviewAccess']) $(id).hidden = true;
  $('grantForm').hidden = false;
  $('account').textContent = $('savedName').textContent = '';
  $('savePreview').textContent = '';
  $('driveLink').removeAttribute('href');
  managerId = '';
};

function row(container,title,subtitle) {
  const r = document.createElement('div');
  r.className = 'fileRow';
  const text = document.createElement('div');
  const sub = document.createElement('small');
  sub.textContent = subtitle;
  text.append(title,sub);
  r.append(text);
  $(container).append(r);
  return r;
}
function button(r,label,action) {
  const el = document.createElement('button');
  el.textContent = label;
  el.onclick = action;
  r.append(el);
}

function listFiles(more = false, refresh = false) {
  return cloudAction('Looking for PDFs in your Google Drive…',async () => {
    if (!more) {
      $('files').replaceChildren();
      $('more').hidden = true;
    }
    const result = await rpc('listPdfs',$('query').value,more ? nextToken : '',savedOnly,refresh);
    $('account').textContent = 'Your Google Drive · ' + result.account + (result.cached ? ' · Cached for up to 30 seconds' : '');
    nextToken = result.next;
    $('more').hidden = !nextToken;
    for (const file of result.files) {
      const date=new Date(file.modified);
      const desc=(file.size/mb).toFixed(2)+' MB'+(Number.isFinite(date.getTime())?' · '+date.toLocaleDateString():'');
      const r = row('files',file.name,desc);
      if (file.manage) button(r,'Share & activity',() => manage(file.id));
      if (!pdf && file.readable && file.size<=20*mb) button(r,'Open',() => readFile(file.id));
      else if (!pdf) r.firstChild.lastChild.textContent += file.readable ? ' · Too large' : ' · Import disabled';
    }
    return !$('files').children.length && !nextToken ?
      (savedOnly ? 'No saved copies found. Open a PDF and choose Save a copy to Drive.' : 'No PDFs found.') : '';
  });
}
function browse(own) {
  savedOnly = own;
  $('query').value = '';
  $('ownerTools').hidden = !own;
  panel('filesPanel',own ? 'Your HuyStamp files' : 'Open from Google Drive');
  listFiles();
}
$('openDrive').onclick = () => browse(false);
$('myFiles').onclick = () => browse(true);
$('searchForm').onsubmit = e => { e.preventDefault(); listFiles(false,true); };
$('refreshFiles').onclick = () => listFiles(false,true);
$('more').onclick = () => listFiles(true);

function readFile(id) {
  return cloudAction('Opening PDF from Drive…', async () => {
    const file = await rpc('readPdf',id);
    const bytes = Uint8Array.from(atob(file.base64),c => c.charCodeAt(0));
    $('cloud').close();
    await openPdf(new File([bytes],file.name,{type:'application/pdf'}));
  });
}

function encodePdf(bytes) {
  let binary = '';
  for (let i=0; i<bytes.length; i+=32768) binary += String.fromCharCode(...bytes.subarray(i,i+32768));
  return btoa(binary);
}

function driveBase(name) {
  return name.trim().replace(/\.pdf$/i,'').replace(/-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/,'').trim();
}

function driveName(date) {
  const base = driveBase($('saveName').value);
  if (!base) return '';
  const pad = n => String(n).padStart(2,'0');
  const day = [date.getFullYear(),date.getMonth()+1,date.getDate()].map(pad).join('-');
  const time = [date.getHours(),date.getMinutes(),date.getSeconds()].map(pad).join('-');
  return base + '-' + day + '_' + time + '.pdf';
}

$('saveName').oninput = () => { $('savePreview').textContent = driveName(new Date()); };
function chooseSaveName() {
  const suffix = signedBytes ? '-digitally-signed' : marks.length ? '-signed' : '-copy';
  const base = driveBase($('filename').textContent).replace(/-(signed|copy)$/i,'');
  $('saveName').value = base.slice(0,160-suffix.length) + suffix;
  $('saveName').oninput();
  panel('savePanel',signedBytes ? 'Save digitally signed PDF' : 'Save to Google Drive');
}
$('saveDrive').onclick = chooseSaveName;
$('saveForm').onsubmit = e => {
  e.preventDefault();
  cloudAction('Saving a copy to your Google Drive…',async () => {
    const name = driveName(new Date());
    if (!name) throw Error('Enter a file name.');
    $('savePreview').textContent = name;
    const data = signedBytes || (marks.length ? await exportCopy() : source);
    if (data.length > 20*mb) throw Error('The copy exceeds HuyStamp’s 20 MB limit. Download it to your device instead.');
    const saved = await rpc('savePdf',name,encodePdf(data));
    panel('accessPanel','Saved to your Google Drive');
    managerId = saved.id;
    $('savedName').textContent = saved.name;
    $('driveLink').href = 'https://drive.google.com/file/d/'+saved.id+'/view';
    try { showAccess(await rpc('accessDetails',managerId)); }
    catch { throw Error('Saved successfully. Refresh to load sharing controls.'); }
  });
};

function showViewRequests(data,focusId) {
  const enabled=data.requestsEnabled===true;
  const control=$('enableViewRequests');
  control.checked=enabled;
  control.disabled=!enabled && !!(data.review || data.tracking?.invalid);
  $('requestNote').textContent=data.tracking?.legacy ?
    'Switch to a permanent link below to accept view requests.' :
    'Anyone with the active permanent link and a personal Gmail account can ask to view. The administrator’s account emails you for approval.';
  $('viewInbox').hidden=!enabled;
  $('pendingViews').replaceChildren();
  const requests=data.pendingViews || [];
  if (!enabled) return;
  if (!requests.length) row('pendingViews','No pending requests','');
  const ordered=focusId ? [...requests].sort((a,b)=>Number(b.id===focusId)-Number(a.id===focusId)) : requests;
  for (const request of ordered) {
    const card=row('pendingViews',request.email,'Requested '+new Date(request.time).toLocaleString());
    if (request.id===focusId) card.classList.add('reviewing');
    for (const action of ['approve','reject']) {
      const approve=action==='approve';
      const label=approve?'Approve':'Reject';
      button(card,label,()=>{
        const question=approve?'Allow '+request.email+' to preview “'+data.name+'” without downloads?' :
          'Reject the view request from '+request.email+'?';
        if (!confirm(question)) return;
        cloudAction('Updating request…',async()=>{
          showAccess(await rpc('reviewViewRequest',managerId,request.id,action));
          return approve?'Approved for preview only. They can reopen the same link.':'View request rejected.';
        });
      });
      card.lastChild.setAttribute('aria-description','For '+request.email);
      if (approve) {
        card.lastChild.className='primary';
        card.lastChild.disabled=!data.tracking?.active;
      }
    }
  }
  if (requests.length && !data.tracking?.active) row('pendingViews','Enable sharing before approving requests.','');
  $('pendingViews').querySelector('.reviewing')?.scrollIntoView({block:'nearest'});
}

$('enableViewRequests').onchange=()=>{
  const control=$('enableViewRequests');
  const enabled=control.checked;
  if (!enabled && $('pendingViews').querySelector('button') &&
      !confirm('Turn off view requests and discard pending requests? Existing viewers keep their access.')) {
    control.checked=true;
    return;
  }
  cloudAction('Saving view request setting…',async()=>{
    try {
      const details=await rpc('setViewRequests',managerId,enabled);
      showAccess(details);
      return enabled?'View requests enabled. Use the same permanent link for everyone.':'View requests disabled.';
    } catch(err) {
      control.checked=!enabled;
      throw err;
    }
  });
};
$('refreshViews').onclick=()=>manage(managerId);

function showAccess(data,focusId) {
  showTracking(data);
  $('savedName').textContent = data.name;
  $('driveLink').href = 'https://drive.google.com/file/d/'+managerId+'/view';
  $('reviewAccess').hidden = !data.review;
  $('grantForm').hidden = data.review;
  $('protectPanel').hidden = !data.review || data.restricted;
  $('people').replaceChildren();
  $('events').replaceChildren();
  for (const p of data.permissions) {
    const preview=p.type==='preview';
    const r = row('people',p.label,preview ? (p.canDownload?'Download enabled':'Preview only') : 'Direct Drive access · '+p.role);
    if (preview && (p.canDownload || (data.tracking?.active && data.tracking.url))) {
      button(r,p.canDownload?'Disable download':'Enable download',()=>changeViewerDownload(p,data));
      r.lastChild.setAttribute('aria-description','For '+p.label);
    }
    if (p.removable) button(r,'Remove',() => {
      if (r.querySelector('.confirm')) return;
      button(r,'Confirm removal',() => cloudAction('Removing access…',async () => {
        showAccess(await rpc('revokeView',managerId,p.removable));
        return p.type==='preview' ? 'Preview access removed.' : 'Direct Google Drive access removed.';
      }));
      r.lastChild.className = 'confirm';
    });
  }
  if (!data.permissions.length) row('people','Only you have access','');
  showViewRequests(data,focusId);
  const actions = {opened:'Opened PDF',preview:'Preview displayed',download:'Download requested',
    downloadEnabled:'Enabled download for',downloadDisabled:'Disabled download for',
    viewApproved:'Approved preview for',viewRejected:'Rejected view request from',
    invited:'Invited to preview',shared:'Granted Drive access to',removed:'Removed access for'};
  for (const ev of data.events) {
    row('events',ev.account,actions[ev.action]+' '+ev.recipient+' · '+new Date(ev.time).toLocaleString());
  }
  if (!data.events.length) row('events','No sharing history yet','');
}

function manage(id) {
  cloudAction('Checking ownership…',async () => {
    const details = await rpc('accessDetails',id,true);
    managerId = id;
    panel('accessPanel','Sharing & activity');
    showAccess(details);
  });
}
$('refresh').onclick = () => manage(managerId);
$('protect').onclick = () => cloudAction('Applying view-only settings…',async () => {
  showAccess(await rpc('protectViewers',managerId));
  return 'Drive restrictions applied. Remove direct access before inviting preview viewers.';
});
$('grantForm').onsubmit = e => {
  e.preventDefault();
  cloudAction('Granting viewer access…',async () => {
    const email = $('recipient').value.trim();
    const access=await rpc('grantView',managerId,email);
    showAccess(access);
    $('recipient').value = '';
    const next = !access.tracking ? 'Create one link for all invited viewers.' :
      access.tracking.active ? 'Send them the same link.' :
      access.tracking.legacy || access.tracking.invalid ? 'Check the preview settings.' : 'Sharing is off.';
    return 'Added '+email+' for preview only. '+next;
  });
};
async function copyViewerLink(field,success) {
  if (!field.value) return;
  field.select();
  try {
    await navigator.clipboard.writeText(field.value);
    $('cloudStatus').textContent = success;
  } catch {
    $('cloudStatus').textContent = document.execCommand('copy') ? success : 'Copy the selected link.';
  }
}

let checkingArchives=false;
async function checkArchives() {
  if (checkingArchives) return;
  checkingArchives=true;
  const status=$('archiveSummary');
  status.textContent='Checking older activity…';
  try {
    const result=await rpc('archiveActivity');
    if (result.busy) status.textContent='Another window is checking your archives.';
    else {
      const saved=result.saved ? 'Saved '+result.saved+(result.saved===1?' private activity archive':' private activity archives')+' to your Drive.' : '';
      const failed=result.failed ? 'Some activity could not be archived. Check PDF ownership and Drive storage, then retry.' : '';
      const more=result.more ? 'Select Check archives again for remaining files.' : '';
      status.textContent=[saved,failed,more].filter(Boolean).join(' ') || 'No older activity to archive.';
    }
  } catch (_) {
    status.textContent='Couldn’t check your activity archives. Select Check archives to retry.';
  } finally { checkingArchives=false; }
}
$('checkArchives').onclick=checkArchives;

if (hosted) {
  checkArchives();
  google.script.url?.getLocation(location=>{
    const route=location.parameter?.viewRequest;
    if (!route || $('cloud').open) return;
    panel('accessPanel','Review view request');
    $('accessPanel').hidden=true;
    cloudAction('Checking PDF ownership…',async()=>{
      const result=await rpc('openViewRequest',route);
      managerId=result.id;
      $('accessPanel').hidden=false;
      showAccess(result.details,result.requestId);
    });
  });
  $('private').textContent = 'Your workspace';
  for (const id of ['openDrive','myFiles']) $(id).hidden = false;
}
