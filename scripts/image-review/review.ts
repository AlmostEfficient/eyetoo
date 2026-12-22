#!/usr/bin/env bun
import {scanRemote, sheetsRemote, compareRemote} from './endgame';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdir, readdir, stat, appendFile, rename } from 'node:fs/promises';
import { resolve, join, extname } from 'node:path';
import { homedir } from 'node:os';

export type Item = { id: string; path: string; filename?: string; capturedAt?: string; signature?: string; available?: boolean };
export type Manifest = { version: number; items: Item[]; [key: string]: unknown };
const args = Bun.argv.slice(2), command = args[0];
function option(flag: string, fallback?: string) { const n = args.indexOf(flag); return n >= 0 ? args[n+1] : fallback; }
const local=args.includes('--local');
const output = resolve(option('--out', join(homedir(), 'eyetoo-output', 'review'))!);
const remoteFeatures=join(output,'features-endgame-resnet50-v2');
const inputPath = option('--manifest', join(output, 'manifest.json'))!;
const hash = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');
async function json(path: string, value: unknown) { await mkdir(resolve(path, '..'), {recursive:true}); await Bun.write(path+'.writing', JSON.stringify(value,null,2)+'\n'); await rename(path+'.writing',path); }
export function validItems(value: any): Item[] {
  const items = Array.isArray(value) ? value : value?.items;
  if (!Array.isArray(items)) throw Error('Expected a manifest with an items array');
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || typeof item.path !== 'string' || !item.path.startsWith('/') || typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(item.id) || seen.has(item.id)) throw Error('Each image needs a unique safe id and absolute path');
    seen.add(item.id);
  }
  return items;
}
async function manifest() { return validItems(await Bun.file(inputPath).json()); }
async function signature(path: string) { const s = await stat(path); return `${s.size}:${s.mtimeMs}`; }
export function matches(row: any, labels: RegExp | undefined, text: RegExp | undefined, floor: number) {
  const content = typeof row.text === 'string' ? row.text : (row.text||[]).map((x:any)=>x.text).join('\n');
  return !!(labels && row.labels?.some((x:any)=>x.confidence>=floor && labels.test(x.label))) || !!(text && text.test(content));
}
async function helper() {
  const source = join(import.meta.dir,'vision.swift');
  const code = await Bun.file(source).text();
  const folder = resolve(import.meta.dir,'../../tools/image-review');
  await mkdir(folder,{recursive:true});
  const binary = join(folder,'vision-'+hash(code).slice(0,16));
  if (!await Bun.file(binary).exists()) {
    const build = Bun.spawn(['swiftc','-O',source,'-o',binary],{stdout:'inherit',stderr:'inherit'});
    if (await build.exited) throw Error('Swift compilation failed; macOS command-line tools are required');
  }
  return {binary, version:hash(code)};
}
async function native(subcommand: string, items: Item[], extra: string[] = []) {
  const {binary}=await helper();
  const p=Bun.spawn([binary,subcommand,...extra],{stdin:new Blob([JSON.stringify(items)]),stdout:'pipe',stderr:'inherit'});
  const stdout=await new Response(p.stdout).text();
  if(await p.exited)throw Error(`Apple Vision ${subcommand} failed`);
  return stdout;
}
async function inventory() {
  const source = args[1]; if (!source || source.startsWith('--')) throw Error('inventory requires an image file or folder');
  const root=resolve(source), items:Item[]=[];
  const extensions=new Set(['.png','.jpg','.jpeg','.heic','.heif','.webp','.tif','.tiff','.bmp','.gif']);
  async function walk(path:string) {const s=await stat(path); if(s.isDirectory()){
    if(path===output) return;
    for(const entry of await readdir(path,{withFileTypes:true})) if(!entry.name.startsWith('.')&&!entry.isSymbolicLink()) await walk(join(path,entry.name));
  }else if(extensions.has(extname(path).toLowerCase()))items.push({id:'file-'+hash(path).slice(0,24),path,filename:path.split('/').at(-1),signature:await signature(path),available:true});}
  if(root===output)throw Error('Output must be outside the input folder or in a separate subfolder');
  await walk(root); items.sort((a,b)=>a.path.localeCompare(b.path));
  await json(join(output,'manifest.json'),{version:1,source:{kind:'folder',path:root},items});console.log(`Inventoried ${items.length} images`);
}
async function photos() {
  const library=args[1];if(!library||library.startsWith('--'))throw Error('photos requires the path to a .photoslibrary');
  const root=resolve(library), database=join(root,'database/Photos.sqlite');
  if(output===root||output.startsWith(root+'/'))throw Error('Output must be outside the Photos library');
  const db=new Database(database,{readonly:true});let rows:any[];
  try {rows=db.query(`SELECT a.ZUUID id,a.ZDIRECTORY directory,a.ZFILENAME filename,a.ZDATECREATED date,
    b.ZORIGINALFILENAME originalFilename FROM ZASSET a LEFT JOIN ZADDITIONALASSETATTRIBUTES b ON b.ZASSET=a.Z_PK
    WHERE a.ZKIND=0 AND a.ZTRASHEDSTATE=0 AND a.ZHIDDEN=0
    AND (a.ZKINDSUBTYPE=10 OR a.ZISDETECTEDSCREENSHOT=1) ORDER BY a.ZDATECREATED DESC`).all();}finally{db.close();}
  const items:Item[]=[];for(const r of rows){const path=join(root,'originals',r.directory,r.filename);if(!path.startsWith(join(root,'originals')+'/'))throw Error('Unexpected Photos path');const available=await Bun.file(path).exists();items.push({id:r.id,path,filename:r.originalFilename||r.filename,capturedAt:new Date((r.date+978307200)*1000).toISOString(),available,signature:available?await signature(path):undefined});}
  validItems(items);await json(join(output,'manifest.json'),{version:1,source:{kind:'photos-screenshots',library:root},items});console.log(`${items.length} screenshots; ${items.filter(i=>i.available).length} local originals. Hidden and trashed assets excluded.`);
}
async function scan() {
  const items=await manifest(), {binary,version}=local?await helper():{binary:'',version:hash(await Bun.file(join(import.meta.dir,'../../worker/process.py')).text())}; const accurate=args.includes('--accurate');
  const jobs=Number(option('--jobs','4'));if(!Number.isInteger(jobs)||jobs<1||jobs>8)throw Error('--jobs must be 1–8');
  const platform=local?await new Response(Bun.spawn(['sw_vers','-productVersion'],{stdout:'pipe'}).stdout).text():'endgame';
  const mode=version+':'+platform.trim()+':'+(accurate?'accurate':'fast');
  await mkdir(output,{recursive:true});const log=join(output,'analysis.jsonl');const cached=new Map<string,any>();
  if(await Bun.file(log).exists())for(const line of (await Bun.file(log).text()).split('\n')){if(!line.trim())continue;try{const row=JSON.parse(line);cached.set(row.id,row);}catch{/* A partial final line from an interrupted write is retried. */}}
  const pending:Item[]=[], keys=new Map<string,string>();
  for(const item of items){if(!await Bun.file(item.path).exists())continue;const key=mode+':'+await signature(item.path);keys.set(item.id,key);const old=cached.get(item.id);if(old?.cacheKey!==key||old.error||!await Bun.file(local?join(output,'features',item.id+'.archive'):join(remoteFeatures,item.id+'.json')).exists())pending.push(item);}
  // Start a new line so a previously truncated last record cannot corrupt this run's first record.
  if(await Bun.file(log).exists())await appendFile(log,'\n');
  console.log(`${pending.length} to analyse; ${keys.size-pending.length} unchanged cached; ${items.length-keys.size} unavailable`);
  if(!pending.length)return;
  if(!local) {
    let failures=0;
    await scanRemote(pending,remoteFeatures,accurate,async row=>{
      row.cacheKey=keys.get(row.id);
      await appendFile(log,JSON.stringify(row)+'\n');
      if(row.error){failures++;console.error(row.id,row.error);}
    });
    console.log(`Analysed ${pending.length}; ${failures} image errors`);
    if(failures)process.exitCode=1;
    return;
  }
  const child=Bun.spawn([binary,'scan','--jobs',String(jobs),'--features',join(output,'features'),...(accurate?['--accurate']:[])],{stdin:new Blob([JSON.stringify(pending)]),stdout:'pipe',stderr:'inherit'});
  let buffer='',completed=0,failures=0;const received=new Set<string>(), decoder=new TextDecoder();
  for await(const chunk of child.stdout){buffer+=decoder.decode(chunk,{stream:true});let n:number;while((n=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,n);buffer=buffer.slice(n+1);if(!line.trim())continue;const row=JSON.parse(line);if(!keys.has(row.id)||received.has(row.id))throw Error('Invalid worker result');received.add(row.id);row.cacheKey=keys.get(row.id);await appendFile(log,JSON.stringify(row)+'\n');completed++;if(row.error)failures++;}}
  buffer+=decoder.decode();
  if(await child.exited||buffer.trim()||completed!==pending.length)throw Error('Scan incomplete; rerun to resume completed checkpoints');
  console.log(`Analysed ${completed}; ${failures} image errors`);if(failures)process.exitCode=1;
}
async function filter() {
  const labelPattern=option('--labels'),textPattern=option('--text');if(!labelPattern&&!textPattern)throw Error('Specify --labels and/or --text; screening is not selection');
  const floor=Number(option('--min-score','0.06'));if(!Number.isFinite(floor)||floor<0||floor>1)throw Error('--min-score must be 0–1');
  const labels=labelPattern?new RegExp(labelPattern,'i'):undefined,text=textPattern?new RegExp(textPattern,'i'):undefined;
  const rows=new Map<string,any>();for(const line of (await Bun.file(join(output,'analysis.jsonl')).text()).split('\n')){try{const row=JSON.parse(line);rows.set(row.id,row);}catch{}}
  const input=await manifest(),items:Item[]=[];
  for(const item of input){const row=rows.get(item.id);if(!row||row.error||!await Bun.file(item.path).exists())continue;if(!row.cacheKey?.endsWith(':'+await signature(item.path)))continue;if(matches(row,labels,text,floor))items.push(item);}
  await json(join(output,'candidates.json'),{version:1,items});await json(join(output,'remainder.json'),{version:1,items:input.filter(i=>!items.includes(i))});console.log(`${items.length} candidates; ${input.length-items.length} in remainder.json`);
}
async function sheets(){const items=await manifest();const folder=resolve(option('--sheets',join(output,'sheets'))!);if(local)await native('sheets',items,['--output',folder]);else await sheetsRemote(items,folder);await json(join(folder,'index.json'),{version:1,items:items.map((i,index)=>({...i,index,page:Math.floor(index/64)}))});console.log(`${Math.ceil(items.length/64)} sheets in ${folder}`);}
async function compare(){const items=await manifest();if(items.length>1000)throw Error('Compare a reviewed subset of at most 1,000 images using --manifest');const threshold=Number(option('--threshold','0.5'));if(!Number.isFinite(threshold)||threshold<0)throw Error('Invalid threshold');const results=local?JSON.parse(await native('compare',items,['--features',join(output,'features'),'--threshold',String(threshold)])):await compareRemote(items,remoteFeatures,threshold);await json(join(output,'similar.json'),results);console.log(`${results.length} similar pairs; inspect before deduplicating`);}
const help=`eyetoo-review — Endgame by default. Add --local after scan, sheets or compare for Mac.

inventory <folder-or-image> --out <run-folder>
photos <library.photoslibrary> --out <run-folder>
scan --out <run-folder> [--accurate] [--jobs 4]
filter --out <run-folder> --labels <regex> [--text <regex>] [--min-score .06]
sheets --out <run-folder> [--manifest <candidates.json>] [--sheets <folder>]
compare --out <run-folder> [--manifest <selection-manifest.json>] [--threshold .5]

All commands accept --manifest where relevant. Default output: ~/eyetoo-output/review.
Scan checkpoints persist between runs. Candidate filtering does not make final selections.
Run spread.ts separately for reviewed selections and Spread imports.`;
if(import.meta.main){try{if(!command||['help','--help','-h'].includes(command))console.log(help);else if(command==='inventory')await inventory();else if(command==='photos')await photos();else if(command==='scan')await scan();else if(command==='filter')await filter();else if(command==='sheets')await sheets();else if(command==='compare')await compare();else throw Error(`Unknown command: ${command}`);}catch(e){console.error(`eyetoo-review: ${(e as Error).message}`);process.exitCode=1;}}
