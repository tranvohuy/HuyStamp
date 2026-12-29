let mode = 'draw', color = '#182234', drawn = false, stroke, imageCanvas, imageID = 0;
const ink = $('ink');
const ctx = ink.getContext('2d', {willReadFrequently:true});
ctx.lineWidth = 9;
ctx.lineJoin = ctx.lineCap = 'round';

function hasInk() {
  if (mode === 'type') return Boolean($('name').value.trim());
  return mode === 'draw' ? drawn : !!imageCanvas;
}
function switchMode(next) {
  mode = next;
  for (const tab of document.querySelectorAll('[data-mode]')) {
    tab.setAttribute('aria-pressed',tab.dataset.mode === next);
    $(tab.dataset.mode).hidden = tab.dataset.mode !== next;
  }
  $('palette').style.visibility = next === 'image' ? 'hidden' : 'visible';
  if (next === 'type') $('name').focus();
  controls();
}
for (const tab of document.querySelectorAll('[data-mode]')) tab.onclick = () => switchMode(tab.dataset.mode);

function drawPoint(e) {
  const r = ink.getBoundingClientRect();
  const x = (e.clientX-r.left)*ink.width/r.width, y = (e.clientY-r.top)*ink.height/r.height;
  ctx.beginPath();
  ctx.moveTo(stroke.x ?? x, stroke.y ?? y);
  ctx.lineTo(x,y);
  ctx.strokeStyle = color;
  ctx.stroke();
  stroke.x = x;
  stroke.y = y;
  drawn = true;
  $('hint').hidden = true;
  controls();
}
ink.onpointerdown = e => {
  if (stroke || e.button !== 0) return;
  ink.setPointerCapture(e.pointerId);
  stroke = {id:e.pointerId};
  drawPoint(e);
};
ink.onpointermove = e => {
  if (stroke?.id === e.pointerId) drawPoint(e);
};
ink.onlostpointercapture = () => { stroke = null; };

function typeName() {
  const canvas = $('typed');
  const c = canvas.getContext('2d');
  c.clearRect(0,0,canvas.width,canvas.height);
  c.font = 'italic 164px "Segoe Script", "Brush Script MT", Georgia, serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = color;
  c.fillText($('name').value.trim(),600,139,1100);
  controls();
}
$('name').oninput = typeName;
function changeInk(swatch) {
  color = swatch.dataset.ink;
  for (const button of document.querySelectorAll('[data-ink]')) button.setAttribute('aria-pressed', button === swatch);
  ctx.save();
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = color;
  ctx.fillRect(0,0,ink.width,ink.height);
  ctx.restore();
  typeName();
}
for (const swatch of document.querySelectorAll('[data-ink]')) {
  swatch.style.setProperty('--swatch', swatch.dataset.ink);
  swatch.onclick = () => changeInk(swatch);
}

$('image').onclick = () => $('imageInput').click();
$('imageInput').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (file.size > 5*mb || !['image/png','image/jpeg'].includes(file.type)) {
    return message('Choose a PNG or JPEG up to 5 MB.');
  }
  const id = ++imageID;
  try {
    const bitmap = await createImageBitmap(file);
    if (id !== imageID) { bitmap.close(); return; }
    const canvas = document.createElement('canvas');
    const scale = Math.min(1,1600/Math.max(bitmap.width,bitmap.height));
    canvas.width = Math.max(1,Math.round(bitmap.width*scale));
    canvas.height = Math.max(1,Math.round(bitmap.height*scale));
    const c = canvas.getContext('2d');
    c.drawImage(bitmap,0,0,canvas.width,canvas.height);
    bitmap.close();
    // Remove white paper from a scan while retaining antialiased ink.
    const pixels = c.getImageData(0,0,canvas.width,canvas.height);
    const data = pixels.data;
    for (let i=0;i<data.length;i+=4) {
      const value = Math.min(data[i],data[i+1],data[i+2]);
      data[i+3] *= clamp((246-value)/42,0,1);
    }
    c.putImageData(pixels,0,0);
    imageCanvas = canvas;
    $('photo').src = canvas.toDataURL();
    $('photo').hidden = false;
    $('imageHint').hidden = true;
    controls();
  } catch { message('Could not read that signature image. Try a PNG or JPEG.'); }
};

function clearInk(kind) {
  if (kind === 'draw') {
    stroke = null;
    ctx.clearRect(0,0,ink.width,ink.height);
    drawn = false;
    $('hint').hidden = false;
  } else if (kind === 'type') {
    $('name').value = '';
    typeName();
  } else {
    imageID++;
    imageCanvas = null;
    $('photo').removeAttribute('src');
    $('photo').hidden = true;
    $('imageHint').hidden = false;
  }
  controls();
}
$('clear').onclick = () => clearInk(mode);
function clearAllInk() {
  for (const kind of ['draw','type','image']) clearInk(kind);
  changeInk(document.querySelector('[data-ink]'));
  switchMode('draw');
  $('stampTime').checked = true;
}

function timestamp(date) {
  const pad = n => String(n).padStart(2,'0');
  const offset = -date.getTimezoneOffset();
  const zone = (offset < 0 ? '-' : '+') + pad(Math.floor(Math.abs(offset)/60)) + ':' + pad(Math.abs(offset)%60);
  return date.getFullYear() + '-' + pad(date.getMonth()+1) + '-' + pad(date.getDate()) +
    '  ' + [date.getHours(),date.getMinutes(),date.getSeconds()].map(pad).join(':') + '  UTC' + zone;
}

// Commit a transparent, high resolution snapshot so the preview and PDF share identical pixels.
function makeStamp() {
  const src = mode === 'draw' ? ink : mode === 'type' ? $('typed') : imageCanvas;
  const {width:w,height:h} = src;
  const pixels = src.getContext('2d').getImageData(0,0,w,h).data;
  let left=w, top=h, right=-1, bottom=-1;
  for (let i=3; i<pixels.length; i+=4) {
    if (pixels[i] < 20) continue;
    const x = (i>>2)%w, y = Math.floor((i>>2)/w);
    left = Math.min(left,x);
    top = Math.min(top,y);
    right = Math.max(right,x);
    bottom = Math.max(bottom,y);
  }
  if (right < left) throw Error('No visible ink found. Try a darker signature.');
  const width = right-left+1, height = bottom-top+1;
  const scale = Math.min(1140/width,440/height);
  const date = $('stampTime').checked ? timestamp(new Date()) : '';
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = Math.round(height*scale)+24+(date ? 96 : 0);
  const c = canvas.getContext('2d');
  c.drawImage(src,left,top,width,height,(1200-width*scale)/2,12,width*scale,height*scale);
  if (date) {
    c.font = '57px Arial, sans-serif';
    c.textAlign = 'center';
    c.fillStyle = '#24344e';
    c.fillText(date,600,canvas.height-18,1180);
  }
  return {src:canvas.toDataURL(), ratio:canvas.height/canvas.width, date};
}
