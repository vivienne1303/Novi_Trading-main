import { mkdirSync, readFileSync, writeFileSync, existsSync, openSync, closeSync, unlinkSync, renameSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { SpotPublic } from '../dist/spotPullback/provider.js';
import { directory, symbols, start, split, end, describe } from './trendResearch.mjs';
export const rules={version:1,timeframeMinutes:60,fast:50,slow:200,breakout:24,atr:14,stopAtr:2,riskPct:.005,allocationPct:.2,grossCap:.6,dailyLossPct:.02,fee:.001,executionCost:.0003,balance:1000};
const hash=createHash('sha256').update(JSON.stringify(rules)).digest('hex');
const average=a=>a.reduce((s,v)=>s+v,0)/a.length;
export function signal(history){if(history.length<201)return null;const last=history.at(-1),fast=average(history.slice(-50).map(b=>b.close)),slow=average(history.slice(-200).map(b=>b.close));
  const ranges=history.slice(-14).map((b,i)=>Math.max(b.high-b.low,Math.abs(b.high-history.at(-15+i).close),Math.abs(b.low-history.at(-15+i).close)));
  const atr=average(ranges),ceiling=Math.max(...history.slice(-25,-1).map(b=>b.high));
  return {enter:last.close>ceiling&&fast>slow&&last.close>fast,exit:last.close<fast,close:last.close,atr,fast,slow,ceiling};}
export function account(){return {cash:1000,positions:{},fees:0,executionCosts:0,trades:[],daily:null,dayStart:1000};}
export function equity(a,prices){return a.cash+Object.entries(a.positions).reduce((v,[s,p])=>v+p.qty*prices[s]*(1-rules.executionCost)*(1-rules.fee),0);}
export function close(a,s,price,time,reason){const p=a.positions[s],fill=price*(1-rules.executionCost),fee=p.qty*fill*rules.fee,proceeds=p.qty*fill-fee;a.cash+=proceeds;a.fees+=fee;a.executionCosts+=p.qty*price*rules.executionCost;
  a.trades.push({symbol:s,openedAt:p.time,closedAt:time,entry:p.entry,exit:fill,netPnl:proceeds-p.cost,reason});delete a.positions[s];}
export function cycle(a,histories,prices,time){let events=[];const exited=new Set();
  for(const s of symbols){const p=a.positions[s],v=signal(histories[s]);if(p&&v&&(v.close<=p.stop||v.exit)){close(a,s,prices[s],time,v.close<=p.stop?'STOP_AT_HOURLY_CLOSE':'TREND_EXIT');exited.add(s);events.push(`EXIT ${s}`);}}
  const value=equity(a,prices),day=new Date(time).toISOString().slice(0,10);if(a.daily!==day){a.daily=day;a.dayStart=value;}
  if(value<=a.dayStart*(1-rules.dailyLossPct))return [...events,'PAUSED: daily loss limit'];
  // Equal per-asset limits; deterministic order, no ranking selected on holdout.
  for(const s of symbols){const v=signal(histories[s]);if(exited.has(s)||a.positions[s]||!v?.enter||!(v.atr>0))continue;
    const fill=prices[s]*(1+rules.executionCost),distance=2*v.atr;
    if(distance>=fill)continue;
    const gross=Object.entries(a.positions).reduce((sum,[symbol,p])=>sum+p.qty*prices[symbol],0);
    const stop=fill-distance,riskPerUnit=distance+fill*rules.fee+stop*(rules.executionCost+rules.fee);
    const qty=Math.floor(Math.min(value*rules.riskPct/riskPerUnit,value*rules.allocationPct/fill,a.cash/(fill*(1+rules.fee)),Math.max(0,value*rules.grossCap-gross)/fill)*1e6)/1e6;
    if(qty*fill<5)continue;const fee=qty*fill*rules.fee,cost=qty*fill+fee;
    a.cash-=cost;a.fees+=fee;a.executionCosts+=qty*prices[s]*rules.executionCost;
    a.positions[s]={qty,entry:fill,stop,cost,time};events.push(`BUY ${s}`);
  }return events;
}
function testPeriod(data,from,to){const a=account(),hours=[];let peak=1000,dd=0;const index=data.SOLUSDT.findIndex(b=>b.time===from);
  for(let i=index;i<data.SOLUSDT.length&&data.SOLUSDT[i].time<to;i++){
    const prices=Object.fromEntries(symbols.map(s=>[s,data[s][i].open]));
    cycle(a,Object.fromEntries(symbols.map(s=>[s,data[s].slice(i-201,i)])),prices,data.SOLUSDT[i].time);
    const marks=Object.fromEntries(symbols.map(s=>[s,data[s][i].close]));const e=equity(a,marks);peak=Math.max(peak,e);dd=Math.max(dd,1-e/peak);
    hours.push({time:data.SOLUSDT[i].time,equity:e,pnl:e-(hours.at(-1)?.equity??1000)});
  }
  const lastPrices=Object.fromEntries(symbols.map(s=>[s,data[s].findLast(b=>b.time<to).close]));
  for(const s of Object.keys(a.positions))close(a,s,lastPrices[s],to,'PERIOD_END');
  const wins=a.trades.filter(t=>t.netPnl>0),losses=a.trades.filter(t=>t.netPnl<0);
  const monthly={};for(const h of hours){const m=new Date(h.time).toISOString().slice(0,7);monthly[m]=(monthly[m]??0)+h.pnl;}
  return {from:new Date(from).toISOString(),toExclusive:new Date(to).toISOString(),equity:a.cash,pnl:a.cash-1000,returnPct:(a.cash/1000-1)*100,maxDrawdownPct:dd*100,fees:a.fees,executionCosts:a.executionCosts,trades:a.trades.length,winRatePct:a.trades.length?wins.length/a.trades.length*100:null,profitFactor:losses.length?wins.reduce((s,t)=>s+t.netPnl,0)/-losses.reduce((s,t)=>s+t.netPnl,0):null,losingHours:hours.filter(h=>h.pnl<0).length,averageHourlyPnl:hours.reduce((s,h)=>s+h.pnl,0)/hours.length,worstHour:Math.min(...hours.map(h=>h.pnl)),monthly,hours,tradeDetails:a.trades};}
async function main(){mkdirSync(directory,{recursive:true});const command=process.argv[2];
  if(command==='backtest'){
    const data=Object.fromEntries(symbols.map(s=>[s,JSON.parse(readFileSync(`${directory}/${s}.json`))]));
    for(const s of symbols){if(data[s].length!==(end-start)/3600000+250||data[s].some((b,i)=>b.time!==start-250*3600000+i*3600000))throw Error('Incomplete history');}
    writeFileSync(`${directory}/frozen-rules.json`,JSON.stringify({rules,hash,developmentEnd:new Date(split).toISOString()},null,2));
    const result={rules,hash,analysis:Object.fromEntries(symbols.map(s=>[s,{development:describe(data[s].filter(b=>b.time>=start&&b.time<split)),test:describe(data[s].filter(b=>b.time>=split)),full:describe(data[s].filter(b=>b.time>=start))}])),development:testPeriod(data,start,split),holdout:testPeriod(data,split,end)};
    result.benchmarks=Object.fromEntries(symbols.map(s=>{const b=data[s].filter(b=>b.time>=split);return [s,1000*(b.at(-1).close*(1-rules.executionCost)*(1-rules.fee))/(b[0].open*(1+rules.executionCost)*(1+rules.fee))-1000];}));
    writeFileSync(`${directory}/results.json`,JSON.stringify(result,null,2));for(const part of ['development','holdout'])writeFileSync(`${directory}/${part}-hourly.csv`,'timeUtc,equity,pnl\n'+result[part].hours.map(h=>`${new Date(h.time).toISOString()},${h.equity},${h.pnl}`).join('\n'));
    console.log(JSON.stringify({...result,development:{...result.development,hours:undefined,tradeDetails:undefined},holdout:{...result.holdout,hours:undefined,tradeDetails:undefined}},null,2));return;
  }
  if(command!=='paper')throw Error('Use backtest or paper [--once]');
  const lock=`${directory}/paper.lock`;let descriptor;try{descriptor=openSync(lock,'wx');writeFileSync(descriptor,String(process.pid));}catch{throw Error('Paper lock exists; check owner process before removing a stale lock');}
  const statePath=`${directory}/paper-state.json`;let saved;
  const provider=new SpotPublic();
  let stopping=false;const stop=()=>{stopping=true;};process.on('SIGINT',stop);process.on('SIGTERM',stop);
  try{saved=existsSync(statePath)?JSON.parse(readFileSync(statePath)): {hash,account:account(),lastCandle:null};if(saved.hash!==hash)throw Error('Frozen rules mismatch');do{
    const now=Date.now(),boundary=Math.floor(now/3600000)*3600000;
    const observations=await Promise.all(symbols.map(async s=>({s,bars:await provider.frameCandles(s,boundary-201*3600000,boundary,60,1),book:await provider.book(s)})));
    for(const o of observations)if(o.bars.length!==201||o.bars.some((b,i)=>b.time!==boundary-201*3600000+i*3600000)||Math.abs(Date.now()-o.book.time)>10000)throw Error('Missing candles or stale book');
    const histories=Object.fromEntries(observations.map(o=>[o.s,o.bars]));const prices=Object.fromEntries(observations.map(o=>[o.s,(o.book.ask+o.book.bid)/2]));
    // Hour-close rules only, never replay a missed historical entry on restart.
    const events=saved.lastCandle===boundary?['WAIT: hour already evaluated']:cycle(saved.account,histories,prices,Date.now());saved.lastCandle=boundary;
    writeFileSync(statePath+'.tmp',JSON.stringify(saved));renameSync(statePath+'.tmp',statePath);const value=equity(saved.account,prices);const record={time:new Date().toISOString(),events,equity:value,pnl:value-1000,returnPct:(value/1000-1)*100,fees:saved.account.fees,executionCosts:saved.account.executionCosts,closedTrades:saved.account.trades.length,positions:saved.account.positions};console.log(JSON.stringify(record));
    appendFileSync(`${directory}/paper.jsonl`,JSON.stringify(record)+'\n');
    writeFileSync(`${directory}/paper-latest.json`,JSON.stringify(record,null,2));
    if(process.argv.includes('--once')||stopping)break;for(let i=0;i<60&&!stopping;i++)await new Promise(r=>setTimeout(r,1000));
  }while(!stopping);}finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);closeSync(descriptor);unlinkSync(lock);}
}
if(process.argv[1]?.replaceAll('\\','/').endsWith('/hourlyTrend.mjs'))await main();
