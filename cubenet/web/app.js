'use strict';
const $ = id => document.getElementById(id);
if(location.pathname==='/embed'){
  document.body.classList.add('embedded');
  const full=$('fullscreen'), external=$('external');
  external.href='/'+location.search;
  external.textContent='Open separately ↗';
  $('snapshot').addEventListener('change',()=>{
    const ts=$('snapshot').value;
    external.href=ts?'/?ts='+encodeURIComponent(ts):'/';
  });
  full.hidden=!document.fullscreenEnabled;
  full.onclick=async()=>{
    try{
      if(document.fullscreenElement)await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { external.click() }
  };
  document.addEventListener('fullscreenchange',()=>{
    full.textContent=document.fullscreenElement?'Exit full screen':'Full screen';
  });
}
const fmt = n => n.toLocaleString('en-US');
const ms = n => Number.isFinite(n) ? fmt(n)+' ms' : 'Unmeasured';
const time = ts => new Date(ts*1000).toLocaleString('sv-SE', {timeZone:'Asia/Shanghai'});
const short = text => text.length>12 ? text.slice(0,5)+'…'+text.slice(-5) : text;
const band = e => !Number.isFinite(e.ms) ? 3 : e.ms<50 ? 0 : e.ms<150 ? 1 : 2;
const colors = ['low','mid','high','none'].map(c=>getComputedStyle(document.body).getPropertyValue('--'+c));
const selection = {from:'', to:''};
let graph, nodes=new Map(), filtered=[], visible=[], sorted=[], pair, page=0;
let requestId=0, historyId=0, points=[], snapshots=[], liveStatus;
const nameOf = id => nodes.get(id)?.alias || short(id);
const match = (edge,id) => edge.a===id || edge.b===id;
const pageSize=40;

async function get(path, params={}) {
  const response=await fetch('/api/'+path+'?'+new URLSearchParams(params),{cache:'no-store',signal:AbortSignal.timeout(20000)});
  if(!response.ok) throw Error('HTTP '+response.status);
  return response.json();
}
function stamp(){
  if(!graph)return;
  const age=Math.floor(Date.now()/1000-graph.ts);
  const label=age<0?'Ahead of local clock':age<60?age+' s ago':age<3600?Math.floor(age/60)+' min ago':Math.floor(age/3600)+' h ago';
  $('stamp').classList.toggle('old',age>180||age<0||!!$('snapshot').value);
  $('stamp').textContent=($('snapshot').value?'History · Pinned':'Checks every minute')+' '+time(graph.ts)+' UTC+8 · '+label;
  $('stamp').dataset.ts=graph.ts;
  const meta=snapshots.find(s=>s.ts===graph.ts);
  $('collection').textContent='Observers '+(meta?.observers?.join(' · ')||'—')+' '+(meta?.source||'');
  $('collection').title=liveStatus?.last_attempt?'Last attempt '+time(liveStatus.last_attempt)+' '+(liveStatus.message||''):'';
}
function warn(text){
  $('warning').textContent=text;
  $('warning').hidden=!text;
}
async function refresh(){
  const serial=++requestId;
  const pin=$('snapshot').value;
  $('refresh').disabled=true;
  try{
    const data=await get('snapshots');
    if(serial!==requestId)return;
    snapshots=data.snapshots;
    liveStatus=data.status;
    const ts=Number(pin)||snapshots[0]?.ts;
    if(!ts){
      if(!graph)$('stamp').textContent='No snapshots';
      warn('Snapshot unavailable. '+(liveStatus?.message||'Waiting for collection. '));
      return;
    }
    const options=[new Option('Latest snapshot',''),...snapshots.map(s=>new Option(time(s.ts)+' · '+s.observers.length+' observers',s.ts))];
    if(pin&&!snapshots.some(s=>s.ts===ts))options.push(new Option(time(ts),ts));
    $('snapshot').replaceChildren(...options);
    $('snapshot').value=pin;
    if(graph?.ts!==ts || !pin){
      const next=await get('graph',{ts});
      if(serial!==requestId)return;
      graph=next;
      nodes=new Map(graph.nodes.map(n=>[n.id,n]));
      layout();
      const observers=new Set(snapshots.find(s=>s.ts===ts)?.observers||[]);
      graph.edges.forEach(e=>{for(const id of [...e.route,...e.session])observers.add(id)});
      const selected=$('observer').value;
      $('observer').replaceChildren(new Option('All observers',''),...[...observers].sort().map(s=>new Option(s,s)));
      if(observers.has(selected))$('observer').value=selected;
      const values=graph.edges.map(e=>e.ms).filter(Number.isFinite).sort((a,b)=>a-b);
      $('nodes').textContent=fmt(nodes.size);
      $('total').textContent=fmt(graph.edges.length);
      $('measured').textContent=fmt(values.length);
      for(const pct of [50,95])$('p'+pct).textContent=values.length?ms(values[Math.ceil(values.length*pct/100)-1]):'—';
      update(false);
      loadTrend();
    }
    stamp();
    const failed=liveStatus?.failed||[];
    warn(!pin&&failed.length?'Missing '+failed.join(', ')+' '+(liveStatus.message||''):'');
  }catch(e){
    if(serial===requestId){
      if(!graph)$('stamp').textContent='Read failed';
      warn('Snapshot error('+e.message+')'+(graph?', Showing '+time(graph.ts)+' . ':', Retry in one minute. '));
    }
  }finally{ if(serial===requestId)$('refresh').disabled=false }
}
function update(reset=true){
  if(!graph)return;
  const {from:a,to:b}=selection;
  const observer=$('observer').value, measure=$('measure').value;
  filtered=graph.edges.filter(e=>
    (!observer||e.route.includes(observer)||e.session.includes(observer)) &&
    (!measure||(measure==='has'?band(e)!==3:measure==='none'?band(e)===3:band(e)===+measure)));
  visible=a?filtered.filter(e=>match(e,a)):filtered;
  pair=a&&b?graph.edges.find(e=>match(e,a)&&match(e,b)):null;
  $('count').textContent=fmt(visible.length);
  $('listTitle').textContent=a?'Neighbors':'All links';
  $('detail').hidden=!a;
  $('pair').hidden=!b;
  const describe=id=>{
    const n=nodes.get(id);
    return [id,n?.region,n?.role,n?'':'Absent'].filter(Boolean).join(' · ');
  };
  $('identity').textContent=a?'A   '+describe(a)+(b?'\nB   '+describe(b):''):'';
  if(b){
    $('current').textContent=pair?ms(pair.ms):'No link';
    $('current').style.color=pair?colors[band(pair)]:'';
    $('evidence').textContent=pair?
      (visible.includes(pair)?'':'Hidden by current filters. ')+'Routes '+(pair.route.join(', ')||'—')+' Sessions '+(pair.session.join(', ')||'—')+' Samples '+pair.samples:
      'No link for this pair in this snapshot. ';
  }
  for(const field of ['from','to']){
    const id=selection[field];
    if(document.activeElement!==$(field))$(field).value=id?nodes.get(id)?.alias||id:'';
    $(field).title=id;
  }
  const sign=$('sort').value==='asc'?1:-1;
  sorted=visible.slice().sort((a,b)=>a.ms==null?(b.ms==null?0:1):b.ms==null?-1:sign*(a.ms-b.ms));
  if(reset)page=0;
  table();
  prepare();
}
function table(){
  const pages=Math.max(1,Math.ceil(sorted.length/pageSize));
  page=Math.max(0,Math.min(pages-1,page));
  $('page').textContent=(page+1)+' / '+pages+'  · '+fmt(sorted.length)+' links';
  $('prev').disabled=page===0;
  $('next').disabled=page+1>=pages;
  const rows=sorted.slice(page*pageSize,(page+1)*pageSize).map(edge=>{
    let {a,b}=edge;
    if(selection.from===b)[a,b]=[b,a];
    const row=document.createElement('button');
    row.title=a+' ↔ '+b;
    row.className=edge===pair?'active':'';
    for(const id of [a,b]){
      const cell=document.createElement('span');
      cell.textContent=short(nameOf(id));
      row.append(cell);
    }
    const value=document.createElement('span');
    value.style.color=colors[band(edge)];
    value.textContent=edge.ms==null?'N/A':fmt(edge.ms);
    row.append(value);
    row.onclick=()=>choose(a,b);
    return row;
  });
  $('rows').replaceChildren(...(rows.length?rows:['No matching links']));
}
function choose(a='',b=''){
  selection.from=a||b;
  selection.to=a&&a!==b?b:'';
  $('results').hidden=true;
  hover=null;
  $('hover').hidden=true;
  update();
  $('rows').scrollTop=0;
  loadTrend();
}
for(const field of ['from','to']){
  const input=$(field), results=$('results');
  const select=id=>{
    input.blur();
    if(field==='from')choose(id,selection.to);
    else choose(selection.from,id);
  };
  function search(){
    const q=input.value.trim().toLowerCase();
    const ids=[...nodes.values()].filter(n=>[n.id,n.alias].some(s=>s?.toLowerCase().includes(q)));
    const exact=n=>Number(n.id===q||n.alias?.toLowerCase()===q);
    ids.sort((a,b)=>exact(b)-exact(a));
    results.hidden=false;
    results.style.top=(input.parentNode.offsetTop+input.parentNode.offsetHeight+3)+'px';
    const entries=ids.slice(0,50).map(n=>{
      const row=document.createElement('button');
      row.textContent=[n.alias,n.id,n.region].filter(Boolean).join('  ');
      row.onmousedown=e=>e.preventDefault();
      row.onclick=()=>select(n.id);
      return row;
    });
    results.replaceChildren(...(entries.length?entries:['No node found']));
  }
  input.onfocus=()=>{input.select();search()};
  input.oninput=search;
  input.onkeydown=e=>{
    if(e.key==='Enter'){
      if(!input.value.trim())select('');
      else results.querySelector('button')?.click();
    }
    if(e.key==='Escape')input.blur();
  };
  input.onblur=()=>{
    results.hidden=true;
    input.value=nodes.get(selection[field])?.alias||selection[field];
  };
  input.nextElementSibling.onclick=()=>select('');
}
$('clear').onclick=()=>choose();
$('prev').onclick=()=>{page--;table();$('rows').scrollTop=0};
$('next').onclick=()=>{page++;table();$('rows').scrollTop=0};
for(const id of ['sort','measure','observer'])$(id).onchange=()=>{update();$('rows').scrollTop=0};
$('snapshot').onchange=()=>{
  const url=new URL(location.href);
  if($('snapshot').value)url.searchParams.set('ts',$('snapshot').value);
  else url.searchParams.delete('ts');
  history.replaceState(null,'',url);
  refresh();
};
$('refresh').onclick=refresh;
$('hours').onchange=loadTrend;

// Keep each node in its original slot across refreshes. Assign new IDs to vacant slots.
const slots=new Map(), degree=new Map();
let capacity=0, zoom=1, dx=0, dy=0, hover=null, drag=null, frame=0;
let active=new Set(), paths=[], radius=1;
const canvas=$('graph');
function layout(){
  degree.clear();
  for(const edge of graph.edges)for(const id of [edge.a,edge.b])degree.set(id,(degree.get(id)||0)+1);
  const ids=[...nodes.keys()].sort((a,b)=>(degree.get(b)||0)-(degree.get(a)||0)||a.localeCompare(b));
  for(const key of slots.keys())if(!nodes.has(key))slots.delete(key);
  const taken=new Set(slots.values());
  // Spread labeled observers around the graph so their names don't overlap.
  const aliases=ids.filter(id=>nodes.get(id).alias).sort();
  aliases.forEach((id,i)=>{
    if(slots.has(id))return;
    const angle=2*Math.PI*i/aliases.length-Math.PI/2;
    const radius=.67*Math.sqrt(ids.length);
    let best=-1,distance=Infinity;
    for(let k=0;k<ids.length;k++){
      if(taken.has(k))continue;
      const delta=k*2.39996322972865-angle;
      const score=k+radius**2-2*Math.sqrt(k)*radius*Math.cos(delta);
      if(score<distance){distance=score;best=k}
    }
    slots.set(id,best);taken.add(best);
  });
  let free=0;
  for(const id of ids){
    if(!slots.has(id)){
      while(taken.has(free))free++;
      slots.set(id,free++);
    }
    const n=nodes.get(id), k=slots.get(id), angle=k*2.39996322972865;
    capacity=Math.max(capacity,k+1);
    n.x=Math.sqrt(k)*Math.cos(angle);
    n.y=Math.sqrt(k)*Math.sin(angle);
  }
}
function prepare(){
  active=new Set();
  paths=Array.from({length:4},()=>new Path2D());
  for(const edge of visible){
    const a=nodes.get(edge.a),b=nodes.get(edge.b);
    if(!a||!b)continue;
    active.add(a.id);active.add(b.id);
    const path=paths[band(edge)];
    path.moveTo(a.x,a.y);path.lineTo(b.x,b.y);
  }
  if(!$('observer').value&&!$('measure').value&&!selection.from)active=new Set(nodes.keys());
  const empty=!active.size;
  $('empty').hidden=!empty;
  $('empty').textContent=nodes.size?'No matching links':'Empty snapshot';
  drawSoon();
}
function context(el){
  const w=el.clientWidth,h=el.clientHeight, dpr=Math.min(window.devicePixelRatio||1,2);
  const ctx=el.getContext('2d');
  if(el.width!==Math.round(w*dpr)||el.height!==Math.round(h*dpr)){
    el.width=Math.round(w*dpr);el.height=Math.round(h*dpr);
  }
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
  return {ctx,w,h};
}
function drawSoon(){
  if(!frame)frame=requestAnimationFrame(draw);
}
function draw(){
  frame=0;
  if(!graph||!paths.length)return;
  const {ctx,w,h}=context(canvas);
  const scale=zoom/Math.sqrt(Math.max(1,capacity));
  const unitY=Math.min(w*.47,h*.448)*scale,unitX=Math.min(w*.454*scale,unitY*1.67);
  const cx=w/2+dx,cy=h*.488+dy;
  for(const n of nodes.values()){
    n.sx=cx+n.x*unitX;n.sy=cy+n.y*unitY;
  }
  const focus=hover||selection.from;
  const touched=new Set();
  ctx.save();ctx.translate(cx,cy);ctx.scale(unitX,unitY);
  ctx.lineWidth=.8/unitY;
  for(const i of [3,0,1,2]){
    const contrast=i===3?5.5:19;
    ctx.globalAlpha=(focus ? .22 : 1)*Math.min(.73,contrast/Math.sqrt(visible.length||1));
    ctx.strokeStyle=colors[i];
    ctx.stroke(paths[i]);
  }
  ctx.restore();
  function link(edge,width,opacity){
    const a=nodes.get(edge.a),b=nodes.get(edge.b);
    if(!a||!b)return;
    touched.add(a.id);touched.add(b.id);
    ctx.strokeStyle=colors[band(edge)];ctx.globalAlpha=opacity;ctx.lineWidth=width;
    ctx.beginPath();ctx.moveTo(a.sx,a.sy);ctx.lineTo(b.sx,b.sy);ctx.stroke();
  }
  if(focus)for(const e of visible)if(match(e,focus))link(e,1.15,pair ? .32 : .76);
  if(pair&&visible.includes(pair))link(pair,3.3,1);
  ctx.globalAlpha=1;
  radius=Math.min(6,Math.max(2.1,Math.min(unitX,unitY)*.285));
  for(const n of nodes.values()){
    const x=n.sx,y=n.sy;
    if(x<0||y<0||x>w||y>h)continue;
    const chosen=n.id===selection.from||n.id===selection.to||n.id===hover;
    const lit=focus?touched.has(n.id):active.has(n.id);
    const r=chosen?6:radius*(.82+Math.min(1,Math.sqrt((degree.get(n.id)||0)/150)*.6));
    ctx.globalAlpha=chosen||lit?1:.18;
    ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);
    ctx.fillStyle=chosen?'#fff7cb':lit?(n.alias?'#78ffe0':'#81bfff'):'#7891aa';
    ctx.fill();ctx.strokeStyle='#102131';ctx.lineWidth=1;ctx.stroke();
    if(chosen){
      ctx.beginPath();ctx.arc(x,y,r+3,0,Math.PI*2);
      ctx.strokeStyle='#ffe395';ctx.lineWidth=1.6;ctx.stroke();
    }
  }
  ctx.globalAlpha=1;
  ctx.font='bold 12px Consolas, monospace';
  const labels=[];
  for(const id of new Set([selection.from,selection.to,...active])){
    const n=nodes.get(id);
    if(!n)continue;
    const chosen=id===selection.from||id===selection.to;
    if(!chosen&&(focus?!touched.has(id):!n.alias&&zoom<3))continue;
    const label=short(nameOf(id));
    const width=ctx.measureText(label).width+9;
    const x=Math.min(w-width-2,Math.max(2,n.sx-width/2)),y=n.sy-29;
    if(y<0||y>h||n.sx<0||n.sx>w||(!chosen&&labels.some(l=>Math.abs(y-l.y)<23&&x<l.end+10&&x+width+10>l.start)))continue;
    labels.push({y,start:x,end:x+width});
    ctx.fillStyle='#091522e6';ctx.fillRect(x,y,width,17);
    ctx.fillStyle=chosen?'#ffe395':'#badaef';ctx.fillText(label,x+4,y+13);
    if(!chosen&&labels.length>Math.max(10,zoom*10))break;
  }
}
function nearest(x,y){
  let best=null,dist=Math.max(9,radius+3);
  for(const node of nodes.values()){
    const d=Math.hypot(node.sx-x,node.sy-y);
    if(d<dist){best=node;dist=d}
  }
  return best;
}
function move(e){
  if(drag){
    const x=e.clientX-drag.x,y=e.clientY-drag.y;
    if(Math.hypot(x,y)>3)drag.moved=true;
    if(drag.moved){dx=drag.dx+x;dy=drag.dy+y;drawSoon()}
    return;
  }
  const n=nearest(e.offsetX,e.offsetY);
  if(hover!==n?.id){hover=n?.id;drawSoon()}
  canvas.style.cursor=n?'pointer':'grab';
  const box=$('hover');
  box.hidden=!n;
  if(!n)return;
  const edge=visible.find(edge=>match(edge,n.id)&&match(edge,selection.from));
  box.textContent=[n.alias,n.id,n.region,n.role,(degree.get(n.id)||0)+' links',edge?ms(edge.ms):''].filter(Boolean).join(' · ');
  box.style.left=Math.max(4,Math.min(e.offsetX+12,canvas.clientWidth-box.offsetWidth-4))+'px';
  box.style.top=Math.max(4,Math.min(e.offsetY+14,canvas.clientHeight-box.offsetHeight-4))+'px';
}
canvas.onpointerdown=e=>{
  canvas.setPointerCapture(e.pointerId);
  drag={x:e.clientX,y:e.clientY,dx,dy};
  $('hover').hidden=true;
};
canvas.onpointermove=move;
canvas.onpointerleave=()=>{hover=null;$('hover').hidden=true;drawSoon()};
canvas.onpointercancel=()=>drag=null;
canvas.onpointerup=e=>{
  if(drag&&!drag.moved){
    const id=nearest(e.offsetX,e.offsetY)?.id;
    if(!id)choose();
    else if(selection.from&&!selection.to&&selection.from!==id)choose(selection.from,id);
    else choose(id);
  }
  drag=null;
};
function magnify(factor,x=canvas.clientWidth/2,y=canvas.clientHeight*.488){
  const next=Math.max(.5,Math.min(12,zoom*factor));
  dx+=(x-canvas.clientWidth/2-dx)*(1-next/zoom);
  dy+=(y-canvas.clientHeight*.488-dy)*(1-next/zoom);
  zoom=next;drawSoon();
}
canvas.onwheel=e=>{e.preventDefault();magnify(e.deltaY<0?1.17:1/1.17,e.offsetX,e.offsetY)};
$('plus').onclick=()=>magnify(1.35);
$('minus').onclick=()=>magnify(1/1.35);
$('fit').onclick=()=>{zoom=1;dx=dy=0;drawSoon()};
new ResizeObserver(drawSoon).observe(canvas);

async function loadTrend(){
  const token=++historyId,{from:a,to:b}=selection;
  points=[];
  if(!b||!graph)return;
  $('reading').textContent='Loading history…';
  chart();
  try{
    const data=await get('history',{a,b,hours:$('hours').value,end:graph.ts});
    if(token!==historyId)return;
    points=data.points.slice().sort((a,b)=>a[0]-b[0]);
    summary();
    chart();
  }catch(e){
    if(token===historyId)$('reading').textContent='History unavailable('+e.message+')';
  }
}
function summary(){
  const count=points.filter(p=>Number.isFinite(p[1])).length;
  $('reading').textContent=count?count+' samples · Hover for time and latency':'No measurements in range';
}
function chart(cursor){
  const {ctx,w,h}=context($('trend'));
  if(!points.length||!w||!graph)return;
  // Scale to the available timestamps so two close samples remain individually inspectable.
  const end=graph.ts,start=points[0][0]<end?points[0][0]:end-3600*Number($('hours').value);
  const values=points.map(p=>p[1]).filter(Number.isFinite);
  if(!values.length)return;
  const lo=Math.min(...values),hi=Math.max(...values);
  const padding=Math.max(.05,(hi-lo)*.08);
  const minimum=Math.max(0,lo-padding),maximum=hi+padding;
  const x=ts=>53+(ts-start)/(end-start)*(w-63),y=v=>h-20-(v-minimum)/(maximum-minimum)*(h-30);
  ctx.font='11px Consolas,monospace';ctx.fillStyle='#97afc2';ctx.strokeStyle='#284053';
  for(const v of [minimum,(minimum+maximum)/2,maximum]){
    ctx.fillText(String(+v.toFixed(maximum-minimum<1?3:1)),1,y(v)+4);
    ctx.beginPath();ctx.moveTo(52,y(v));ctx.lineTo(w-8,y(v));ctx.stroke();
  }
  const stamp=ts=>time(ts).slice(5,16);
  ctx.fillText(stamp(start),53,h-3);ctx.fillText(stamp(end),w-84,h-3);
  ctx.fillStyle=ctx.strokeStyle=colors[0];ctx.lineWidth=1.6;
  let previous=null,nearest=null;
  for(const p of points){
    const [ts,v]=p;
    if(!nearest||Math.abs(x(ts)-cursor)<Math.abs(x(nearest[0])-cursor))nearest=p;
    if(v==null){previous=null;continue}
    if(previous&&ts-previous[0]<=180){
      ctx.beginPath();ctx.moveTo(x(previous[0]),y(previous[1]));ctx.lineTo(x(ts),y(v));ctx.stroke();
    }
    ctx.beginPath();ctx.arc(x(ts),y(v),points.length>250?1.1:points.length<10?3.5:2,0,Math.PI*2);ctx.fill();
    previous=p;
  }
  if(cursor!==undefined&&nearest){
    $('reading').textContent=time(nearest[0])+' '+ms(nearest[1]);
    ctx.fillRect(x(nearest[0]),4,1,h-22);
  }
}
$('trend').onpointermove=e=>chart(e.offsetX);
$('trend').onpointerleave=()=>{summary();chart()};
new ResizeObserver(()=>chart()).observe($('trend'));
setInterval(stamp,10000);
setInterval(refresh,60000);
const initial=new URLSearchParams(location.search).get('ts');
if(initial&&/^\d{10}$/.test(initial))$('snapshot').add(new Option(time(Number(initial)),initial,true,true));
refresh();
