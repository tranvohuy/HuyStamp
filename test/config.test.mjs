import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {installation} from './installation.mjs';

const read=name=>readFileSync(name,'utf8');
function configured(settings,email){
  const principal=()=>({getEmail:()=>email});
  const server={
    PropertiesService:{getScriptProperties:()=>({getProperty:key=>settings[key]})},
    Session:{getActiveUser:principal,getEffectiveUser:principal}
  };
  vm.runInNewContext(read('webapp/ViewerLink.gs')+'\n'+read('webapp/Admin.gs'),server);
  return server;
}

test('independent installations use only their own owner and four distinct deployments',()=>{
  const settings={...installation,INKSTAMP_OWNER_EMAIL:'another@example.org',INKSTAMP_VIEWER_ID:'another-viewer-example-id'};
  const server=configured(settings,'another@example.org');
  assert.equal(server.actor_(),'another@example.org');
  assert.throws(()=>configured(settings,installation.INKSTAMP_OWNER_EMAIL).actor_(),/creator/);
  for (const role of ['ADMIN','MEMBER','VIEWER','SIGNIN']) {
    assert.equal(server.deploymentUrl_(role),'https://script.google.com/macros/s/'+settings['INKSTAMP_'+role+'_ID']+'/exec');
  }
  assert.throws(()=>configured({},'another@example.org').actor_(),/configured/);
  for (const value of ['',settings.INKSTAMP_MEMBER_ID,'https://example.org/invalid','invalid#link']) {
    settings.INKSTAMP_VIEWER_ID=value;
    assert.throws(()=>server.deploymentUrl_('VIEWER'),/distinct/);
  }
});

test('all three builds share the same private configuration helper and no hard-coded deployment',()=>{
  for (const dir of ['webapp','tmp/member','tracked']) {
    assert.equal(read(dir+'/ViewerLink.gs'),read('webapp/ViewerLink.gs'));
    const html=read(dir+(dir==='tracked'?'/Tracked.html':'/Index.html'));
    // Check readable code separately from compressed third-party PDF libraries.
    const markup=html.replace(/const bundle = \{[^\r\n]+\};/,'');
    assert.ok(!/AKfy[\w-]{20,}|@gmail\.com|@example\.com/i.test(markup),dir+' contains installation data');
  }
  execFileSync(process.execPath,['release.mjs','--check']);
});
