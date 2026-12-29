function requestAccess(link,session) {
  const admin = ownerEmail_();
  const store = PropertiesService.getScriptProperties();
  return locked_(()=>{
    const {id,visit,track} = visit_(link,session);
    const address = visit.email;
    if (address===admin) throw Error('Use your private workspace.');
    const key = 'user:'+address;
    const prior = JSON.parse(store.getProperty(key) || 'null');
    const now = Date.now();
    if (prior && (prior.status === 'approved' || prior.status === 'pending' ||
        now-prior.changed < 86400000)) return;
    const recent = JSON.parse(store.getProperty('requestTimes') || '[]').filter(t=>now-t<3600000);
    if (recent.length >= 12) throw Error('Too many requests. Please try again later.');
    const adminUrl = deploymentUrl_('ADMIN');
    const request = {id:Utilities.getUuid(),email:address,status:'pending',changed:now,
      file:id,token:visit.grant,invitedBy:track.manager};
    store.setProperty(key,JSON.stringify(request));
    store.setProperty('requestTimes',JSON.stringify([...recent,now]));
    try {
      MailApp.sendEmail({
        to:admin,subject:'HuyStamp · Review a membership request',
        body:['A viewer requested HuyStamp membership for '+address+'.',
          'Invited by '+track.manager+'. The viewer signed in with this Gmail account. Review it before approval.',
          'Review this request in your private workspace:',
          adminUrl+'?review='+request.id,
          'Opening this link does not grant access. Only the approved Google account can use the workspace.'].join('\n\n')
      });
    } catch (_) {
      // Preserve the request for manual review even when the sender has exhausted their quota.
      request.mailFailed = true;
      store.setProperty(key,JSON.stringify(request));
      throw Error('Your request was saved, but email delivery failed. The administrator can still review it.');
    }
  });
}

// Redeem once, only in the Google session that completed the denied sign-in.
function requestView(ticket) {
  const unavailable=Error('View requests are unavailable. Reopen the link and sign in again.');
  if (typeof ticket!=='string' || !/^[a-f0-9-]{36}$/.test(ticket)) throw unavailable;
  const message=locked_(()=>{
    const cache=CacheService.getScriptCache();
    const key='requestView:'+ticket;
    const entry=JSON.parse(cache.get(key) || 'null');
    const now=Date.now();
    if (!entry?.userKey || entry.userKey!==Session.getTemporaryActiveUserKey() || entry.until<=now) throw unavailable;
    cache.remove(key);
    const {email,link,epoch}=entry;
    const {store,id,track,requestMode}=active_(link,email,{epoch,generation:entry.generation,allowRequest:true});
    if (!requestMode || requestMode!==entry.requestMode) throw unavailable;
    const inbox=viewInbox_(store,requestMode,id,track);
    const prior=inbox.items.find(r=>r.email===email);
    if (prior?.rejected) throw Error('Please wait 24 hours after a rejection before requesting again.');
    if (prior) return null;
    // Limit duplicate mail and protect the shared sender quota.
    const recent=JSON.parse(store.getProperty('viewRequestTimes') || '[]').filter(t=>now-t<3600000);
    if (inbox.items.length>=20 || recent.length>=30 || inbox.items.filter(r=>now-r.time<3600000).length>=10) {
      throw Error('Too many view requests. Please try again later.');
    }
    const request={id:Utilities.getUuid(),email,time:now};
    const role=track.manager===ownerEmail_()?'ADMIN':'MEMBER';
    const url=deploymentUrl_(role)+'?viewRequest='+requestMode+'.'+request.id;
    inbox.items.unshift(request);
    store.setProperty('viewRequestTimes',JSON.stringify([...recent,now]));
    store.setProperty('viewInbox:'+requestMode,JSON.stringify(inbox));
    return {to:track.manager,subject:'HuyStamp · Request to view a PDF',
      body:[email+' signed in with Google and requested permission to view one of your PDFs.',
        'Open your private workspace to check the filename and choose Approve or Reject.',
        url,'Opening this link does not grant access. Approval allows preview only.'].join('\n\n')};
  });
  if (message) {
    try { MailApp.sendEmail(message); }
    catch (_) { console.warn('View request saved. Owner notification failed.'); }
  }
  return {pending:true};
}
