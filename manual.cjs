'use strict'
const fs=require('fs'),path=require('path'),q=require('./compact.cjs'),recent=require('./recent.cjs')
const dir=path.join(__dirname,'desktop'),gate=require('./scheduler.cjs')
const mode=process.argv[2],after=mode==='--after',drain=mode==='--drain'
const queue=path.join(__dirname,'queue')
const defer=id=>path.join(queue,id+'.after')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
function result(message,state='manual'){
 q.write(path.join(__dirname,'last.json'),{time:new Date().toISOString(),state,message})
 console.log(message)
}
async function main(){
 if(q.paused())return result('当前只监控额度或已暂停，未执行压缩')
 const started=Date.now(),batch=require('crypto').randomUUID()
 const hosts=fs.readdirSync(dir).filter(f=>/^live-\d+\.json$/.test(f)).map(f=>({pid:f.slice(5,-5),...q.read(path.join(dir,f))})).filter(h=>started-h.time<15000)
 if(hosts.some(h=>h.scheduler!==1))return drain?undefined:result('请完整退出并重新打开桌面端，加载新版压缩调度。')
 fs.mkdirSync(queue,{recursive:true})
 const saved=new Map()
 if(drain){
  for(const name of fs.readdirSync(queue).filter(n=>/^[a-f0-9-]{36}\.after$/.test(n))){
   const id=name.slice(0,-6),r=q.read(defer(id))
   if(r)saved.set(id,r)
  }
  if(!saved.size)return
 }
 let waiting=0
 const ids=new Set(await recent()),jobs=[]
 for(const file of q.files(q.home)){
  const id=file.match(/-([a-f0-9-]{36})\.jsonl$/)?.[1]
  if(drain&&!saved.has(id))continue
  if(!ids.has(id))continue
  if(drain&&saved.get(id).next>Date.now()){saved.delete(id);continue}
  const e=q.lastBoundary(file)
  if(!e){if(drain)saved.delete(id);continue}
  if(Date.parse(e.timestamp)>started){
   if(drain&&saved.get(id)?.turn===e.payload?.turn_id)saved.delete(id)
   continue
  }
  const running=e.payload.type==='task_started'
  const turn=running?e.payload.turn_id:q.latest(q.tail(file))?.turn
  if(!turn){if(drain&&e.payload.type==='task_complete'&&saved.get(id).turn===e.payload.turn_id)saved.delete(id);continue}
  if(drain){
   if(saved.get(id).turn!==turn)continue
   saved.delete(id)
   if(running||q.read(defer(id))?.next>Date.now())continue
  }else if(after){
   q.write(defer(id),{turn,started})
   if(running){waiting++;continue}
  }else if(fs.existsSync(defer(id)))fs.unlinkSync(defer(id))
  jobs.push({id,turn,file,running})
 }
 for(const id of saved.keys())if(q.read(defer(id))?.turn===saved.get(id).turn)fs.rmSync(defer(id),{force:true})
 if(!jobs.length){
  if(drain)return
  return result(waiting?'已登记 '+waiting+' 个会话，当前任务正常结束后自动压缩。':'没有需要压缩的活跃会话')
 }
 fs.mkdirSync(path.join(__dirname,'queue'),{recursive:true})
 const remote=jobs.filter(j=>j.running||q.occupied(j.id))
 const paths=remote.length?hosts.map(h=>path.join(dir,'manual-'+h.pid+'.json')):[]
 const request={batch,started,priority:after||drain?2:1,interrupt:!after&&!drain,targets:remote.map(({id,turn})=>({id,turn}))}
 for(const dest of paths)q.write(dest,request)
 const pending=new Set(remote.map(j=>j.id))
 const outcomes=new Map()
 async function desktop(){
  const deadline=Date.now()+225000*(remote.length+1)
  while(paths.length&&pending.size&&Date.now()<deadline){
   let complete=true
   for(const f of paths){
    const reply=q.read(f+'.reply')
    if(reply?.batch!==batch){if(Date.now()-started<18000)complete=false;continue}
    if(!reply.finished)complete=false
    else for(const id of pending)if(!reply.results[id]&&q.occupied(id)&&paths.length===1)outcomes.set(id,'skipped')
    for(const [id,state] of Object.entries(reply.results)){
     if(pending.delete(id))outcomes.set(id,state)
    }
   }
   if(complete)break
   await sleep(400)
  }
  for(const id of pending)if(!outcomes.has(id))outcomes.set(id,paths.length?'retry':'skipped')
 }
 try{
  const local=jobs.filter(j=>!remote.includes(j))
  async function worker(){
   while(local.length){
    const {id,turn,file}=local.shift()
    const valid=()=>!q.paused()&&(!(after||drain)||q.read(defer(id))?.turn===turn)&&q.latest(q.tail(file))?.turn===turn
    if(!valid()||q.occupied(id)){outcomes.set(id,'skipped');continue}
    const save=(state,message)=>q.record(id,{turn,windows:[],state,message,via:'manual',batch})
    const r=await q.run(id,valid,save,()=>true,turn,request.priority)
    save(r.state,r.message)
    outcomes.set(id,r.state)
   }
  }
  await desktop()
  if(drain||after)for(let i=local.length-1;i>=0;i--)if(q.read(defer(local[i].id))?.turn!==local[i].turn)local.splice(i,1)
  await worker()
  if(after||drain)for(const {id,turn} of jobs){
   const r=q.read(defer(id))
   if(r?.turn!==turn)continue
   if(outcomes.get(id)==='retry'&&!gate.blocked(id,turn))q.write(defer(id),{...r,next:Date.now()+30000})
   else fs.rmSync(defer(id),{force:true})
  }
 }finally{
  for(const f of paths)for(const p of [f,f+'.reply'])if(q.read(p)?.batch===batch)fs.unlinkSync(p)
 }
 const states=[...outcomes.values()]
 const done=states.filter(x=>x==='done').length,skip=states.filter(x=>['skipped','cancelled'].includes(x)).length
 result((waiting?'等待完成 '+waiting+' 个。':'')+'本次共 '+jobs.length+' 个会话，压缩完成 '+done+'，跳过 '+skip+'，失败或未确认 '+(jobs.length-done-skip)+'。')
}
if(require.main===module){
 if(!['--after','--now','--drain'].includes(mode)){console.log('请选择 --now 或 --after');process.exit(1)}
 const unlock=gate.exclusive(after||drain?'manual-after':'manual-now')
 if(!unlock){console.log('已有压缩检查正在运行，请稍后再试。');process.exit(0)}
 main().catch(()=>result('一键压缩未完成，请检查最近压缩状态。','error')).finally(unlock)
}
