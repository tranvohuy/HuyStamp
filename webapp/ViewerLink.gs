// Private server helpers shared across the four versions of one script project.
// Configure Script Properties on Google. Never put installation values in source.
function ownerEmail_() {
  const value = (PropertiesService.getScriptProperties().getProperty('INKSTAMP_OWNER_EMAIL') || '').trim().toLowerCase();
  if (value.length>254 || !/^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(value)) {
    throw Error('HuyStamp owner is not configured. Check Script Properties.');
  }
  return value;
}

function deploymentUrl_(role) {
  const store = PropertiesService.getScriptProperties();
  const roles = ['ADMIN','MEMBER','VIEWER','SIGNIN'];
  const ids = roles.map(name=>(store.getProperty('INKSTAMP_'+name+'_ID') || '').trim());
  if (!roles.includes(role) || ids.some(id=>!/^[A-Za-z0-9_-]{20,256}$/.test(id)) ||
      new Set(ids).size!==roles.length) {
    throw Error('Configure four distinct HuyStamp deployment IDs in Script Properties.');
  }
  return 'https://script.google.com/macros/s/'+ids[roles.indexOf(role)]+'/exec';
}

// A missing deadline is valid only for a new, explicitly enabled permanent link.
// Version 2 was always time-limited. Zero was its revocation marker.
function previewOpen_(track) {
  if (!track || track.invalid || track.issue) return false;
  const future = Number.isSafeInteger(track.expires) && track.expires>Date.now();
  if (track.version===2) return future;
  return track.version===3 && track.enabled===true && !!track.epoch && !track.invalid &&
    (track.expires===null || future);
}

// Never cache these controls. Every deployment reads the same script property.
function securityState_() {
  const raw=PropertiesService.getScriptProperties().getProperty('security:v1');
  if (!raw) return {revision:'',generation:'',sharing:false,downloads:false,members:false};
  const state=JSON.parse(raw);
  if (!state?.revision || typeof state.generation!=='string' ||
      ['sharing','downloads','members'].some(key=>typeof state[key]!=='boolean')) {
    throw Error('Security settings unavailable.');
  }
  return state;
}

function sourceFresh_(track) {
  const now=Date.now();
  return Number.isSafeInteger(track.checkedAt) && track.checkedAt<=now && now-track.checkedAt<3600000;
}

function gmail_(email) {
  return typeof email==='string' && email.length<=254 && /^[a-z0-9]+(?:\.[a-z0-9]+)*@gmail\.com$/.test(email);
}

// The invitation ID changes on removal and re-invitation, even for the same Gmail address.
function downloadAllowed_(track,grant) {
  return track?.version===3 && typeof grant==='string' && !!grant && !!track.download?.file &&
    Array.isArray(track.download.grants) && track.download.grants.includes(grant);
}

// A missing, invalid or previous owner's setting must never enable mail.
function downloadMailSetting_(store,id,owner,manager) {
  try {
    const setting=JSON.parse(store.getProperty('downloadMail:'+id) || 'null');
    if (setting?.enabled===true && setting.owner===owner && setting.manager===manager &&
        typeof setting.name==='string' && setting.name) return setting;
  } catch (_) { /* Optional email must not prevent a download. */ }
  return null;
}

// One private inbox per opt-in. Changing the opt-in or deleting the link retires old requests.
function viewInbox_(store,mode,id,track) {
  const inbox=JSON.parse(store.getProperty('viewInbox:'+mode) || 'null');
  if (!inbox || inbox.file!==id || inbox.owner!==track.owner ||
      inbox.manager!==track.manager || inbox.token!==track.token) {
    return {file:id,owner:track.owner,manager:track.manager,token:track.token,items:[]};
  }
  const now=Date.now();
  inbox.items=inbox.items.filter(r=>r.rejected ? now-r.rejected<86400000 : now-r.time<7*86400000);
  return inbox;
}
