// Both signers see their own files. Only the administrator bundle supplies controls.
let loadEmergency=null,securityRequest=0;
function securityText(parent,tag,text,style='') {
  const child=document.createElement(tag);
  child.className=style;
  child.textContent=text;
  parent.append(child);
  return child;
}

function securityCard(file) {
  const card=securityText($('securityRows'),'article','','securityCard');
  const head=securityText(card,'div','','cloudHead');
  securityText(head,'h4',file.name);
  securityText(head,'b',file.status);
  const date=value=>new Date(value).toLocaleString();
  const permanent=file.expires==='never' || file.expires===null;
  const expiry=permanent?'No expiration':Number.isSafeInteger(file.expires) && Math.abs(file.expires)<=8640000000000000 ?
    'Expires '+date(file.expires):'Check expiration in Share & activity';
  securityText(card,'p',file.viewers+' invited · '+file.downloads+' with download permission · '+
    expiry);
  const notes=[];
  if (file.issue) notes.push(file.issue);
  if (file.requests) notes.push('View requests enabled');
  if (file.denied>=3) notes.push(file.denied+' recent denied attempts');
  if (file.downloads || permanent || !file.expires || notes.length || file.status!=='Active') card.classList.add('review');
  if (notes.length) securityText(card,'p',notes.join(' · '),'alert');
  if (file.checkedAt) securityText(card,'p','Last verified '+date(file.checkedAt));
  if (file.automaticAt) securityText(card,'p','Last automatic check '+date(file.automaticAt));
  const actions=securityText(card,'div','','securityActions');
  if (file.manageable) button(actions,'Share & activity',()=>manage(file.id));
  button(actions,'Delete link',async()=>{
    if (!confirm('Permanently retire the link for “'+file.name+'”? This blocks access and moves the preview, private link and download copy to trash. The original PDF, invitations and history stay in place.')) return;
    await cloudAction('Retiring link…',async()=>{
      const cleaned=await rpc('retireSecurityLink',file.id,file.token);
      await refreshSecurity();
      return cleaned?'Link deleted.':'Link disabled. Check your Drive for leftover HuyStamp files.';
    });
  });
  actions.lastChild.className='danger';
}

async function refreshSecurity(){
  const version=++securityRequest;
  const status=$('securityStatus'),clock=$('securityClock');
  $('securityRows').replaceChildren();
  status.textContent='Checking original PDFs in your Drive…';
  clock.textContent='';
  $('refreshSecurity').disabled=true;
  if (loadEmergency) loadEmergency();
  try {
    const {rows,scheduled,sharing,downloads}=await rpc('securityDashboard');
    if (version!==securityRequest || !$('cloud').open || $('securityPanel').hidden) return;
    const flags=[sharing?'Sharing paused for everyone':'',downloads?'Downloads paused for everyone':''].filter(Boolean);
    status.textContent=[...flags,rows.length ? rows.length+(rows.length===1?' link · ':' links · ')+rows.filter(f=>f.downloads).length+
      ' with download permissions · '+rows.filter(f=>f.status==='Suspended').length+' suspended' : 'You have no shared links.'].join(' · ');
    clock.classList.toggle('alert',!!rows.length && !scheduled);
    clock.textContent=!rows.length?'':(scheduled?'Automatic checks are scheduled every 15 minutes.':
      'Automatic checks unavailable. Review Google permissions and try again.')+
      ' Access stops after an hour without verification.';
    for (const row of rows) if (sharing && row.status==='Active') row.status='Paused';
    rows.sort((a,b)=>Number(!!b.issue)-Number(!!a.issue) || b.denied-a.denied).forEach(securityCard);
  } catch (_) {
    if (version===securityRequest) status.textContent='Could not check your originals. Check Drive access and try again.';
  } finally { if(version===securityRequest) $('refreshSecurity').disabled=false; }
}

$('security').hidden=!hosted;
$('security').onclick=()=>{
  panel('securityPanel','Security');
  refreshSecurity();
};
$('refreshSecurity').onclick=refreshSecurity;
