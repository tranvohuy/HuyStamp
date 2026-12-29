// All positions are fractions of the displayed, rotated crop box, from its top left.
function point(e) {
  const r = $('marks').getBoundingClientRect();
  return {x:(e.clientX-r.left)/r.width, y:(e.clientY-r.top)/r.height};
}
function move(m,x,y,width=m.w) {
  const aspect = m.ratio * viewport.width/viewport.height;
  m.w = clamp(width, Math.min(.08,1/aspect), Math.min(1,1/aspect));
  m.h = m.w*aspect;
  m.x = clamp(x,0,1-m.w);
  m.y = clamp(y,0,1-m.h);
  if (m.element) {
    Object.assign(m.element.style, {
      left:m.x*100+'%',top:m.y*100+'%',width:m.w*100+'%',height:m.h*100+'%'
    });
    $('size').value = Math.round(m.w*100);
  }
}

function select(m) {
  drag = null;
  active = m || null;
  $('marks').replaceChildren();
  $('list').replaceChildren();
  $('placed').hidden = !!signedBytes || !marks.length;
  $('total').textContent = 'Placed signatures (' + marks.length + ')';
  $('guide').textContent = active ? 'Drag your signature or tap the page to move it.' : 'Add your signature, then drag it into position.';
  marks.forEach((item,index) => {
    const label = 'Signature ' + (index+1) + ', page ' + item.page;
    const image = new Image();
    image.src = item.src;
    image.alt = '';
    item.element = null;
    if (item.page === pageNumber) {
      const button = document.createElement('button');
      item.element = button;
      button.className = 'mark' + (item === active ? ' active' : '');
      button.setAttribute('aria-label',label + '. Arrow keys move, Delete removes.');
      button.title = item.date || label;
      button.append(image.cloneNode());
      $('marks').append(button);
      move(item,item.x,item.y);
      if (signedBytes) {
        button.className = 'mark locked';
        button.setAttribute('aria-label',label + '. Edit an unsigned copy.');
        button.onclick = requestEdit;
        return;
      }
      button.onpointerdown = e => {
        if (e.button !== 0 || drag || busy || loadingPage) return;
        e.stopPropagation();
        const r = button.getBoundingClientRect();
        const resize = active === item && e.clientX >= r.right-12 && e.clientY >= r.bottom-12;
        if (active !== item) select(item);
        drag = {id:e.pointerId,start:point(e),x:item.x,y:item.y,w:item.w,resize};
        item.element.setPointerCapture(e.pointerId);
        item.element.focus({preventScroll:true});
      };
      button.onkeydown = e => {
        const step = e.shiftKey ? 10 : 1;
        const vectors = {ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1]};
        if (e.key === 'Delete' || e.key === 'Backspace') return removeMark(item);
        if (!vectors[e.key] && !['Enter',' '].includes(e.key)) return;
        e.preventDefault();
        if (active !== item) select(item);
        item.element.focus({preventScroll:true});
        const [dx,dy] = vectors[e.key] || [0,0];
        move(item,item.x + dx*step/viewport.width,item.y + dy*step/viewport.height);
      };
    }
    if (signedBytes) return;
    const row = document.createElement('div');
    row.className = 'row' + (item === active ? ' active' : '');
    const jump = document.createElement('button');
    jump.append(image,'Page ' + item.page);
    jump.setAttribute('aria-label','Go to ' + label);
    jump.onclick = async () => {
      if (loadingPage || busy) return;
      if (item.page === pageNumber) select(item);
      else if (!await display(item.page,zoom,item)) return;
      item.element.scrollIntoView({block:'center',inline:'center'});
    };
    const del = document.createElement('button');
    del.setAttribute('aria-label','Remove ' + label);
    del.innerHTML = '<svg><use href="#trash"/></svg>';
    del.onclick = () => removeMark(item);
    row.append(jump,del);
    $('list').append(row);
  });
  if (active) {
    $('size').max = Math.min(100, Math.floor(100 * viewport.height / (active.ratio*viewport.width)));
    $('size').value = Math.round(active.w*100);
  }
  controls();
}

function removeMark(m) {
  if (signedBytes || busy || loadingPage) return;
  marks = marks.filter(item => item !== m);
  select(m === active ? marks.findLast(item => item.page === pageNumber) : active);
}
$('marks').onpointermove = e => {
  if (signedBytes || drag?.id !== e.pointerId || !active) return;
  const p = point(e);
  const dx = p.x-drag.start.x, dy = p.y-drag.start.y;
  if (drag.resize) move(active,drag.x,drag.y,drag.w + dx);
  else move(active,drag.x+dx,drag.y+dy);
};
$('marks').onlostpointercapture = () => { drag = null; };
$('marks').onclick = e => {
  if (signedBytes || e.target !== $('marks') || !active || busy || loadingPage) return;
  const p = point(e);
  move(active,p.x-active.w/2,p.y-active.h/2);
};
$('size').oninput = e => { if (!signedBytes && active) move(active,active.x,active.y,+e.target.value/100); };
$('add').onclick = () => {
  if (signedBytes) return;
  try {
    const stamp = {...makeStamp(), page:pageNumber};
    const area = $('scroll').getBoundingClientRect();
    const center = point({clientX:area.left+area.width/2,clientY:area.top+area.height/2});
    const width = Math.min(.55,205/viewport.width);
    move(stamp,0,0,width);
    move(stamp,center.x-stamp.w/2,center.y-stamp.h/2);
    marks.push(stamp);
    select(stamp);
    stamp.element.focus({preventScroll:true});
    if (matchMedia('(max-width:820px)').matches) window.scrollTo(0,0);
  } catch(err) { message(err.message); }
};

async function prepareDocument() {
  const doc = await writer.PDFDocument.load(source,{updateMetadata:false});
  for (const mark of marks) {
    const page = doc.getPage(mark.page-1);
    const view = (await pdf.getPage(mark.page)).getViewport({scale:1});
    // PDF images rotate about their bottom-left corner. Invert PDF.js's display transform.
    const [x,y] = view.convertToPdfPoint(mark.x*view.width,(mark.y+mark.h)*view.height);
    const unit = Math.hypot(view.transform[0],view.transform[1]);
    const png = await doc.embedPng(mark.src);
    page.drawImage(png, {x,y,width:mark.w*view.width/unit,height:mark.h*view.height/unit,
                         rotate:writer.degrees(view.rotation)});
  }
  return doc;
}

async function exportCopy() {
  if (signedBytes) return signedBytes;
  return (await prepareDocument()).save({updateFieldAppearances:false});
}

function downloadCopy(data,digital) {
  const link = document.createElement('a');
  link.download = $('filename').textContent.replace(/\.pdf$/i,'') + (digital ? '-digitally-signed.pdf' : '-signed.pdf');
  link.href = URL.createObjectURL(new Blob([data],{type:'application/pdf'}));
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href),60000);
}

$('download').onclick = async () => {
  if (busy || (!signedBytes && !marks.length)) return;
  if (signedBytes) return downloadCopy(signedBytes,true);
  busy = true;
  controls();
  $('editor').inert = true;
  message('Creating your signed copy…',0);
  try {
    downloadCopy(await exportCopy(),false);
    message('Signed copy ready. Your original PDF is unchanged.',3500);
  } catch {
    message('Could not save this PDF. Try an unlocked, unsigned copy.');
  } finally {
    $('editor').inert = false;
    busy = false;
    controls();
  }
};
