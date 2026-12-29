import {execFileSync} from 'node:child_process';
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';

const checks=[
  ['deployment identifier',/AKfy[A-Za-z0-9_-]{20,}/],
  ['Google project or shared file',/(?:drive|docs|script)\.google\.com\/(?:macros\/s|home\/projects|file\/d|document\/d|spreadsheets\/d|presentation\/d|drive\/folders)\/[a-z0-9_-]{10,}/i],
  ['project settings',/["']scriptId["']\s*:\s*["'][\w-]{20,}/],
  ['private key',/-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['credential',/(?:AIza[\w-]{30,}|ya29\.[\w.-]{15,}|GOCSPX-[\w-]{12,}|gh[pousr]_[\w]{24,}|github_pat_[\w]{20,}|sk-[\w-]{24,}|["'](?:client_secret|refresh_token|access_token|private_key)["']\s*:\s*["'][^"']+)/],
  ['private export',/["'](?:encryptedPrivateKey|archivedAt|INKSTAMP_(?:OWNER_EMAIL|[A-Z]+_ID))["']\s*:\s*["'][^"']+|["']secret["']\s*:\s*["'][a-f0-9]{64}["']/i],
  ['private preview',/#[0-9a-f-]{36}\.[0-9a-f]{64}/i],
  ['personal path',/(?:[a-z]:[\\/]+(?:Users|Codebases)[\\/]+|(?<![\w.-])\/(?:home|Users)\/)[a-z0-9_.-]+/i],
  ['binary or embedded PDF',/\x00|%PDF-\d\.\d[\r\n]/],
  ['URL with credentials',/https?:\/\/[^/\s]+:[^/\s]+@/i]
];

const maxBytes=64*1024*1024;
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
function decode(bytes) {
  try { return utf8.decode(bytes); }
  catch { throw Error('Cannot inspect non-UTF-8 data. Remove binary files from the publication set.'); }
}

function issue(text,ids) {
  for (const [label,re] of checks) if (re.test(text)) return label;
  for (const id of ids) if (text.includes(id)) return 'local project ID';
  for (const [address] of text.matchAll(/(?<![a-z0-9._%+'-])[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)) {
    if (!/@example\.(com|org|net)$/i.test(address)) return 'email address';
  }
}

// Avoid printing matched values, including a secret embedded in a file name.
function inspect(name,bytes,ids,source) {
  if (issue(name,ids) || /[\x00-\x1f]/.test(name)) throw Error('Sensitive or unsafe file name in '+source+'.');
  const problem=issue(decode(bytes),ids);
  if (problem) throw Error('Review '+source+' file '+name+' for '+problem+'.');
}

function git(root,args,input) {
  try {
    return execFileSync('git',['--no-replace-objects',...args],{
      cwd:root,input,stdio:['pipe','pipe','pipe'],maxBuffer:maxBytes,windowsHide:true
    });
  } catch {
    throw Error('Cannot inspect Git files. Check Git installation, repository access and scan size.');
  }
}
function paths(output) {
  return decode(output).split('\0').filter(Boolean);
}

// When this is still a source folder, use Git's own ignore engine without
// creating a repository or staging anything in the user's working tree.
function hasRepository(root) {
  try {
    const inside=execFileSync('git',['rev-parse','--is-inside-work-tree'],{
      cwd:root,env:{...process.env,LC_ALL:'C'},stdio:'pipe',windowsHide:true
    });
    if (inside.toString().trim()==='true') return true;
  } catch (error) {
    if (!process.env.GIT_DIR && !existsSync(join(root,'.git')) &&
        error.stderr?.toString().includes('not a git repository')) return false;
  }
  throw Error('Git is required. Check the installation and working tree access.');
}
function candidates(root) {
  if (hasRepository(root)) {
    return {
      untracked:paths(git(root,['ls-files','-z','--others','--exclude-standard','--','.'])),
      index:paths(git(root,['ls-files','-z','--stage','--','.'])),
      ignored:paths(git(root,['ls-files','-z','--cached','--ignored','--exclude-per-directory=.gitignore','--','.']))
    };
  }
  const tmp=join(root,'tmp');
  mkdirSync(tmp,{recursive:true});
  if (realpathSync(tmp)!==tmp) throw Error('Expected a local tmp directory.');
  const dir=mkdtempSync(join(tmp,'privacy-'));
  try {
    git(root,['init','--bare','--template=','--quiet',dir]);
    const output=git(root,['--git-dir='+dir,'--work-tree='+root,'-c','core.bare=false',
      'ls-files','-z','--others','--exclude-per-directory=.gitignore','--','.']);
    return {untracked:paths(output),index:[],ignored:[]};
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}

// The index can contain different bytes from the file on disk. Read all
// indexed blobs directly, even if their working copies have been deleted.
function checkIndex(root,index,ids) {
  const entries=index.map(line=>{
    const match=/^100(?:644|755) ([0-9a-f]+) 0\t(.+)$/s.exec(line);
    if (!match) throw Error('Resolve conflicts and remove symlinks or submodules before publishing.');
    return {oid:match[1],name:match[2]};
  });
  if (!entries.length) return [];
  const output=git(root,['cat-file','--batch'],entries.map(e=>e.oid+'\n').join(''));
  let offset=0;
  for (const {oid,name} of entries) {
    const end=output.indexOf(10,offset);
    const [hash,type,size]=output.toString('ascii',offset,end).split(' ');
    const next=end+1+Number(size);
    if (end<0 || hash!==oid || type!=='blob' || output[next]!==10) throw Error('Incomplete Git index scan.');
    inspect(name,output.subarray(end+1,next),ids,'index');
    offset=next+1;
  }
  return entries.map(e=>e.name);
}

export function checkPublication(directory,releaseFiles) {
  const root=realpathSync(directory);
  const ids=new Set();
  for (const file of ['.clasp.json','.clasp.member.json','.clasp.tracked.json','.clasp.viewer.json','.clasp.signin.json']) {
    const path=join(root,file);
    if (!existsSync(path)) continue;
    try {
      if (!lstatSync(path).isFile()) throw Error();
      const {scriptId}=JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
      if (scriptId) ids.add(scriptId);
    } catch { throw Error('Cannot read local clasp settings.'); }
  }
  const {index,ignored,untracked}=candidates(root);
  if (ignored.length) throw Error('Git tracks files excluded by .gitignore. Review git ls-files -ci --exclude-standard.');
  const tracked=checkIndex(root,index,ids);
  const required=new Set([...releaseFiles,...untracked]);
  const names=new Set([...required,...tracked]);
  let scanned=0;
  for (const name of names) {
    const path=resolve(root,name);
    const stat=lstatSync(path,{throwIfNoEntry:false});
    if (!stat && !required.has(name)) continue;
    if (!stat?.isFile() || realpathSync(path)!==path) throw Error('Missing or unsafe publication file. Check for symlinks.');
    if (stat.size>maxBytes) throw Error('Publication file too large for privacy scan.');
    inspect(name,readFileSync(path),ids,'working tree');
    scanned++;
  }
  return {scanned,indexed:tracked.length};
}
