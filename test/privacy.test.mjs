import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {execFileSync,spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';

const privateEmail=['fixture','invalid.test'].join('@');
const deployment='AKfy'+'X'.repeat(40);

function fixture(t) {
  const base=resolve('tmp');
  mkdirSync(base,{recursive:true});
  const cwd=mkdtempSync(join(base,'privacy-test-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  // Never inherit an external index, work tree or repository for test staging.
  const env={...process.env,GIT_CEILING_DIRECTORIES:base,GIT_CONFIG_NOSYSTEM:'1',
    GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null'};
  for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_PREFIX']) delete env[key];
  const opts={cwd,env,encoding:'utf8',windowsHide:true};
  const git=(...args)=>execFileSync('git',args,{...opts,stdio:'pipe'}).trim();
  const init=()=>git('init','--quiet','--template=','.');
  const write=(name,value)=>writeFileSync(join(cwd,name),value);
  copyFileSync('.gitignore',join(cwd,'.gitignore'));
  copyFileSync('privacy.mjs',join(cwd,'privacy.mjs'));
  const check=(error,secret)=>{
    const result=spawnSync(process.execPath,['--input-type=module','-e',
      "import {checkPublication} from './privacy.mjs'; console.log(checkPublication('.',[]));"],opts);
    const output=result.stdout+result.stderr;
    if (secret) assert.ok(!output.includes(secret),'Scanner disclosed a matched value');
    assert.equal(result.status,error?1:0,output);
    if (error) assert.match(output,error);
    return output;
  };
  return {git,init,check,write,cwd};
}

test('new files are checked before Git setup and after initialization',t=>{
  const {write,check,init,git}=fixture(t);
  write('my-settings.json',JSON.stringify({owner:privateEmail}));
  check(/email address/,privateEmail);
  init();
  check(/email address/,privateEmail);
  write('my-settings.json',JSON.stringify({owner:'test@example.com'}));
  write('another file.md',deployment);
  check(/deployment identifier/,deployment);
  write('another file.md','Safe documentation');
  assert.match(check(),/scanned: 4/);
  assert.equal(git('ls-files'),'');
});

test('Git excludes private exports at any depth and the scanner rejects forced additions',t=>{
  const {cwd,write,check,init,git}=fixture(t);
  init();
  mkdirSync(join(cwd,'copies'));
  for (const name of ['HuyStamp','Inkstamp']) {
    for (const suffix of ['private link deadbeef.json','activity 2026-09-09.json',
      'encrypted preview deadbeef.bin','encrypted download deadbeef.bin','signing key (1).json']) {
      write('copies/'+name+' '+suffix,privateEmail);
    }
  }
  for (const name of ['.clasp.json','settings-export.json','screenshot.png','.env.local',
    'HuyStamp private link 12345678.json','HuyStamp activity 2026-12-26T12-00-00-000Z.json']) {
    write(name,JSON.stringify({email:privateEmail}));
  }
  write('copies/public.json','{}');
  git('add','--all');
  assert.deepEqual(git('ls-files').split('\n'),['.gitignore','copies/public.json','privacy.mjs']);
  assert.match(check(),/indexed: 3/);
  git('add','--force','copies/HuyStamp encrypted preview deadbeef.bin');
  check(/excluded by .gitignore/,privateEmail);
});

test('check the actual index even when the working copy is replaced or removed',t=>{
  const {cwd,write,check,init,git}=fixture(t);
  init();
  const name='changes with spaces.md';
  write(name,privateEmail);
  git('add',name);
  write(name,'Clean text');
  check(/index file .*email address/,privateEmail);
  rmSync(join(cwd,name));
  check(/index file .*email address/,privateEmail);
  write(name,'Clean text');
  git('add',name);
  write(name,privateEmail);
  check(/working tree file .*email address/,privateEmail);
  write(name,'Clean text');
  check();
});

test('renamed exports, private IDs, sensitive names and binary data fail closed',t=>{
  const {write,check,init}=fixture(t);
  init();
  const id='synthetic-project-'+'x'.repeat(24);
  write('.clasp.json',JSON.stringify({scriptId:id}));
  for (const obj of [{token:'example',secret:'b'.repeat(64)},
    {archivedAt:new Date().toISOString(),denied:[]},{encryptedPrivateKey:'synthetic'}]) {
    write('backup.json',JSON.stringify(obj));
    check(/private export/);
  }
  write('backup.json',JSON.stringify({value:id}));
  check(/local project ID/,id);
  write('backup.json',Buffer.from([255,254,0]));
  check(/non-UTF-8/);
  write('backup.json','{}');
  write(privateEmail+'.txt','nothing sensitive in the contents');
  check(/unsafe file name/,privateEmail);
});
