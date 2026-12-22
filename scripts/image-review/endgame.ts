import {createInterface} from 'node:readline';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
import {mkdir, rename} from 'node:fs/promises';
import type {Item} from './review';

export async function withWorker<T>(run:(send:(job:object)=>Promise<any>)=>Promise<T>) {
  const child = spawn('ssh', ['-T','-oBatchMode=yes','-oConnectTimeout=7','-oServerAliveInterval=15',
    'endgame','cd worker/projects/eyetoo && exec .venv/bin/python process.py'], {stdio:['pipe','pipe','inherit']});
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const exit = once(child,'close').catch(()=>[1]);
  let disconnected = false;
  child.stdin.on('error',()=>{disconnected=true;});
  const unavailable = 'Endgame disconnected. Retry or choose Mac with --local.';
  try {
    const result = await run(async job=>{
      if(disconnected) throw Error(unavailable);
      child.stdin.write(JSON.stringify(job)+'\n');
      const line = await lines.next();
      if(line.done) throw Error(unavailable);
      return JSON.parse(line.value);
    });
    child.stdin.end();
    if((await exit)[0]) throw Error(unavailable);
    return result;
  } finally {
    if(child.exitCode===null) child.kill();
  }
}

async function bytes(item:Item) {
  return Buffer.from(await Bun.file(item.path).arrayBuffer()).toString('base64');
}

export async function scanRemote(items:Item[], folder:string, accurate:boolean, record:(row:any)=>Promise<void>) {
  await mkdir(folder,{recursive:true});
  await withWorker(async send=>{
    for(const item of items) {
      const {feature,...row}=await send({op:'scan',accurate,data:await bytes(item)});
      if(!row.error) {
        const path=join(folder,item.id+'.json');
        await Bun.write(path+'.writing',JSON.stringify(feature));
        await rename(path+'.writing',path);
      }
      await record({...row,id:item.id});
    }
  });
}

export async function sheetsRemote(items:Item[], folder:string) {
  await mkdir(folder,{recursive:true});
  await withWorker(async send=>{
    for(const [index,item] of items.entries()) {
      const last=index===items.length-1;
      const data=await bytes(item).catch(()=>'');
      const result=await send({op:'sheets',data,index,id:item.id,last});
      if(result.error) throw Error(result.error);
      if(last||index%64===63) await Bun.write(join(folder,'sheet-'+Math.floor(index/64)+'.png'),Buffer.from(result.data,'base64'));
    }
  });
}

export async function compareRemote(items:Item[], folder:string, threshold:number) {
  const ids=items.map(i=>i.id), vectors=[];
  for(const id of ids) {
    const file=Bun.file(join(folder,id+'.json'));
    if(!await file.exists()) throw Error('Missing Endgame features. Run scan first or use --local for Apple Vision results.');
    vectors.push(await file.json());
  }
  return withWorker(async send=>{
    const result=await send({op:'compare',ids,vectors,threshold});
    if(result.error) throw Error(result.error);
    return result.pairs;
  });
}
