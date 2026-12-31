import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';

const signerGuidance='Recommended for up to 3 signers per deployment, including the superadmin and members. Performance may slow as usage grows.';

test('README highlights the signer recommendation in its introduction',()=>{
  const intro=readFileSync('README.md','utf8').split(/^## /m)[0];
  assert.ok(intro.includes(signerGuidance));
});

test('About and How to use work on phones before Google sign-in and in both workspaces',async t=>{
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome'});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:375,height:740}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.addInitScript(()=>{
    window.google={script:{run:{withSuccessHandler:ok=>({withFailureHandler:()=>({beginGoogleSignIn:()=>ok({})})})},url:{getLocation:cb=>cb({hash:location.hash.slice(1),parameter:{}})}}};
  });
  for (const [role,file] of [['viewer','tracked/Tracked.html'],['member','tmp/member/Index.html'],['admin','webapp/Index.html']]) {
    await page.goto(pathToFileURL(file).href+'#'+'a'.repeat(36)+'.'+'0'.repeat(64));
    const viewer=role==='viewer';
    assert.match(await page.title(),/^HuyStamp/);
    assert.equal(await page.locator('header').innerText().then(text=>text.includes('HuyStamp')),true);
    await page.screenshot({path:'tmp/guide-home-'+role+'.png'});
    await page.getByRole('button',{name:'About',exact:true}).click();
    assert.equal(await page.getAttribute('#aboutTab','aria-selected'),'true');
    assert.ok(await page.isHidden('#howPanel'));
    const overview=await page.innerText('#aboutPanel');
    assert.ok(overview.trim().split(/\s+/).length<=180,'Keep the initial overview concise');
    assert.equal(await page.locator('#aboutPanel > p strong').innerText(),'trust');
    assert.match(overview,/trust the Superadmin[\s\S]*read files across their Google Drive/);
    assert.match(overview,/personal Gmail[\s\S]*page views, denied attempts and download requests[\s\S]*view-only by default/);
    const privacy=page.getByRole('region',{name:'Access and privacy'});
    const sections=privacy.locator('details');
    assert.equal(await sections.count(),4);
    for(const section of await sections.all()){
      const content=section.locator('p').first();
      assert.ok(await content.isHidden());
      await section.locator('summary').click();
      assert.ok(await content.isVisible());
    }
    const memberText=await sections.first().innerText();
    assert.match(memberText,/neither HuyStamp nor the Superadmin keeps a separate readable copy of your PDFs[\s\S]*accidentally or intentionally/);
    assert.match(memberText,/Superadmin can access encrypted previews and download copies/);
    assert.match(memberText,/encrypted signing key stay in your Google Drive/);
    assert.match(memberText,/Superadmin can access[\s\S]*Gmail address, membership status and sharing activity/);
    const diagram=page.getByRole('img',{name:/Superadmin and Members form a trusted group/});
    assert.ok(await diagram.isVisible());
    assert.deepEqual(await diagram.locator('strong').allTextContents(),['Superadmin','Members','Viewers']);
    assert.equal(await diagram.locator('.trustLine').innerText(),'Trusted');
    assert.equal(await diagram.locator('.sharePath').innerText(),'Share PDFs');
    assert.doesNotMatch(await diagram.innerText(),/membership|request/i);
    assert.ok(await diagram.locator('.roleNode').first().evaluate(el=>el.innerText.includes('Deploys the app') && !el.innerText.includes('Sign')));
    const about=await page.innerText('#aboutPanel');
    assert.match(about,/HuyStamp is a free web app built with Google Apps Script/);
    assert.ok(about.includes(signerGuidance));
    assert.match(about,/self-signed certificate[\s\S]*reusable preview link with optional expiration/);
    assert.match(about,/View requests[\s\S]*private review link/);
    assert.match(await page.textContent('#viewGuide'),/Request to view[\s\S]+Check access again/);
    assert.match(await page.textContent('#signGuide'),/Enable view requests[\s\S]+Approve[\s\S]+Reject/);
    assert.match(await page.textContent('#signGuide'),/Email me when someone downloads this PDF[\s\S]+off by default/);
    assert.match(about,/Download emails[\s\S]+filename[\s\S]+UTC/);
    assert.match(about,/Download history shows the time and outcome/);
    assert.match(await page.textContent('#signGuide'),/Download history[\s\S]*Sent[\s\S]*Denied[\s\S]*Unavailable[\s\S]*Clear download history/);
    assert.match(about,/Only the PDF owner can enable downloads/);
    assert.match(await page.textContent('#viewGuide'),/Download PDF/);
    assert.match(await page.textContent('#signGuide'),/Enable download[\s\S]+Disable download/);
    assert.match(about,/HuyStamp on GitHub/);
    await privacy.scrollIntoViewIfNeeded();
    const disclosure=await privacy.innerText();
    assert.match(disclosure,/Preview watermarks[\s\S]*verified Gmail address[\s\S]*UTC sign-in time/);
    assert.match(await page.textContent('#signGuide'),/Personalize preview watermarks[\s\S]*Save watermark/);
    assert.match(await page.textContent('#viewGuide'),/Check for a watermark/);
    assert.match(disclosure,/Google Apps Script Properties/);
    assert.match(disclosure,/Only the PDF owner[\s\S]+Superadmin and other script administrators/);
    assert.match(disclosure,/private JSON files in the PDF owner’s Google Drive/);
    assert.match(disclosure,/older than 30 days[\s\S]+Check archives/);
    assert.match(disclosure,/40 page views, 20 download requests, 20 denied sign-ins or 20 sharing changes/);
    assert.ok(await privacy.evaluate(el=>el.scrollWidth<=el.clientWidth));
    for (const section of await sections.all()) await section.locator('summary').click();
    await page.locator('#aboutPanel').evaluate(el=>el.scrollTop=0);
    assert.ok(await page.isHidden('#offlineNote'));
    await page.screenshot({path:'tmp/about-'+role+'.png'});
    if (viewer) await page.locator('#aboutPanel').screenshot({path:'tmp/roles-phone.png'});
    const beforeJump=page.url();
    await page.getByRole('button',{name:'GitHub and deployment'}).click();
    assert.equal(page.url(),beforeJump);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'releaseHeading');
    const release=page.locator('#githubRelease');
    assert.match(await release.innerText(),/HuyStamp on GitHub[\s\S]*clone the repository[\s\S]*DEPLOY\.md[\s\S]*Claude or Codex[\s\S]*clasp/);
    const repo=release.getByRole('link',{name:'github.com/tranvohuy/HuyStamp'});
    assert.equal(await repo.getAttribute('href'),'https://github.com/tranvohuy/HuyStamp');
    assert.equal(await repo.getAttribute('target'),'_blank');
    assert.equal(await repo.getAttribute('rel'),'noopener noreferrer');
    assert.equal(await repo.getAttribute('referrerpolicy'),'no-referrer');
    assert.equal(await release.locator('[download]').count(),0);
    assert.ok(await release.evaluate(el=>el.getBoundingClientRect().bottom<=el.parentElement.getBoundingClientRect().bottom+1 && el.scrollWidth<=el.clientWidth));
    await page.locator('#aboutTab').focus();
    await page.screenshot({path:'tmp/about-end-'+role+'.png'});
    await page.keyboard.press('ArrowLeft');
    assert.ok(await page.isVisible('#howPanel'));
    assert.doesNotMatch(await page.innerText('#howPanel'),/GitHub|Planned|Roles and access/);
    await page.keyboard.press('End');
    assert.ok(await page.isVisible('#aboutPanel'));
    assert.equal(await page.locator('#aboutPanel').evaluate(el=>el.scrollTop),0);
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'How to use',exact:true}).click();
    assert.equal(await page.locator('#guideTabs [role=tab][aria-selected=true]').innerText(),viewer?'View a PDF':'Sign & share');
    assert.equal(await page.locator('#guideTabs [role=tab]').count(),3);
    assert.equal(await page.locator('#infoTabs [role=tab]').count(),2);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.getElementById('info').scrollWidth<=innerWidth));
    if (!viewer) {
      await page.getByText('Share a private preview',{exact:true}).click();
      assert.ok(await page.isVisible('#signGuide details[open] p'));
      assert.equal(await page.isVisible('#guideAction'),false);
    }
    await page.screenshot({path:'tmp/guide-'+role+'.png'});
    await page.click('#accessTab');
    assert.ok((await page.innerText('#accessGuide')).includes('Request to become Member of HuyStamp'));
    await page.click('#aboutTab');
    await page.click('#howTab');
    assert.ok(await page.isVisible('#accessGuide'));
    await page.click('#guideClose');
    if (viewer) {
      await page.click('#upgradeHelp');
      assert.ok(await page.isVisible('#accessGuide'));
      await page.screenshot({path:'tmp/guide-upgrade.png'});
      await page.click('#guideAction');
      assert.ok(await page.evaluate(()=>document.activeElement.id==='googleSignIn'));
    }
  }
  assert.deepEqual(errors,[]);
});

test('offline About distinguishes hosted features and both tabs fit the editor',async t=>{
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome'});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:710}});
  page.setDefaultTimeout(12000);
  await page.goto(pathToFileURL('webapp/Index.html').href);
  await page.click('#aboutButton');
  assert.ok(await page.isVisible('#offlineNote'));
  assert.ok((await page.innerText('#aboutPanel')).includes(signerGuidance));
  await page.click('#howTab');
  assert.ok(await page.isHidden('#guideTabs'));
  assert.ok(await page.isVisible('#signGuide'));
  assert.doesNotMatch(await page.innerText('#signGuide'),/Drive/);
  await page.click('#guideClose');
  await page.click('#sample');
  await page.waitForSelector('#editor');
  for (const width of [320,375,820,1280]) {
    await page.setViewportSize({width,height:740});
    assert.ok(await page.locator('header').evaluate(el=>el.scrollWidth<=el.clientWidth),'header at '+width);
    await page.click('#aboutButton');
    await page.waitForSelector('#aboutPanel');
    assert.ok(await page.locator('#roleDiagram').evaluate(el=>{
      const [admin,trust,members,sharing,viewers]=Array.from(el.children,n=>n.getBoundingClientRect());
      return [el,...el.querySelectorAll('*')].every(n=>n.scrollWidth<=n.clientWidth+1) &&
        admin.right<=trust.left && trust.right<=members.left && admin.top===members.top &&
        sharing.top>=members.bottom && viewers.top>=sharing.bottom &&
        Math.abs((viewers.left+viewers.right-admin.left-members.right)/2)<1;
    }),'role diagram at '+width);
    await page.screenshot({path:'tmp/about-editor-'+width+'.png'});
    if (width===1280) await page.locator('#roleDiagram').screenshot({path:'tmp/roles-desktop.png'});
    await page.click('#guideClose');
  }
});
