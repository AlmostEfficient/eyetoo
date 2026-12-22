import {test,expect} from 'bun:test';
import {mkdtemp,rm,chmod,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {validItems,matches} from './review';
import {assetId,selection} from './spread';
import {layoutGroups} from './layout';

test('review manifests reject duplicate ids and feature-file traversal',()=>{
  expect(()=>validItems([{id:'same',path:'/a.png'},{id:'same',path:'/b.png'}])).toThrow();
  expect(()=>validItems([{id:'../outside',path:'/a.png'}])).toThrow();
  expect(()=>validItems([{id:'a',path:'relative.png'}])).toThrow();
});
test('candidate screening combines confidence-qualified image labels and OCR, without selecting unrelated text',()=>{
  const labels=/lamp|furniture/,text=/mid.?century/i;
  expect(matches({labels:[{label:'lamp',confidence:.4}],text:[]},labels,text,.06)).toBe(true);
  expect(matches({labels:[{label:'lamp',confidence:.01}],text:[{text:'daily workout'}]},labels,text,.06)).toBe(false);
  expect(matches({labels:[],text:[{text:'MID-CENTURY CABINET'}]},labels,text,.06)).toBe(true);
});
test('only reviewed known ids can enter an import selection',()=>{
  expect(()=>selection([{id:'unknown',board:'Refs'}],[{id:'known',path:'/a.png'}])).toThrow();
  expect(()=>selection([{id:'known',board:'  '}],[{id:'known',path:'/a.png'}])).toThrow();
  expect(()=>selection([{id:'known',board:'A'},{id:'known',board:'B'}],[{id:'known',path:'/a.png'}])).toThrow();
});
test('current and previous Photos provenance markers reconcile the same stable asset id',()=>{
  expect(assetId({notes:'Example\nPhotos screenshot asset: ABC-123'})).toBe('ABC-123');
  expect(assetId({notes:'Example\nEyetoo review asset: ABC-123'})).toBe('ABC-123');
  expect(assetId({notes:'Unrelated user note'})).toBeUndefined();
});
test('mixed portrait/landscape groups stay broad, adjacent and non-overlapping',()=>{
  const groups=Array.from({length:30},(_,g)=>Array.from({length:g%4+1},(_,i)=>({id:`${g}-${i}`,width:i%2?144:240,height:i%2?120:520})));
  const placed=layoutGroups(groups,{x:512,y:-256});
  expect(new Set(placed.map(i=>i.id)).size).toBe(groups.flat().length);
  for(let i=0;i<placed.length;i++)for(let j=i+1;j<placed.length;j++){const a=placed[i],b=placed[j];expect(a.x!<b.x!+b.width&&a.x!+a.width>b.x!&&a.y!<b.y!+b.height&&a.y!+a.height>b.y!).toBe(false);}
  const w=Math.max(...placed.map(i=>i.x!+i.width))-512,h=Math.max(...placed.map(i=>i.y!+i.height))+256;
  expect(w/h).toBeGreaterThan(1);expect(w/h).toBeLessThan(3);
});
test('MCP imports are repeatable and preserve unrelated cards',async()=>{
  await mkdir('/tmp/codex-eyetoo-review',{recursive:true});
  const folder=await mkdtemp('/tmp/codex-eyetoo-review/mcp-test-');
  try{
    const state=join(folder,'state.json'),fake=join(folder,'spread'),image=join(folder,'image.png');
    await Bun.write(image,'mock source');
    await Bun.write(state,JSON.stringify({adds:0,items:[{id:'untouched',kind:'note',notes:'existing user note'}]}));
    await Bun.write(fake,`#!${Bun.which('bun')}
const path=${JSON.stringify(state)};let buffer='';for await(const chunk of Bun.stdin.stream()){buffer+=new TextDecoder().decode(chunk);let n;while((n=buffer.indexOf('\\n'))>=0){const line=buffer.slice(0,n);buffer=buffer.slice(n+1);if(!line.trim())continue;const r=JSON.parse(line);if(r.id===undefined)continue;const s=await Bun.file(path).json();let result={};if(r.method==='initialize')result={protocolVersion:'2025-06-18',capabilities:{}};else if(r.method==='tools/call'){const a=r.params.arguments||{},name=r.params.name;const board={id:'board',name:'Refs',count:s.items.length};let data;if(name==='list_boards')data={boards:[board]};else if(name==='list_cards')data={board,items:s.items};else if(name==='add_cards'){s.adds++;const added=a.cards.map((c,i)=>({...c,id:'new-'+i,kind:'image'}));s.items.push(...added);data={board,items:added};}else if(name==='update_cards'){for(const e of a.edits)Object.assign(s.items.find(i=>i.id===e.id),e);data={board,items:s.items};}else throw Error('Unexpected mutation '+name);await Bun.write(path,JSON.stringify(s));result={structuredContent:{ok:true,...data}};}process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n');}}
`);
    await chmod(fake,0o755);
    const manifest=join(folder,'manifest.json'),selected=join(folder,'selection.json');
    await Bun.write(manifest,JSON.stringify({items:[{id:'photo-1',path:image}]}));await Bun.write(selected,JSON.stringify([{id:'photo-1',board:'Refs',group:'Room'}]));
    for(let n=0;n<2;n++){const p=Bun.spawn([process.execPath,join(import.meta.dir,'spread.ts'),'import','--manifest',manifest,'--selection',selected,'--out',folder],{env:{...process.env,SPREAD_BIN:fake},stdout:'pipe',stderr:'pipe'});const error=await new Response(p.stderr).text();expect(await p.exited,error).toBe(0);}
    const after=await Bun.file(state).json();expect(after.adds).toBe(1);expect(after.items.find(i=>i.id==='untouched').notes).toBe('existing user note');expect(after.items.filter(i=>i.kind==='image')).toHaveLength(1);
  }finally{await rm(folder,{recursive:true});}
});
