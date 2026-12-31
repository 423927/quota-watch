'use strict'
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process')
const dir=__dirname,home=path.join(os.homedir(),'.codex','sessions')
const queue=path.join(dir,'queue')
const recent=require('./recent.cjs')
const paused=()=>!fs.existsSync(path.join(dir,'enable-actions'))||fs.existsSync(path.join(dir,'paused'))
const read=f=>{try{return JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''))}catch{return null}}
function write(file,x){
 const tmp=file+'.'+process.pid+'.tmp'
 fs.writeFileSync(tmp,JSON.stringify(x))
 fs.renameSync(tmp,file)
}
const locks=path.join(path.dirname(home),'thread-writer-locks')
function occupied(id){
 if(!/^[a-f0-9-]{36}$/.test(id))return false
 let fd
 try{
  fd=fs.openSync(path.join(locks,id+'.lock'),'r')
  fs.readSync(fd,Buffer.alloc(1),0,1,0)
  return false
 }catch(e){return e.code==='EBUSY'}
 finally{if(fd!==undefined)fs.closeSync(fd)}
}
function limits(s,now){
 if(!Number.isFinite(s?.now)||s.now>now||now-s.now>90||!Array.isArray(s.rows))return []
 return s.rows.filter(w=>[300,10080].includes(w.mins)&&Number.isFinite(w.left)&&w.left>=0&&w.left<=(w.mins===10080?1:5)&&w.reset>now)
}
function same(a,b){
 return a?.some(x=>b.some(y=>x.mins===y.mins&&Math.abs(x.reset-y.reset)<60))
}
function tail(file){
 const fd=fs.openSync(file,'r')
 try{
  const n=fs.fstatSync(fd).size,b=Buffer.alloc(Math.min(n,4194304))
  fs.readSync(fd,b,0,b.length,n-b.length)
  const a=b.toString().split('\n')
  if(a.pop()!=='')return []
  return a.flatMap(l=>{try{return [JSON.parse(l)]}catch{return []}})
 }finally{fs.closeSync(fd)}
}
function contextSkip(file,minTokens=0,lines){
 const unknown='无法确认当前上下文用量，已跳过压缩'
 try{
  let used
  for(const {type,payload:p} of (lines||tail(file)).slice().reverse()){
   if(type==='compacted'||p?.type==='context_compacted'||p?.type==='thread_rolled_back')break
   if(type==='token_usage_record'&&used===undefined){
    used=p?.usage?.total_tokens
    if(!Number.isSafeInteger(used)||used<0)return unknown
   }
   if(type!=='event_msg'||p?.type!=='token_count')continue
   const size=p.info?.model_context_window
   used??=p.info?.last_token_usage?.total_tokens
   if(!Number.isSafeInteger(used)||used<0)return unknown
   if(minTokens)return used<=minTokens?'上下文未超过闲置压缩阈值':null
   if(!Number.isSafeInteger(size)||size<=0)return unknown
   return used*100<size*15?'上下文已用低于 15%，已跳过压缩':null
  }
 }catch{}
 return unknown
}
function lastBoundary(file){
 const fd=fs.openSync(file,'r')
 try{
  let pos=fs.fstatSync(fd).size,carry=''
  const block=Buffer.alloc(262144)
  while(pos>0){
   const size=Math.min(pos,block.length)
   pos-=size
   fs.readSync(fd,block,0,size,pos)
   const rows=(block.toString('latin1',0,size)+carry).split('\n')
   carry=pos?rows.shift().slice(0,32768):''
   for(let i=rows.length-1;i>=0;i--){
    const line=rows[i]
    if(!/"type"\s*:\s*"(task_started|task_complete|turn_aborted)"/.test(line))continue
    try{
     const e=JSON.parse(line)
     if(e.type==='event_msg'&&['task_started','task_complete','turn_aborted'].includes(e.payload?.type))return e
    }catch{}
   }
  }
 }finally{fs.closeSync(fd)}
}
function latest(lines){

 let end=null,alerted=false
 for(let i=lines.length-1;i>=0;i--){
  const e=lines[i],p=e.payload
  if(e.type==='compacted'||p?.type==='turn_aborted'||p?.type==='context_compacted')return null
  if(e.type==='event_msg'&&p.type==='task_complete'){
   if(end)break
   end={turn:p.turn_id||p.root_turn_id,time:Date.parse(e.timestamp)}
  }
  if(p?.role==='developer'&&p.content?.some(c=>c.text?.startsWith('账号额度提醒，')))alerted=true
  if(e.type==='event_msg'&&p.type==='task_started')break
 }
 return end?.turn?{...end,alerted}:null
}
function matches(o,id){
 const p=o.params
 return p?.threadId===id&&(o.method==='thread/compacted'||(o.method==='item/completed'&&p.item?.type==='contextCompaction'))
}
function executable(){
 const bin=path.join(os.homedir(),'AppData','Local','OpenAI','Codex','bin')
 const exe=fs.readdirSync(bin).map(x=>path.join(bin,x,'codex.exe')).filter(x=>fs.existsSync(x)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs)[0]
 return exe
}
async function run(id,valid,report,check,turn,priority=0){
 const owner=require('./owner.cjs'),client=owner.connect(executable(),['app-server'])
 try{
  await client.init()
  return await owner.execute({...client,idleLocal:true,priority},id,turn,false,valid,check,report)
 }catch{return {state:'retry',message:'连接失败，稍后复核'}}finally{client.close()}
}
function checkQuota(b,windows){
 return same(windows,[b?.primary,b?.secondary].filter(w=>w?.usedPercent>=(w?.windowDurationMins===10080?99:95)&&w.resetsAt>Date.now()/1000).map(w=>({mins:w.windowDurationMins,reset:w.resetsAt})))
}
function stateFor(id){return path.join(queue,id+'.json')}
function record(id,x){
 x.time=Date.now()
 write(stateFor(id),x)
 write(path.join(dir,'last.json'),{time:new Date().toISOString(),state:x.state,message:x.message})
}
function* files(folder){
 for(const e of fs.readdirSync(folder,{withFileTypes:true})){
  const f=path.join(folder,e.name)
  if(e.isDirectory())yield* files(f)
  else if(e.isFile()&&e.name.endsWith('.jsonl'))yield f
 }
}
async function enqueue(){
 const id=process.env.CODEX_THREAD_ID
 if(!/^[a-f0-9-]{36}$/.test(id||"")||paused())return false
 const windows=limits(read(path.join(dir,"status.json")),Date.now()/1000)
 if(!windows.length)return false
 if(!(await recent()).includes(id))return false
 fs.mkdirSync(queue,{recursive:true})
 for(const file of files(home)){
  if(!file.endsWith("-"+id+".jsonl"))continue
  const event=lastBoundary(file)
  if(event?.payload?.type!=="task_started"||!event.payload.turn_id)return false
  const dest=path.join(queue,id+".request"),prior=read(dest)
  if(prior?.turn!==event.payload.turn_id)write(dest,{turn:event.payload.turn_id,windows,time:Date.now()})
  return true
 }
 return false
}
function desktopOwns(id){
 try{
  const folder=path.join(dir,'desktop')
  return fs.readdirSync(folder).filter(f=>/^live-\d+\.json$/.test(f)).some(f=>{
   const r=read(path.join(folder,f))
   return r&&Date.now()-r.time<15000&&r.ids.includes(id)
  })
 }catch{return false}
}
async function main(release){
 if(paused())return
 fs.mkdirSync(queue,{recursive:true})
 try{require('./scheduler.cjs').reconcile()}catch{}
 const current=()=>limits(read(path.join(dir,'status.json')),Date.now()/1000)
 const windows=current()
 if(!windows.length){
  const idle=require("./idle.cjs")
  release()
  if(idle.allowed())await idle.local()
  return
 }
 const selected=new Set(await recent())
 const bridge=fs.existsSync(path.join(dir,'owner.cjs'))?require('./owner.cjs'):null
 const shared=bridge?.available()
 for(const file of files(home)){
  const id=file.match(/-([a-f0-9-]{36})\.jsonl$/)?.[1]
  if(!id||!selected.has(id))continue
  const rows=tail(file)
  const boundary=shared?lastBoundary(file):null
  const running=boundary?.payload?.type==='task_started'
  const end=running?{turn:boundary.payload.turn_id,time:Date.parse(boundary.timestamp)}:latest(rows)
  if(running&&(!end.turn||!occupied(id)))continue
  if(!end||end.time>Date.now())continue
  const old=read(stateFor(id))
  const retry=old?.state==='retry'&&old.turn===end.turn&&same(old.windows,windows)
  if(!running&&retry&&old.next>Date.now())continue
  const req=read(path.join(queue,id+'.request'))
  if(!running&&!retry&&old?.turn===end.turn&&same(old.windows,windows)&&!['stopping','queued'].includes(old.state))continue
  if(req?.turn===end.turn&&!same(req.windows,windows)&&!running)continue
  const valid=()=>!paused()&&same(windows,current())&&(running?
   lastBoundary(file)?.payload?.turn_id===end.turn:latest(tail(file))?.turn===end.turn)
  if(!valid())continue
  const tries=retry?old.tries+1:1
  const save=(state,message)=>record(id,{turn:end.turn,windows,state,message,tries,
   ...(state==='retry'?{next:Date.now()+Math.min(60000,tries*25000)}:{})})
  // 已接入桌面端的原会话由持有它的服务处理。
  if(occupied(id)&&desktopOwns(id))continue
  if(shared&&occupied(id)){
   const result=await bridge.owner(executable(),id,end.turn,running,valid,b=>checkQuota(b,windows),save)
   if(result&&(result.state!=='skipped'||!running||read(stateFor(id))?.turn===end.turn))save(result.state,result.message)
   else if(!running)save('skipped','无法连接原会话服务，未压缩')
   continue
  }
  if(running)continue
  if(occupied(id)){
   save('skipped','原会话被占用，未压缩。请在原会话执行 /compact')
   continue
  }
  save('queued','正在复核额度和原会话')
  const result=await run(id,valid,save,b=>checkQuota(b,windows),end.turn)
  save(result.state,result.message)
 }
}
module.exports={executable,contextSkip,files,home,record,read,write,paused,stateFor,lastBoundary,occupied,limits,same,latest,matches,run,checkQuota,tail}
if(require.main===module&&process.argv[2]==="--queue"){
 enqueue().then(ok=>console.log(ok?"已登记，等待当前回复结束":"未登记，非活跃会话或未确认低额度")).catch(()=>console.log("无法确认最近会话，未登记"))
}else if(require.main===module){
 const unlock=require('./scheduler.cjs').exclusive('quota-worker')
 if(!unlock)process.exit(0)
 let locked=true
 function release(){if(locked){unlock();locked=false}}
 main(release).catch(()=>write(path.join(dir,'last.json'),{time:new Date(),state:'error',message:'队列检查失败，稍后重试'})).finally(release)
}
