// Only creates local, ignored clasp configuration. No network access.
import {existsSync, writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';

const targets = {
  '.clasp.json':'webapp',
  '.clasp.member.json':'tmp/member',
  '.clasp.signin.json':'signin',
  '.clasp.tracked.json':'tracked'
};
const here = name=>new URL(name,import.meta.url);
if (Object.keys(targets).some(name=>existsSync(here(name)))) {
  throw Error('Local clasp settings already exist. Setup will not overwrite them. Use a fresh copy for another project.');
}
const prompt = createInterface({input:stdin,output:stdout});
try {
  const scriptId=(await prompt.question('Paste your new Apps Script project’s Script ID (not a web address): ')).trim();
  if (!/^[A-Za-z0-9_-]{25,200}$/.test(scriptId) || scriptId.startsWith('AKfy')) {
    throw Error('Expected a Script ID from Project Settings.');
  }
  for (const [file,rootDir] of Object.entries(targets)) {
    const config = {scriptId,rootDir,scriptExtensions:['.js','.gs'],htmlExtensions:['.html'],jsonExtensions:['.json']};
    writeFileSync(here(file),JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600});
  }
  console.log('Created local settings for all four deployments. Follow DEPLOY.md to deploy them.');
} finally { prompt.close(); }
