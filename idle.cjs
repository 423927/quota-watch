'use strict'
const fs=require('fs'),path=require('path'),q=require('./compact.cjs'),owner=require('./owner.cjs')
const age=7200000,idleMinTokens=50000
function candidate(file,now=Date.now()){
 try{
  const rows=q.tail(file)
  for(let i=rows.length-1;i>=0;i--){
   const {type,payload:p,timestamp}=rows[i]
   if(type==='compacted'||['context_compacted','thread_rolled_back','task_started','user_message'].includes(p?.type))return
   if(type!=='event_msg'||!['task_complete','turn_aborted'].includes(p?.type))continue
   const turn=p.turn_id||p.root_turn_id
   if(!turn||!(now-Date.parse(timestamp)>=age)||q.contextSkip(file,idleMinTokens,rows))return
   for(let j=i-1;j>=0;j--){
    const entry=rows[j],kind=entry.payload?.type
    if(['task_started','task_complete','turn_aborted','user_message'].includes(kind))break
    if(entry.type==='compacted'||kind==='context_compacted'||entry.payload?.item?.type==='ContextCompaction')return
    if(entry.type==='response_item'&&entry.payload?.role==='assistant')break
   }
   return turn
  }
 }catch{}
}
function allowed(){
 const s=q.read(path.join(__dirname,'status.json')),now=Date.now()/1000
 return !q.paused()&&now>=s?.now&&now-s.now<=90&&[300,10080].every(m=>s.rows?.some(w=>w.mins===m&&w.left>(m===300?5:1)&&w.reset>now))
}
async function scan(desktop,preview=false){
 if(!preview&&!allowed())return
 const c=desktop||owner.connect(q.executable(),['app-server'])
 try{
  if(!desktop){await c.init();c.idleLocal=true}
  const loaded=new Set()
  if(desktop){
   const pages=new Set()
   let cursor
   do{
    const page=await c.call('thread/loaded/list',{limit:100,cursor})
    for(const id of page.data)loaded.add(id)
    cursor=page.nextCursor
    if(pages.has(cursor))break
    pages.add(cursor)
   }while(cursor)
   if(!loaded.size)return
  }
  const seen=new Set()
  let cursor
  do{
   const page=await c.call('thread/list',{archived:false,limit:50,sortKey:'recency_at',cursor})
   for(const t of page.data){
    const {id,path:file}=t
    if(!/^[a-f0-9-]{36}$/.test(id)||!file?.endsWith(id+'.jsonl')||!['vscode','cli'].includes(t.source))continue
    if(!preview&&(desktop?!loaded.has(id)||desktop.watch.has(id):q.occupied(id)))continue
    const turn=candidate(file)
    if(!turn)continue
    const marker=path.join(__dirname,'queue',id+'.idle')
    const prior=q.read(marker)
    const held=()=>{const x=q.read(marker);return x?.turn===turn&&(x.state!=='retry'||x.next>Date.now())}
    if(held()||require('./scheduler.cjs').blocked(id,turn))continue
    if(preview){console.log(id,turn,q.occupied(id));continue}
    const valid=()=>allowed()&&candidate(file)===turn&&!held()
    if(!valid())continue
    const save=(state,message)=>{
     const time=new Date().toISOString()
     const tries=(prior?.turn===turn?prior.tries||0:0)+1
     q.write(marker,{turn,state,message,time,tries,next:Date.now()+Math.min(900000,60000*tries)})
     q.write(path.join(__dirname,'last.json'),{state,message:'闲置压缩 · '+message,time})
    }
    if(desktop)desktop.watch.set(id,c.events)
    try{
     const r=await owner.execute({...c,idleMinTokens,priority:3},id,turn,false,valid,()=>true,save)
     save(r.state,r.message)
     return r
    }finally{if(desktop)desktop.watch.delete(id)}
   }
   cursor=page.nextCursor
   if(seen.has(cursor))break
   seen.add(cursor)
  }while(cursor)
 }finally{if(!desktop)c.close()}
}
module.exports={candidate,scan,allowed,local}
async function local(){
 const lock=path.join(__dirname,'queue','idle.lock')
 try{fs.writeFileSync(lock,String(process.pid),{flag:'wx'})}
 catch(e){
  if(e.code!=='EEXIST')throw e
  const pid=Number(fs.readFileSync(lock,'utf8'))
  if(pid>0)try{process.kill(pid,0);return}catch(err){if(err.code!=='ESRCH')return}
  if(Date.now()-fs.statSync(lock).mtimeMs>300000)fs.unlinkSync(lock)
  return
 }
 try{
  const result=await scan()
  q.write(path.join(__dirname,'idle-status.json'),{time:Date.now(),state:result?.state||'checked'})
 }finally{fs.unlinkSync(lock)}
}
if(require.main===module)(process.argv[2]==='--scan'?local():scan(null,true)).catch(e=>{console.error(e.message);process.exitCode=1})
