// Shared by the owner's sample and the signed-in viewer. Draw into the page
// itself before showing it. Never write a personalized image to Drive or cache.
function drawPreviewWatermark(ctx,options,email) {
  const {width,height}=ctx.canvas;
  const short=Math.min(width,height);
  const repeated=options.placement==='repeat';
  const span=repeated ? Math.min(short*0.59,0.48*width) : short*0.78;
  const lines=[];
  if (options.text) lines.push([options.text,0.077,700]);
  lines.push([email,0.064,600]);
  if (options.started!=null) {
    const time=new Date(options.started).toISOString().slice(0,16).replace('T',' ');
    lines.push([time+' UTC',0.054,600]);
  }
  ctx.save();
  try {
    ctx.textAlign='center';
    ctx.textBaseline='middle';
    ctx.globalAlpha=options.opacity/100;
    ctx.fillStyle='#172033';
    ctx.strokeStyle='white';
    ctx.lineJoin='round';
    ctx.lineWidth=span*0.006;
    // Center each block, including on unusually narrow pages. Bound the
    // number of copies on long scrolls and keep a complete block in view.
    const cols=repeated ? Math.min(6,Math.max(2,Math.round(width/span))) : 1;
    const rows=repeated ? Math.min(12,Math.max(2,Math.round(height/(span*0.85)))) : 1;
    for (let row=0;row<rows;row++) {
      for (let col=0;col<cols;col++) {
        ctx.save();
        ctx.translate((col+0.5)*width/cols,(row+0.5)*height/rows);
        ctx.rotate(-35*Math.PI/180);
        lines.forEach(([text,scale,weight],i)=>{
          ctx.font=weight+' '+(span*scale)+'px "Segoe UI", Arial, sans-serif';
          const y=(i-(lines.length-1)/2)*span*0.087;
          ctx.strokeText(text,0,y,span);
          ctx.fillText(text,0,y,span);
        });
        ctx.restore();
      }
    }
  } finally {ctx.restore();}
}
