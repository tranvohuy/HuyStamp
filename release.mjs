// Source releases use a fixed file list. Never archive the project directory.
import {mkdirSync,realpathSync,renameSync,mkdtempSync,rmdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {checkPublication} from './privacy.mjs';
import {execFileSync} from 'node:child_process';

const root=realpathSync(fileURLToPath(new URL('.',import.meta.url)));
const files=[
  '.gitignore','DEPLOY.md','README.md','build.mjs','setup.mjs','release.mjs','privacy.mjs','package.json','package-lock.json',
  'member/Member.gs','signin/SignIn.gs','signin/appsscript.json',
  'src/accounts.html','src/accounts.mjs','src/app.mjs','src/digital.mjs','src/drive.mjs',
  'src/security.mjs','webapp/Security.gs',
  'src/guide.css','src/guide.html','src/guide.mjs','src/index.html','src/pki.mjs','src/placement.mjs',
  'src/signature.mjs','src/style.css','src/tracked.html','src/tracking.mjs','src/watermark.mjs',
  'test/activity.test.mjs','test/app.test.mjs','test/config.test.mjs','test/digital.test.mjs',
  'test/drive.test.mjs','test/entry.test.mjs','test/guide.test.mjs','test/installation.mjs','test/privacy.test.mjs','test/roles.test.mjs',
  'tracked/Activity.gs','tracked/Requests.gs','tracked/appsscript.json',
  'viewer/Requests.gs','viewer/Viewer.html','viewer/appsscript.json',
  'webapp/Admin.gs','webapp/Archive.gs','webapp/Code.gs','webapp/DriveFiles.gs','webapp/SigningKeys.gs',
  'webapp/Tracking.gs','webapp/ViewerLink.gs','webapp/appsscript.json'
];

const {scanned,indexed}=checkPublication(root,files);
console.log('Privacy check passed for '+scanned+' local files and '+indexed+' Git index entries.');
if (!process.argv.includes('--check')) {
  const dist=join(root,'dist');
  mkdirSync(dist,{recursive:true});
  const target=join(dist,'HuyStamp-source.zip');
  // Always create a new archive. Updating an old ZIP can retain unlisted files.
  const staging=mkdtempSync(join(dist,'build-'));
  const output=join(staging,'release.zip');
  const windows=process.platform==='win32';
  execFileSync(windows?'tar.exe':'zip',windows?['-a','-cf',output,...files]:['-q','-X',output,...files],
    {cwd:root,stdio:'inherit'});
  renameSync(output,target);
  rmdirSync(staging);
  console.log('Created dist/HuyStamp-source.zip. Review the archive before publishing.');
}
