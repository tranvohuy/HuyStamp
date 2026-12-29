// This deployment runs as the visiting Google account. It has no Drive or mail scope.
// Only a short-lived challenge travels to this tab. The private PDF link stays in the viewer.
function doGet(e) {
  const state=confirmGoogle_(e?.parameter?.flow);
  const [title,message]={
    ok:['Signed in','Return to your HuyStamp tab to continue. You can close this tab.'],
    mismatch:['Use the same account','Open the shared link in a browser profile signed in only to the invited Gmail account, then try again.'],
    gmail:['Gmail account required','Use the invited personal Gmail account to open this preview.'],
    expired:['Sign in from the preview','Return to the shared link and select Continue with Google again.']
  }[state];
  return HtmlService.createHtmlOutput('<main style="max-width:420px;margin:12vh auto;padding:24px;font:16px/1.6 system-ui;color:#14223e"><strong style="color:#275be5">HuyStamp</strong><h1 style="font-size:24px">'+title+'</h1><p>'+message+'</p></main>')
    .setTitle('HuyStamp · Google sign-in').addMetaTag('viewport','width=device-width, initial-scale=1');
}

function confirmGoogle_(flow) {
  if (typeof flow!=='string' || !/^[a-f0-9-]{36}$/.test(flow)) return 'expired';
  const lock=LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const cache=CacheService.getScriptCache();
    const key='google:'+flow;
    const pending=JSON.parse(cache.get(key) || 'null');
    if (!pending || pending.until<=Date.now() || pending.state) return 'expired';
    const userKey=Session.getTemporaryActiveUserKey();
    if (!userKey || pending.userKey!==userKey) return 'mismatch';
    const email=Session.getActiveUser().getEmail().trim().toLowerCase();
    const effective=Session.getEffectiveUser().getEmail().trim().toLowerCase();
    if (email!==effective || !/^[a-z0-9]+(?:\.[a-z0-9]+)*@gmail\.com$/.test(email)) {
      pending.state='gmail';
    } else {
      pending.email=email;
      pending.state='ok';
    }
    pending.until=Math.min(pending.until,Date.now()+120000);
    cache.put(key,JSON.stringify(pending),120);
    return pending.state;
  } finally { lock.releaseLock(); }
}
