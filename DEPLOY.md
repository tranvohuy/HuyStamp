# Deploy HuyStamp on your Google account

You will own a private Apps Script project with four versioned web apps. Your account handles administrator approvals, relays encrypted previews and optional encrypted download copies and sends membership notifications. Each member connects their own Google Drive. The code contains no preconfigured installation.

## 1. Create a private project

1. Install Node.js 24, npm and Git. Clone the repository and open the project folder. On Windows, use `npm.cmd` and `npx.cmd` if PowerShell blocks the script wrappers.

   ```sh
   git clone https://github.com/tranvohuy/HuyStamp.git
   cd HuyStamp
   ```

2. Sign in to the Google account that will own this installation. Enable the Apps Script API in [Apps Script settings](https://script.google.com/home/usersettings). Use [New project](https://script.google.com/home) to create a **new, empty, standalone** project. Keep it private. Project editors can change code and see Script Properties.
3. Open **Project Settings** and copy the **Script ID**. This differs from a deployment ID. Run these commands and paste the Script ID at the setup prompt.

```sh
npm ci
npm run build
npm run setup
npx --yes @google/clasp@3.4.1 login
```

Use the same owner account for clasp. Setup creates four ignored local project files. It does not sign in, contact Google or modify any cloud project. The CLI manages login separately. Run setup only once per fresh folder.

## 2. Publish four versions in the same project

**Each push replaces the editable project files.** Check the Script ID and root directory in each local clasp file before continuing. Never point these commands at an unrelated project. Complete each push and deployment pair successfully before starting the next. Record the deployment ID printed by each deploy command privately.

### Google sign-in

```sh
npx --yes @google/clasp@3.4.1 -P .clasp.signin.json push --force
npx --yes @google/clasp@3.4.1 -P .clasp.signin.json deploy --description "HuyStamp Google sign-in"
```

### Viewer

```sh
npx --yes @google/clasp@3.4.1 -P .clasp.tracked.json push --force
npx --yes @google/clasp@3.4.1 -P .clasp.tracked.json deploy --description "HuyStamp viewer"
```

### Members

```sh
npx --yes @google/clasp@3.4.1 -P .clasp.member.json push --force
npx --yes @google/clasp@3.4.1 -P .clasp.member.json deploy --description "HuyStamp members"
```

### Administrator

```sh
npx --yes @google/clasp@3.4.1 push --force
npx --yes @google/clasp@3.4.1 deploy --description "HuyStamp administrator"
```

Refresh the Apps Script editor. Under **Deploy → Manage deployments**, verify the four versions against the table. If any access setting differs, stop before using real data. New installations do not need the retired viewer.

| Role | Local root | Who can open it | Runs as |
|---|---|---|---|
| Google sign-in | `signin` | Signed-in accounts, email scope only | Accessing user |
| Viewer | `tracked` | Signed-in accounts, with an invited or approved personal Gmail address required to view pages | Deployer |
| Members | `tmp/member` | Signed-in Google accounts, with server-side membership approval | Accessing user |
| Administrator | `webapp` | Only the deploying account | Accessing user |

## 3. Set the installation values in Script Properties

Open **Project Settings → Script Properties**. Add and save these five values. Paste only each deployment ID, the part between `/s/` and `/exec` in the web app address. Do not include the URL, a review link, the version number or any viewer invitation.

| Property | Value |
|---|---|
| `INKSTAMP_OWNER_EMAIL` | Exact primary Google email of the deploying account, not an alias |
| `INKSTAMP_SIGNIN_ID` | Google sign-in deployment ID |
| `INKSTAMP_VIEWER_ID` | Viewer deployment ID |
| `INKSTAMP_MEMBER_ID` | Member deployment ID |
| `INKSTAMP_ADMIN_ID` | Private administrator deployment ID |

Check these carefully. The owner address determines who can use the administrator workspace, receives membership requests and gets read access to encrypted previews and optional encrypted download copies created by members. The IDs route preview links and emails. Keep these values and all real links out of the public repository. Do not copy settings from another installation.

The viewer and editor deployments read the settings from the same project. Sign-in uses the shared script cache. No Drive configuration file or local `.env` file is needed. The Script ID in the ignored local clasp files tells the deployment tool which project to update. Keep those files private.

The administrator workspace checks the signed-in address and the format and uniqueness of all four IDs when it opens. If setup fails, correct the five entries and reopen the app. Double-check each ID against **Manage deployments** because a valid ID can still point to the wrong app. Edit only the five settings above. Other properties may contain active invitations, approvals and page activity. Never clear the property store to reset configuration.

Before inviting members, review [who should use a shared deployment](README.md#who-should-use-a-shared-deployment) with them. The built-in Drive browser requires broad read access. Google Picker is an optional change for developers. This installation needs no Picker credentials or separate hosting.

## 4. Verify before sharing

1. Open your private administrator web app URL from **Manage deployments** and authorize it. The editor uses the Drive advanced service. If you linked a standard Google Cloud project, enable its Google Drive API. New default Apps Script Cloud projects normally enable it automatically.
2. Check **About** and **How to use** in the editor and before viewer sign-in. Choose **Try a sample PDF**, add a test signature and save a copy to your Google Drive. Confirm it belongs to the intended account.
3. Use **Your files → Share & activity** to invite another personal Gmail account you control. Select **Create link**, reopen the panel and use **Copy link**. Open the complete link in a separate browser profile signed in only to the invited account. Select **Continue with Google**, allow the new tab to open, and approve email access if prompted. Return to the original tab. Stop if the viewer is asked to grant Drive or mail permissions. Confirm page activity appears after refreshing the owner view. Enable downloads for the test account, reopen the same link, download the test PDF and refresh **Download history**. Verify one **Sent** entry with the correct Gmail address and time. Disable downloads while the viewer tab is open and try the button again. Verify a **Denied** entry and no new file. Then remove that invitation and sign in again from the same link. Confirm access is denied and the owner sees one new entry under **Denied attempts**, with no new page displays.
4. Test **Request to become Member of HuyStamp** and approval with your own test account. Check that the approval email goes to the expected account and links to this installation. Test **Disable sharing** and **Enable sharing** with the same link. Test **Edit expiration**. Use **Delete link** after testing.
5. Check **Users → Script storage** in the administrator workspace. Only the administrator should see the storage panel. In **Your files**, select **Refresh from Drive** and **Check archives**. With eligible older history, verify that the PDF owner sees a private timestamped **HuyStamp activity** JSON file in their own Drive. Do not share that file.

Google Workspace policy, OAuth consent or verification requirements and Apps Script quotas may limit access. The member URL may show Google's permission prompt before HuyStamp checks approval. Distribute only private preview links to viewers.

## Verify original checks and emergency controls

Both signing workspaces request `script.scriptapp` for a time-driven [installable trigger](https://developers.google.com/apps-script/guides/triggers/installable). Each owner authorizes their own checks. Google sign-in uses the email scope. The viewer relay uses the deployer's Drive read and mail permissions. Never give members project editor rights or share original PDFs with the relay for these checks.

1. After updating the viewer and both editors, each owner with links should open their workspace, authorize the requested permissions and choose **Security → Check now**. Existing links keep their addresses but require a successful first check before the viewer can serve pages or downloads. If a trigger cannot be scheduled, check the authorization and Apps Script execution log.
2. Verify that a test link works and check **Last automatic check** in Security after a scheduled interval for each account. The trigger targets 15 minutes. Allow for scheduling delays and service quotas. A manual check is not proof that the scheduled trigger ran. If automatic checks stop, HuyStamp blocks access an hour after the last successful verification. The owner can check again in Security.
3. Test with a disposable copy. Trash the original and verify suspension on the next scheduled check. From the owner's dashboard, retire the orphaned link. Confirm the member never sees another owner's files or the emergency controls.
4. In a test installation, open a preview, apply **Emergency lockdown** and verify the next page and download fail. After **Resume operations**, use a fresh sign-in. Individually suspended files must stay blocked. These controls affect the entire installation.

Keep the trigger handler `auditSharedFiles_` in the editable Apps Script project. Complete updates with the administrator build. Do not edit or clear the shared `security:v1` property. Use the Security panel to change it.

## Storage and maintenance

The editor checks for older logs on workspace load and on opening or refreshing a sharing report. The background security checks do not archive logs. Each PDF owner must open their own workspace periodically. Select **Your files → Check archives** to run additional batches. A batch can create up to four private JSON files. See [archive thresholds and retention](README.md#performance-storage-and-private-archives). Check before removing files or revoking membership. Clearing recent history leaves Drive archives untouched.

The first page of the owner's saved-file list uses a 30-second user cache. Encrypted preview pages use a separate versioned cache for up to three minutes. Viewer access is checked before and after retrieval. Live permission checks and Drive metadata still apply on cache hits. PDF downloads bypass the page cache. The storage gauge uses an estimate of Script Properties only. At 80% usage, ask owners to check archives and review retention.

## Updating an existing installation

For the HuyStamp rename, keep the existing `INKSTAMP_*` property names and values. The Drive tags and signing key format are unchanged. Existing files keep their names. When updating the branding, include the sign-in deployment along with the viewer, member and administrator builds and reuse the deployment IDs. Google project and OAuth consent screen names are managed separately.

For a project with the original three active deployments, first copy your local `.clasp.tracked.json` to `.clasp.signin.json` and change only its `rootDir` to `signin`. Deploy **Google sign-in** once as a new deployment. Verify it runs as the accessing user with only the account email scope, then add `INKSTAMP_SIGNIN_ID` in Project Settings. Preserve the other settings and all application records. If this project still uses hard-coded addresses, configure all five settings before updating the viewer.

Rebuild and update the existing viewer, member and administrator in that order. Add `--deploymentId` with the matching existing ID to each deploy command. Keep the administrator last. Leave any retired viewer untouched. On future updates use the existing ID for Google sign-in too. The existing viewer URLs stay in place. Previously issued codes and old sessions cannot authorize a page. Replace non-Gmail or alias invitations with the exact primary Gmail address. Members must also use a Gmail account. Google may show the deployment owner's address during authorization. Apps Script limits the rate of new user authorizations.

## Data and publication boundaries

- The deployable source is separate from runtime data. Google Drive holds PDFs, encrypted signing-key JSON files, encrypted previews, optional encrypted PDF download copies and separate private link files. The signing-key passphrase and plaintext signing key remain in the browser.
- The private project stores installation settings, account approvals, invitation addresses, file and permission identifiers, preview identifiers, expiry times and activity records. Script cache temporarily holds one-use sign-in challenges and viewer sessions. Preview decryption keys are in link fragments and in private link JSON files in the PDF owner’s Drive. For members, the encrypted preview and optional encrypted download copy are shared with the relay. Script Properties also hold the download file ID, encrypted key and filename, and allowed invitation IDs. No viewer receives Drive access. Keep links and recovery files confidential.
- Download history stores the verified email, server time and outcome of up to 40 recent requests per PDF. A successful request records release by the server. Device saves cannot be confirmed. Download requests are included in the private activity archive after 30 days or sooner at 20 requests. **Clear download history** clears only recent requests. If logging fails, HuyStamp withholds the PDF. Check storage and archives if downloads become unavailable. Viewers with a tab open before the update should reopen the link and sign in again.
- **Enable view requests** is off by default for each PDF. A verified personal Gmail user outside the viewer list can request access only while sharing and requests are enabled on a permanent link. Requests use a single-use ticket valid for ten minutes. The viewer deployment emails the owner through the deploying account using the existing mail scope. The email contains a private owner review URL and the verified requester address. No PDF or preview secret is sent. The owner can also review requests directly if mail delivery fails.
- Script Properties hold pending requests, including Gmail addresses, times and internal identifiers. Script administrators can access them. Pending items expire after seven days and rejected addresses have a 24-hour cooldown. Older records can remain in storage until the next update. Up to 20 pending or recently rejected entries are kept per file. Duplicate pending requests do not trigger more mail. The installation accepts up to 30 new requests per hour. Turn requests off to clear the inbox. Sharing and sign-in logs remain separate.
- Download emails are optional and off by default per PDF. The viewer deployment uses its existing mail scope to send the PDF owner one message per **Sent** request, subject to the administrator’s mail quota. While enabled, Script Properties hold the owner identifiers and the filename at opt-in. The notification contains that filename, verified viewer Gmail and UTC time. Script administrators can read the setting. Messages can remain in the sending and receiving accounts. Unchecking the option removes the setting, including its filename. Disable it before transferring or deleting a PDF in Drive. Mail failures do not block downloads or trigger retries.
- The viewer discloses activity logging. Disable sharing before deleting, transferring or replacing originals. New links have no expiration unless the owner sets one. Existing seven-day links keep their deadline until the owner selects **Switch to permanent link** and sends the replacement. Blocked sign-ins are kept separately in Script Properties (up to 40 per PDF, subject to storage limits). Each contains the time, reason and verified Gmail address if available. Use **Clear denied attempts** and **Clear page history** separately. Removing a PDF from Drive does not automatically erase the project records or revoke the preview.
- Before publishing, run `npm run privacy` with Git installed and [review the staged files](README.md#before-publishing-on-github). For a source ZIP, `npm run release` runs the same checks and packages only the files listed in `release.mjs`. Never publish a working directory, real invitation, settings export, credentials, logs, test PDF, screenshot or private key. If secrets were published previously, removing them from new code cannot recall copies.

## Google references

[clasp CLI](https://github.com/google/clasp) · [Versioned deployments](https://developers.google.com/apps-script/concepts/deployments) · [Script Properties](https://developers.google.com/apps-script/guides/properties) · [Advanced services](https://developers.google.com/apps-script/guides/services/advanced) · [Session identity](https://developers.google.com/apps-script/reference/base/session) · [Web app permissions](https://developers.google.com/apps-script/guides/web)
