// This file ships only in the MYSELF deployment. No viewer or member build has admin RPCs.
function actor_() {
  const email = Session.getActiveUser().getEmail().toLowerCase();
  if (!email || email !== ownerEmail_() || email !== Session.getEffectiveUser().getEmail().toLowerCase()) {
    throw Error('Only the HuyStamp creator can use this workspace.');
  }
  return email;
}

function listAccounts() {
  actor_();
  const store = PropertiesService.getScriptProperties();
  const records = store.getKeys().filter(key=>key.startsWith('user:'))
    .map(key=>JSON.parse(store.getProperty(key))).filter(Boolean);
  return records.map(r=>({id:r.id,email:r.email,status:r.status,changed:r.changed,
    invitedBy:r.invitedBy,mailFailed:!!r.mailFailed})).sort((a,b)=>b.changed-a.changed);
}

function reviewAccount(address,id,action) {
  const admin = actor_();
  if (typeof address !== 'string' || !address || address === admin) throw Error('Invalid account.');
  return lock_(() => {
    const store = PropertiesService.getScriptProperties();
    const key = 'user:'+address;
    const record = JSON.parse(store.getProperty(key) || 'null');
    const actions = {pending:['approve','decline'],approved:['revoke','resend']};
    if (!record || record.id !== id || record.email !== address ||
        !actions[record.status]?.includes(action)) throw Error('This request has changed. Refresh the list.');
    if (action === 'approve') {
      const invite = JSON.parse(store.getProperty('share:'+record.file) || 'null');
      if (invite?.version!==2 || invite.grants[address]!==record.token || !invite.readers.includes(address)) {
        throw Error('The original viewer invitation is no longer active. Decline this request.');
      }
    }
    if ((action==='approve' || action==='resend') && !gmail_(address)) throw Error('Only Gmail accounts can become members.');
    const memberUrl = action==='approve' || action==='resend' ? deploymentUrl_('MEMBER') : '';
    record.status = {approve:'approved',decline:'declined',revoke:'revoked',resend:'approved'}[action];
    record.changed = Date.now();
    record.mailFailed = false;
    delete record.file;
    delete record.token;
    store.setProperty(key,JSON.stringify(record));
    if (record.status === 'approved') {
      try {
        MailApp.sendEmail({
          to:address,subject:'HuyStamp · Your membership has been approved',
          body:['Welcome to HuyStamp! You can now open your member workspace.',
            'Sign in with '+address+' and allow HuyStamp to access your Google Drive.',
            memberUrl,
            'You can now sign your own PDFs, save copies to your Google Drive and share private previews. Membership leaves your existing access to shared PDFs unchanged. Only the PDF owner can enable downloads for you.',
            'If you did not request membership, you can ignore this email.'].join('\n\n')
        });
      } catch (_) {
        record.mailFailed = true;
        store.setProperty(key,JSON.stringify(record));
      }
    }
    return {status:record.status,mailFailed:record.mailFailed};
  });
}

// Admin-only operations. File names, addresses, tokens and IDs never leave this summary.
function emergencyOverview() {
  actor_();
  const {revision,sharing,downloads,members,changed}=securityState_();
  const properties=PropertiesService.getScriptProperties().getProperties();
  let links=0,suspended=0,grants=0;
  for (const [key,value] of Object.entries(properties)) {
    if (!key.startsWith('track:')) continue;
    links++;
    const record=JSON.parse(value);
    if (record.invalid || record.issue || (previewOpen_(record) && !sourceFresh_(record))) suspended++;
    grants+=record.download?.grants?.length || 0;
  }
  return {revision,sharing,downloads,members,changed:changed || null,links,suspended,grants};
}

function changeEmergency(action,revision) {
  actor_();
  lock_(()=>{
    const state=securityState_();
    if (revision!==state.revision) throw Error('Controls changed. Refresh Security and review them again.');
    if (action==='lockdown' || action==='resume') {
      state.sharing=state.downloads=state.members=action==='lockdown';
    } else if (['sharing','downloads','members'].includes(action)) {
      state[action]=!state[action];
    } else if (action!=='sessions') throw Error('Unknown security control.');
    state.revision=Utilities.getUuid();
    state.changed=Date.now();
    // A download-only change leaves reading sessions intact.
    if (action!=='downloads') state.generation=state.revision;
    PropertiesService.getScriptProperties().setProperty('security:v1',JSON.stringify(state));
  });
  return emergencyOverview();
}

// Admin only. Estimate UTF-8 bytes without returning keys, identifiers or values.
function storageSummary() {
  actor_();
  const properties=PropertiesService.getScriptProperties().getProperties();
  const buckets={activity:[],sharing:[],other:[]};
  for (const [key,value] of Object.entries(properties)) {
    const category=/^(pdf|pages|denied|downloads):/.test(key) ? 'activity' :
      /^(share|track|preview|downloadMail|viewInbox):/.test(key) ? 'sharing' : 'other';
    buckets[category].push(key,value);
  }
  const bytes=items=>items.length ? Utilities.newBlob(items.join('')).getBytes().length : 0;
  const activity=bytes(buckets.activity),sharing=bytes(buckets.sharing),other=bytes(buckets.other);
  return {capacity:500*1024,used:activity+sharing+other,activity,sharing,other};
}
