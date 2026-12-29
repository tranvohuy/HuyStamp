const SIGNING_WORKSPACE_ = 'ADMIN';

function doGet(e) {
  actor_();
  // Check all three routes before showing the private workspace on a new install.
  deploymentUrl_('ADMIN');
  if (e?.parameter?.driveConsent === 'read') return driveConsentPage_();
  startOwnerChecks_();
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('HuyStamp · Sign a PDF')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
