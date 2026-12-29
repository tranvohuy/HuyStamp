// This file ships exclusively to the USER_ACCESSING editor, never to the viewer.
const SIGNING_WORKSPACE_ = 'MEMBER';
function actor_() {
  const email = Session.getActiveUser().getEmail().toLowerCase();
  const member = email && JSON.parse(PropertiesService.getScriptProperties().getProperty('user:'+email) || 'null');
  if (!gmail_(email) || email !== Session.getEffectiveUser().getEmail().toLowerCase() ||
      !member || member.status !== 'approved' || member.email !== email) {
    throw Error('This workspace is available only to approved Google accounts.');
  }
  if (securityState_().members) throw Error('Member workspaces are temporarily suspended.');
  return email;
}

function doGet(e) {
  try { actor_(); }
  catch (_) {
    return HtmlService.createHtmlOutput('<main style="max-width:440px;margin:12vh auto;padding:26px;font:16px/1.6 system-ui;color:#14223e"><h1>Membership required</h1><p>Open your preview link, select <strong>Continue with Google</strong> with the invited Gmail account, then select <strong>Request to become Member of HuyStamp</strong> below the PDF. Confirm your request. If you’re already a member, sign in with the Google account that received the approval email.</p></main>').setTitle('HuyStamp · Access required');
  }
  if (e?.parameter?.driveConsent === 'read') return driveConsentPage_();
  startOwnerChecks_();
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('HuyStamp · Your workspace')
    .addMetaTag('viewport','width=device-width, initial-scale=1');
}
