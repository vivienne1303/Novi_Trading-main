import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { SpotPublic } from '../dist/spotPullback/provider.js';
export const directory='paper-logs/trend-research-v1';
export const symbols=['SOLUSDT','ETHUSDT','BTCUSDT'];
export const start=Date.parse('2026-07-01T00:00:00Z'),split=Date.parse('2026-09-01T00:00:00Z'),end=Date.parse('2026-10-14T00:00:00Z');
export function describe(bars){const returns=bars.slice(1).map((b,i)=>Math.log(b.close/bars[i].close));const mean=returns.reduce((a,b)=>a+b,0)/returns.length;let peak=bars[0].open,dd=0;for(const b of bars){peak=Math.max(peak,b.close);dd=Math.max(dd,1-b.close/peak);}return {bars:bars.length,startPrice:bars[0].open,endPrice:bars.at(-1).close,returnPct:(bars.at(-1).close/bars[0].open-1)*100,closeDrawdownPct:dd*100,annualizedVolPct:Math.sqrt(returns.reduce((a,b)=>a+(b-mean)**2,0)/returns.length*24*365)*100};}
if(process.argv[2]==='fetch'){
  mkdirSync(directory,{recursive:true});const provider=new SpotPublic();
  for(const symbol of symbols){const file=`${directory}/${symbol}.json`;let bars;
    if(existsSync(file))bars=JSON.parse(readFileSync(file));else{bars=await provider.frameCandles(symbol,start-250*3600000,end,60);writeFileSync(file,JSON.stringify(bars));}
    const expected=(end-(start-250*3600000))/3600000;
    if(bars.length!==expected||bars.some((b,i)=>b.time!==start-250*3600000+i*3600000))throw Error(`${symbol}: missing or misaligned history (${bars.length}/${expected}); refusing partial results`);
    console.log(symbol,JSON.stringify(describe(bars.filter(b=>b.time>=start&&b.time<split))));
  }
}
