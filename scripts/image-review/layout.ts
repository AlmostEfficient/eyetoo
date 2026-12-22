// Compact two-dimensional placement for reviewed image groups.
export type Card = {id:string; width:number; height:number; x?:number; y?:number};
export function layoutGroups(groups: Card[][], origin={x:0,y:0}) {
  if(groups.some(g=>!g.length))throw Error('Empty layout group');
  const snap=(n:number)=>Math.ceil(n/16)*16;
  const blocks=groups.map(cards=>{
    const area=cards.reduce((s,c)=>s+(c.width+16)*(c.height+16),0);
    const target=Math.max(...cards.map(c=>c.width+16),Math.sqrt(area*1.7));
    const columns=Math.max(1,Math.ceil(target/16)), skyline=Array(columns).fill(0);
    const positions:Card[]=[];
    for(const card of cards){
      if(!Number.isFinite(card.width)||!Number.isFinite(card.height)||card.width<=0||card.height<=0)throw Error('Invalid card dimensions');
      const span=Math.ceil((card.width+16)/16);let x=0,y=Infinity;
      for(let n=0;n+span<=columns;n++){const top=Math.max(...skyline.slice(n,n+span));if(top<y){y=top;x=n;}}
      positions.push({...card,x:x*16,y});for(let n=x;n<x+span;n++)skyline[n]=snap(y+card.height+16);
    }
    return {cards:positions,width:Math.max(...positions.map(c=>c.x!+c.width)),height:Math.max(...positions.map(c=>c.y!+c.height))};
  });
  if(!blocks.length)return [];
  const gap=96, area=blocks.reduce((s,b)=>s+(b.width+gap)*(b.height+gap),0);
  const columns=Math.ceil(Math.max(...blocks.map(b=>b.width+gap),Math.sqrt(area*1.7))/16), skyline=Array(columns).fill(0), result:Card[]=[];
  for(const block of blocks){const span=Math.ceil((block.width+gap)/16);let x=0,y=Infinity;
    for(let n=0;n+span<=columns;n++){const top=Math.max(...skyline.slice(n,n+span));if(top<y){y=top;x=n;}}
    result.push(...block.cards.map(c=>({...c,x:origin.x+x*16+c.x!,y:origin.y+y+c.y!})));
    for(let n=x;n<x+span;n++)skyline[n]=snap(y+block.height+gap);
  }
  return result;
}
