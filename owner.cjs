'use strict'
const fs=require('fs'),path=require('path'),cp=require('child_process')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const socket=path.join(require('os').homedir(),'.codex','app-server-control','app-server-control.sock')
function connect(exe,args=['app-server','proxy']){
 const child=cp.spawn(exe,args,{cwd:__dirname,windowsHide:true,stdio:['pipe','pipe','ignore']})
 const pending=new Map(),events=[]
 let seq=0,closed=false
 function lost(){
  closed=true
  for(const f of [...pending.values()])f({error:{message:'服务未连接'}})
 }
 child.on('error',lost);child.on('exit',lost);child.stdin.on('error',lost)
 let send=o=>child.stdin.write(JSON.stringify(o)+'\n'),ready=Promise.resolve(),ws
 if(args.includes('proxy')){
  const stream=require('stream').Duplex.from({readable:child.stdout,writable:child.stdin})
  stream.on('error',lost)
  stream.setNoDelay=stream.setTimeout=stream.setKeepAlive=()=>stream
  ws=new (require('ws'))('ws://localhost/',{createConnection:()=>stream,handshakeTimeout:4000,perMessageDeflate:false})
  ws.on('error',lost);ws.on('close',lost);ws.on('message',receive)
  ready=new Promise((ok,no)=>{ws.once('open',ok);ws.once('error',no)})
  send=o=>ws.send(JSON.stringify(o))
 }else require('readline').createInterface({input:child.stdout}).on('line',receive)
 function receive(line){
  let o
  try{o=JSON.parse(line)}catch{return}
  if(o.method){
   const p=o.params
   if(o.method==='turn/completed'||o.method==='turn/started'||p?.item?.type==='contextCompaction')
    events.push({method:o.method,id:p.threadId,turn:p.turn?.id??p.turnId,status:p.turn?.status})
  }else pending.get(o.id)?.(o)
 }
 function call(method,params){
  return new Promise((resolve,reject)=>{
   if(closed)return reject(Error('服务未连接'))
   const id=++seq
   const timer=setTimeout(()=>{pending.delete(id);reject(Error('请求超时 '+method))},8000)
   pending.set(id,o=>{clearTimeout(timer);pending.delete(id);o.error?reject(Error(o.error.message)):resolve(o.result)})
   send({method,id,params})
  })
 }
 async function init(){
  await ready
  await call('initialize',{clientInfo:{name:'quota_owner',version:'1.0'},capabilities:{experimentalApi:true}})
  send({method:'initialized'})
 }
 return {init,call,events,close(){if(ws)ws.close();else child.stdin.end();setTimeout(()=>child.kill(),1000).unref()}}
}
const gate=require('./scheduler.cjs')
async function stopTerminals(call,threadId,items){
 const ids=new Set(items.filter(x=>x.type==='commandExecution'&&x.id).map(x=>x.id))
 if(!ids.size)return ''
 try{
  const targets=[],seen=new Set()
  let cursor
  do{
   const page=await call('thread/backgroundTerminals/list',{threadId,cursor})
   targets.push(...page.data.filter(x=>ids.has(x.itemId)&&x.processId))
   cursor=page.nextCursor
   if(seen.has(cursor))break
   seen.add(cursor)
  }while(cursor)
  for(const {processId} of targets)await call('thread/backgroundTerminals/terminate',{threadId,processId})
  return targets.length?'，已请求停止本轮托管终端 '+targets.length+' 个':''
 }catch{return '，本轮后台终端状态待核实'}
}
async function execute(client,threadId,turnId,running,valid,check,report){
 const {events,priority=0}=client,p={threadId},q=require('./compact.cjs')
 if(q.paused())return {state:'skipped',message:'会话操作未启用'}
 const call=(method,params)=>{
  if(q.paused())throw Error('会话操作已暂停')
  return client.call(method,params)
 }
 let phase='check',slot,barrier,notice='',file
 const result=(state,message)=>{
  if(phase==='compact')gate.finish(threadId,turnId,state)
  return {state,message:message+notice}
 }
 const skip=message=>result('skipped',message)
 const retry=message=>result('retry',message)
 const limits=async()=>{const r=await call('account/rateLimits/read');return r.rateLimitsByLimitId?.codex??r.rateLimits}
 const latest=async()=> (await call('thread/turns/list',{...p,limit:1,sortDirection:'desc',itemsView:'summary'})).data[0]
 const queued=async()=> (await call('thread/queue/list',{...p,limit:1})).data.length
 const status=async()=>{
  const {thread}=await call('thread/read',{...p,includeTurns:false})
  file=thread.path
  return thread.status.type
 }
 try{
  if(running)barrier=gate.ticket(priority,true)
  if(!valid())return skip('轮次或监控状态已变化')
  if(!client.desktop&&!client.idleLocal){
   const loaded=await call('thread/loaded/list',{})
   if(!loaded.data.includes(threadId))return skip('原服务未持有会话')
  }
  if(client.idleLocal){
   if(running||q.occupied(threadId))return skip('原会话被占用，已跳过')
   const {thread}=await call('thread/resume',{...p,excludeTurns:true})
   if(thread.id!==threadId||thread.status.type!=='idle')return skip('原会话不空闲')
  }else if(!client.desktop)await call('thread/resume',{...p,excludeTurns:true})
  if(running){
   if(!check(await limits()))return retry('额度已变化')
   const t=await latest()
   if(t?.id!==turnId||t.status!=='inProgress'||!t.items.some(x=>x.type==='userMessage')||t.items.some(x=>x.type==='contextCompaction')||await status()!=='active'||!valid())return skip('未确认正在运行的用户任务')
   report('stopping','正在停止原会话任务')
   await call('turn/interrupt',{threadId,turnId})
   const until=Date.now()+8000
   while(await status()==='active'&&Date.now()<until)await sleep(150)
   if(await status()!=='idle'||(await latest())?.id!==turnId)return retry('未确认原任务停止')
   notice=await stopTerminals(call,threadId,t.items)
   barrier.release();barrier=null
  }
  if(await queued())return retry('保留排队消息，暂不压缩')
  if(gate.blocked(threadId,turnId))return skip('本轮已有提交记录')
  slot=await gate.acquire(priority,valid)
  if(!slot)return skip('任务状态已变化')
  const end=await latest()
  if(end?.id!==turnId||!['completed','interrupted'].includes(end.status)||await status()!=='idle'||!valid())return skip('原轮次已变化或仍在运行')
  if(end.items?.some(x=>x.type==='contextCompaction')&&!end.items.some(x=>x.type==='userMessage'))return skip('没有新任务')
  if(gate.blocked(threadId,turnId))return skip('本轮已有提交记录')
  const reason=q.contextSkip(file,client.idleMinTokens)
  if(reason)return skip(reason)
  const quota=await limits()
  if(!gate.enough(quota,priority===3)||!check(quota))return retry('额度不足或周期已变化')
  if(await queued())return retry('保留排队消息，暂不压缩')
  if((await latest())?.id!==turnId||await status()!=='idle')return skip('任务状态已变化')
  if(!valid()||!slot.ready())return retry('有更高优先级请求或状态已变化')
  const start=events.length
  gate.sent(threadId,turnId)
  phase='compact'
  report('sent','正在压缩原会话'+notice)
  await call('thread/compact/start',p)
  const deadline=Date.now()+180000
  while(Date.now()<deadline){
   const list=events.slice(start).filter(e=>e.id===threadId)
   const first=list.find(e=>e.method==='turn/started')
   if(first){
    const finished=list.find(e=>e.turn===first.turn&&e.method==='turn/completed')
    if(finished){
     if(finished.status!=='completed')return result('failed','原服务压缩失败')
     if(list.some(e=>e.turn===first.turn&&e.method==='item/completed')&&await status()==='idle')
      return result('done','原服务已压缩，任务已停止')
     break
    }
   }
   await sleep(200)
  }
  return result('unknown','未确认压缩完成，不重复提交')
 }catch(e){
  if(phase==='compact')return result('unknown','结果待核实，不重复提交')
  if(/active writer|locked|in use/i.test(e.message))return skip('原会话被占用，未压缩')
  return retry('提交前服务异常，稍后复核')
 }finally{barrier?.release();slot?.release()}
}
async function owner(exe,...args){
 if(!available())return null
 const c=connect(exe)
 try{await c.init();return await execute(c,...args)}catch{return null}finally{c.close()}
}
function available(){try{return fs.readdirSync(path.dirname(socket)).includes(path.basename(socket))}catch{return false}}
module.exports={available,connect,execute,owner,socket}





if(require.main===module){
 const id=process.env.CODEX_THREAD_ID
 ;(async()=>{
  if(!available())return console.log('未检测到共享控制入口。桌面端占用的会话无法通过此入口自动压缩。')
  const client=connect('codex.exe')
  try{
   await client.init()
   const {data}=await client.call('thread/loaded/list',{})
   console.log(!id?'共享服务已连接，当前终端没有会话编号。':data.includes(id)?'已连接持有当前会话的服务。':'共享服务未持有当前会话。')
  }finally{client.close()}
 })().catch(()=>{console.log('共享服务未连接。');process.exitCode=1})
}
