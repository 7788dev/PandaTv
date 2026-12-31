const {execFileSync}=require('node:child_process')
const fs=require('node:fs')
const {buildSync}=require('esbuild')
const assert=require('node:assert/strict')
async function run(){
  buildSync({entryPoints:['src/main/state.ts'],bundle:true,platform:'node',outfile:'.tmp/deep-current.cjs'})
  const {UserStore}=require(process.cwd() + '/.tmp/deep-current.cjs')
  for(const tag of ['v1.2.10','v1.2.22']){
    const folder='.tmp/deep-'+tag
    fs.mkdirSync(folder,{recursive:true})
    execFileSync('git',['archive','--format=tar','-o',folder+'/source.tar',tag,'src'])
    execFileSync('tar',['-xf',folder+'/source.tar','-C',folder])
    buildSync({entryPoints:[folder+'/src/main/state.ts'],bundle:true,platform:'node',outfile:folder+'/legacy.cjs'})
    const Legacy=require(process.cwd()+'/.tmp/deep-'+tag+'/legacy.cjs').UserStore
    const path=folder+'/state-'+Date.now()+'.json'
    const old=new Legacy(path)
    await old.dispatch({type:'favorite',id:'db-42'})
    await old.dispatch({type:'search:add',query:'测试影片'})
    const entry={id:'db-42',episode:3,position:128,duration:888,at:1700000000000}
    await old.dispatch({type:'history:record',entry})
    const migrated=new UserStore(path)
    await migrated.dispatch({type:'history:record',entry:{...entry,position:205,at:entry.at+1}})
    const current=new UserStore(path).get()
    assert.deepEqual(current.favorites,['db-42'])
    assert.deepEqual(current.searches,['测试影片'])
    assert.equal(current.history[0].position,205)
    assert.equal(current.history[0].episode,3)
    assert.equal(new UserStore(path+'.bak').get().history[0].position,128)
    fs.writeFileSync(path,'{"broken":')
    assert.deepEqual(UserStore.recovery(path),{needed:true,canRestore:true})
    const restored=UserStore.recover(path,true)
    assert.equal(restored.get().history[0].position,128)
    console.log({tag,migrated:true,progress:205,backup:128,recovery:true})
  }
}
run().catch(e=>{console.error(e);process.exitCode=1})
