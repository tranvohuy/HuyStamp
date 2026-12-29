import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const read = name => readFileSync(new URL(name, import.meta.url));
const vendor = 'node_modules/';
const pdfjs = vendor + 'pdfjs-dist/';
const pack = data => gzipSync(data, { level: 9 }).toString('base64');
const resources = {};
const licenses = [read(vendor + 'pdf-lib/LICENSE.md'), read(pdfjs + 'LICENSE')];
for (const pkg of ['pkijs','asn1js','@peculiar/utils','@noble/hashes','bytestreamjs']) {
  licenses.push(read(vendor+pkg+'/LICENSE'));
}
const signing = await build({entryPoints:['src/pki.mjs'],bundle:true,write:false,minify:true,
  format:'esm',platform:'browser',target:'es2022'});

for (const dir of ['standard_fonts', 'cmaps', 'wasm']) {
  const folder = pdfjs + dir + '/';
  for (const name of readdirSync(new URL(folder, import.meta.url))) {
    if (name.startsWith('LICENSE')) licenses.push(read(folder + name));
    else if (/\.(pfb|ttf|bcmap|wasm)$/.test(name) && !name.startsWith('quickjs')) {
      resources[name] = pack(read(folder + name));
    }
  }
}

// A single static HTML Service file also works directly from disk. No CDN or file API.
const bundle = {
  signing:pack(signing.outputFiles[0].contents),
  viewer: pack(read(pdfjs + 'build/pdf.min.mjs')),
  worker: pack(read(pdfjs + 'build/pdf.worker.min.mjs')),
  writer: pack(read(vendor + 'pdf-lib/dist/pdf-lib.esm.min.js')),
  resources
};
function withGuide(source) {
  return read(source).toString()
    .replace('/* WATERMARK */',()=>read('src/watermark.mjs').toString())
    .replace('<!-- GUIDE -->',()=>read('src/guide.html').toString())
    .replace('/* GUIDE STYLES */',()=>read('src/guide.css').toString())
    .replace('/* GUIDE LOGIC */',()=>read('src/guide.mjs').toString());
}
writeFileSync(new URL('tracked/ViewerLink.gs',import.meta.url),read('webapp/ViewerLink.gs'));
writeFileSync(new URL('tracked/Tracked.html',import.meta.url),withGuide('src/tracked.html'));
const output = withGuide('src/index.html')
  .replace('/* CSS */', () => read('src/style.css').toString())
  .replace('/* MODULE */', () => ['app','signature','placement','drive','tracking','digital','security'].map(n => read('src/' + n + '.mjs')).join('\n'))
  .replace('{ /* BUNDLE */ }', () => JSON.stringify(bundle))
  .replace('<!-- LICENSES -->', () => '<!--\n' + licenses.join('\n').replaceAll('--', '- -') + '\n-->');
// Only the private version embeds the administration UI and server handlers.
const admin = output
  .replace('<!-- ADMIN BUTTON -->','<button id="users" hidden>Users</button>')
  .replace('<!-- ADMIN PANEL -->',()=>read('src/accounts.html').toString())
  .replace('</script>',()=>read('src/accounts.mjs').toString()+'\n</script>');
writeFileSync(new URL('webapp/Index.html', import.meta.url),admin);
const dir = new URL('tmp/member/',import.meta.url);
mkdirSync(dir,{recursive:true});
const manifest = JSON.parse(read('webapp/appsscript.json'));
manifest.webapp = {access:'ANYONE',executeAs:'USER_ACCESSING'};
manifest.oauthScopes = manifest.oauthScopes.filter(s => !s.endsWith('/script.send_mail'));
const memberFiles = {
  'Index.html':output,'Member.gs':read('member/Member.gs'),
  'DriveFiles.gs':read('webapp/DriveFiles.gs'),'ViewerLink.gs':read('webapp/ViewerLink.gs'),
  'SigningKeys.gs':read('webapp/SigningKeys.gs'),
  'Security.gs':read('webapp/Security.gs'),
  'Tracking.gs':read('webapp/Tracking.gs'),'Archive.gs':read('webapp/Archive.gs'),
  'appsscript.json':JSON.stringify(manifest,null,2)
};
if (readdirSync(dir).some(name=>!Object.hasOwn(memberFiles,name))) throw Error('Unexpected files in tmp/member.');
for (const [name,data] of Object.entries(memberFiles)) writeFileSync(new URL(name,dir),data);
console.log('Built the viewer and both editors.');
