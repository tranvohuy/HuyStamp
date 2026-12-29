import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { PDFDocument, PDFName, degrees } from 'pdf-lib';

const output = 'tmp/pdfs';
const entry = resolve('webapp/Index.html');
await mkdir(output, {recursive:true});
const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome'});
test.after(() => browser.close());

async function open(t, framed = false) {
  const page = await browser.newPage({viewport:{width:1320,height:860},timezoneId:'Asia/Ho_Chi_Minh'});
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror',e => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors,[]);
  });
  if (!framed) {
    await page.goto(pathToFileURL(entry).href);
    return {app:page,page};
  }
  // Simulate a separate HTML Service origin, without uploading anything or contacting Google.
  await page.route('**/*', async route => {
    const url = route.request().url();
    if (url === 'https://host.test/') return route.fulfill({contentType:'text/html',body:
      '<iframe sandbox="allow-scripts allow-same-origin allow-downloads allow-modals allow-forms" style="position:fixed;inset:0;border:0;width:100%;height:100%" src="https://app.test/"></iframe>'});
    if (url === 'https://app.test/') return route.fulfill({contentType:'text/html',path:entry});
    errors.push(url);
    return route.abort();
  });
  await page.goto('https://host.test/');
  return {app:page.frames()[1],page};
}

async function download(page, app, filename) {
  const promise = page.waitForEvent('download');
  await app.click('#download');
  const dl = await promise;
  assert.ok(dl.suggestedFilename().endsWith('-signed.pdf'));
  const path = output + '/' + filename;
  await dl.saveAs(path);
  return path;
}

test('standalone app draws, moves, resizes, edits, removes and exports stamps', async t => {
  const {page,app} = await open(t);
  await page.screenshot({path:'tmp/start.png'});
  await app.click('#sample');
  await app.click('[aria-label="Blue"]');
  const pad = await app.locator('#ink').boundingBox();
  await page.mouse.move(pad.x+60,pad.y+88);
  await page.mouse.down();
  for (const [x,y] of [[95,30],[92,86],[115,62],[110,79],[137,72],[140,77],[220,65]]) {
    await page.mouse.move(pad.x+x,pad.y+y,{steps:10});
  }
  await page.mouse.up();
  await app.click('#add');
  const mark = app.locator('.mark');
  assert.match(await mark.getAttribute('title'),/\d{2}:\d{2}:\d{2}  UTC\+07:00/);
  const original = await mark.boundingBox();
  const x = original.x+34, y = original.y+22;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x-79,y+63,{steps:8});
  await page.mouse.up();
  const moved = await mark.boundingBox();
  assert.ok(Math.abs(moved.x-original.x+79)<1 && Math.abs(moved.y-original.y-63)<1,JSON.stringify({original,moved}));
  await app.locator('#size').press('ArrowLeft');
  assert.ok((await mark.boundingBox()).width < moved.width);
  await app.click('[data-mode=type]');
  await app.fill('#name','Linh Tran');
  await app.uncheck('#stampTime');
  await app.click('#add');
  assert.equal(await mark.count(),2);
  await app.click('[aria-label^="Remove Signature 1"]');
  assert.equal(await mark.count(),1);
  await mark.press('Delete');
  assert.ok(await app.isDisabled('#download'));
  await app.check('#stampTime');
  await app.click('#add');
  await app.locator('#scroll').evaluate(el => el.scrollTop = el.scrollHeight);
  await app.locator('#marks').click({position:{x:241,y:710}});
  await page.screenshot({path:'tmp/editor.png'});
  const path = await download(page,app,'sample.pdf');
  const copy = await PDFDocument.load(await readFile(path));
  assert.equal(copy.getPageCount(),1);
  await app.click('#download');
  await page.setViewportSize({width:390,height:844});
  await page.waitForTimeout(450);
  assert.ok(await app.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.screenshot({path:'tmp/mobile.png',fullPage:true});
  await app.click('#closeFile');
  await app.click('#discard');
  await app.click('#sample');
  await app.waitForSelector('#ink');
  assert.ok(await app.isDisabled('#add'));
  assert.ok(await app.isDisabled('#download'));
});

test('invalid files and existing signature fields are rejected', async t => {
  const {app} = await open(t);
  const upload = buffer => app.setInputFiles('#pdfInput',{name:'file.pdf',mimeType:'application/pdf',buffer});
  await upload(Buffer.from('invalid'));
  await app.getByText('Choose a valid PDF file.').waitFor();
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  page.node.set(PDFName.of('FT'),PDFName.of('Sig'));
  await upload(Buffer.from(await doc.save()));
  await app.getByText(/without digital signature fields/).waitFor();
  assert.ok(await app.isHidden('#editor'));
});

test('iframe export matches preview for all four rotations, crop offsets and mixed page sizes', async t => {
  const {app,page} = await open(t,true);
  const doc = await PDFDocument.create();
  for (const angle of [0,90,180,270]) {
    const p = doc.addPage([680,580]);
    p.setCropBox(33,51,570-angle/3,440);
    p.setRotation(degrees(angle));
  }
  await app.setInputFiles('#pdfInput',{name:'positions.pdf',mimeType:'application/pdf',buffer:Buffer.from(await doc.save())});
  await app.click('[data-mode=image]');
  const image = await app.evaluate(() => {
    const c = document.createElement('canvas');
    c.width=240; c.height=60;
    const ctx = c.getContext('2d');
    ctx.fillStyle='red'; ctx.fillRect(0,0,120,60);
    ctx.fillStyle='blue'; ctx.fillRect(120,0,120,60);
    return c.toDataURL().split(',')[1];
  });
  await app.setInputFiles('#imageInput',{name:'ink.png',mimeType:'image/png',buffer:Buffer.from(image,'base64')});
  const expected = [];
  for (let n=1;n<=4;n++) {
    if (n>1) await app.click('#next');
    await app.click('#add');
    assert.equal(await app.inputValue('#pageNo'),String(n));
    await app.click(n%2 ? '#smaller' : '#zoom');
    await app.waitForSelector('#add:enabled');
    const box = await app.locator('#marks').boundingBox();
    await app.locator('#marks').click({position:{x:box.width*.33,y:box.height*.28}});
    const rect = await app.locator('.mark').boundingBox();
    expected.push({x:(rect.x-box.x)/box.width,y:(rect.y-box.y)/box.height,w:rect.width/box.width,h:rect.height/box.height});
  }
  await app.click('[aria-label^="Go to Signature 1"]');
  await app.waitForSelector('#add:enabled');
  assert.equal(await app.inputValue('#pageNo'),'1');
  const path = await download(page,app,'positions.pdf');
  const copy = await PDFDocument.load(await readFile(path));
  assert.equal(copy.getPageCount(),4);
  await app.click('#closeFile');
  await app.click('#discard');
  await app.waitForSelector('#start');
  execFileSync('pdftoppm',['-cropbox','-r','120','-png',path,output+'/render'],{stdio:'pipe'});
  for (const [i,rect] of expected.entries()) {
    const data = (await readFile(output+'/render-'+(i+1)+'.png')).toString('base64');
    const colors = await page.evaluate(async ({rect,data}) => {
      const img = new Image();
      img.src = 'data:image/png;base64,'+data;
      await img.decode();
      const c = document.createElement('canvas');
      c.width=img.width; c.height=img.height;
      const ctx=c.getContext('2d');
      ctx.drawImage(img,0,0);
      const sample = (x,y) => Array.from(ctx.getImageData((rect.x+x*rect.w)*img.width,(rect.y+y*rect.h)*img.height,1,1).data).slice(0,3);
      return [sample(.25,.35),sample(.75,.35),sample(.25,-.1),sample(.75,1.1)];
    },{rect,data});
    const targets = [[255,0,0],[0,0,255],[255,255,255],[255,255,255]];
    colors.forEach((rgb,k) => assert.ok(rgb.every((v,j) => Math.abs(v-targets[k][j]) <= 3),
      'Unexpected pixels on page ' + (i+1) + ' ' + JSON.stringify(colors)));
  }
});
