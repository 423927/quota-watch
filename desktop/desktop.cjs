'use strict'
const fs=require('fs'),path=require('path'),cp=require('child_process')
const {randomUUID}=require('crypto')
const root=path.dirname(__dirname)
const child=cp.spawn(process.argv[2],process.argv.slice(3),{stdio:['pipe','pipe','inherit'],windowsHide:true})
const prefix='quota-'+randomUUID()+'-',pending=new Map(),owned=new Set(),watch=new Map()
const live=path.join(__dirname,'live-'+process.pid+'.json')
let seq=0,ready=false,closing=false,monitor
function clean(){try{fs.unlinkSync(live)}catch{}}
process.on('exit',clean)
child.on('error',()=>process.exit(1))
child.on('close',code=>{clean();process.exitCode=code??1;process.stdin.destroy();clearInterval(timer)})
process.stdout.on('error',()=>{child.kill();process.exit(1)})
child.stdin.on('error',()=>{closing=true})
// 只在完整消息之间写入本地请求。桌面端的原始消息保持原样。
function relay(src,dest,inspect){
 let parts=[]
 src.on('data',chunk=>{
  let start=0,i
  while((i=chunk.indexOf(10,start))!==-1){
   const last=chunk.subarray(start,i+1)
   const line=parts.length?Buffer.concat([...parts,last]):last
   parts=[];start=i+1
   let consume=false
   try{consume=inspect(JSON.parse(line))}catch{}
   if(!consume&&!dest.write(line)&&!src.isPaused()){
    src.pause();dest.once('drain',()=>src.resume())
   }
  }
  if(start<chunk.length)parts.push(chunk.subarray(start))
 })
 src.on('end',()=>{
  if(parts.length)dest.write(Buffer.concat(parts))
  if(src===process.stdin){closing=true;clean();dest.end()}
 })
}
function call(method,params){
 return new Promise((resolve,reject)=>{
  if(closing||!ready)return reject(Error('closed'))
  const id=prefix+(++seq)
  const t=setTimeout(()=>{pending.delete(id);reject(Error('timeout'))},8000)
  pending.set(id,msg=>{clearTimeout(t);pending.delete(id);msg.error?reject(Error('rpc')):resolve(msg.result)})
  child.stdin.write(JSON.stringify({id,method,params})+'\n')
 })
}
let initId=null
relay(process.stdin,child.stdin,o=>{
 if(o.method==='thread/queue/start'&&o.id!=null&&(monitor??=require('./monitor.cjs')).low().length){
  process.stdout.write(JSON.stringify({id:o.id,error:{code:-32000,message:'额度保护已暂停排队任务，消息已保留'}})+'\n')
  return true
 }
 if(o.method==='initialize'&&o.id!=null)initId=o.id
 if(o.method==='initialized')ready=true
})
relay(child.stdout,process.stdout,o=>{
 // 部分客户端收到初始化成功响应后直接开始使用服务。
 if(initId!==null&&o.id===initId&&!o.method){
  if(o.result&&!o.error)ready=true
  initId=null
 }
 if(o.method==='turn/started'&&o.params?.threadId)ready=true
 if(!o.method&&typeof o.id==='string'&&o.id.startsWith(prefix)){
  pending.get(o.id)?.(o);return true
 }
 const p=o.params,id=p?.threadId??p?.thread?.id
 if(!id)return
 if(o.method==='thread/closed'||o.method==='thread/archived')owned.delete(id)
 if(o.method==='thread/started'||o.method==='turn/started')owned.add(id)
 if(watch.has(id)&&(o.method==='turn/completed'||o.method==='turn/started'||p?.item?.type==='contextCompaction'))
  watch.get(id).push({method:o.method,id,turn:p.turn?.id??p.turnId,status:p.turn?.status})
})
let nextIdle=0,idleBusy=false
let busy=false,lastBeat=0,lastScan=0,trayRequested=false
function heartbeat(){
 const tmp=live+'.tmp'
 fs.writeFileSync(tmp,JSON.stringify({time:Date.now(),manual:1,idle:1,scheduler:1,ids:[...owned]}))
 fs.renameSync(tmp,live)
 lastBeat=Date.now()
}
async function tick(){
 if(!ready||closing)return
 try{
  if(Date.now()-lastBeat>=4000)heartbeat()
  if(busy&&!monitor?.low().length&&!monitor?.request())return
  monitor??=require('./monitor.cjs')
  if(!trayRequested){
   trayRequested=true
   const tray=path.join(root,'额度监控.exe')
   if(!fs.existsSync(path.join(root,'paused'))&&fs.existsSync(tray)){
    const proc=cp.spawn(tray,[],{cwd:root,windowsHide:true,stdio:'ignore'})
    proc.on('error',()=>{})
    proc.unref()
   }
  }
  const manual=monitor.request()
  if(!manual&&!monitor.low().length&&!idleBusy&&Date.now()>=nextIdle){
   nextIdle=Date.now()+60000
   idleBusy=true
   require('../idle.cjs').scan({desktop:true,call,watch,events:[]})
    .catch(()=>fs.writeFileSync(path.join(__dirname,'idle-error.json'),JSON.stringify({time:Date.now(),message:'闲置检查失败'})))
    .finally(()=>{idleBusy=false})
  }
  if(!manual&&(Date.now()-lastScan<6000||!monitor.low().length))return
  busy=true;lastScan=Date.now()
  try{await monitor.scan(call,watch,ids=>{
   owned.clear();for(const id of ids)owned.add(id)
   heartbeat()
  },manual)}finally{busy=false}
 }catch{try{fs.writeFileSync(path.join(__dirname,'error.json'),JSON.stringify({time:Date.now(),message:'桌面额度检查失败'}))}catch{}}
}
const timer=setInterval(tick,1500)
timer.unref()
