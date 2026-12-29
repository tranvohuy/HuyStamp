if (hosted) {
  $('private').textContent = 'Superadmin';
  $('users').hidden = false;
  let emergencyRequest=0;
  loadEmergency=async()=>{
    const request=++emergencyRequest;
    const mount=$('emergencyMount');
    mount.textContent='Checking emergency controls…';
    try {
      const state=await rpc('emergencyOverview');
      if (request!==emergencyRequest) return;
      mount.replaceChildren();
      securityText(mount,'h3','Emergency controls');
      securityText(mount,'p','All workspaces · '+state.links+(state.links===1?' link · ':' links · ')+state.suspended+
        ' suspended or overdue · '+state.grants+' download permissions');
      const paused=[state.sharing?'sharing':'',state.downloads?'downloads':'',state.members?'members':''].filter(Boolean);
      securityText(mount,'p',paused.length?'Paused across HuyStamp — '+paused.join(', '):'No emergency restrictions',paused.length?'alert':'');
      const actions=securityText(mount,'div','','securityActions');
      const control=(action,label,warning,danger=false)=>{
        button(actions,label,()=>{
          if (!confirm(label+'? '+warning)) return;
          cloudAction('Applying security settings…',async()=>{
            await rpc('changeEmergency',action,state.revision);
            await refreshSecurity();
            return label+' — done.';
          });
        });
        if (danger) actions.lastChild.className='danger';
      };
      if (paused.length<3) control('lockdown','Emergency lockdown','Pause sharing, downloads and member workspaces, and end all viewer sessions. You retain administrator access.',true);
      control('sharing',state.sharing?'Resume sharing':'Pause all sharing',state.sharing?
        'Existing links and permissions can work again. Other restrictions stay in place.':'All links will stop serving pages and downloads. Viewer sessions will end.');
      control('downloads',state.downloads?'Resume downloads':'Disable all downloads',state.downloads?
        'Previously authorized downloads can work again when sharing is active.':'This preserves individual permissions and blocks new PDF downloads.');
      control('members',state.members?'Resume members':'Suspend all members',
        'This affects member workspaces and links they manage. All viewers must sign in again.');
      control('sessions','End all viewer sessions','Current sessions and pending sign-ins will stop working. Invited viewers can sign in again if sharing is active.');
      if (paused.length) control('resume','Resume operations','Have you reviewed the incident? This lifts all emergency restrictions. Existing member approvals, active links and download permissions apply again. Individually suspended files stay suspended.');
      securityText(mount,'p','Emergency controls preserve PDFs, keys and history. Already delivered pages and files cannot be recalled.');
    } catch (_) {
      if (request===emergencyRequest) mount.textContent='Emergency controls unavailable. Select Check now to retry.';
    }
  };
  const labels = {approve:'Approve & email',decline:'Decline',revoke:'Revoke',resend:'Resend link'};
  const notices = {approve:'Approved. The workspace link was emailed.',decline:'Request declined.',
    revoke:'Membership revoked. Existing Drive shares are unchanged.',resend:'Workspace link emailed.'};

  function showAccounts(records,focus) {
    for (const id of ['requests','approved','inactive']) $(id).replaceChildren();
    let target;
    for (const item of records) {
      const area = item.status === 'pending' ? 'requests' : item.status === 'approved' ? 'approved' : 'inactive';
      const card = row(area,item.email,item.status + ' · ' + new Date(item.changed).toLocaleString() +
        ' · Invited by ' + item.invitedBy + (item.mailFailed ? ' · Email failed' : ''));
      if (item.id === focus) {
        card.classList.add('reviewing');
        target = card;
      }
      const actions = {requests:['approve','decline'],approved:['resend','revoke'],inactive:[]}[area];
      const controls = document.createElement('section');
      card.append(controls);
      for (const action of actions) button(controls,labels[action],() => {
        controls.replaceChildren();
        button(controls,'Cancel',()=>showAccounts(records,focus));
        button(controls,'Confirm '+labels[action].toLowerCase(),()=>cloudAction('Updating access…',async()=>{
          const result = await rpc('reviewAccount',item.email,item.id,action);
          showAccounts(await rpc('listAccounts'));
          return result.mailFailed ? 'Approved, but email delivery failed. Use Resend link to retry.' : notices[action];
        }));
        controls.lastChild.className='primary';
      });
    }
    if (!$('requests').children.length) row('requests','No pending requests','');
    if (!$('approved').children.length) row('approved','No members yet','');
    if (!$('inactive').children.length) row('inactive','No previous decisions','');
    if (target) target.scrollIntoView({block:'nearest'});
  }
  let storageRequest=0;
  async function loadStorage() {
    const request=++storageRequest;
    const usage=$('storageUsage'),bar=$('storageBar'),groups=$('storageGroups');
    usage.textContent='Checking storage…';
    groups.replaceChildren();
    bar.hidden=true;
    try {
      const data=await rpc('storageSummary');
      if (request!==storageRequest) return;
      const kb=n=>(n/1024).toFixed(1)+' KB';
      const ratio=data.used/data.capacity;
      usage.textContent=kb(data.used)+' used · '+kb(Math.max(0,data.capacity-data.used))+' free of '+Math.round(data.capacity/1024)+' KB';
      bar.max=data.capacity;
      bar.value=data.used;
      bar.hidden=false;
      bar.classList.toggle('nearLimit',ratio>=0.8);
      for (const [key,label] of [['activity','Recent activity'],['sharing','Links & invitations'],['other','Accounts & settings']]) {
        const line=document.createElement('div');
        const value=document.createElement('b');
        value.textContent=kb(data[key]);
        line.append(label,value);
        groups.append(line);
      }
      if (ratio>=0.8) {
        const warning=document.createElement('p');
        warning.textContent='Storage is nearly full. Ask owners to open Your files and check their archives before clearing any history.';
        groups.append(warning);
      }
    } catch (_) {
      if (request===storageRequest) usage.textContent='Storage unavailable. Try refreshing.';
    }
  }
  $('refreshStorage').onclick=loadStorage;
  function loadAccounts(focus) {
    loadStorage();
    panel('adminPanel','Users & storage');
    for (const id of ['requests','approved','inactive']) $(id).replaceChildren();
    cloudAction('Loading users…',async () => showAccounts(await rpc('listAccounts'),focus));
  }
  $('users').onclick = () => loadAccounts();
  $('reloadUsers').onclick = () => loadAccounts();
  google.script.url.getLocation(location => {
    if (location.parameter.review && !$('cloud').open) loadAccounts(location.parameter.review);
  });
}
