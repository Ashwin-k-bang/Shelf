/* GitHub sync. Repo layout:
     data/lib.json      page list (name, dates, delete markers)
     data/p-<id>.html   each imported page (uploaded once)
     data/s-<id>.json   saved progress for that page
   Pages merge newest-wins by record; progress merges newest-wins per localStorage key.
   Uses get/put/tx from index.html and its own settings key. */
const Sync=(()=>{
  /* settings are kept per app address: every <user>.github.io site shares one localStorage */
  const KEY='lib-sync:'+location.pathname.replace(/index\.html$/,'');
  const read=()=>{try{const s=localStorage.getItem(KEY);if(s)return JSON.parse(s);
    const old=JSON.parse(localStorage.getItem('lib-sync')||'{}');return{token:old.token}}catch(e){return{}}};   // keep the token, drop the old repo name
  const cfg=()=>{const s=read(),m=location.hostname.match(/^([^.]+)\.github\.io$/);
    return{owner:s.owner||(m?m[1]:''),repo:s.repo||(m?location.pathname.split('/')[1]||m[0]:''),branch:s.branch||'',token:s.token||''}};
  const m=location.hash.match(/^#token=([^&]+)/);
  if(m){localStorage.setItem(KEY,JSON.stringify({...read(),token:decodeURIComponent(m[1]).trim()}));history.replaceState(null,'',location.pathname+location.search)}

  let unread=[];
  const copy=async b=>new Blob([await b.arrayBuffer()],{type:'text/html'});
  let etag=null,cache={},busy=false,again=false,pend=true,timer=0,last=0,pause=0,onchange=()=>{},onstatus=()=>{};

  /* merge two progress records; on equal timestamps b (the remote copy) wins */
  function mergeState(a,b){
    if(!a)return b;if(!b)return a;
    const data=new Map(),t=new Map();
    for(const s of[a,b])for(const k of new Set([...Object.keys(s.data||{}),...Object.keys(s.t||{})])){
      const u=s.t?.[k]||0,has=Object.hasOwn(s.data||{},k);
      if(t.has(k)&&(u<t.get(k)||(u===t.get(k)&&!has)))continue;
      t.set(k,u);has?data.set(k,s.data[k]):data.delete(k);
    }
    return{id:a.id,opened:Math.max(a.opened||0,b.opened||0),data:Object.fromEntries(data),t:Object.fromEntries(t)};
  }
  const canon=s=>{const o=x=>Object.fromEntries(Object.entries(x||{}).sort(([a],[b])=>a<b?-1:1));return JSON.stringify({id:s.id,opened:s.opened||0,data:o(s.data),t:o(s.t)})};
  /* read, merge and write in ONE transaction, so a save made meanwhile is never lost */
  const mergeInto=(s,remoteWins)=>new Promise((ok,no)=>{let out,changed=false;const t=db.transaction('state','readwrite'),o=t.objectStore('state'),g=o.get(s.id);
    g.onsuccess=()=>{const old=g.result;out=remoteWins?mergeState(old,s):mergeState(s,old);if(!old||canon(old)!==canon(out)){o.put(out);changed=true}};
    t.oncomplete=()=>ok({out,changed});t.onerror=t.onabort=()=>no(t.error)});

  const api=(c,path)=>`https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/contents/${path}`;
  const hdr=(c,x)=>({Accept:'application/vnd.github+json',...(c.token?{Authorization:'Bearer '+c.token}:{}),...x});
  const q=c=>c.branch?'?ref='+encodeURIComponent(c.branch):'';
  async function fail(r,what){
    const why=(await r.clone().json().catch(()=>({}))).message||'';
    if((r.status===403||r.status===429)&&r.headers.get('x-ratelimit-remaining')==='0'){pause=+r.headers.get('x-ratelimit-reset')*1000||Date.now()+36e5;return new Error('GitHub rate limit reached. Retrying later.')}
    const e=new Error(({401:'GitHub rejected the token. Make a new one.',403:'GitHub refused (403)',404:'Repo not found. Check the names and the token.'}[r.status]||'GitHub error '+r.status)+(why?' GitHub says: "'+why+'"':'')+(what?' ['+what+']':''));
    e.conflict=r.status===409||r.status===422;return e;
  }
  async function download(c,name){const r=await fetch(api(c,'data/'+name)+q(c),{headers:hdr(c,{Accept:'application/vnd.github.raw+json'}),cache:'no-store'});if(!r.ok)throw await fail(r,r.url.split('/contents/')[1]);return r.text()}
  const b64=async blob=>new Promise((ok,no)=>{const f=new FileReader();f.onload=()=>ok(f.result.slice(f.result.indexOf(',')+1));f.onerror=()=>no(f.error);f.readAsDataURL(blob)});
  async function write(c,method,name,sha,body){
    const r=await fetch(api(c,'data/'+name),{method,headers:hdr(c,{'Content-Type':'application/json'}),
      body:JSON.stringify({message:'Library sync '+name,...(sha?{sha}:{}),...(c.branch?{branch:c.branch}:{}),...body})});
    if(!r.ok)throw await fail(r,r.url.split('/contents/')[1]);return(await r.json()).content?.sha;
  }
  const putFile=async(c,name,sha,text)=>write(c,'PUT',name,sha,{content:await b64(text instanceof Blob?text:new Blob([text]))});

  async function cycle(c){
    const r=await fetch(api(c,'data')+q(c),{headers:hdr(c,etag?{'If-None-Match':etag}:{}),cache:'no-store'});
    if(r.status===304&&!pend)return false;
    let list;
    if(r.status===304)list=cache.list;
    else if(r.status===404){
      const root=await fetch(api(c,'')+q(c),{headers:hdr(c),cache:'no-store'});
      if(!root.ok&&!(root.status===404&&(await root.clone().json().catch(()=>({}))).message==='This repository is empty.'))throw await fail(root);
      list=[];
    }else{if(!r.ok)throw await fail(r,r.url.split('/contents/')[1]);list=await r.json()}
    const tag=r.headers.get('ETag')||etag;cache.list=list;
    const sha=new Map(list.map(x=>[x.name,x.sha]));
    pend=false;let changed=false;unread=[];

    /* text of a JSON file, downloaded only when its sha changed */
    const json=async name=>{if(!sha.has(name))return null;if(cache[name]?.sha!==sha.get(name))cache[name]={sha:sha.get(name),text:await download(c,name)};return JSON.parse(cache[name].text)};
    const save=async(name,text)=>{const s=await putFile(c,name,sha.get(name),text);sha.set(name,s);cache[name]={sha:s,text}};

    const remote=new Map(((await json('lib.json'))?.items||[]).map(x=>[x.id,x]));
    const local=new Map((await all('files')).map(x=>[x.id,x]));
    const merged=new Map(remote);
    for(const f of local.values()){const o=remote.get(f.id),u=f.u||f.added||0;
      if(!o||u>o.u)merged.set(f.id,f.del?{id:f.id,del:true,u}:{id:f.id,name:f.name,added:f.added,u})}

    for(const x of merged.values()){
      const have=local.get(x.id),page='p-'+x.id+'.html',st='s-'+x.id+'.json';
      if(x.del){
        if(have&&!have.del){await put('files',x);await tx('state','readwrite',o=>o.delete(x.id));changed=true}
        else if(!have)await put('files',x);
        if(c.token)for(const n of[page,st])if(sha.has(n)){await write(c,'DELETE',n,sha.get(n));sha.delete(n)}
        continue;
      }
      if(!have||have.del||x.u>(have.u||have.added||0)){
        let blob=null;
        if(have?.blob)try{blob=await copy(have.blob)}catch(e){}   // unreadable here: fetch it again below
        if(!blob){if(!sha.has(page))continue;blob=new Blob([await download(c,page)],{type:'text/html'})}
        /* skip if the user changed this record while we were downloading */
        const now=await get('files',x.id);
        if((now?.u||0)===(have?.u||0)){await put('files',{...x,blob});changed=true}else again=true;
      }
      const mine=await get('files',x.id);
      if(c.token&&mine?.blob&&!sha.has(page)){
        let body=null;try{body=await copy(mine.blob)}catch(e){unread.push(mine.name)}
        if(body)sha.set(page,await putFile(c,page,null,body));
      }

      const theirs=await json(st);
      let s=await get('state',x.id);
      if(theirs){const res=await mergeInto(theirs,true);s=res.out;changed=changed||res.changed}
      if(c.token&&s&&(!theirs||canon(s)!==canon(theirs)))await save(st,canon(s));
    }

    if(c.token&&merged.size){
      const text=JSON.stringify({v:1,items:[...merged.values()].sort((a,b)=>a.id<b.id?-1:1)},null,1);
      if(text!==(sha.has('lib.json')?cache['lib.json']?.text:null))await save('lib.json',text);
    }
    etag=tag;
    return changed;
  }

  async function run(force){
    const c=cfg();
    if(!db)return;
    if(!c.owner||!c.repo)return onstatus('off','');
    if(!navigator.onLine)return onstatus('err','Offline. Changes are kept here and sync later.');
    if(!force&&(Date.now()<pause||(!c.token&&Date.now()-last<60000)))return;
    if(busy){again=true;return}
    busy=true;last=Date.now();if(pend)onstatus('busy','');
    let changed=false;
    try{
      for(let i=0;;i++){
        try{changed=await cycle(c)||changed;break}
        catch(e){if(!e.conflict||i>=3)throw e;etag=null;pend=true}
      }
      if(unread.length)onstatus('err','This browser cannot read: '+unread.join(', ')+'. Delete and import again. Other pages synced.');
      else onstatus(c.token?'ok':'ro',c.token?'':'Read-only. Add a token to save from this device.');
    }catch(e){etag=null;pend=true;pause=Math.max(pause,Date.now()+8000);onstatus('err',e.name==='Error'?e.message:e.name+': '+e.message)}
    finally{busy=false;if(changed)onchange();if(again){again=false;pend=true;run()}}
  }
  return{
    cfg,mergeState,mergeInto,
    kick(){pend=true;if(busy)again=true;clearTimeout(timer);timer=setTimeout(()=>run(true),600)},
    save(o){localStorage.setItem(KEY,JSON.stringify(o));etag=null;cache={};pend=true;pause=0;return run(true)},
    run:()=>run(true),
    start(change,status){onchange=change;onstatus=status;run(true);
      setInterval(()=>{if(document.visibilityState==='visible')run()},5000);
      document.addEventListener('visibilitychange',()=>run(true));
      addEventListener('online',()=>{pend=true;run(true)})}
  };
})();
