// Synthetic settings only. Tests never read a developer's clasp configuration.
export const installation = Object.freeze({
  INKSTAMP_OWNER_EMAIL:'admin@example.com',
  INKSTAMP_ADMIN_ID:'sample-private-workspace-id',
  INKSTAMP_SIGNIN_ID:'sample-signin-deployment-id',
  INKSTAMP_MEMBER_ID:'sample-approved-workspace-id',
  INKSTAMP_VIEWER_ID:'sample-verified-viewer-id'
});

// Used only in mocked sessions. No messages are sent to these accounts.
export const gmail=name=>[name,'gmail.com'].join('@');
