'use strict'
const {connect}=require('./owner.cjs')
const {executable}=require('./compact.cjs')

async function read(){
 const client=connect(executable(),['app-server'])
 try{
  await client.init()
  const data=await client.call('account/rateLimits/read')
  const limits=data.rateLimitsByLimitId?.codex??data.rateLimits
  if(!limits)throw Error('未取得额度')
  const window=w=>w?{
   windowDurationMins:w.windowDurationMins,
   usedPercent:w.usedPercent,
   resetsAt:w.resetsAt
  }:null
  return {primary:window(limits.primary),secondary:window(limits.secondary)}
 }finally{client.close()}
}
if(require.main===module)read().then(data=>console.log(JSON.stringify(data))).catch(()=>{process.exitCode=1})
