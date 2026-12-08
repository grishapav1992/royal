// Quick estimate of orders completed per bonus for candidate recipe sizes (demo tuning only).
const PAYSYMS=['cocktail','whisky','wine','beer','lemon','mint','cherry','ice'], SYMS=['shaker','bell',...PAYSYMS], INGS=['lemon','mint','cherry','ice'];
const W={shaker:5,bell:0,cocktail:4,whisky:4,wine:5,beer:6,lemon:9,mint:9,cherry:9,ice:9};
const WR={cocktail:1,whisky:2,wine:3,beer:3,lemon:5,mint:5,cherry:5,ice:5};
const dr=(w,l)=>{let t=l.reduce((a,s)=>a+w[s],0),r=Math.random()*t;for(const s of l){r-=w[s];if(r<0)return s}return l.at(-1)};
const sh=a=>{a=[...a];for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a};
function run(cfg){const T={simple:()=>{const[a,b]=sh(INGS);return{[a]:cfg.s,[b]:cfg.s}},medium:()=>{const[a,b,c]=sh(INGS);return{[a]:cfg.m,[b]:cfg.m,[c]:cfg.m-1}},signature:()=>{const[a,b]=sh(INGS);return{cocktail:cfg.c,[a]:cfg.g,[b]:cfg.g}}};
 const hist=Array(10).fill(0);let N=20000;
 for(let k=0;k<N;k++){let orders=['simple','medium','signature'].map(t=>({t,need:T[t](),have:{}}));let left=8,played=0,steps=0;
  while(left>0&&played<20){left--;played++;const g=Array.from({length:15},()=>dr(W,SYMS));const rv=dr(WR,PAYSYMS);const cnt={};for(let s of g){if(s==='shaker')s=rv;cnt[s]=(cnt[s]||0)+1}
   for(const o of orders)for(const s in o.need)o.have[s]=(o.have[s]||0)+(cnt[s]||0);
   orders=orders.map(o=>{if(Object.entries(o.need).every(([s,n])=>o.have[s]>=n)){steps++;if(cfg.spin[o.t])left++;return{t:o.t,need:T[o.t](),have:{}}}return o})}
  hist[Math.min(9,steps)]++}
 const ge=n=>(hist.slice(n).reduce((a,b)=>a+b,0)/N*100).toFixed(0)+'%';
 console.log(JSON.stringify(cfg), '>=3:',ge(3),' >=6:',ge(6),' >=9:',ge(9));}
run({s:4,m:5,c:3,g:6,spin:{simple:1,medium:1,signature:1}});
run({s:6,m:8,c:4,g:9,spin:{simple:0,medium:1,signature:1}});
run({s:7,m:9,c:5,g:10,spin:{simple:0,medium:1,signature:1}});
run({s:8,m:10,c:5,g:11,spin:{simple:0,medium:1,signature:1}});
