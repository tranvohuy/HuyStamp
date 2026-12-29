// Dialog cleanup must never discard the open document's signed copy.
// Load a fresh encrypted envelope from the current user's Drive for every signature.
let signingLibrary;
let keyContext = null, reviewedKey = null, nextKeyPage = '';
let keyFolders = [], keyPrefix = '', selectedBackup = null;

async function signingTools() {
  if (!globalThis.crypto?.subtle) throw Error('Digital signing requires a secure browser context.');
  if (!signingLibrary) {
    const code = await unzip(bundle.signing);
    const url = URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
    try { signingLibrary = await import(url); }
    finally { URL.revokeObjectURL(url); }
  }
  return signingLibrary;
}

function clearDigital() {
  keyContext = reviewedKey = null;
  nextKeyPage = '';
  $('importForm').reset();
  $('keySearchForm').reset();
  keyFolders = [];
  keyPrefix = '';
  selectedBackup = null;
  $('keyEntries').replaceChildren();
  $('keyPath').replaceChildren();
  for (const id of ['selectedKeyName','keyEmpty','reviewSigner','reviewExpiry','reviewFingerprint','reviewChange']) $(id).textContent = '';
  for (const id of ['keyActions','keyBack','keyBrowser','importForm','keyReview']) $(id).hidden = true;
  $('keyAccess').hidden = $('keyAuthorize').hidden = true;
  $('keyAuthorize').removeAttribute('href');
  $('keyForm').reset();
  $('signForm').reset();
  $('digitalPanel').querySelector('details').open = false;
  for (const id of ['keyOwner','keyInfo','keyAccount','fingerprint','signSummary','signerEmail']) $(id).textContent = '';
  for (const id of ['identitySummary','keyForm','signForm','trustNote','digitalResult']) $(id).hidden = true;
}

function setSignedCopy(bytes) {
  signedBytes = bytes;
  const signed = !!bytes;
  document.body.classList.toggle('signed',signed);
  $('signedBadge').hidden = $('signedSummary').hidden = $('editPdf').hidden = !signed;
  $('editingTools').hidden = signed;
  $('saveDrive').textContent = signed ? 'Save signed PDF to Drive' : 'Save a copy to Drive';
  $('signedHint').textContent = !signed ? '' : bytes.length > 20*mb
    ? 'This PDF exceeds the 20 MB Drive limit. Choose Download PDF to keep the signed copy.'
    : 'Downloads and Drive saves include your digital signature. Save a copy before closing or reloading.';
  if (pdf && viewport) select(active);
}

function requestEdit() {
  if (!signedBytes || busy || loadingPage || $('editPrompt').open) return;
  $('editPrompt').returnValue = '';
  $('editPrompt').showModal();
}
$('editPdf').onclick = requestEdit;
$('editPrompt').onclose = () => {
  if ($('editPrompt').returnValue !== 'edit' || !signedBytes) return;
  setSignedCopy(null);
  $('digital').focus({preventScroll:true});
  message('Editing an unsigned copy. Digitally sign it again when you finish.');
};

async function displayKey(stored) {
  const {account,envelope} = stored;
  keyContext = {account,revision:stored.revision};
  $('keyActions').hidden = false;
  $('backupKey').hidden = !envelope;
  $('replaceKey').hidden = !stored.revision;
  $('generateKey').textContent = 'Create key in Drive';
  $('keyAccount').textContent = 'Your Google Drive · ' + account;
  if (stored.readError) {
    $('cloudTitle').textContent = 'Signing key unavailable';
    throw Error(stored.readError);
  }
  if (!envelope) {
    $('cloudTitle').textContent = 'Create a signing key';
    $('keyForm').hidden = $('trustNote').hidden = false;
    return;
  }
  const details = await (await signingTools()).describe(envelope);
  $('keyForm').hidden = true;
  $('cloudTitle').textContent = pdf ? 'Digitally sign PDF' : 'Your signing key';
  $('identitySummary').hidden = $('trustNote').hidden = false;
  $('keyOwner').textContent = details.name;
  $('fingerprint').textContent = details.fingerprint;
  $('keyInfo').textContent = 'RSA 3072 · Self-signed · Expires '+details.expires.toLocaleDateString();
  if (pdf) {
    $('signerEmail').textContent = account;
    $('signForm').hidden = false;
    const pages = pdf.numPages === 1 ? '1 page' : pdf.numPages+' pages';
    const visible = marks.length === 1 ? '1 visible mark' : marks.length+' visible marks';
    $('signSummary').textContent = 'Sign “'+$('filename').textContent+'” ('+pages+')'+
      (marks.length ? ' with '+visible+'.' : ' without adding a visible mark.');
  }
}

async function readSigningKey(allowRecovery=false) {
  const stored = await rpc('getSigningKey',allowRecovery);
  if (!stored.authorizationRequired) return stored;
  clearDigital();
  $('cloudTitle').textContent = 'Drive permission required';
  $('keyAccount').textContent = 'Your Google Drive · ' + stored.account;
  $('keyAccess').hidden = false;
  if (/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,256}\/exec$/.test(stored.workspaceUrl)) {
    $('keyAuthorize').href = stored.workspaceUrl+'?driveConsent=read';
    $('keyAuthorize').hidden = false;
    throw Error('Leave your existing signing key file in place. No replacement is needed to grant permission.');
  }
  throw Error('Reopen the latest HuyStamp workspace to continue.');
}

function openSigning() {
  clearDigital();
  panel('digitalPanel','Signing key');
  cloudAction('Checking your Google Drive for a signing key…',async () => {
    await signingTools();
    await displayKey(await readSigningKey(true));
  });
}

$('keySettings').hidden = !hosted;
$('keySettings').onclick = openSigning;
$('digital').onclick = openSigning;
$('keyBack').onclick = openSigning;
$('retryKeyAccess').onclick = openSigning;

function keyStep(title,section) {
  const context = keyContext;
  clearDigital();
  keyContext = context;
  $('cloudTitle').textContent = title;
  $('cloudStatus').textContent = '';
  $('keyAccount').textContent = 'Your Google Drive · ' + context.account;
  $('keyBack').hidden = $(section).hidden = false;
  $('cloud').scrollTop = 0;
}

async function currentKey() {
  const stored = await readSigningKey(true);
  if (stored.account !== keyContext.account || stored.revision !== keyContext.revision)
    throw Error('The active key or account changed. Reopen Signing key.');
  return stored;
}

$('replaceKey').onclick = () => {
  keyStep('Create new key','keyForm');
  $('generateKey').textContent = 'Review new key';
};

$('backupKey').onclick = () => cloudAction('Reading your encrypted key…',async () => {
  const {envelope} = await currentKey();
  if (!envelope) throw Error('Reopen Signing key to check your active key.');
  const link = document.createElement('a');
  link.download = 'HuyStamp signing key backup '+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
  link.href = URL.createObjectURL(new Blob([JSON.stringify(envelope)],{type:'application/json'}));
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),60000);
  return 'Encrypted backup prepared. Keep it private and retain your original passphrase.';
});

function chooseImport(drive) {
  keyStep(drive ? 'Import from Google Drive' : 'Import from computer',drive ? 'keyBrowser' : 'importForm');
  $('localChoice').hidden = drive;
  $('driveChoice').hidden = $('localKey').required = !drive;
  if (drive) loadKeyChoices();
}

function keyLocation(folders,prefix='') {
  if (pending) return;
  keyFolders = folders;
  $('keySearch').value = keyPrefix = prefix;
  loadKeyChoices();
}

function showDriveEntry(file) {
  const entry = document.createElement('button');
  entry.className = 'keyEntry';
  entry.innerHTML = '<svg aria-hidden="true"><use href="#'+(file.folder?'folder':'file')+'"/></svg>';
  const label = document.createElement('span');
  label.textContent = file.name;
  if (!file.folder) {
    const meta = document.createElement('small');
    meta.textContent = (file.size/1000).toFixed(1)+' KB · '+new Date(file.modified).toLocaleString();
    label.append(meta);
  }
  const action = document.createElement(file.active ? 'b' : 'strong');
  action.textContent = file.folder ? 'Open' : file.active ? 'In use' : 'Select';
  entry.disabled = !!file.active;
  entry.append(label,action);
  entry.onclick = () => {
    if (file.folder) return keyLocation([...keyFolders,file]);
    selectedBackup = file;
    $('selectedKeyName').textContent = file.name;
    $('keyBrowser').hidden = true;
    $('importForm').hidden = false;
    $('cloudStatus').textContent = '';
    $('cloud').scrollTop = 0;
    $('importSecret').focus();
  };
  $('keyEntries').append(entry);
}

function loadKeyChoices(more=false) {
  return cloudAction('Looking in your Google Drive…',async () => {
    if (!more) {
      nextKeyPage = '';
      $('keyEntries').replaceChildren();
      $('keyEntries').scrollTop = 0;
      $('keyEmpty').hidden = $('moreKeys').hidden = true;
      $('keyRecent').setAttribute('aria-pressed',String(!keyFolders.length && !keyPrefix));
      $('keyRoot').setAttribute('aria-pressed',String(!!keyFolders.length));
      $('keyPath').replaceChildren();
      $('keyPath').hidden = !keyPrefix && keyFolders.length < 2;
      if (keyPrefix) $('keyPath').textContent = 'Drive results for “'+keyPrefix+'”';
      else keyFolders.forEach((folder,index)=>{
        if (index) $('keyPath').append(' › ');
        if (index === keyFolders.length-1) $('keyPath').append(folder.name);
        else button($('keyPath'),folder.name,()=>keyLocation(keyFolders.slice(0,index+1)));
      });
    }
    const result = await rpc('listKeyBackups',keyContext.account,nextKeyPage,keyFolders.at(-1)?.id || '',keyPrefix);
    const list = $('keyEntries');
    const previous = list.children.length;
    for (const file of result.files) showDriveEntry(file);
    nextKeyPage = result.next;
    $('moreKeys').hidden = !nextKeyPage;
    if (more && list.children[previous]) list.scrollTop += list.children[previous].getBoundingClientRect().top - list.getBoundingClientRect().top;
    $('keyEmpty').hidden = !!list.querySelector('button:enabled');
    $('keyEmpty').textContent = nextKeyPage ? 'Load more to see additional results.'
      : keyPrefix ? 'No other matching files. Try the beginning of the file name or browse My Drive.'
      : keyFolders.length ? 'No folders or other eligible JSON files here. Try Recent to search across Drive.'
      : list.children.length ? 'Only your current key was found. To restore a backup, upload its private JSON file to Drive and refresh, or import it from your computer.'
      : 'No private JSON backups found. Check the Google account above or import a backup from your computer.';
  });
}
$('keySearchForm').onsubmit = e => { e.preventDefault(); keyLocation([],$('keySearch').value.trim()); };
$('keyRecent').onclick = () => keyLocation([]);
$('keyRoot').onclick = () => keyLocation([{id:'root',name:'My Drive'}]);
$('refreshKeys').onclick = () => keyLocation(keyFolders,keyPrefix);
$('moreKeys').onclick = () => loadKeyChoices(true);
$('changeKeyFile').onclick = () => {
  selectedBackup = null;
  $('importSecret').value = $('selectedKeyName').textContent = $('cloudStatus').textContent = '';
  $('importForm').hidden = true;
  $('keyBrowser').hidden = false;
  $('cloud').scrollTop = 0;
  loadKeyChoices();
};
$('keyFromDevice').onclick = () => chooseImport(false);
$('importDrive').onclick = () => chooseImport(true);
$('importLocal').onclick = () => chooseImport(false);

async function computerKey(file) {
  if (!file || !/\.json$/i.test(file.name) || !file.size || file.size > 12000) throw Error('Choose a signing key JSON file up to 12 KB.');
  let data;
  try { data = JSON.parse(await file.text()); } catch { throw Error('The selected file contains invalid JSON.'); }
  const fields = ['salt','iv','certificate','encryptedPrivateKey'];
  if (data?.version !== 1 || Object.keys(data).length !== 5 ||
      fields.some(k=>typeof data[k] !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data[k]) || data[k].length%4) ||
      data.salt.length !== 24 || data.iv.length !== 16 || data.certificate.length < 600 || data.certificate.length > 6000 ||
      data.encryptedPrivateKey.length < 2000 || data.encryptedPrivateKey.length > 4000)
    throw Error('Select an encrypted HuyStamp signing key backup.');
  return data;
}

function reviewKey(envelope,details) {
  keyStep('Review signing key','keyReview');
  reviewedKey = envelope;
  $('reviewSigner').textContent = details.name;
  $('reviewExpiry').textContent = 'Expires '+details.expires.toLocaleDateString();
  $('reviewFingerprint').textContent = details.fingerprint;
  $('reviewChange').textContent = keyContext.revision
    ? 'This will archive your current encrypted key privately in your Google Drive and make this key active. Previously signed PDFs stay unchanged.'
    : 'This will save a private copy of this encrypted key in your Google Drive for signing.';
  $('confirmKey').textContent = keyContext.revision ? 'Archive current key and replace' : 'Use this key';
}

$('importForm').onsubmit = e => {
  e.preventDefault();
  cloudAction('Verifying the backup in this browser…',async () => {
    const password = $('importSecret').value;
    $('importSecret').value = '';
    const envelope = $('driveChoice').hidden ? await computerKey($('localKey').files[0])
      : await rpc('readKeyBackup',keyContext.account,selectedBackup.id,selectedBackup.revision);
    const details = await (await signingTools()).verifyImport(envelope,keyContext.account,password);
    const active = (await currentKey()).envelope;
    if (active && Object.keys(envelope).every(k=>active[k] === envelope[k])) throw Error('This key is already active.');
    reviewKey(envelope,details);
  });
};

async function saveKey(encrypted) {
  const {account,revision} = keyContext;
  await rpc('createSigningKey',encrypted,account,revision);
  clearDigital();
  $('cloudTitle').textContent = 'Signing key saved in Drive';
  const stored = await readSigningKey();
  if (stored.account !== account || !stored.envelope ||
      Object.keys(encrypted).some(k=>stored.envelope[k] !== encrypted[k])) {
    throw Error('Could not confirm the saved key. Keep the file in place and reopen Signing key with the same account. Do not create another key.');
  }
  await displayKey(stored);
  return pdf ? 'Key saved in your Google Drive. Enter the passphrase again to sign.' : 'Key saved in your Google Drive. Open a PDF and select Digitally sign PDF.';
}
$('confirmKey').onclick = () => cloudAction('Saving your encrypted key…',()=>saveKey(reviewedKey));
$('keyForm').onsubmit = e => {
  e.preventDefault();
  cloudAction('Generating and protecting your key in this browser…',async () => {
    const password = $('newSecret').value;
    const match = password === $('repeatSecret').value;
    $('newSecret').value = $('repeatSecret').value = '';
    if (!match) throw Error('The passphrases don’t match. Enter them again.');
    const {account,revision} = await currentKey();
    const tools = await signingTools();
    const encrypted = await tools.generateIdentity(account,$('signer').value,password);
    if (revision) return reviewKey(encrypted,await tools.describe(encrypted));
    return saveKey(encrypted);
  });
};

$('signForm').onsubmit = e => {
  e.preventDefault();
  cloudAction('Signing in your browser and checking the signature…',async () => {
    const password = $('unlockSecret').value;
    const includeEmail = $('includeSignerEmail').checked;
    $('unlockSecret').value = '';
    const {account,envelope} = await readSigningKey();
    if (account !== $('signerEmail').textContent) {
      throw Error('Your Google account changed. Close and reopen this dialog to review it.');
    }
    const tools = await signingTools();
    if (!envelope || (await tools.describe(envelope)).fingerprint !== $('fingerprint').textContent) {
      throw Error('The key file changed. Close and reopen this dialog to review it.');
    }
    const doc = await prepareDocument();
    setSignedCopy(await tools.signDocument(doc,writer,account,envelope,password,includeEmail));
    $('keyActions').hidden = true;
    $('signForm').hidden = true;
    $('digitalResult').hidden = false;
    $('cloudTitle').textContent = 'Signed PDF ready';
    $('saveDigital').disabled = signedBytes.length > 20*mb;
    return $('saveDigital').disabled ? 'This file exceeds HuyStamp’s 20 MB limit. Download this signed PDF instead.' : '';
  });
};
$('saveDigital').onclick = chooseSaveName;
$('downloadDigital').onclick = () => {
  if (signedBytes) downloadCopy(signedBytes,true);
};
window.addEventListener('pagehide',clearDigital);
