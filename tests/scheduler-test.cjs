'use strict'
const fs=require('fs'),path=require('path'),cp=require('child_process'),assert=require('assert/strict')
const base=path.dirname(__dirname),dir=fs.mkdtempSync(path.join(__dirname,'suite-'))
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const id=i=>String(i).padStart(36,'0')
const quota=(left,weekly=95)=>({primary:{windowDurationMins:300,usedPercent:100-left,resetsAt:Date.now()/1000+7200},secondary:{windowDurationMins:10080,usedPercent:100-weekly,resetsAt:Date.now()/1000+7200}})
async function suite(){
 fs.mkdirSync(path.join(dir,'desktop'))
 for(const f of ['manual','idle','owner','compact','recent','scheduler','desktop/monitor'])fs.copyFileSync(path.join(base,f+'.cjs'),path.join(dir,f+'.cjs'))
 const load=f=>require(path.join(dir,f+'.cjs'))
 const g=load('scheduler'),q=load('compact'),owner=load('owner'),idle=load('idle')
 assert.equal(q.paused(),true)
 const blocked=await owner.execute({call(){throw Error('unexpected request')}},id(0),'none',true,()=>true,()=>true,()=>{})
 assert.equal(blocked.state,'skipped')
 fs.writeFileSync(path.join(dir,'enable-actions'),'')
 assert.equal(q.paused(),false)
 const status=(left,weekly=95)=>q.write(path.join(dir,'status.json'),{now:Math.floor(Date.now()/1000),rows:[300,10080].map((mins,i)=>({mins,left:i?weekly:left,reset:Date.now()/1000+7200}))})
 for(const [a,b,result] of [[20,95,true],[21,5,true],[6,2,true],[5,2,false],[6,1,false],[5,1,false],[0,50,false],[90,0,false]]){
  status(a,b);assert.equal(idle.allowed(),result);assert.equal(g.enough(quota(a,b),true),result)
 }
 assert(!g.enough(quota(0)));assert(!g.enough(quota(10,0)));assert(!g.enough({}))
 const file=i=>path.join(dir,id(i)+'.jsonl')
 function log(i,type,turn='new',time=Date.now()-7300000){
  fs.writeFileSync(file(i),[{type:'event_msg',payload:{type:'token_count',info:{last_token_usage:{total_tokens:60001},model_context_window:300000}}},{type:'event_msg',timestamp:new Date(time).toISOString(),payload:{type,turn_id:turn}}].map(x=>JSON.stringify(x)).join('\n')+'\n')
 }
 let left=40,active=0,peak=0,history=[]
 const exec=async(i,opts={})=>{
  let running=!!opts.running
  const events=[],turn='new'
  log(i,running?'task_started':'task_complete')
  async function call(m,p){
   if(m==='account/rateLimits/read')return {rateLimits:quota(left)}
   if(m==='thread/turns/list')return {data:[{id:turn,status:running?'inProgress':'completed',items:[{type:'userMessage'},{type:'commandExecution',id:'mine'}]}]}
   if(m==='thread/read')return {thread:{path:file(i),status:{type:running?'active':'idle'}}}
   if(m==='turn/interrupt'){if(opts.slow)await wait(40);history.push('stop'+i);running=false;return {}}
   if(m==='thread/backgroundTerminals/list')return {data:[{itemId:'mine',processId:'1'},{itemId:'other',processId:'2'}]}
   if(m==='thread/backgroundTerminals/terminate'){history.push('terminal'+p.processId);return {}}
   if(m==='thread/queue/list')return {data:opts.queued?[1]:[]}
   if(m==='thread/compact/start'){
    history.push('start'+i)
    if(opts.disconnect)throw Error('lost')
    peak=Math.max(peak,++active);await wait(40);active--
    if(opts.exhaust)left=0
    for(const method of ['turn/started','item/completed','turn/completed'])events.push({method,id:id(i),turn:'c',status:'completed'})
    return {}
   }
   throw Error(m)
  }
  return owner.execute({desktop:true,call,events,priority:opts.priority||0},id(i),turn,running,()=>true,()=>true,()=>{})
 }
 assert.equal((await exec(1,{running:true,queued:true})).state,'retry')
 assert.deepEqual(history,['stop1','terminal1'])
 history=[]
 const out=await Promise.all([exec(2,{running:true,slow:true}),exec(3,{running:true}),exec(4)])
 assert(out.every(x=>x.state==='done'),JSON.stringify(out))
 assert.equal(peak,1);assert(history.indexOf('stop2')<history.findIndex(x=>x.startsWith('start')))
 assert.equal((await exec(4)).state,'skipped')
 assert.equal((await exec(5,{disconnect:true})).state,'unknown')
 assert.equal((await exec(5)).state,'skipped')
 assert.equal((await exec(6,{exhaust:true})).state,'done')
 assert.equal((await exec(7,{running:true})).state,'retry')
 assert(history.includes('stop7')&&!history.includes('start7'))
 left=60
 const fence=g.ticket(0,true)
 const order=[3,2,1,0].map(n=>exec(10+n,{priority:n}))
 await wait(80);fence.release();await Promise.all(order)
 assert.deepEqual(history.filter(x=>/^start1\d/.test(x)),['start10','start11','start12','start13'])
 const lock=g.exclusive('compact')
 assert.equal(cp.spawnSync(process.execPath,['-e',"process.exit(require('./scheduler.cjs').exclusive('compact')?1:0)"],{cwd:dir,windowsHide:true}).status,0);lock()
 status(4)
 const recent=async()=>[id(20)]
 recent.active=()=>true
 require.cache[require.resolve(path.join(dir,'recent.cjs'))].exports=recent
 let attempts=0
 const real=owner.execute
 owner.execute=async()=>{attempts++;return {state:'retry',message:'temp'}}
 const monitor=load('desktop/monitor')
 log(20,'task_started')
 q.record(id(20),{turn:'old',windows:monitor.low(),state:'done'})
 await monitor.scan(async()=>({data:[id(20)],thread:{id:id(20),path:file(20),status:{type:'active'}}}),new Map(),()=>{})
 assert.equal(attempts,1)
 status(60);log(21,'task_complete')
 const scan=()=>idle.scan({desktop:true,events:[],watch:new Map(),call:async m=>({data:m==='thread/list'?[{id:id(21),path:file(21),source:'vscode'}]:[id(21)]})})
 await scan();await scan();assert.equal(attempts,2)
 const mark=path.join(dir,'queue',id(21)+'.idle')
 q.write(mark,{...q.read(mark),next:0})
 await scan();assert.equal(attempts,3)
 owner.execute=real
 console.log('PASS safety, stop order, queue, terminals, priority, single-flight, dedup, disconnect, exhaustion, new turn, retry')
}
suite().finally(()=>fs.rmSync(dir,{recursive:true,force:true}))
