'use strict'
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process')
function active(t,now=Date.now()){
 try{
  if(!t.path||!t.path.endsWith(t.id+'.jsonl'))return false
  const q=require('./compact.cjs'),stats=fs.statSync(t.path)
  if(now-stats.mtimeMs>3600000&&!q.occupied(t.id))return false
  const e=q.lastBoundary(t.path)
  if(e?.payload.type==='task_started')return q.occupied(t.id)||now-stats.mtimeMs<90000
  return e?.payload.type==='task_complete'&&now-Date.parse(e.timestamp)>=0&&now-Date.parse(e.timestamp)<=3600000
 }catch{return false}
}
function recent(keep=new Set()){
 const ids=new Set(),cursors=new Set()
 const bin=path.join(os.homedir(),'AppData','Local','OpenAI','Codex','bin')
 const exe=fs.readdirSync(bin).map(x=>path.join(bin,x,'codex.exe')).filter(x=>fs.existsSync(x)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs)[0]
 return new Promise((resolve,reject)=>{
  const p=cp.spawn(exe,['app-server'],{windowsHide:true,cwd:__dirname,stdio:['pipe','pipe','ignore']})
  let done=false
  const timeout=setTimeout(()=>end(null),10000)
  function end(list){
   if(done)return
   done=true;clearTimeout(timeout);p.stdin.end();setTimeout(()=>p.kill(),1000).unref()
   if(!list)return reject(new Error('无法读取最近会话'))
   resolve(list)
  }
  for(const stream of [p,p.stdin])stream.on('error',()=>end(null))
  p.on('exit',()=>end(null))
  const send=(id,method,params)=>p.stdin.write(JSON.stringify({id,method,params})+'\n')
  require('readline').createInterface({input:p.stdout}).on('line',line=>{
   if(done)return
   try{
    const o=JSON.parse(line)
    if(o.error)return end(null)
    if(o.id===1){
     send(undefined,'initialized')
     send(2,'thread/list',{sortKey:'recency_at',limit:50,archived:false})
    }else if(o.id===2){
     for(const t of o.result.data)if(/^[a-f0-9-]{36}$/.test(t.id)&&(keep.has(t.id)||active(t)))ids.add(t.id)
     const cursor=o.result.nextCursor
     if(!cursor)return end([...ids])
     if(cursors.has(cursor))return end(null)
     cursors.add(cursor)
     send(2,'thread/list',{sortKey:'recency_at',limit:50,archived:false,cursor})
    }
   }catch{end(null)}
  })
  send(1,'initialize',{clientInfo:{name:'quota_recent',version:'1.0'},capabilities:{experimentalApi:true}})
 })
}
module.exports=recent;recent.active=active
if(require.main===module)recent().then(ids=>console.log(JSON.stringify({ids,eligible:ids.includes(process.env.CODEX_THREAD_ID)}))).catch(()=>{console.log('无法核实最近会话');process.exitCode=1})
