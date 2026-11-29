export const LAST_CALL_GAME = 'studio-last-call-97';
export const LAST_CALL_HEADER = 'X-Royal-Last-Call-Rules';
export const DRIVE = 'last-call-drive';
export const COUPE = 5, PHONE = 6;
// Row-major field, one row per column in each route.
export const ROUTES = ['00000','11111','22222','01210','21012','00122','22100','10001','12221','01110'];
export const AWARDS = [[2,6,24],[2,7,28],[3,9,36],[4,12,48],[6,18,72],[10,30,120]];
export const WEIGHTS = [20,20,18,16,14,8,4];
export type LastCallRound = {version:1; boards:number[][]};
export function symbolAt(ticket:number) {
  if (!Number.isInteger(ticket) || ticket < 0 || ticket >= 100) throw Error('Некорректный билет');
  for (let i=0;i<WEIGHTS.length;i++) { ticket-=WEIGHTS[i]; if(ticket<0)return i; }
  throw Error('Некорректные веса');
}
export function wins(board:number[], bonus:boolean) {
  return ROUTES.flatMap((route,line)=>{
    const cells=Array.from(route,(row,col)=>Number(row)*5+col);
    let points=0, count=0;
    AWARDS.forEach((awards,symbol)=>{
      let n=0;
      while(n<5 && (board[cells[n]]===symbol || bonus && board[cells[n]]===COUPE)) n++;
      if(n>=3 && awards[n-3]>points){points=awards[n-3];count=n;}
    });
    return points?[{line,cells:cells.slice(0,count),points}]:[];
  });
}
export const hasCall=(board:number[])=>board.filter(s=>s===PHONE).length>=3;
export const driving=(round:LastCallRound)=>round.boards.length<4 && hasCall(round.boards[0]);
export function validLastCall(value:unknown):value is LastCallRound {
  const r=value as LastCallRound|undefined;
  return !!r && r.version===1 && Array.isArray(r.boards) && r.boards.length>=1 && r.boards.length<=4 && r.boards.every((b,i)=>Array.isArray(b)&&b.length===15 && Array.from(b).every((s,j)=>Number.isInteger(s)&&s>=0&&s<=6&&(i<2||r.boards[i-1][j]!==COUPE||s===COUPE))) && (r.boards.length===1||hasCall(r.boards[0]));
}
// Each point pays 4.2946 times one tenth of the stake, accumulated for the complete round.
export function awardNumerator(round:LastCallRound, stake:string) {
  if(!validLastCall(round))throw Error('Некорректная история маршрута');
  return BigInt(stake)*42946n*BigInt(round.boards.reduce((sum,b,i)=>sum+wins(b,i>0).reduce((n,w)=>n+w.points,0),0));
}
export const AWARD_DENOMINATOR=100000n;
export function nextBoard(previous:LastCallRound|undefined,draw:(n:number)=>number):LastCallRound {
  if(previous && (!validLastCall(previous)||!driving(previous)))throw Error('Маршрут завершён');
  const boards=previous?.boards??[], held=boards.length>=2?boards.at(-1):undefined;
  return {version:1,boards:[...boards,Array.from({length:15},(_,i)=>held?.[i]===COUPE?COUPE:symbolAt(draw(100)))]};
}
