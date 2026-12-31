'use strict'
const fs=require('fs'),path=require('path')
const q=require('../compact.cjs'),recent=require('../recent.cjs'),{execute}=require('../owner.cjs')
const root=path.dirname(__dirname)
function low(){
 return q.paused()?[]:q.limits(q.read(path.join(root,'status.json')),Date.now()/1000)
}
const control=path.join(__dirname,'manual-'+process.pid+'.json')
function request(){
 const r=q.read(control)
 if(!r||q.paused()||!Array.isArray(r.targets)||Date.now()<r.started||Date.now()-r.started>15000||q.read(control+'.reply')?.batch===r.batch)return null
 return r
}
async function scan(call,watch,refresh,manual){
 const results={},priority=manual?(manual.interrupt?1:2):0
 const fence=require('../scheduler.cjs').ticket(priority,true)
 const reply=finished=>{if(manual&&q.read(control)?.batch===manual.batch)q.write(control+'.reply',{batch:manual.batch,finished,results})}
 try{
 reply(false)
 const windows=low()
 if(!manual&&!windows.length)return
 const loaded=new Set(),seen=new Set()
 let cursor
 do{
  const page=await call('thread/loaded/list',{cursor,limit:100})
  for(const id of page.data)loaded.add(id)
  cursor=page.nextCursor
  if(cursor&&seen.has(cursor))throw Error('cursor')
  seen.add(cursor)
 }while(cursor)
 refresh(loaded)
 if(!loaded.size)return
 if(manual)for(const {id} of manual.targets)if(watch.has(id))results[id]='retry'
 const targets=(await recent()).filter(id=>loaded.has(id)&&!watch.has(id))
 fs.mkdirSync(path.join(root,'queue'),{recursive:true})
 const prepared=await Promise.allSettled(targets.map(async id=>{
  const {thread:t}=await call('thread/read',{threadId:id,includeTurns:false})
  if(t.id!==id||!recent.active(t)||!['idle','active'].includes(t.status.type))return
  const e=q.lastBoundary(t.path),running=e?.payload?.type==='task_started'
  const turn=running?e.payload.turn_id:q.latest(q.tail(t.path))?.turn
  if(manual&&(!manual.targets.some(x=>x.id===id&&x.turn===turn)||(running&&!manual.interrupt)))return
  if(!turn||running!==(t.status.type==='active'))return
  const prior=q.read(q.stateFor(id))
  if(!manual&&prior?.turn===turn&&q.same(prior.windows,windows)&&!running&&
    !['queued','stopping'].includes(prior.state)&&(prior.state!=='retry'||prior.next>Date.now()))return
  return async()=>{
  if(watch.has(id))return
  if(manual&&!running&&low().length){results[id]='retry';return}
  const valid=()=>!q.paused()&&(manual?q.read(control)?.batch===manual.batch:q.same(windows,low()))&&q.lastBoundary(t.path)?.payload?.turn_id===turn
  if(!valid())return
  const save=(state,message)=>q.record(id,{turn,windows:manual?[]:windows,state,message,tries:1,next:Date.now()+30000,via:manual?'manual':'desktop'})
  const events=[]
  watch.set(id,events)
  try{
   const result=await execute({call,events,desktop:true,priority},id,turn,running,valid,b=>!!manual||q.checkQuota(b,windows),save)
   if(manual)results[id]=result.state
   if(manual||result.state!=='skipped'||!running||q.read(q.stateFor(id))?.turn===turn)save(result.state,result.message)
  }finally{watch.delete(id);reply(false)}
  }
 }))
 if(manual)for(const [i,r] of prepared.entries())if(r.status==='rejected')results[targets[i]]='retry'
 const jobs=prepared.filter(x=>typeof x.value==='function').map(x=>x.value())
 fence.release()
 await Promise.allSettled(jobs)
 }finally{fence.release();reply(true)}
}
module.exports={scan,low,request}
