const bundle = { /* BUNDLE */ };
const $ = id => document.getElementById(id);
const clamp = (v, low, high) => Math.max(low, Math.min(v, high));
const mb = 1024 * 1024;
let viewer, writer, task, pdf, source, current, viewport, pageNumber = 1, zoom = 1;
// The verified PDF belongs to the open document, independent of any dialog.
let signedBytes = null;
let marks = [], active = null, drag, busy = false, loadingPage = false, renderID = 0;
let messageTimer;

function message(text, delay = 5000) {
  clearTimeout(messageTimer);
  $('status').textContent = text;
  $('status').hidden = !text;
  if (delay) messageTimer = setTimeout(() => message(''), delay);
}

async function unzip(data) {
  const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

class LocalData {
  async fetch({filename}) {
    if (!Object.hasOwn(bundle.resources, filename)) throw Error('Missing PDF resource');
    return unzip(bundle.resources[filename]);
  }
}

async function initialize() {
  const urls = await Promise.all([bundle.viewer, bundle.writer, bundle.worker].map(async data =>
    URL.createObjectURL(new Blob([await unzip(data)], {type:'text/javascript'}))));
  [viewer, writer] = await Promise.all([import(urls[0]), import(urls[1])]);
  viewer.GlobalWorkerOptions.workerSrc = urls[2];
}
const ready = initialize().catch(() => {
  message('Could not load the PDF tools. Try a recent version of Chrome or Edge.', 0);
  return false;
});

async function sample() {
  const { PDFDocument, StandardFonts, rgb } = writer;
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const blue = rgb(.14,.32,.78), navy = rgb(.1,.16,.28), gray = rgb(.32,.38,.47);
  const p = doc.addPage([595, 720]);
  const text = (str, x, y, size, font = regular, color = navy) =>
    p.drawText(str, {x, y, size, font, color});
  const rule = (y, x = 52, end = 543) => p.drawLine({start:{x,y},end:{x:end,y},color:rgb(.79,.83,.9)});
  text('NORTHLINE   /   STUDIO',52,652,12,bold,blue);
  text('SAMPLE DOCUMENT',438,652,10,bold,gray);
  rule(628);
  text('Project approval',52,566,32,bold);
  text('Harbor House   /   Visual identity',52,536,15,regular,gray);
  text('Project summary',52,466,15,bold);
  text('The final design package includes the primary logo, color palette, typography',52,437,12);
  text('and brand guidelines for the Harbor House identity.',52,417,12);
  text('Acknowledgment',52,354,15,bold);
  text('I have reviewed the materials listed above and approve the project for delivery.',52,325,12);
  rule(173,52,300); rule(173,335);
  text('Client signature',52,152,11,bold,gray);
  text('Project lead',335,152,11,bold,gray);
  rule(82);
  text('For demonstration only',52,56,10,regular,gray);
  text('01 / 01',510,56,10,bold,gray);
  return doc.save();
}

function controls() {
  const wait = busy || loadingPage;
  $('back').disabled = wait || pageNumber <= 1;
  $('next').disabled = wait || pageNumber >= pdf?.numPages;
  $('pageNo').disabled = wait;
  $('smaller').disabled = wait || zoom <= .5;
  $('larger').disabled = wait || zoom >= 3;
  $('zoom').disabled = wait;
  $('pageNo').value = pageNumber;
  $('zoom').textContent = Math.round(zoom * 100) + '%';
  $('add').disabled = wait || !!signedBytes || !viewport || !hasInk();
  $('download').disabled = wait || (!signedBytes && !marks.length);
  $('digital').disabled = wait || !!signedBytes || !viewport;
  $('saveDrive').disabled = wait || signedBytes?.length > 20*mb;
  $('editPdf').disabled = wait;
  $('myFiles').disabled = wait;
  $('size').disabled = wait || !!signedBytes || !active;
  $('closeFile').disabled = busy;
}

function showEditor(show) {
  $('start').hidden = show;
  for (const id of ['fileInfo','editor','download']) $(id).hidden = !show;
  document.body.classList.toggle('edit', show);
  window.scrollTo(0,0);
}

async function openPdf(file) {
  if (busy || pdf) return;
  if (file && file.size > 20 * mb) return message('Choose a PDF up to 20 MB.');
  busy = true;
  message('Opening PDF…', 0);
  try {
    if (await ready === false) throw Error('Use a recent browser with support for PDF tools.');
    source = file ? new Uint8Array(await file.arrayBuffer()) : await sample();
    if (!new TextDecoder().decode(source.subarray(0,1024)).includes('%PDF-')) {
      throw Error('Choose a valid PDF file.');
    }
    const { PDFDocument, PDFDict, PDFName } = writer;
    const parsed = await PDFDocument.load(source, {updateMetadata:false}).catch(() => null);
    if (!parsed) throw Error('Cannot read this PDF. Choose an unlocked, undamaged file.');
    const name = PDFName.of;
    for (const [,obj] of parsed.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFDict && (obj.has(name('ByteRange')) || obj.get(name('FT')) === name('Sig'))) {
        throw Error('Choose an unsigned copy without digital signature fields.');
      }
    }
    task = viewer.getDocument({data:source.slice(),isEvalSupported:false, useWorkerFetch:false,
      BinaryDataFactory:LocalData, stopAtErrors:true});
    task.onPassword = () => task.destroy();
    pdf = await task.promise.catch(() => null);
    if (!pdf?.numPages || pdf.numPages !== parsed.getPageCount()) throw Error('Unable to preview this PDF.');
    $('filename').textContent = file?.name || 'Project approval.pdf';
    $('saveDrive').hidden = !hosted;
    $('digital').hidden = !hosted;
    $('pageNo').max = pdf.numPages;
    $('count').textContent = 'of ' + pdf.numPages;
    showEditor(true);
    if (!await display(1)) throw Error('Unable to preview this page. Try a different PDF.');
    message('');
  } catch (err) {
    reset();
    message(err.message);
  } finally {
    busy = false;
    controls();
  }
}

function reset() {
  renderID++;
  task?.destroy().catch(() => {});
  pdf = task = current = source = viewport = active = drag = null;
  marks = [];
  setSignedCopy(null);
  zoom = pageNumber = 1;
  loadingPage = false;
  $('page').width = 1;
  $('filename').textContent = '';
  $('marks').replaceChildren();
  $('list').replaceChildren();
  $('placed').hidden = true;
  clearAllInk();
  showEditor(false);
  message('');
}

async function display(number, factor = zoom, selected = null) {
  if (!pdf || loadingPage) return false;
  const id = ++renderID;
  loadingPage = true;
  controls();
  try {
    const page = await pdf.getPage(number);
    const base = page.getViewport({scale:1});
    const scroll = $('scroll');
    const space = scroll.clientWidth - parseFloat(getComputedStyle(scroll).paddingLeft) * 2;
    const scale = Math.min(space, 840) * factor / base.width;
    const view = page.getViewport({scale});
    const ratio = Math.min(Math.max(1.5,window.devicePixelRatio), 8192/Math.max(view.width,view.height),
                           Math.sqrt(16000000/(view.width*view.height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(view.width*ratio);
    canvas.height = Math.round(view.height*ratio);
    await page.render({canvasContext:canvas.getContext('2d'), viewport:view,
      transform:[ratio,0,0,ratio,0,0], annotationMode:viewer.AnnotationMode.ENABLE}).promise;
    if (id !== renderID) return false;
    if (current !== page) current?.cleanup();
    const changed = pageNumber !== number;
    const old = $('stage').offsetWidth || view.width;
    const center = (scroll.scrollTop + scroll.clientHeight/2) / old;
    current = page;
    pageNumber = number;
    zoom = factor;
    viewport = base;
    $('stage').style.width = view.width + 'px';
    $('stage').style.height = view.height + 'px';
    canvas.id = 'page';
    $('page').replaceWith(canvas);
    scroll.scrollTop = changed || busy ? 0 : center*view.width - scroll.clientHeight/2;
    scroll.scrollLeft = Math.max(0,(scroll.scrollWidth - scroll.clientWidth)/2);
    select(selected || marks.findLast(m => m.page === number));
    return true;
  } catch {
    if (id === renderID) message('Could not render that page. Try a lower zoom or another PDF.');
    return false;
  } finally {
    if (id === renderID) {
      loadingPage = false;
      controls();
    }
  }
}

$('open').onclick = () => $('pdfInput').click();
$('drop').onclick = e => { if (!e.target.closest('button,input')) $('pdfInput').click(); };
$('pdfInput').onchange = e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) openPdf(file);
};
$('sample').onclick = () => openPdf();
for (const type of ['dragover','dragleave','drop']) {
  window.addEventListener(type, e => {
    e.preventDefault();
    $('drop').classList.toggle('over', type === 'dragover');
    if (type === 'drop' && !$('cloud').open && e.dataTransfer.files[0]) openPdf(e.dataTransfer.files[0]);
  });
}
$('closeFile').onclick = () => {
  if (!signedBytes && !marks.length && !drawn && !$('name').value && !imageCanvas) return reset();
  $('closeHint').textContent = signedBytes
    ? 'Save or download the digitally signed PDF before closing. Closing clears this tab’s copy. Files you already saved will stay signed.'
    : 'Closing clears the signatures in this tab. Copies you already downloaded will stay on your device.';
  $('closePrompt').returnValue = '';
  $('closePrompt').showModal();
};
$('closePrompt').onclose = () => { if ($('closePrompt').returnValue === 'discard') reset(); };
$('back').onclick = () => display(pageNumber-1);
$('next').onclick = () => display(pageNumber+1);
$('pageNo').onchange = e => display(clamp(Math.round(+e.target.value),1,pdf.numPages));
$('pageNo').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
$('smaller').onclick = () => display(pageNumber,zoom-.25,active);
$('larger').onclick = () => display(pageNumber,zoom+.25,active);
$('zoom').onclick = () => display(pageNumber,1,active);
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (pdf && !busy) display(pageNumber,zoom,active); },200);
});
