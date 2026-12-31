const fs=require('fs'),path=require('path')
const root=process.env.QUOTA_WATCH_HOME
function low(data,now){
 if(!Number.isInteger(data?.now)||now<data.now||now-data.now>90)return []
 return data.rows.filter(w=>[300,10080].includes(w.mins)&&Number.isFinite(w.left)&&w.left>=0&&w.left<=(w.mins===10080?1:5)&&(!w.reset||w.reset>now))
}
module.exports=low
if(process.argv[2]==='check'){
 let input=''
 process.stdin.setEncoding('utf8')
 process.stdin.on('data',s=>input+=s).on('end',()=>{
 try{
  if(!root||!path.isAbsolute(root)||fs.existsSync(path.join(root,'paused')))return
  let data
  try{data=JSON.parse(fs.readFileSync(path.join(root,'status.json'),'utf8'))}catch{}
  const now=Math.floor(Date.now()/1000)
  if(!data||now-data.now>90)return
  const hits=low(data,now)
  if(!hits.length)return
  const hookEventName=JSON.parse(input).hook_event_name
  const info=hits.map(w=>(w.mins===300?'5 小时':'每周')+'剩余 '+w.left+'%').join('，')
  const additionalContext='账号额度提醒，'+info+'。请留意剩余额度和重置时间。'
  console.log(JSON.stringify({hookSpecificOutput:{hookEventName,additionalContext}}))
 }catch{}
 })
}
