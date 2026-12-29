import {installation} from './installation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('Apps Script entry point returns the bundled editor with a mobile viewport', () => {
  const manifest = JSON.parse(readFileSync('webapp/appsscript.json','utf8'));
  assert.deepEqual(manifest.webapp,{access:'MYSELF',executeAs:'USER_ACCESSING'});
  assert.ok(!manifest.oauthScopes.includes('https://www.googleapis.com/auth/drive'));
  const html = {
    setTitle(title) { this.title=title; return this; },
    addMetaTag(key,value) { this[key]=value; return this; }
  };
  const HtmlService = {
    createHtmlOutputFromFile(name) {
      const file = readFileSync('webapp/'+name+'.html','utf8');
      assert.ok(file.includes('id="pdfInput"'));
      assert.ok(!file.includes('/* BUNDLE */'));
      assert.ok(!file.includes('<script src='));
      return html;
    }
  };
  const code = ['Admin','DriveFiles','ViewerLink','Security','Code'].map(name=>readFileSync('webapp/'+name+'.gs','utf8')).join('\n')+'\ndoGet();';
  const runAs = (email,settings=installation) => vm.runInNewContext(code,{HtmlService,PropertiesService:{getScriptProperties:()=>({getProperties:()=>settings,getProperty:key=>settings[key]})},Session:{
    getEffectiveUser:()=>({getEmail:()=>email}),
    getActiveUser:()=>({getEmail:()=>email})
  }});
  assert.throws(()=>runAs('viewer@example.com'),/creator/);
  assert.throws(()=>runAs(''),/creator/);
  for (const key of Object.keys(installation)) {
    assert.throws(()=>runAs('admin@example.com',{...installation,[key]:''}),/Script Properties/);
  }
  assert.throws(()=>runAs('admin@example.com',{...installation,
    INKSTAMP_MEMBER_ID:installation.INKSTAMP_ADMIN_ID}),/distinct/);
  assert.equal(html.title,undefined);
  runAs('admin@example.com');
  assert.match(html.title,/HuyStamp/);
  assert.match(html.viewport,/width=device-width/);
});
