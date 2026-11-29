import assert from 'node:assert/strict';
import test from 'node:test';
import {nextBoard,validLastCall,driving,wins,ROUTES} from '../src/shared/lastCall97';

const drawn=(tickets:number[])=>()=>{const ticket=tickets.shift();assert.notEqual(ticket,undefined);return ticket!;};
test('два таксофона не открывают маршрут; три дают ровно три перегона',()=>{
 const two=nextBoard(undefined,drawn([99,99,...Array(13).fill(0)]));assert(!driving(two));
 const base=nextBoard(undefined,drawn([99,99,99,...Array(12).fill(88)]));assert(driving(base));
 const first=nextBoard(base,drawn([88,...Array(14).fill(99)]));assert.equal(first.boards[1].filter(s=>s===5).length,1);
 const second=nextBoard(first,drawn(Array(14).fill(0)));assert.equal(second.boards[2][0],5);
 const third=nextBoard(second,drawn(Array(14).fill(99)));assert(!driving(third));assert.throws(()=>nextBoard(third,()=>0));
 const bad=structuredClone(third);bad.boards[2][0]=1;assert(!validLastCall(bad));
});
test('линии уникальны, оплачивается старшая комбинация, купе не заменяет таксофон',()=>{
 assert.equal(new Set(ROUTES).size,10);const board=Array(15).fill(6);board.splice(0,5,5,5,0,0,6);
 assert.deepEqual(wins(board,false),[]);assert.deepEqual(wins(board,true).find(w=>w.line===0),{line:0,cells:[0,1,2,3],points:6});assert.deepEqual(wins(Array(15).fill(6),true),[]);
});
