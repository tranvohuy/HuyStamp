// Shared guide. It uses existing controls and never calls the server directly.
function setupGuide({preview=false,offline=false,onVisibilityChange=()=>{}}={}) {
  const get=id=>document.getElementById(id);
  const dialog=get('info');
  get('offlineNote').hidden=!offline;
  const action=get('guideAction');
  const ask=get('ask');
  const defaultTab=preview ? get('viewTab') : get('signTab');
  get('guideRole').hidden=!preview;
  get('guideMember').hidden=preview || offline;
  get('guideTabs').hidden=offline;
  for (const item of dialog.querySelectorAll('[data-online]')) item.hidden=offline;

  function select(tab,focus=true) {
    for (const button of tab.parentElement.children) {
      const selected=button===tab;
      button.setAttribute('aria-selected',String(selected));
      button.tabIndex=selected?0:-1;
      get(button.getAttribute('aria-controls')).hidden=!selected;
    }
    const panel=get(tab.getAttribute('aria-controls'));
    const body=panel.closest('.guideBody') || panel.querySelector('.guideBody');
    body.scrollTop=0;
    if (focus) tab.focus({preventScroll:true});
  }
  function open(topic=defaultTab,section=get('howTab')) {
    for (const detail of dialog.querySelectorAll('details')) detail.open=false;
    if (preview) {
      const verifying=!get('gate').hidden && (!get('googleSignIn').hidden || !get('waiting').hidden);
      const verified=!get('footer').hidden && !ask.hidden;
      action.hidden=!verifying && (!verified || ask.disabled);
      action.textContent=verifying?'Return to Google sign-in':ask.textContent;
      get('guidePending').hidden=!verified || !ask.disabled;
    }
    select(topic,false);
    select(section,false);
    dialog.showModal();
    const initialFocus=section===get('howTab') && !offline ? topic : section;
    initialFocus.focus({preventScroll:true});
    onVisibilityChange();
  }
  for (const list of [get('infoTabs'),get('guideTabs')]) {
    const tabs=Array.from(list.children);
    for (const tab of tabs) tab.onclick=()=>select(tab);
    list.onkeydown=e=>{
      const i=tabs.indexOf(e.target);
      const next={ArrowLeft:(i+tabs.length-1)%tabs.length,ArrowRight:(i+1)%tabs.length,Home:0,End:tabs.length-1}[e.key];
      if (!Number.isInteger(next)) return;
      e.preventDefault();
      e.stopPropagation();
      select(tabs[next]);
    };
  }
  get('helpButton').onclick=()=>open();
  get('aboutButton').onclick=()=>open(defaultTab,get('aboutTab'));
  // Keep the private preview URL and its fragment intact.
  get('showRelease').onclick=()=>{
    get('githubRelease').scrollIntoView({block:'nearest'});
    get('releaseHeading').focus({preventScroll:true});
  };
  get('guideClose').onclick=()=>dialog.close();
  get('showAccessGuide').onclick=()=>select(get('accessTab'));
  dialog.onclose=onVisibilityChange;
  if (preview) {
    get('upgradeHelp').onclick=()=>open(get('accessTab'));
    action.onclick=()=>{
      dialog.close();
      if (!get('gate').hidden) get(get('waiting').hidden?'googleSignIn':'restart').focus();
      else if (!get('footer').hidden && !ask.hidden && !ask.disabled) ask.click();
    };
  }
}
