// A private, user-owned Drive file is the only persistent key store.
// Accept just the certificate and encrypted envelope. Never log payloads or cache key material.
const KEY_FILE_ = 'HuyStamp signing key.json';
const KEY_FIELDS_ = 'id,version,name,ownedByMe,shared,trashed,mimeType,size,modifiedTime,appProperties';

function privateJson_(file) {
  return file && file.ownedByMe && file.shared === false && !file.trashed &&
    file.mimeType === 'application/json' && Number(file.size) > 0 && Number(file.size) <= 12000;
}

function keyRevision_(file) {
  if (!file) return null;
  if (!file.id || !file.version) throw Error('Could not confirm the signing key version.');
  return file.id+':'+file.version;
}

function keyEnvelope_(input) {
  const binary = (value,min,max) => typeof value === 'string' && value.length >= min &&
    value.length <= max && value.length % 4 === 0 && /^[a-zA-Z0-9+/]+={0,2}$/.test(value);
  if (!input || input.version !== 1 || !binary(input.salt,24,24) || !binary(input.iv,16,16) ||
      !binary(input.certificate,600,6000) || !binary(input.encryptedPrivateKey,2000,4000) ||
      Object.keys(input).length !== 5) throw Error('Invalid HuyStamp key file.');
  return {version:1,salt:input.salt,iv:input.iv,certificate:input.certificate,encryptedPrivateKey:input.encryptedPrivateKey};
}

function ownKeyFile_() {
  const files = Drive.Files.list({
    q:"trashed=false and 'me' in owners and appProperties has { key='inkstampKey' and value='v1' }",
    spaces:'drive',pageSize:2,fields:'nextPageToken,incompleteSearch,files('+KEY_FIELDS_+')'
  });
  if (files.incompleteSearch || files.nextPageToken || files.files?.length > 1) {
    throw Error('Cannot identify a unique key. Check for duplicate HuyStamp key files in your Google Drive.');
  }
  const file = files.files?.[0];
  if (file && !privateJson_(file)) {
    throw Error('The signing key must be a private, unshared file in your Google Drive.');
  }
  return file;
}

// DriveApp needs read access even when Drive.Files can create an app-owned file.
const KEY_READ_SCOPE_ = 'https://www.googleapis.com/auth/drive.readonly';
function keyReadAuthorization_() {
  const info = ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL,[KEY_READ_SCOPE_]);
  return info.getAuthorizationStatus() === ScriptApp.AuthorizationStatus.REQUIRED;
}

// Called only after the workspace's actor check. Keep consent in the
// USER_ACCESSING web app and let Google interrupt this request for consent.
function driveConsentPage_() {
  ScriptApp.requireScopes(ScriptApp.AuthMode.FULL,[KEY_READ_SCOPE_]);
  const message = keyReadAuthorization_()
    ? '<h1>Drive permission is still missing</h1><p>Use the same Google account as your HuyStamp workspace. If you see a request for project access, close it without sending.</p>'
    : '<h1>Drive access confirmed</h1><p>Close this tab, return to HuyStamp and select <strong>Check again</strong>.</p>';
  return HtmlService.createHtmlOutput('<main style="max-width:440px;margin:12vh auto;padding:24px;font:16px/1.5 system-ui;color:#14223e">'+message+'</main>')
    .setTitle('HuyStamp · Drive permission').addMetaTag('viewport','width=device-width, initial-scale=1');
}

function getSigningKey(allowRecovery) {
  const account = actor_();
  if (keyReadAuthorization_()) {
    return {account,authorizationRequired:true,workspaceUrl:deploymentUrl_(SIGNING_WORKSPACE_)};
  }
  const file = ownKeyFile_();
  if (!file) return {account,envelope:null,revision:null};
  const revision = keyRevision_(file);
  try { return {account,envelope:readKeyFile_(file,account,true),revision}; }
  catch (err) {
    // Only expose replacement controls for one unchanged, private file.
    if (allowRecovery !== true || actor_() !== account || keyRevision_(ownKeyFile_()) !== revision) throw err;
    return {account,revision,readError:err.message};
  }
}

function readKeyFile_(file,account,active) {
  let json, opened;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) {
      Utilities.sleep(500);
      const current = active ? ownKeyFile_() : keyMetadata_(file.id);
      if (actor_() !== account || !privateJson_(current) || keyRevision_(current) !== keyRevision_(file)) {
        throw Error('The signing key or account changed. Close and reopen Signing key.');
      }
    }
    try {
      opened = false;
      const source = DriveApp.getFileById(file.id);
      opened = true;
      json = source.getBlob().getDataAsString('UTF-8');
      if (json) break;
    } catch (_) { /* Drive errors can contain private file details. */ }
  }
  if (!opened) throw Error('Google Drive could not open the signing key. Check that you can access the file in the same Google account. Keep it private and in place.');
  if (!json) throw Error('Google Drive could not read the signing key. Keep the file in place and reopen Signing key later.');
  let data;
  try { data = JSON.parse(json.replace(/^\uFEFF/,'')); }
  catch (_) { throw Error('The signing key file contains invalid JSON. Keep the original file private and check its version history in Drive.'); }
  try { return keyEnvelope_(data); }
  catch (_) { throw Error('The signing key format is incomplete or unsupported. Keep the original file private and check its version history in Drive.'); }
}

function keyMetadata_(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{8,180}$/.test(id)) throw Error('Invalid key selection.');
  try { return Drive.Files.get(id,{fields:KEY_FIELDS_}); }
  catch (_) { throw Error('Could not check the selected file in Google Drive.'); }
}

function keyAccount_(expected) {
  const account = actor_();
  if (account !== expected) throw Error('Your account changed. Reopen Signing key.');
  if (keyReadAuthorization_()) throw Error('Drive read permission is required. Close and reopen Signing key.');
  return account;
}

const KEY_FOLDER_ = 'application/vnd.google-apps.folder';

function keyCandidate_(file) {
  return privateJson_(file) && !/^(Huy|Ink)stamp (private link|activity)\b/i.test(file.name);
}

// Recent and filename searches span Drive. Folder browsing stays within one
// parent. Only return display metadata, never the file contents or Drive URLs.
function listKeyBackups(expected,token,folder='',prefix='') {
  keyAccount_(expected);
  if (typeof folder !== 'string' || (folder && folder !== 'root' && !/^[\w-]{8,180}$/.test(folder))) {
    throw Error('Invalid Google Drive folder.');
  }
  const name = String(prefix || '').trim().slice(0,120).replace(/\\/g,'\\\\').replace(/'/g,"\\'");
  let q = "trashed=false and 'me' in owners and (mimeType='application/json'";
  if (folder && !name) q += " or mimeType='"+KEY_FOLDER_+"'";
  q += ')';
  if (name) q += " and name contains '"+name+"'";
  else if (folder) q += " and '"+folder+"' in parents";
  const options = {
    q,spaces:'drive',orderBy:folder && !name ? 'name_natural' : 'modifiedTime desc',pageSize:60,
    fields:'nextPageToken,incompleteSearch,files('+KEY_FIELDS_+')'
  };
  if (token) options.pageToken = String(token);
  let result;
  try { result = Drive.Files.list(options); }
  catch (_) { throw Error('Could not list files in Google Drive. Refresh and try again.'); }
  if (result.incompleteSearch) throw Error('Google Drive returned incomplete results. Refresh and try again.');
  const files = [];
  for (const f of result.files || []) {
    if (folder && !name && f.mimeType === KEY_FOLDER_ && f.ownedByMe && !f.trashed) {
      files.push({id:f.id,name:f.name,folder:true});
    } else if (keyCandidate_(f)) {
      files.push({id:f.id,name:f.name,modified:f.modifiedTime,size:Number(f.size),
        revision:keyRevision_(f),active:f.appProperties?.inkstampKey === 'v1'});
    }
  }
  return {next:result.nextPageToken || '',files};
}

function readKeyBackup(expected,id,revision) {
  const account = keyAccount_(expected);
  const file = keyMetadata_(id);
  if (!keyCandidate_(file) || file.appProperties?.inkstampKey === 'v1') {
    throw Error('Select a private JSON backup that you own.');
  }
  if (keyRevision_(file) !== revision) throw Error('The selected file changed. Choose it again.');
  const data = readKeyFile_(file,account,false);
  const current = keyMetadata_(id);
  if (!keyCandidate_(current) || current.appProperties?.inkstampKey === 'v1' ||
      keyRevision_(current) !== revision || actor_() !== account) throw Error('The selected file changed. Choose it again.');
  return data;
}

function setKeyState_(id,state,name) {
  return Drive.Files.update({name,appProperties:{inkstampKey:state}},id,null,{fields:KEY_FIELDS_});
}

// Write and verify a separate encrypted file. Never write new key bytes into
// an old Drive file, and never delete an original, even after a failed switch.
function replaceKey_(account,old,saved,data) {
  const archive = 'HuyStamp signing key archive '+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
  if (JSON.stringify(readKeyFile_(saved,account,false)) !== JSON.stringify(data)) {
    throw Error('The new key could not be verified. Your current key was kept.');
  }
  const fresh = keyMetadata_(saved.id);
  const previous = ownKeyFile_();
  if (!privateJson_(fresh) || keyRevision_(fresh) !== keyRevision_(saved) ||
      keyRevision_(previous) !== keyRevision_(old) || actor_() !== account) {
    throw Error('The key or account changed. Reopen Signing key.');
  }
  try {
    const activated = setKeyState_(saved.id,'v1',KEY_FILE_);
    if (!privateJson_(activated) || activated.appProperties?.inkstampKey !== 'v1') throw Error();
    setKeyState_(old.id,'archive',archive);
  } catch (_) {
    // A timed-out metadata update may already have succeeded. Only roll back
    // if the previous key is still active. Both encrypted files stay in Drive.
    try {
      const prior = keyMetadata_(old.id);
      if (prior.appProperties?.inkstampKey === 'archive') return;
      if (prior.appProperties?.inkstampKey === 'v1') setKeyState_(saved.id,'archive',archive);
    } catch (_) { /* The next lookup rejects ambiguous active files. */ }
    throw Error('Could not confirm the key change. Keep both files and reopen Signing key.');
  }
}

function createSigningKey(envelope,expected,revision) {
  const account = keyAccount_(expected);
  const data = keyEnvelope_(envelope);
  const lock = LockService.getUserLock();
  lock.waitLock(10000);
  try {
    const previous = ownKeyFile_();
    if (previous && revision === null) throw Error('You already have a signing key. Close this dialog and select Signing key again.');
    if (keyRevision_(previous) !== revision) throw Error('The active key changed. Reopen Signing key.');
    const metadata = {name:previous ? 'HuyStamp signing key backup.json' : KEY_FILE_,
      mimeType:'application/json',parents:['root'],appProperties:{inkstampKey:previous ? 'pending' : 'v1'}};
    const blob = Utilities.newBlob(JSON.stringify(data),metadata.mimeType,KEY_FILE_);
    const saved = Drive.Files.create(metadata,blob,{fields:KEY_FIELDS_});
    if (!privateJson_(saved)) throw Error('Unable to confirm key file privacy. Check the new file’s sharing settings in your Google Drive.');
    if (previous) replaceKey_(account,previous,saved,data);
    return true;
  } finally { lock.releaseLock(); }
}
