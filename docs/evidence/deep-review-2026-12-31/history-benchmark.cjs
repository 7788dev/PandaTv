const {initialUserState, reduceUser} = require(process.cwd() + '/.tmp/deep-state.cjs')
const {performance}=require('node:perf_hooks')
const initial=initialUserState()
initial.history=Array.from({length:10000},(_,i)=>({id:'db-'+i,episode:1,duration:7200,position:1,at:10000-i}))
const action={type:'history:record',entry:{...initial.history[0]}}
const samples=[]
for(let trial=0;trial<8;trial++){
  let s=initial
  const start=performance.now()
  for(let i=0;i<1000;i++){
    action.entry.at=11000+i
    s=reduceUser(s,action)
  }
  if(s.history.length!==10000 || s.history[0].at!==11999) throw Error('bad result')
  if(trial) samples.push(Math.round((performance.now()-start)*10)/10)
}
console.log(JSON.stringify({node:process.version,ms:samples,median:[...samples].sort((a,b)=>a-b)[3]}))
