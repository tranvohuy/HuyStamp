# HuyStamp

Sign PDFs in your browser or host a private signing workspace on your Google account. See [Deploy HuyStamp](DEPLOY.md) to set up Google Drive, verified viewers and membership requests.

> [!NOTE]
> Recommended for up to 3 signers per deployment, including the superadmin and members. Performance may slow as usage grows.

### Who should use a shared deployment?

HuyStamp is designed for a small, trusted group. The superadmin should approve only trusted members. Signers should trust the superadmin and anyone else who can edit the Apps Script project.

**Drive access for signers.** The built-in file browser uses `drive.readonly`, which lets HuyStamp list, read and download files across your Google Drive, including files you never select. HuyStamp also uses `drive.file` to manage files it creates, such as signed copies and encrypted signing keys. Membership alone gives other members no access to your Drive. Viewers grant no Drive access.

**Optional privacy improvement for developers.** If you deploy your own copy, you can adapt it to use [Google Picker](https://developers.google.com/workspace/drive/picker/guides/overview) for PDF and signing-key imports. With [per-file access](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) (`drive.file`), HuyStamp can manage only files it creates or you authorize individually. This requires code and Google Cloud changes. Replace any reads that depend on broad access and remove `drive.readonly`. Adding Picker alone leaves that permission in place.

For the standalone signer, install Node.js 24, run `npm ci` followed by `npm run build`, then open **webapp/Index.html** in Chrome or Edge. After the build it works offline without a Google account.

## About

Open **About** in the editor or preview for an overview of HuyStamp, the Superadmin, Member and Viewer roles, access requirements and activity reporting. Both **About** and **How to use** are available before viewer sign-in. The standalone editor identifies which features require the hosted app.

This repository contains the standalone PDF signer and the Google Apps Script source for Drive workspaces, private previews and activity reports. To run your own installation, [follow the deployment guide](DEPLOY.md). Each installation uses its own Google account, private settings and deployment URLs.

## How to use

Choose **How to use** in the workspace or viewer, then **View a PDF**, **Sign & share** or **Get access**. To request a workspace, sign in to an invited preview, select **Request to become Member of HuyStamp** in the guide or below the document and confirm.

## Sign a PDF

1. Select **Choose PDF**, drop a file, or select **Try a sample PDF**.
2. Navigate with the arrows or enter a page number. The percentage button resets the zoom to fit the available width.
3. Draw with a mouse, pen or finger, type a name, or choose a PNG or JPEG of your signature. Image upload removes near-white backgrounds.
4. Leave **Include timestamp** checked and select **Add to page**. The timestamp records local device time with its UTC offset at placement. Each new placement captures its own time.
5. Drag the signature or tap a new location. Use the corner handle or size slider to resize. Arrow keys nudge the selected signature and Shift increases the step. Delete removes it. The list jumps to any placed signature.
6. Repeat on any page. Changing the signature controls affects future placements. To replace a visible signature, remove it and add another. For a certificate-backed signature, choose **Digitally sign PDF** before exporting. Otherwise, **Download PDF** and **Save a copy to Drive** include only the visible marks.

## Digital signatures

Both the member and superadmin workspaces support digital signing. Viewers and the standalone offline file do not have these controls.

1. In the hosted workspace, choose **Signing key** or open an unsigned PDF and select **Digitally sign PDF**.
2. Enter the signer name and a unique passphrase of at least 15 characters. **Create key in Drive** creates a private file called **HuyStamp signing key.json** at the top level of your Google Drive. Do not share this file. The public key is inside a self-signed X.509 certificate, stored alongside the encrypted private key. There is one active key file per account.
3. Review the PDF and optionally place visible signatures and timestamps. Select **Digitally sign PDF** and check the certificate and document name. **Include my Gmail address in the signature details** is off by default. Select it only if anyone who receives this copy may see your address. Enter the passphrase and choose **Sign this PDF**. Only the marks already on the page are included.
4. When **Signed PDF ready** appears, use **Download signed PDF** or **Save signed PDF to Drive**. You can also close the dialog. While **Digitally signed** is visible, the main **Download PDF** button and subsequent Drive saves export the same verified PDF, even if there are no visible marks. Downloaded filenames end in `-digitally-signed.pdf`. Save or download before closing the document, reloading or leaving the tab.
5. To make changes, choose **Edit PDF**. **Cancel** keeps the signed PDF active. **Edit unsigned copy** discards the digital signature in this tab and keeps the visible marks. Sign again after editing. Saved copies stay signed.

Open the file in a signature-aware reader to inspect the certificate. The editor cannot reopen an already digitally signed PDF for editing or add a second certificate signature.

### Key custody and verification

If HuyStamp cannot read a newly saved key, leave the original file in place. If prompted, select **Allow Drive access**. In the new tab, use the same Google account that created the key and review Google's request for Drive read access. Return to HuyStamp and select **Check again**. If you see a project sharing or Editor access request, close it without sending. Members never need access to the script project. If the problem persists, report only the error message. Never send the key file, its contents, an authorization link or your passphrase.

If selected, the signed-in account’s email is included in the PDF signature’s **Reason** and **Contact Info** fields. The signature covers these fields. Readers may hide them or show only the certificate name in the heading. The address is not printed on the page and the self-signed certificate does not independently verify it. The choice resets when the signing dialog closes.

The browser generates an RSA-3072 pair with Web Crypto. It wraps the PKCS#8 private key with AES-256-GCM using a random salt and IV, PBKDF2-HMAC-SHA-256 with 600,000 iterations, and authenticated data binding the account and certificate. Apps Script relays the encrypted envelope and public certificate to and from the signed-in user’s Drive. There is no signing-key database, script property, cache or browser storage. The app never sends the passphrase or plaintext private key to the server. The browser briefly holds a key in memory and unlocks a non-exportable key for each signature. Browser extensions, password managers and a compromised client or future app code are outside this protection.

The signature uses detached CMS with SHA-256 and covers the complete PDF except for the signature contents. The app verifies the CMS before export. A signed PDF necessarily contains the public certificate and self-declared name. The certificate is valid for three years and can appear untrusted. Compare its SHA-256 fingerprint with the signer through a separate trusted channel. No certificate authority, trusted timestamp or legal identity check is provided.

### Manage signing keys

Open **Signing key** in the member or administrator workspace. Each account has one active key. Under **Manage signing key**, choose an action.

- **Download backup** saves the encrypted JSON file to your device. Store your passphrase separately. HuyStamp cannot recover it.
- **Import from Google Drive** opens HuyStamp's file browser. Use **Recent**, open folders under **My Drive**, or **Search** by the beginning of a file name. Choose **Select** next to a private JSON backup you own (up to 12 KB). The key marked **In use** is already active. The original stays in place.
- **Import from computer** lets you select an encrypted HuyStamp or legacy Inkstamp signing key JSON file up to 12 KB.
- **Create new key** generates a different identity and fingerprint. Enter the signer name and a new passphrase, then choose **Review new key**.

To import, use the original Google account and passphrase. Choose **Verify key**. Your browser checks that the key unlocks, the certificate is current and the two match. Compare the fingerprint before confirming. You can go back without saving. A confirmed replacement saves a new private file and renames the previous file to **HuyStamp signing key archive … .json** in your Google Drive. Previously signed PDFs keep their original signatures. Keep archives and backups private.

Shared or duplicate active key files block signing and replacement. If the app can identify one private file but cannot parse it, you can still import a valid backup or create a replacement after reviewing the error. Never delete your original file to resolve a read error.

## Google Drive and sharing

Open the administrator URL from your own Apps Script deployment. The deploying account authorizes Drive and email access. Members receive a separate workspace link. The local HTML file runs the offline signer only.

1. Choose **Google Drive** to browse PDFs or search by name. Select **Open** for a downloadable PDF up to 20 MB. Use **Your files** to reopen a copy HuyStamp saved.
2. Choose **Save a copy to Drive** after signing. Edit the base name if needed. HuyStamp adds your device’s local date and time when you confirm the save, for example **contract-signed-2026-12-25_14-05-09.pdf**. Unsigned copies use **-copy**. The timestamp in the signature itself stays unchanged.
3. Open **Your files → Share & activity**. The original must be private. Use **Add viewer** for each viewer’s primary Gmail address without a plus tag. This adds a HuyStamp preview invitation only. The owner keeps the original PDF in Drive and viewers receive no Drive permissions, direct file ID or Drive URL. New and existing invitations are preview only by default.
4. Follow the steps below to generate a private viewer link. Existing Drive grants are independent. See **Existing shares** for migration instructions.

### Private preview and page activity

1. After adding a viewer or selecting **Enable view requests**, select **Create link** once. By default there is no expiration. To limit access for all viewers, select **Set expiration** and choose a future date and time in your local time zone. Return to **Your files → Share & activity → Copy link** anytime. Add new viewers and send them the same link.
2. Send the same link to invited readers or people who need to request access. They review the activity notice and select **Continue with Google**. In the new tab they sign in with their personal Gmail account and allow HuyStamp to see their account email if asked. They return to the preview tab to view the PDF. If multiple accounts are signed in, open the full link in a separate browser profile signed in only to the invited account. Allow pop-ups.
   - **Optional PDF download** — With sharing active on a permanent link, choose **Enable download** beside one viewer’s Gmail address and confirm. Have that viewer reopen the same link and select **Download PDF**. They receive the full saved PDF, including signatures, metadata and attachments. They can keep or forward it. Membership alone never grants download access.
   - **Disable download** blocks future downloads for that person, including requests from open sessions. Preview access stays on. Removing and inviting someone again resets their permission. Pausing sharing or expiration suspends downloads along with previews. Re-enabling the link restores the existing settings.
3. Click **Refresh** in **Page activity**. Expand an address to see individual display times. A browser reports the current image after a second of visibility in a foreground tab. Skipped pages, failed loads, direct Drive views and past visits are outside the report. This is best-effort client telemetry. It can be missed or falsified and cannot establish that a person read the page. Times reflect server receipt. Sessions last up to two hours.
   - Under **Download history**, select **Refresh** and expand a verified Gmail address to see each request and its local time. **Sent** means HuyStamp authorized and released the encrypted PDF for download. It cannot verify that the browser received, decrypted or saved it. **Denied** means access was blocked. **Unavailable** means the file could not be retrieved. Each viewer’s counts cover the recent report only, up to 40 requests across the PDF. Archived records and requests before this feature went live are excluded.
   - **Email me when someone downloads this PDF** is off by default. In **Your files → Share & activity → Download history**, check it to receive one email per **Sent** request. Uncheck it to stop future alerts. The administrator’s account sends the PDF owner the filename saved at opt-in, the viewer’s verified Gmail address and the UTC request time. The app includes no PDF attachment or sharing link. Denied and unavailable requests stay in the report only. Email delivery is subject to Google’s sending limits. A mail failure leaves the download and history intact.
   - **Clear download history** removes recent download records for this PDF without changing email preferences, permissions, other reports or Drive archives. Requests need a verified session tied to the link. Unknown or deleted links, invalid or expired sessions and direct Google Drive downloads are outside this report. Reopen tabs from before the update to see the new notice and sign in again.
   - Under **Denied attempts**, select **Refresh** to see blocked sign-ins, newest first. Each entry shows the server time, reason and verified Gmail address. A failed personal Gmail check shows **Unverified account** without an address. These attempts do not count as page displays. Opening a link without finishing sign-in, rejected page requests during a session, and unknown or deleted links are outside this log.
4. **Remove** revokes one viewer. Removing the last viewer leaves the link ready for future invitations. **Disable sharing** pauses everyone. **Enable sharing** restores access for the current viewer list using the same URL. **Edit expiration** lets you set or clear the deadline. Choose **Save expiration** to apply it. After expiration, choose a new deadline or leave it off and select **Enable sharing**. Saving settings invalidates pending sign-ins and existing sessions. Revocation blocks new page requests but cannot recall images already delivered.
5. **Delete link** permanently retires the URL, resets download permissions and moves the preview, private link file and any encrypted download copy to your Drive trash. The PDF, invitations and page history remain. Disable sharing before deleting, transferring or replacing the original PDF in Drive. The separate encrypted copies can remain accessible until the next check. If the original is gone, use **Security → Delete link**.
6. **Clear page history** deletes the file’s recent displays. Drive archives are managed separately. **Clear denied attempts** independently deletes up to 40 recent blocked sign-ins for the PDF. The app checks PDF ownership on every report and clear request. Script administrators can access script properties. They hold up to 80 recent page events per file, fewer for long emails. These records persist after link expiry or PDF deletion until archived, cleared or displaced, subject to shared storage limits.

The owner browser renders a snapshot of up to 200 pages as JPEGs and encrypts each page with a fresh IV under a new random AES-GCM key for the preview, binding each image to its page number. The encrypted packet must fit in 12 MiB. HuyStamp saves the encrypted .bin file in the PDF owner’s Google Drive. For members, creating a link shares that encrypted packet with the deploying account as a reader. The tracked service checks the file tag and owner and returns only one encrypted page per request after checking the current invitation, verified session and expiry. The service uses an opaque token to look up the file internally. The preview key travels in the link fragment. A separate unshared **HuyStamp private link … .json** file in the PDF owner’s Google Drive holds the token and preview key for later copying. Only the owner’s editor saves and retrieves it through Apps Script. The viewer service uses the token and never needs that file. The matching **HuyStamp encrypted preview … .bin** file has the same eight-character suffix. Keep the JSON private. If missing, restore it in Drive or delete the link and create a replacement. This key is independent of PDF signing keys. Anyone who obtains both the packet and full link can decrypt the images. An authorized viewer can request each page and retain or capture the images. Preview-only viewers see a canvas without an image or download link. It cannot guarantee that visible content stays private. The preview cannot validate PDF signatures or reproduce every interactive element. Use the original in a PDF reader for verification.

When you first enable downloads for a link, your browser encrypts the exact PDF with a fresh AES-GCM key. HuyStamp saves a separate **HuyStamp encrypted download … .bin** in your Drive and gives the deploying account read access to this encrypted file for member-owned PDFs. The browser encrypts its key and filename under the preview key. Script Properties hold this encrypted information, the file identifier and the allowed invitation IDs. The viewer service checks the sign-in, invitation and download permission before and after reading the encrypted file. It also checks the live preview and download file metadata. It never caches the PDF. An authorized viewer’s browser decrypts the file locally. Disabling or removing the last authorized viewer drops the download record and attempts to trash the encrypted file. If the file is missing, disable downloads for everyone on that PDF and enable them again to rebuild it.

### Personalized preview watermarks

In **Your files → Share & activity → Preview watermark**, check **Show each viewer’s Gmail address**. This is off by default for each PDF. The default style repeats the viewer’s verified address and **CONFIDENTIAL** diagonally at 12% opacity. Edit or clear the label, optionally include the UTC sign-in time, and choose opacity and placement. Review the sample and select **Save watermark**. To turn it off, uncheck the box and save.

Settings stay with the PDF when you replace a link. Changing them keeps the same URL and download permissions. Viewers must reopen the link for new pages. Previously displayed pages cannot be recalled.

Script Properties hold the display options and custom text. Use a label suitable for every viewer and script administrator. The browser draws each viewer’s own address onto the preview canvas before displaying it. HuyStamp does not save personalized images. Screenshots and screen sharing can expose the address and time. A viewer can still capture pages or bypass the browser watermark. Original PDFs, digital signatures and authorized downloads are unchanged.

### Performance, storage and private archives

- **Your files** reuses the first page of your own saved PDF list for up to 30 seconds. Use **Refresh from Drive** to bypass it. Searches, imports, file access and changes to permissions use live checks.
- The viewer checks the session, invitation, expiration, sharing status and live Drive preview metadata on each request. HuyStamp can reuse encrypted pages for up to three minutes. On a miss it reads the encrypted snapshot and caches a limited window of up to 12 pages under the current preview token and Drive version. Only the requested page goes to the viewer. Cache eviction, jumps and very large pages can require a new snapshot read.
- When you open your editor, HuyStamp checks older activity for your own PDFs. **Your files → Check archives** repeats the check. Each pass saves up to four files. Opening or refreshing **Share & activity** checks that PDF too. If a file cannot be verified as your HuyStamp copy, the app skips it.
- Search your Google Drive for **HuyStamp activity**. Each timestamped JSON file is created privately at the top of the PDF owner's Drive. It contains the PDF name, archive date and older activity, including email addresses, times, page numbers, download outcomes, denial reasons and sharing changes where applicable. It excludes PDF bytes, signing keys, preview links and session credentials. Keep archives private. To remove archived activity, delete the corresponding files in Drive.
- Activity older than 30 days is eligible. At 40 page displays, 20 download requests, 20 denied attempts or 20 sharing changes, HuyStamp archives older entries and normally keeps the newest 20, 10, 10 or 10 respectively. Long records may rotate sooner. Recent histories are bounded to 80, 40, 40 and 40 events respectively, or fewer for large entries. A failed write leaves the records in the app for retry. Check regularly and before deleting or transferring a PDF. While the owner is away, older events can roll off. Treat these records as a best-effort activity report.
- Superadmins can select **Users → Script storage → Refresh storage** for a project-wide estimate of the space used by recent activity, sharing and settings. It measures the UTF-8 size of keys and values against the 500 KB property store limit. The dashboard warns at 80% and returns aggregate counts in bytes. It excludes Drive files and caches. Each owner can check archives before clearing recent history. Never clear the entire property store.

### View requests for one PDF

**Enable view requests** in **Your files → Share & activity** is off by default. Turn it on for a permanent link to let people ask for access before you invite them. You can create a link with no viewers when this option is on. Anyone with the active link who signs in with a personal Gmail account outside the viewer list can choose **Request to view**. Their sign-in still appears under **Denied attempts**. They receive no PDF, filename or viewer list.

The administrator’s account emails the PDF owner the verified address and a private review link. Check **View requests → Refresh** in the file’s sharing panel even if email delivery fails. Confirm **Approve** to add that address as a preview-only viewer for this PDF or **Reject** to keep it blocked. Only the PDF owner can decide. Opening or forwarding a review link grants no access. HuyStamp does not send a decision email. After approval the person selects **Check access again** or reopens the original link and signs in. Membership and download permissions are separate.

Pending requests expire after seven days. A rejected address must wait 24 hours to request again. Disabling requests discards pending requests without changing the current viewer list. Paused, expired and deleted links cannot accept requests. Deleting a link cancels its pending requests.

### Approving membership requests

1. After signing in with Google, a viewer chooses **Request to become Member of HuyStamp** and confirms the request. The server uses the verified email from their session. Approval requires that invitation to remain valid.
2. HuyStamp saves the pending request and emails the superadmin. Opening a review link highlights the request. The **Users** panel also works if a notification fails. Duplicate pending requests are suppressed. The app allows up to 12 new requests per hour and enforces a 24-hour cooldown after decline or revocation.
3. Check the address and inviter. Choose **Approve & email** and confirm to send the workspace link, or **Decline**. No approval happens by opening a link. No other account can change roles.
4. The new member opens the emailed workspace link with the approved Google account and authorizes Drive access. The app checks approval on the server for every Drive operation. Users manage only their own HuyStamp copies. They cannot access another user’s Drive through that person’s authorization.
5. Use **Resend link** to retry delivery or **Revoke** to block subsequent workspace loads and server calls. Revoking a workspace does not close an already loaded offline editor, revoke Google OAuth itself or change existing Drive file permissions. Use **Share & activity** to remove a PDF viewer separately.

Keep workspace URLs private. A visitor who obtains the member URL directly may see Google's consent screen before the server checks membership. They still need approval to access the editor. The viewer sign-in requests only the account email.

### Existing shares

The rename from Inkstamp to HuyStamp preserves existing Drive tags, signing keys, invitations and installation settings. Previously saved files retain their names. Search Drive for **activity** and the date to find older archives. No key regeneration or file renaming is required.

Existing links and viewer lists are retained. Previous email-code sessions cannot open pages. Non-Gmail addresses and plus aliases must be replaced with a new invitation to the viewer’s primary Gmail address. Review older pending requests before approval. Existing seven-day preview links retain their original deadline. To replace one, choose **Switch to permanent link** and confirm. The old URL stops working once the replacement succeeds. Send the new URL to the same viewers once. Their invitations and history are retained. The earlier browser-only link key cannot be recovered by HuyStamp. Older retired viewer links remain retired. Older unverified membership requests must be resubmitted through the private viewer. Existing Drive grants remain active until the owner removes them. Open **Your files → Share & activity**. Note the addresses, select **Remove** for each direct viewer and confirm. Resolve inherited or broader permissions in Drive. Choose **Refresh** and **Delete link** for any outdated snapshot. Add preview viewers and send the new link. The deployment itself does not change Drive permissions, stored files or existing OAuth authorizations.

Sharing history includes grants, removals and download permission changes made in HuyStamp. Individual PDF requests appear separately in **Download history**. Previous activity remains in the report until archived or displaced. HuyStamp does not collect new Drive views, downloads or changes made outside the app. Script properties hold up to 40 recent events per tracked copy, subject to size limits, with a shared project quota. They are accessible to script administrators and are not automatically purged on file deletion.

## Security

**Security → Check now** checks your own links against the original PDFs and shows viewer counts, download permissions, expiration, view requests and repeated denials (at least three in the recent history). Use **Share & activity** to review individual grants. The administrator also sees deployment totals without other owners’ filenames, links or viewer lists.

Each signer authorizes a time-driven Apps Script trigger for their own active links. It checks the original’s Drive ownership, modification time, file type, HuyStamp tag and sharing every 15 minutes. The viewer checks that a successful verification is less than an hour old. Changes can take effect between checks. A delayed or unavailable trigger blocks access after this window until verification succeeds. Older links need their first check after the upgrade. Reopen your workspace and select **Security → Check now**. Look for **Last automatic check** after the first scheduled run.

Missing or inaccessible files pause sharing. Restore the same private file, review the viewer list and download permissions, then choose **Enable sharing**. A changed, transferred or externally shared original invalidates the preview. Retire the link, correct Drive access and create a fresh preview if appropriate. HuyStamp cannot revoke separate Drive grants.

Superadmins can pause sharing, disable downloads, suspend members or end viewer sessions separately. **Emergency lockdown** applies all four controls. Member suspension also pauses member-managed links. Existing server sessions and pending sign-ins are invalidated by session resets and sharing or membership changes. Download-only changes preserve reading sessions. Open preview tabs recheck access every minute while visible and on return. PDFs, keys, history and individual permissions remain intact. Local editor work and copies already delivered cannot be recalled. Review settings before **Resume operations** lifts all emergency restrictions. It leaves independently suspended, disabled or expired links blocked.

## Google Apps Script

A new installation uses four versioned deployments in one private Apps Script project. The registry stores invited addresses, file identifiers, access decisions, tracked page events and timestamps. Only the admin build has admin endpoints. See [DEPLOY.md](DEPLOY.md) for installation and migration steps.

| Deployment | Local source | clasp config | Access / execution |
|---|---|---|---|
| Google sign-in | `signin` | `.clasp.signin.json` | ANYONE / USER_ACCESSING, account email only |
| Tracked viewer | `tracked` | `.clasp.tracked.json` | ANYONE / USER_DEPLOYING, deployer Drive read and send-mail |
| Member | `tmp/member` generated from `member`, `src` and shared server files | `.clasp.member.json` | ANYONE / USER_ACCESSING, email identity, Drive and scheduled checks |
| Superadmin | `webapp` | `.clasp.json` | MYSELF / USER_ACCESSING, email identity, Drive, scheduled checks and send-mail |

The sign-in tab uses Apps Script's signed-in user identity. The viewer sends only a short-lived random challenge to the sign-in deployment. The private viewer URL, decryption key and separate verifier stay in the original tab. The server checks the temporary Google user key across both deployments and binds the session to that key, the invitation and the preview. If a key changes or a cache entry disappears, sign in again. The viewer cannot supply the email. No name, profile image, password or Google OAuth token is requested by HuyStamp's viewer code.

The tracked viewer uses the deployer's Drive read and mail permissions. Viewers grant no Drive access. Both signing workspaces request Drive read access for browsing and file-level access for managing HuyStamp copies. Email notifications use MailApp without Gmail read access.

Build and test before deployment. Each role reads installation settings from Script Properties using the shared helpers in `webapp/ViewerLink.gs`. Keep your Apps Script project private. Before publishing source, run the [privacy check](#before-publishing-on-github).

## Limits and privacy

- Input accepts unlocked PDFs up to 20 MB and PNG or JPEG signatures up to 5 MB. The app rejects detected digital signatures and signature fields, including blank signature fields.
- Visible signatures and times are transparent images. Only the optional digital-signing flow adds a self-signed certificate.
- Signing happens in browser memory. Drive imports and saves transfer PDF contents through Apps Script. No third-party CDN is used. Closing or reloading loses unsaved edits.
- Check the downloaded copy before sharing. The PDF writer rewrites the document, and specialized forms, annotations, and PDF/A features may render differently. This viewer does not edit form fields.

## Before publishing on GitHub

Run `npm run privacy` from the project folder before committing. It requires Git and Node.js 24. It also runs during `npm test` and before `npm run release` creates a source ZIP.

- Before Git setup, the check uses temporary Git metadata under `tmp/` to apply the project’s ignore rules. It leaves the project uninitialized.
- In a Git working tree, it checks the contents of the Git index, tracked working copies and new non-ignored files. It also checks every file in the ZIP list. A sensitive file can still be staged after it has been edited or deleted on disk.
- Keep private links, activity archives, signing keys, encrypted previews, encrypted download copies, settings and screenshots outside the repository. The check rejects files already tracked in spite of the project’s ignore rules. Use `git ls-files -ci --exclude-standard` to find them.
- Review `git diff --cached` locally. If necessary, unstage private files, correct the contents and stage only the intended files. Run the check again. A clean result covers recognized patterns in the current files. Review earlier commits and your Git author email separately.

The check does not install a Git hook, commit, push or deploy. Optional ZIP exports still use the fixed list in `release.mjs`. Add new public source files there if they belong in the ZIP.

## Development

Use Node.js 24 and Git and run these commands from this project folder.

```sh
npm ci
npm run build
npm test
```

Edit files in `src`, then rebuild. The editor and viewer share `guide.html`, `guide.css` and `guide.mjs`. Edit the viewer template in `src/tracked.html`. The build generates `tracked/Tracked.html` and copies the shared settings helper to `tracked/ViewerLink.gs`. The build embeds pdf-lib, PDF.js, PKI.js, ASN1.js, supporting resources and license notices in the editor HTML. `webapp/SigningKeys.gs` is included in both editor versions and excluded from the viewer. Digital signature tests require OpenSSL on PATH, under Git for Windows, or set via the OPENSSL environment variable. These tests use synthetic keys and an in-memory Drive mock and verify the actual exported CMS with OpenSSL.

Tests need Chrome (or set `BROWSER_CHANNEL=msedge` for Edge) and Poppler's `pdftoppm` on PATH. They exercise the local file, a simulated cross-origin sandboxed iframe, a stub of Apps Script HTML Service and a mock Drive with owner, viewer and unrelated accounts. Rotated and cropped pages are checked by rendering exported files in Poppler. Generated test files stay under `tmp`. These checks do not publish to Google or exercise a live deployment.
