#!/usr/bin/env bun
import {mkdir,rename} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {homedir} from 'node:os';
import {validItems,type Item} from './review';
import {layoutGroups} from './layout';

export function assetId(card:any):string|undefined {
  return card.notes?.match(/(?:Eyetoo review asset|Photos screenshot asset): ([A-Za-z0-9_-]+)/)?.[1];
}
export async function connect(binary=process.env.SPREAD_BIN||'/Applications/Spread.app/Contents/SharedSupport/bin/spread') {
  const proc=Bun.spawn([binary,'mcp'],{stdin:'pipe',stdout:'pipe',stderr:'inherit'});
  const reader=proc.stdout.getReader(),decoder=new TextDecoder();let buffer='',id=0;
  async function rpc(method:string,params:any={}){const rid=++id;proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id:rid,method,params})+'\n');await proc.stdin.flush();
    for(;;){const n=buffer.indexOf('\n');if(n>=0){const line=buffer.slice(0,n);buffer=buffer.slice(n+1);if(!line.trim())continue;const response=JSON.parse(line);if(response.id!==rid)throw Error('Unexpected MCP response');if(response.error)throw Error(JSON.stringify(response.error));return response.result;}
      const next=await reader.read();if(next.done)throw Error('MCP connection closed; inspect the board before retrying a write');buffer+=decoder.decode(next.value,{stream:true});
    }
  }
  try{await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'eyetoo-review',version:'1'}});proc.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');await proc.stdin.flush();}catch(e){proc.stdin.end();throw e;}
  return {rpc,async call(name:string,args:any={}){const result=await rpc('tools/call',{name,arguments:args});if(result.isError)throw Error(JSON.stringify(result.content));if(!result.structuredContent)throw Error('Spread did not return structured content');return result.structuredContent;},async close(){proc.stdin.end();await proc.exited;}};
}
type Selection={id:string;board:string;group?:string;label?:string;source?:string};
export function selection(value:any,items:Item[]):(Selection&Item)[]{
  if(!Array.isArray(value))throw Error('Selection must be an explicit array of reviewed ids');const byId=new Map(items.map(i=>[i.id,i])),seen=new Set();
  return value.map(s=>{if(!s||typeof s.board!=='string'||!s.board.trim()||typeof s.id!=='string'||seen.has(s.id)||!byId.has(s.id))throw Error('Selection needs unique known ids and non-empty board names');seen.add(s.id);return {...byId.get(s.id)!,...s};});
}
async function write(path:string,data:any){await mkdir(resolve(path,'..'),{recursive:true});await Bun.write(path+'.writing',JSON.stringify(data,null,2)+'\n');await rename(path+'.writing',path);}
async function main(){
  const args=Bun.argv.slice(2),command=args[0];const opt=(key:string,fallback?:string)=>{const n=args.indexOf(key);return n<0?fallback:args[n+1];};
  if(!command||['help','--help','-h'].includes(command)){console.log(`Spread review adapter (local MCP only)
plan|import|verify|arrange --manifest manifest.json --selection selection.json [--out run-folder]
recover --out run-folder

plan is read-only and requires no Spread connection. import copies reviewed images locally,
skipping ids already present anywhere in Spread. arrange moves only the selected images;
it requires Spread's move_cards MCP tool and keeps other cards fixed.
recover reconstructs manifests for previous Eyetoo/Photos screenshot imports.
SPREAD_BIN overrides the installed Spread command. No board JSON is edited directly.`);return;}
  if(!['plan','import','verify','arrange','recover'].includes(command))throw Error('Unknown command');
  const out=resolve(opt('--out',join(homedir(),'eyetoo-output/review/spread'))!);
  let chosen:(Selection&Item)[]=[];
  if(command!=='recover'){
    if(!opt('--manifest')||!opt('--selection'))throw Error('--manifest and --selection are required');
    chosen=selection(await Bun.file(opt('--selection')!).json(),validItems(await Bun.file(opt('--manifest')!).json()));
  }
  if(command==='plan'){console.log(JSON.stringify([...Map.groupBy(chosen,s=>s.board)].map(([board,items])=>({board,images:items.length,groups:new Set(items.map(s=>s.group||s.id)).size})),null,2));return;}
  const m=await connect();try{
    const boards=(await m.call('list_boards')).boards;
    const snapshots=[];for(const b of boards)snapshots.push(await m.call('list_cards',{board:b.id}));
    const existing=new Map<string,any>();for(const snapshot of snapshots)for(const card of snapshot.items){const id=assetId(card);if(id){if(existing.has(id))throw Error(`Asset ${id} exists more than once; resolve duplicates first`);existing.set(id,{card,board:snapshot.board});}}
    if(command==='recover'){
      const items:Item[]=[],selected:Selection[]=[];
      for(const [id,{card,board}] of existing){if(card.kind!=='image'||!card.path)continue;items.push({id,path:card.path,filename:card.notes.match(/(?:Photos screenshot|Original filename): (.+)/)?.[1],capturedAt:card.notes.match(/Captured: (.+)/)?.[1]});selected.push({id,board:board.name,group:card.notes.match(/Reference group: (.+)/)?.[1],label:card.notes.split('\n')[0],source:card.source});}
      await write(join(out,'manifest.json'),{version:1,source:{kind:'spread-import-recovery'},items});await write(join(out,'selection.json'),selected);console.log(`Recovered ${items.length} imported references`);return;
    }
    if(command==='verify'){
      for(const item of chosen){const found=existing.get(item.id);if(!found||found.board.name!==item.board||found.card.kind!=='image'||!await Bun.file(found.card.path).exists())throw Error(`Missing or misplaced import ${item.id}`);}
      console.log(`Verified ${chosen.length} reviewed imports`);return;
    }
    if(command==='arrange'){
      const tools=(await m.rpc('tools/list')).tools;if(!tools.some((t:any)=>t.name==='move_cards'))throw Error('Installed Spread MCP has no move_cards tool. Update Spread or arrange in its UI; saved boards were not edited.');
      for(const [name,items] of Map.groupBy(chosen,s=>s.board)){
        const snapshot=snapshots.find(b=>b.board.name===name);if(!snapshot)throw Error(`Board missing: ${name}`);
        const selectedIds=new Set(items.map(s=>existing.get(s.id)?.card.id));
        if(items.some(s=>!existing.has(s.id)||existing.get(s.id).board.name!==name))throw Error('Import/verify the selection before arranging');
        const fixed=snapshot.items.filter((c:any)=>!selectedIds.has(c.id));
        const right=fixed.length?Math.max(...fixed.map((c:any)=>c.x+c.width))+128:0;
        const top=fixed.length?Math.min(...fixed.map((c:any)=>c.y)):0;
        const groups=[...Map.groupBy(items,s=>s.group||s.id).values()].map(g=>g.map(s=>existing.get(s.id).card));
        const positions=layoutGroups(groups,{x:Math.ceil(right/16)*16,y:Math.floor(top/16)*16});
        // Stage the selected cards below the target area so intermediate moves cannot shove other selected cards around.
        const bottom=Math.max(0,...snapshot.items.map((c:any)=>c.y+c.height),...positions.map(c=>c.y!+c.height))+1024;
        for(let n=0;n<positions.length;n++)await m.call('move_cards',{board:snapshot.board.id,ids:[positions[n].id],x:right+n*1024,y:bottom});
        for(const p of positions)await m.call('move_cards',{board:snapshot.board.id,ids:[p.id],x:p.x,y:p.y});
        const check=await m.call('list_cards',{board:snapshot.board.id});
        for(const p of positions){const c=check.items.find((i:any)=>i.id===p.id);if(!c||c.x!==p.x||c.y!==p.y)throw Error('Layout did not persist as requested');}
        console.log(`Arranged ${items.length} images on ${name}`);
      }return;
    }
    for(const item of chosen)if(!existing.has(item.id)&&!await Bun.file(item.path).exists())throw Error(`Missing image: ${item.path}`);
    const receiptPath=join(out,'import-receipts.json');
    const receipts=await Bun.file(receiptPath).exists()?await Bun.file(receiptPath).json():[];
    if(!Array.isArray(receipts))throw Error('Existing receipts are invalid; inspect before continuing');
    for(const [name,items] of Map.groupBy(chosen,s=>s.board)){
      const pending=items.filter(s=>!existing.has(s.id));
      for(const s of items){const found=existing.get(s.id);if(found&&found.board.name!==name)throw Error(`Asset ${s.id} already lives on ${found.board.name}; it was not copied again`);}
      if(!pending.length){console.log(`${name}: all ${items.length} already imported`);continue;}
      let board=boards.find((b:any)=>b.name===name);if(!board){board=(await m.call('create_board',{name})).board;boards.push(board);}
      const cards=pending.map(s=>({path:s.path,title:'',source:s.source,notes:[s.label||s.filename||s.id,`Reference group: ${s.group||s.id}`,s.filename?`Original filename: ${s.filename}`:'',s.capturedAt?`Captured: ${s.capturedAt}`:'',`Eyetoo review asset: ${s.id}`].filter(Boolean).join('\n')}));
      const result=await m.call('add_cards',{board:board.id,cards,copy:true});
      receipts.push({at:new Date().toISOString(),board:result.board,expected:pending.map(s=>s.id),result});await write(receiptPath,receipts);
      if(result.warnings?.length||result.items.length!==pending.length)throw Error('Partial import; inspect receipts. A retry will reconcile saved ids.');
      await m.call('update_cards',{board:board.id,edits:result.items.map((i:any)=>({id:i.id,title:'',caption:''}))});
      const check=await m.call('list_cards',{board:board.id});for(const s of pending)if(!check.items.some((i:any)=>assetId(i)===s.id))throw Error('Import verification failed');
      console.log(`${name}: imported ${pending.length}`);
    }
  }finally{await m.close();}
}
if(import.meta.main)main().catch(e=>{console.error(`eyetoo-spread: ${e.message}`);process.exitCode=1;});
