'use strict'
const fs=require('fs'),path=require('path'),{randomUUID}=require('crypto')
const dir=path.join(__dirname,'queue','scheduler')
fs.mkdirSync(dir,{recursive:true})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
function live(name){
 const pid=Number(name.split('-')[2])
 try{process.kill(pid,0);return true}catch(e){return e.code!=='ESRCH'}
}
function ticket(priority,stop=false){
 const name=[priority,Date.now(),process.pid,randomUUID()].join('-')+(stop?'.stop':'.wait')
 const file=path.join(dir,name)
 fs.writeFileSync(file,'',{flag:'wx'})
 return {name,release:()=>fs.rmSync(file,{force:true})}
}
function first(name){
 const all=fs.readdirSync(dir).filter(f=>/^[0-3]-\d+-\d+-.*\.(wait|stop)$/.test(f)&&live(f))
 return !all.some(f=>f.endsWith('.stop')&&f[0]<=name[0])&&all.filter(f=>f.endsWith('.wait')).sort()[0]===name
}
function exclusive(key){
 const file=path.join(dir,key+'.lock'),tag=process.pid+'-'+randomUUID()
 try{fs.writeFileSync(file,tag,{flag:'wx'})}catch(e){
  if(e.code!=='EEXIST')throw e
  try{
   const old=fs.readFileSync(file,'utf8')
   if(old&&!live('0-0-'+old)&&fs.readFileSync(file,'utf8')===old)fs.unlinkSync(file)
  }catch{}
  return null
 }
 return ()=>{if(fs.readFileSync(file,'utf8')===tag)fs.unlinkSync(file)}
}
async function acquire(priority,valid){
 const t=ticket(priority)
 try{
  let nextCheck=0
  for(;;){
   if(Date.now()>=nextCheck){if(!valid())return null;nextCheck=Date.now()+3000}
   if(first(t.name)){
    const release=exclusive('compact')
    if(release)return {release,ready:()=>!fs.readdirSync(dir).some(f=>/^[0-3]-\d+-\d+-.*\.(wait|stop)$/.test(f)&&live(f)&&(Number(f[0])<priority||Number(f[0])===priority&&f.endsWith('.stop')))}
   }
   await sleep(250)
  }
 }finally{t.release()}
}
function enough(b,idle=false){
 return [300,10080].every(m=>[b?.primary,b?.secondary].some(w=>w?.windowDurationMins===m&&Number.isFinite(w.usedPercent)&&w.usedPercent>=0&&w.usedPercent<100-(idle?(m===300?5:1):0)&&w.resetsAt>Date.now()/1000))
}
function blocked(id,turn){
 const q=require('./compact.cjs')
 return [q.stateFor(id),path.join(__dirname,'queue',id+'.idle'),path.join(dir,id+'.sent')].some(f=>{
  const old=q.read(f)
  return old?.turn===turn&&['sent','done','unknown','failed'].includes(old.state)
 })
}
function reconcile(){
 const q=require('./compact.cjs')
 const pending=new Map()
 for(const name of fs.readdirSync(dir)){
  if(!/^[a-f0-9-]{36}\.sent$/.test(name))continue
  const stamp=q.read(path.join(dir,name))
  if(stamp?.state==='sent'&&Date.now()-stamp.time>185000)pending.set(name.slice(0,-5),stamp)
 }
 if(!pending.size)return
 for(const file of q.files(q.home)){
  const id=file.slice(-42,-6),stamp=pending.get(id)
  if(!stamp)continue
  const rows=q.tail(file)
  const previous=rows.findLastIndex(e=>['task_complete','turn_aborted'].includes(e.payload?.type)&&e.payload.turn_id===stamp.turn)
  if(previous<0)continue
  const events=rows.slice(previous+1)
  const start=events.findIndex(e=>e.payload?.type==='task_started')
  if(start<0||!(Math.abs(Date.parse(events[start].timestamp)-stamp.time)<60000))continue
  const turn=events[start].payload.turn_id
  const finish=events.findIndex((e,i)=>i>start&&e.payload?.type==='task_complete'&&e.payload.turn_id===turn)
  if(finish<0)continue
  const part=events.slice(start+1,finish)
  if(part.some(e=>['user_message','task_started','turn_aborted'].includes(e.payload?.type))||!part.some(e=>e.type==='compacted'||e.payload?.item?.type==='ContextCompaction'))continue
  q.write(path.join(dir,id+'.sent'),{...stamp,state:'done'})
  for(const target of [q.stateFor(id),path.join(__dirname,'queue',id+'.idle')]){
   const r=q.read(target)
   if(r?.turn===stamp.turn&&['sent','unknown'].includes(r.state)){
    const message='已通过原会话记录核实压缩完成'
    q.write(target,{...r,state:'done',message})
    q.write(path.join(__dirname,'last.json'),{time:new Date(),state:'done',message})
   }
  }
 }
}
function finish(id,turn,state){
 const q=require('./compact.cjs'),file=path.join(dir,id+'.sent'),r=q.read(file)
 if(r?.turn===turn&&['done','failed'].includes(state))q.write(file,{...r,state})
}
function sent(id,turn){
 require('./compact.cjs').write(path.join(dir,id+'.sent'),{turn,state:'sent',time:Date.now()})
}
module.exports={ticket,exclusive,acquire,enough,blocked,sent,reconcile,finish}
