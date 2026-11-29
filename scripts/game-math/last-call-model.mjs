import assert from 'node:assert/strict';
import {wins, symbolAt, awardNumerator, AWARD_DENOMINATOR, ROUTES} from '../../src/shared/lastCall97.ts';

// Enumerate every possible five-symbol route. Linearity of expectation does
// not require different routes on the same board to be independent.
export function lastCallModel(){
 const weights=[20,20,18,16,14,8,4],pay=[[2,6,24],[2,7,28],[3,9,36],[4,12,48],[6,18,72],[10,30,120]];
 const actual=Array(7).fill(0);for(let ticket=0;ticket<100;ticket++)actual[symbolAt(ticket)]++;
 assert.deepEqual(actual,weights);assert.equal(ROUTES.length,10);
 const bonusDen=100n**15n, bonusNum=bonusDen-96n**15n-15n*4n*96n**14n-105n*16n*96n**13n;
 let num=0n,den=1n;
 for(let stage=0;stage<=3;stage++){
  const t=Math.max(1,stage), slotDen=100n**BigInt(t), notHeld=92n**BigInt(t-1);
  const mass=weights.map((w,i)=>i===5?slotDen-92n*notHeld:BigInt(w)*notHeld);
  let sum=0n;
  for(let code=0;code<7**5;code++){
   let x=code;const row=Array.from({length:5},()=>{const s=x%7;x=Math.floor(x/7);return s;});
   let points=0;
   for(let n=3;n<=5;n++)for(let s=0;s<6;s++)if(row.slice(0,n).every(v=>v===s||(stage>0&&v===5)))points=Math.max(points,pay[s][n-3]);
   if(stage<2){const hit=wins([...row,...row,...row],stage>0);assert.equal(hit.reduce((v,l)=>v+l.points,0),10*points);}
   sum+=BigInt(points)*row.reduce((a,v)=>a*mass[v],1n);
  }
  const d=slotDen**5n*(stage?bonusDen:1n), n=sum*(stage?bonusNum:1n);num=num*d+n*den;den*=d;
 }
 const base={version:1,boards:[Array(15).fill(0)]};const scale=awardNumerator(base,'1')/240n;
 num*=10n*scale;den*=AWARD_DENOMINATOR;
 const gcd=(a,b)=>b?gcd(b,a%b):a,g=gcd(num,den);num/=g;den/=g;
 return {rtp:Number(num)/Number(den),fraction:{numerator:String(num),denominator:String(den)},bonusProbability:Number(bonusNum)/Number(bonusDen)};
}
