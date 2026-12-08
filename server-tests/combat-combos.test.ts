import test from 'node:test';
import assert from 'node:assert/strict';
import { CombatGame } from '../server/combatGame';
import { neutralCombatInput, type CombatInput } from '../src/shared/combat';

const input=(value:Partial<CombatInput>={})=>({...neutralCombatInput(),...value});
function duel(){
 const g=new CombatGame('combo');g.state.players=['a','b'];g.start();g.tick(3,1000);
 const [a,b]=g.state.fighters;a.x=330;b.x=390;return {g,a,b};
}
/** Runs whole simulation frames; the attacker keeps pressing the given button and walks in to stay in reach. */
function hold(g:CombatGame,seconds:number,from:number,a:Partial<CombatInput>,b:Partial<CombatInput>={}){
 let now=from;for(let t=0;t<seconds;t+=1/60){now+=1000/60;g.input('a',input(a),now);g.input('b',input(b),now);g.tick(1/60,now);}return now;
}

test('a landed punch opens a combo and the third hit knocks the target down',()=>{
 const {g,b}=duel();
 g.input('a',input({punch:true}),1000);g.tick(1/60,1000);
 assert.equal(b.health,92);assert.equal(b.action,'endure');assert.equal(g.state.hit?.combo,1);
 // A target who does nothing in the short gap after the stun takes the next punches.
 let now=1000;for(let i=0;i<2;i++){now=hold(g,.43,now,{punch:true,right:true});}
 assert.equal(g.state.hit?.knockdown,true);
 assert.equal(b.action,'fall');assert.ok((b.knock??0)>0);
 assert.equal(b.health,100-8-8-8-4);
});
test('a fighter on the floor and while rising cannot be hit, then fights again',()=>{
 const {g,b}=duel();
 let now=hold(g,1.3,1000,{punch:true,right:true});
 assert.ok((b.knock??0)>0);const health=b.health;
 for(let i=0;i<120&&(b.knock??0)>0;i++)now=hold(g,1/60,now,{punch:true,right:true});
 assert.equal(b.health,health,'no damage while knocked down');
 assert.ok((b.guard??0)>0&&b.action!=='fall','the fighter stands up protected');
 now=hold(g,.3,now,{punch:true,right:true});
 assert.equal(b.health,health,'no damage while rising');
 now=hold(g,.6,now,{},{punch:true});
 assert.ok(g.state.fighters[0].health<100,'the risen fighter can strike back');
});
test('blocking stops the chain with chip damage and a short push',()=>{
 const {g,a,b}=duel();
 hold(g,.05,1000,{},{block:true});
 const x=b.x;g.input('a',input({punch:true}),1100);g.input('b',input({block:true}),1100);g.tick(1/60,1100);
 assert.equal(b.health,98);assert.equal(g.state.hit?.blocked,true);assert.equal(b.combo,0);assert.ok(b.x>x);
 assert.notEqual(b.action,'endure');void a;
});
test('clean hits push the target away, kicks further than punches',()=>{
 const punch=duel();const before=punch.b.x;punch.g.input('a',input({punch:true}),1000);punch.g.tick(1/60,1000);
 const kick=duel();const start=kick.b.x;kick.g.input('a',input({kick:true}),1000);kick.g.tick(1/60,1000);
 assert.ok(punch.b.x-before>0&&kick.b.x-start>punch.b.x-before);
});
test('a combo is not guaranteed: blocking in the gap after the stun stops the second punch',()=>{
 const {g,b}=duel();
 g.input('a',input({punch:true}),1000);g.tick(1/60,1000);
 assert.equal(b.health,92);
 hold(g,.5,1000,{punch:true,right:true},{block:true});
 assert.equal(g.state.hit?.blocked,true);assert.equal(b.health,90);assert.equal(b.combo,0);
});
test('a fighter floored by the other blow of the same instant loses his own',()=>{
 const {g,a,b}=duel();
 b.combo=2;b.comboAt=(g as unknown as {clock:number}).clock;
 g.input('a',input({punch:true}),1000);g.input('b',input({punch:true}),1000);g.tick(1/60,1000);
 assert.ok((b.knock??0)>0);assert.equal(a.health,100);
});
