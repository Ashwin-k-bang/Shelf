import {SUPABASE_URL,SUPABASE_ANON_KEY} from './config.js';
import {createClient} from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';

const sb=createClient(SUPABASE_URL,SUPABASE_ANON_KEY);
const $=id=>document.getElementById(id);
const BUCKET='books';
const DEVICE=localStorage.getItem('device')||(()=>{const d=crypto.randomUUID();localStorage.setItem('device',d);return d})();
const show=v=>['auth','lib','reader'].forEach(k=>$(k).hidden=k!==v);
let uid,book=null;

/* ───────── auth ───────── */
async function doAuth(signup){
  const email=$('email').value.trim(),password=$('pw').value;
  $('authmsg').textContent='…';
  const r=signup?await sb.auth.signUp({email,password}):await sb.auth.signInWithPassword({email,password});
  if(r.error){$('authmsg').textContent=r.error.message;return}
  $('authmsg').textContent=signup&&!r.data.session?'Check your email to confirm, then sign in.':'';
}
$('authform').onsubmit=e=>{e.preventDefault();doAuth(false)};
$('signup').onclick=()=>{if($('authform').reportValidity())doAuth(true)};
$('signout').onclick=()=>sb.auth.signOut();
sb.auth.onAuthStateChange((_,s)=>{
  const id=s?.user?.id||null;
  if(id===uid)return;
  uid=id;
  if(!id){show('auth');return}
  $('who').textContent=s.user.email;
  openLibrary();
});

/* ───────── library ───────── */
async function openLibrary(){
  if(book){await flush();await savePos();teardown()}
  show('lib');
  const {data,error}=await sb.from('books').select('*').order('created_at',{ascending:false});
  const g=$('grid');g.innerHTML='';
  if(error){g.textContent=error.message;return}
  $('empty').hidden=data.length>0;
  let cov=[];
  if(data.length){const r=await sb.storage.from(BUCKET).createSignedUrls(data.map(b=>`${uid}/${b.id}/0.${b.ext}`),3600);cov=r.data||[]}
  data.forEach((b,i)=>{
    const c=document.createElement('div');c.className='card';
    c.innerHTML='<div class="cov"><img alt=""></div><div class="t"></div><div class="m"></div><button class="del" title="Delete book">×</button>';
    c.querySelector('.cov').style.aspectRatio=b.ratio;
    c.querySelector('img').src=cov[i]?.signedUrl||'';
    c.querySelector('.t').textContent=b.title;
    c.querySelector('.m').textContent=`Page ${b.last_page+1} of ${b.page_count}`;
    c.onclick=()=>openBook(b);
    c.querySelector('.del').onclick=ev=>{ev.stopPropagation();deleteBook(b)};
    g.appendChild(c);
  });
}
async function deleteBook(b){
  if(!confirm(`Delete “${b.title}” and all your notes on it from every device?`))return;
  const paths=Array.from({length:b.page_count},(_,i)=>`${uid}/${b.id}/${i}.${b.ext}`);
  for(let i=0;i<paths.length;i+=100)await sb.storage.from(BUCKET).remove(paths.slice(i,i+100));
  await sb.from('books').delete().eq('id',b.id);
  localStorage.removeItem('pend:'+b.id);
  openLibrary();
}

/* ───────── import ───────── */
function parseBook(t,fname){
  const i=t.indexOf('const PAGES=');
  if(i<0)throw new Error('Not a supported book file (no PAGES array found).');
  const a=t.indexOf('[',i),b=t.indexOf('];',a);
  const pages=JSON.parse(t.slice(a,b+1)).map(p=>p.replace(/^data:[^,]*,/,''));
  if(!pages.length)throw new Error('Book has no pages.');
  const title=(t.match(/<title>([^<]*)<\/title>/)||[])[1]?.trim()||fname.replace(/\.html?$/i,'');
  const m=t.match(/aspect-ratio:\s*(\d+)\s*\/\s*(\d+)/);
  const ratio=m?(+m[1])/(+m[2]):893/1155;
  const p0=pages[0];
  const [ext,mime]=p0.startsWith('/9j/')?['jpg','image/jpeg']:p0.startsWith('iVBOR')?['png','image/png']:['webp','image/webp'];
  return {title,pages,ratio,ext,mime};
}
const toBlob=(b64,mime)=>{const bin=atob(b64),u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);return new Blob([u],{type:mime})};
async function pool(n,count,fn){
  let i=0,err=null;
  await Promise.all(Array.from({length:n},async()=>{while(i<count&&!err){const k=i++;try{await fn(k)}catch(e){err=e}}}));
  if(err)throw err;
}
const prog=(txt,f)=>{$('prog').hidden=txt===null;if(txt!==null){$('progtxt').textContent=txt;$('progbar').style.width=(f||0)*100+'%'}};

async function importBook(f){
  prog(`Reading ${f.name}…`,0);
  const {title,pages,ratio,ext,mime}=parseBook(await f.text(),f.name);
  const n=pages.length;
  const {data:b,error}=await sb.from('books').insert({title,page_count:n,ratio,ext}).select().single();
  if(error)throw error;
  let done=0;
  try{
    await pool(4,n,async i=>{
      for(let tries=0;;tries++){
        const {error}=await sb.storage.from(BUCKET).upload(`${uid}/${b.id}/${i}.${ext}`,toBlob(pages[i],mime),{contentType:mime,upsert:true});
        if(!error)break;
        if(tries>=2)throw error;
        await new Promise(r=>setTimeout(r,800*(tries+1)));
      }
      pages[i]=null;
      prog(`Uploading “${title}” — ${++done}/${n}`,done/n);
    });
  }catch(e){await deleteBook({...b,title:'(failed import)'}).catch(()=>{});throw e}
}
$('file').onchange=async e=>{
  const files=[...e.target.files];e.target.value='';
  for(const f of files){
    try{await importBook(f)}catch(err){alert(`Import failed for ${f.name}:\n${err.message||err}`)}
  }
  prog(null);openLibrary();
};

/* ───────── reader ───────── */
let N=0,RATIO=.77,els=[],io=null,urls=[],ann={},ver={},pending={},chan=null,hist=[];
let pw=900,pen=false,color='#1d4ed8',hl=false,wid=.0028,erase=false,drawing=false,flushT=null,posT=null,flushing=false;
const setSync=t=>{$('sync').textContent=t};

async function openBook(b){
  book=b;N=b.page_count;RATIO=b.ratio;ann={};ver={};hist=[];urls=[];
  show('reader');$('title').textContent=b.title;setSync('Loading…');$('wrap').innerHTML='';
  const paths=Array.from({length:N},(_,i)=>`${uid}/${b.id}/${i}.${b.ext}`);
  for(let i=0;i<N;i+=200){
    const {data,error}=await sb.storage.from(BUCKET).createSignedUrls(paths.slice(i,i+200),259200);
    if(error){alert(error.message);teardown();return openLibrary()}
    urls.push(...data.map(x=>x.signedUrl));
  }
  const {data:rows,error:e2}=await sb.from('annotations').select('page,strokes').eq('book_id',b.id);
  (rows||[]).forEach(r=>ann[r.page]=r.strokes);
  try{pending=JSON.parse(localStorage.getItem('pend:'+b.id)||'{}')}catch{pending={}}
  for(const p in pending)ann[p]=pending[p];   // unsynced local work wins

  pw=+localStorage.getItem('pw')||Math.min(900,Math.max(280,innerWidth-16));
  document.documentElement.style.setProperty('--pw',pw+'px');
  const wrap=$('wrap');
  for(let i=0;i<N;i++){const d=document.createElement('div');d.className='page';d.dataset.i=i;d.style.aspectRatio=RATIO;wrap.appendChild(d);els.push({d,i,img:null,cv:null})}
  $('tot').textContent='/ '+N;$('pg').max=N;
  io=new IntersectionObserver(es=>es.forEach(en=>{const e=els[+en.target.dataset.i];en.isIntersecting?load(e):unload(e)}),{rootMargin:'1800px 0px'});
  els.forEach(e=>io.observe(e.d));
  requestAnimationFrame(()=>goTo(b.last_page||0,false));

  chan=sb.channel('ann-'+b.id).on('postgres_changes',{event:'*',schema:'public',table:'annotations',filter:`book_id=eq.${b.id}`},pl=>{
    const r=pl.new;if(!r||r.device===DEVICE||pending[r.page]||drawing||!els[r.page])return;
    ann[r.page]=r.strokes;redraw(els[r.page]);
  }).subscribe();
  e2?setSync('⚠ Offline'):Object.keys(pending).length?flush():setSync('✓ Saved');
  ui();
}
function teardown(){
  clearTimeout(flushT);clearTimeout(posT);
  if(chan){sb.removeChannel(chan);chan=null}
  if(io){io.disconnect();io=null}
  els=[];book=null;$('wrap').innerHTML='';
}

/* cloud save */
function changed(p){
  ver[p]=(ver[p]||0)+1;pending[p]=ann[p];persist();setSync('Saving…');
  clearTimeout(flushT);flushT=setTimeout(flush,700);
}
function persist(){try{localStorage.setItem('pend:'+book.id,JSON.stringify(pending))}catch{}}
async function flush(){
  if(!book||flushing)return;
  const ps=Object.keys(pending);
  if(!ps.length){setSync('✓ Saved');return}
  flushing=true;const bid=book.id,snap=ps.map(p=>[p,ver[p]||0]);
  const rows=ps.map(p=>({book_id:bid,page:+p,strokes:pending[p],device:DEVICE,updated_at:new Date().toISOString()}));
  const {error}=await sb.from('annotations').upsert(rows,{onConflict:'book_id,page'});
  flushing=false;
  if(!book||book.id!==bid)return;
  if(error){setSync('⚠ Not saved — retrying');clearTimeout(flushT);flushT=setTimeout(flush,5000);return}
  snap.forEach(([p,v])=>{if((ver[p]||0)===v)delete pending[p]});persist();
  Object.keys(pending).length?flush():setSync('✓ Saved');
}
async function savePos(){if(!book)return;const p=currentPage();book.last_page=p;await sb.from('books').update({last_page:p}).eq('id',book.id)}
addEventListener('online',()=>flush());
document.addEventListener('visibilitychange',()=>{if(document.hidden&&book){flush();savePos()}});

/* pages */
function load(e){if(e.img)return;
  const im=new Image();im.draggable=false;im.alt='Page '+(e.i+1);im.src=urls[e.i];e.d.appendChild(im);e.img=im;
  const cv=document.createElement('canvas');e.d.appendChild(cv);e.cv=cv;bind(e);sizeCanvas(e)}
function unload(e){if(!e.img)return;e.img.remove();e.cv.remove();e.img=null;e.cv=null}
function sizeCanvas(e){const r=e.d.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,2);
  e.cv.width=Math.round(r.width*dpr);e.cv.height=Math.round(r.height*dpr);redraw(e)}
function strokePath(ctx,s,W,H){const p=s.p;ctx.beginPath();ctx.moveTo(p[0]*W,p[1]*H);
  if(p.length===2)ctx.lineTo(p[0]*W+.01,p[1]*H);
  for(let k=2;k<p.length;k+=2)ctx.lineTo(p[k]*W,p[k+1]*H);
  ctx.lineCap='round';ctx.lineJoin='round';ctx.strokeStyle=s.c;ctx.lineWidth=s.w*W;
  ctx.globalAlpha=s.h?.35:1;ctx.globalCompositeOperation=s.h?'multiply':'source-over';ctx.stroke();
  ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over'}
function redraw(e){if(!e||!e.cv)return;const ctx=e.cv.getContext('2d');ctx.clearRect(0,0,e.cv.width,e.cv.height);
  (ann[e.i]||[]).forEach(s=>strokePath(ctx,s,e.cv.width,e.cv.height))}

/* tools */
function ui(){document.body.classList.toggle('pen',pen&&!$('reader').hidden);$('penBtn').classList.toggle('on',pen);
  $('eraser').classList.toggle('on',erase);$('thin').classList.toggle('on',wid<.003);$('thick').classList.toggle('on',wid>=.003);
  document.querySelectorAll('.sw').forEach(b=>b.classList.toggle('sel',b.dataset.c===color))}
$('back').onclick=()=>openLibrary();
$('penBtn').onclick=()=>{pen=!pen;if(!pen)erase=false;ui()};
document.querySelectorAll('.sw').forEach(b=>b.onclick=()=>{color=b.dataset.c;hl=!!b.dataset.hl;erase=false;pen=true;ui()});
$('thin').onclick=()=>{wid=.0022;pen=true;ui()};
$('thick').onclick=()=>{wid=.005;pen=true;ui()};
$('eraser').onclick=()=>{erase=!erase;pen=true;ui()};
$('undo').onclick=()=>{const h=hist.pop();if(!h)return;const a=ann[h.p]=ann[h.p]||[];
  if(h.t==='add'){const k=a.lastIndexOf(h.s);if(k>-1)a.splice(k,1)}else a.splice(Math.min(h.k,a.length),0,h.s);
  changed(h.p);redraw(els[h.p])};
$('clr').onclick=()=>{const p=currentPage(),a=ann[p]||[];if(!a.length)return;
  if(!confirm('Clear all pencil marks on page '+(p+1)+'?'))return;
  a.slice().forEach((s,k)=>hist.push({t:'del',p,s,k}));ann[p]=[];changed(p);redraw(els[p])};
function setPW(v){const keep=currentPage();pw=Math.max(240,Math.min(2200,v));
  document.documentElement.style.setProperty('--pw',pw+'px');localStorage.setItem('pw',pw);
  els.forEach(e=>{if(e.cv)sizeCanvas(e)});goTo(keep,false)}
$('zi').onclick=()=>setPW(pw*1.15);$('zo').onclick=()=>setPW(pw/1.15);

/* drawing (Apple Pencil / mouse draws, finger scrolls) */
function bind(e){const cv=e.cv;let cur=null,last=null,tY=null;
  const pos=ev=>{const r=cv.getBoundingClientRect();return[(ev.clientX-r.left)/r.width,(ev.clientY-r.top)/r.height]};
  cv.addEventListener('pointerdown',ev=>{
    if(ev.pointerType==='touch'){tY=ev.clientY;cv.setPointerCapture(ev.pointerId);return}
    ev.preventDefault();cv.setPointerCapture(ev.pointerId);drawing=true;
    const [x,y]=pos(ev);
    if(erase){last=[x,y];doErase(e,x,y);return}
    cur={c:color,w:hl?wid*5:wid,h:hl?1:0,p:[x,y]};(ann[e.i]=ann[e.i]||[]).push(cur);redraw(e)});
  cv.addEventListener('pointermove',ev=>{
    if(ev.pointerType==='touch'){if(tY!==null){window.scrollBy(0,tY-ev.clientY);tY=ev.clientY}return}
    if(erase&&last){const [x,y]=pos(ev);doErase(e,x,y);return}
    if(!cur)return;
    const evs=ev.getCoalescedEvents?ev.getCoalescedEvents():[ev];
    (evs.length?evs:[ev]).forEach(q=>{const [x,y]=pos(q);cur.p.push(x,y)});
    redraw(e)});
  const end=()=>{tY=null;last=null;drawing=false;if(cur){hist.push({t:'add',p:e.i,s:cur});cur=null;changed(e.i)}};
  cv.addEventListener('pointerup',end);cv.addEventListener('pointercancel',end)}
function doErase(e,x,y){const a=ann[e.i]||[],R=.025;let ch=false;
  for(let k=a.length-1;k>=0;k--){const p=a[k].p;
    for(let j=0;j<p.length;j+=2){if(Math.hypot(p[j]-x,(p[j+1]-y)/RATIO)<R){
      const s=a.splice(k,1)[0];hist.push({t:'del',p:e.i,s,k});ch=true;break}}}
  if(ch){changed(e.i);redraw(e)}}

/* navigation */
function currentPage(){const mid=innerHeight*.4;let best=0;
  for(let i=0;i<els.length;i++){if(els[i].d.getBoundingClientRect().bottom>mid){best=i;break}}return best}
function goTo(i,smooth){i=Math.max(0,Math.min(N-1,i));if(!els[i])return;
  const y=els[i].d.getBoundingClientRect().top+scrollY-($('bar').offsetHeight+8);
  scrollTo({top:y,behavior:smooth===false?'auto':'smooth'})}
$('pg').addEventListener('change',()=>goTo((+$('pg').value||1)-1,false));
$('pg').addEventListener('keydown',e=>e.stopPropagation());
let tick=false;
addEventListener('scroll',()=>{if(tick||!book)return;tick=true;requestAnimationFrame(()=>{tick=false;
  if(document.activeElement!==$('pg'))$('pg').value=currentPage()+1;
  clearTimeout(posT);posT=setTimeout(savePos,1500)})},{passive:true});
addEventListener('resize',()=>els.forEach(e=>{if(e.cv)sizeCanvas(e)}));
['contextmenu','dragstart','selectstart'].forEach(t=>document.addEventListener(t,e=>{
  if(!$('reader').hidden&&e.target.id!=='pg')e.preventDefault()}));
