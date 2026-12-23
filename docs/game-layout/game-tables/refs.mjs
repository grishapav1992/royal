import sharp from 'sharp';
const f='../floor.png',cut=(n,l,t,w,h,W)=>sharp(f).extract({left:l,top:t,width:w,height:h}).resize({width:W,kernel:'lanczos3'}).png().toFile('src/'+n+'.png');
await cut('style-hall',1270,835,660,190,1320);
await cut('pool-now',112,525,235,155,940);await cut('hockey-now',1243,550,124,132,744);await cut('chess-now',1862,1072,208,82,1040);
const cell=async(id,c)=>sharp(`../../../../public/assets/floor-life/npc/${id}-v1.png`).extract({left:c*192,top:0,width:192,height:192}).resize(576,576).png().toBuffer();
await sharp({create:{width:1152,height:576,channels:4,background:{r:255,g:255,b:255,alpha:1}}}).composite([{input:await cell('hostess',0),left:0,top:0},{input:await cell('waiter',0),left:576,top:0}]).png().toFile('src/style-people.png');
