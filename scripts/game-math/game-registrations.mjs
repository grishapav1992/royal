import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import ts from 'typescript';

// A new wagered game writes its own branches into files that every other proof lists. A registration record keeps
// exactly what one game wrote there. The gate removes that part, must get the previous file byte for byte, and proves
// on the syntax tree that the part cannot run for another game. Then the proofs of the other games stay valid for the
// file they were made with. No proof and no hash is ever edited, and any other change still needs a recomputation.
export const REGISTRATIONS='docs/game-math/registrations';
export const canonical=value=>value.toString('utf8').replace(/\r\n/g,'\n');
const digest=text=>createHash('sha256').update(text).digest('hex');
const K=ts.SyntaxKind;

/** Line edits that turn `after` back into `before`: [first line, number of lines, previous lines]. */
export function reverseEdits(before,after){
 const b=before.split('\n'),a=after.split('\n');let head=0,tail=0;
 while(head<b.length&&head<a.length&&b[head]===a[head])head++;
 while(tail<b.length-head&&tail<a.length-head&&b[b.length-1-tail]===a[a.length-1-tail])tail++;
 const x=b.slice(head,b.length-tail),y=a.slice(head,a.length-tail),w=y.length+1,length=new Uint32Array((x.length+1)*w);
 for(let i=x.length-1;i>=0;i--)for(let j=y.length-1;j>=0;j--)length[i*w+j]=x[i]===y[j]?length[(i+1)*w+j+1]+1:Math.max(length[(i+1)*w+j],length[i*w+j+1]);
 const edits=[];let i=0,j=0,open;
 while(i<x.length||j<y.length){
  if(i<x.length&&j<y.length&&x[i]===y[j]){i++;j++;open=undefined;continue;}
  if(!open)edits.push(open=[head+j,0,[]]);
  if(j<y.length&&(i===x.length||length[i*w+j+1]>=length[(i+1)*w+j])){open[1]++;j++;}else open[2].push(x[i++]);
 }
 return edits;
}
export function applyEdits(after,edits){
 const lines=after.split('\n');let last=lines.length+1;
 for(const [at,count,previous] of [...edits].reverse()){
  assert(Number.isInteger(at)&&Number.isInteger(count)&&at>=0&&count>=0&&at+count<=lines.length&&at+count<=last&&Array.isArray(previous),'Damaged registration edits');
  lines.splice(at,count,...previous);last=at;
 }
 return lines.join('\n');
}

// Types and comments do not run, so both sides are compared as plain JavaScript.
function parse(name,text){
 assert(/\.(?:ts|mjs|js)$/.test(name),'Only code files can be registered: '+name);
 const options={target:ts.ScriptTarget.ESNext,module:ts.ModuleKind.ESNext,removeComments:true,verbatimModuleSyntax:false,isolatedModules:true};
 const source=/\.ts$/.test(name)?ts.transpileModule(text,{fileName:name,compilerOptions:options}).outputText:text;
 const file=ts.createSourceFile(name+'.js',source,ts.ScriptTarget.ESNext,true,ts.ScriptKind.JS);
 assert.equal(file.parseDiagnostics.length,0,'Unreadable source: '+name);
 return file;
}
/** Every identifier and plain string of a source. */
export function sourceWords(name,text){
 const words=new Set(),visit=node=>{if(ts.isIdentifier(node)||ts.isPrivateIdentifier(node)||ts.isStringLiteralLike(node))words.add(node.text);ts.forEachChild(node,visit);};
 visit(parse(name,text));return words;
}
const bare=node=>{while(node&&ts.isParenthesizedExpression(node))node=node.expression;return node;};
const operator=(node,kind)=>ts.isBinaryExpression(node)&&node.operatorToken.kind===kind;
const pure=node=>{let ok=true;const visit=n=>{if(ts.isCallExpression(n)||ts.isNewExpression(n)||ts.isAwaitExpression(n)||ts.isTaggedTemplateExpression(n)||ts.isDeleteExpression(n)||ts.isYieldExpression(n)
  ||ts.isBinaryExpression(n)&&n.operatorToken.kind>=K.FirstAssignment&&n.operatorToken.kind<=K.LastAssignment
  ||(ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&[K.PlusPlusToken,K.MinusMinusToken].includes(n.operator))ok=false;else ts.forEachChild(n,visit);};visit(node);return ok;};
const functionLike=node=>ts.isArrowFunction(node)||ts.isFunctionExpression(node);
const calleeName=node=>{const e=bare(node.expression);return ts.isPropertyAccessExpression(e)?e.name.text:ts.isIdentifier(e)?e.text:null;};
function functionName(node){
 if(node.name&&ts.isIdentifier(node.name))return node.name.text;
 const parent=node.parent;return parent&&(ts.isVariableDeclaration(parent)||ts.isPropertyDeclaration(parent)||ts.isPropertyAssignment(parent))&&ts.isIdentifier(parent.name)?parent.name.text:null;
}

/**
 * Proves that two versions of a file behave the same for every game except one. `own.names` are the names the change
 * brings, `own.identity` the values that only this game has: its id, constants equal to it and its policy kind.
 * `own.strings` are constants of the game with any text value: they may name a new table key, never a condition.
 * Only the identity makes a condition: a rules version or a mode of the new game may well equal that of another one.
 * `client` files only check replies: they never compute money, so the new game may add its own reply check there.
 * Returns the places where parameters and arguments were inserted; checkPositions() compares them across files.
 */
export function compareSources(name,before,after,{names,identity,strings=new Set()}){
 const left=parse(name,before),right=parse(name,after),client=/^src\/wallet\//.test(name),own=text=>names.has(text)||identity.has(text)||strings.has(text);
 const known={[0]:sourceWords(name,before),[1]:sourceWords(name,after)};
 const inserted={parameters:[],arguments:[],methods:[]};
 let failure;
 const refuse=(node,reason)=>{
  const file=node.getSourceFile(),place=node.getText(file).replace(/\s+/g,' ').slice(0,160);
  if(!failure||node.pos>=failure.pos)failure={pos:node.pos,text:reason+': '+place};return false;
 };
 const ownValue=node=>{node=bare(node);return (ts.isIdentifier(node)||ts.isStringLiteralLike(node))&&identity.has(node.text);};
 // game === NEW_GAME, where the other side is a plain value of the caller.
 const compares=node=>{const [a,b]=[bare(node.left),bare(node.right)],value=ownValue(a)?b:ownValue(b)?a:null;return !!value&&(ts.isIdentifier(value)||ts.isPropertyAccessExpression(value))&&!mentions(value)&&safe(value);};
 const mentions=node=>{let found=false;const visit=n=>{if((ts.isIdentifier(n)||ts.isStringLiteralLike(n))&&own(n.text))found=true;else if(!found)ts.forEachChild(n,visit);};visit(node);return found;};
 // Code that every game evaluates may neither act nor fail: a field of the new game is missing in the others.
 const safe=node=>{let ok=pure(node);const visit=n=>{if((ts.isPropertyAccessExpression(n)||ts.isElementAccessExpression(n))&&!n.questionDotToken&&mentions(n.expression))ok=false;if(!functionLike(n))ts.forEachChild(n,visit);};visit(node);return ok;};
 // const thunder = gameId === THUNDER_GAME: such a name is a guard wherever it is used.
 const flags=new Set(),values=new Set();
 for(const file of [left,right]){const visit=n=>{
  if((ts.isVariableDeclaration(n)||ts.isParameter(n)||ts.isBindingElement(n))&&ts.isIdentifier(n.name)&&own(n.name.text))
   (ts.isVariableDeclaration(n)&&n.initializer&&n.parent.flags&ts.NodeFlags.Const&&onlyOwn(n.initializer)?flags:values).add(n.name.text);
  ts.forEachChild(n,visit);};visit(file);}
 for(const text of values)flags.delete(text);
 // True only in the new game. Everything evaluated before the deciding part must be free of side effects.
 function onlyOwn(node){
  node=bare(node);
  if(ts.isIdentifier(node))return flags.has(node.text);
  if(operator(node,K.EqualsEqualsEqualsToken))return compares(node);
  // A reply that carries the field of the new game under another game is refused by the client.
  if(client&&operator(node,K.ExclamationEqualsEqualsToken)){const [value,none]=[bare(node.left),bare(node.right)];return ts.isPropertyAccessExpression(value)&&own(value.name.text)&&none.getText()==='undefined'&&safe(value);}
  if(operator(node,K.AmpersandAmpersandToken))return onlyOwn(node.left)||safe(node.left)&&onlyOwn(node.right);
  if(operator(node,K.BarBarToken))return onlyOwn(node.left)&&onlyOwn(node.right);
  if(ts.isPrefixUnaryExpression(node)&&node.operator===K.ExclamationToken)return exceptOwn(node.operand);
  return false;
 }
 // True in every other game.
 function exceptOwn(node){
  node=bare(node);
  if(operator(node,K.ExclamationEqualsEqualsToken))return compares(node);
  if(operator(node,K.BarBarToken))return exceptOwn(node.left)||safe(node.left)&&exceptOwn(node.right);
  if(operator(node,K.AmpersandAmpersandToken))return exceptOwn(node.left)&&exceptOwn(node.right);
  if(ts.isPrefixUnaryExpression(node)&&node.operator===K.ExclamationToken)return onlyOwn(node.operand);
  return false;
 }
 const ownCheck=node=>{node=bare(node);return client&&ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&own(node.expression.text);};
 // a && b returns a value, not only a truth: a dropped right side must not turn an amount into `true`.
 const yesNo=node=>{
  node=bare(node);
  if(ts.isBinaryExpression(node)){const kind=node.operatorToken.kind;return kind===K.AmpersandAmpersandToken||kind===K.BarBarToken?yesNo(node.left)&&yesNo(node.right)
   :[K.EqualsEqualsEqualsToken,K.ExclamationEqualsEqualsToken,K.EqualsEqualsToken,K.ExclamationEqualsToken,K.LessThanToken,K.LessThanEqualsToken,K.GreaterThanToken,K.GreaterThanEqualsToken,K.InKeyword,K.InstanceOfKeyword].includes(kind);}
  if(ts.isPrefixUnaryExpression(node))return node.operator===K.ExclamationToken;
  if(ts.isCallExpression(node))return /^(?:has|includes|some|every|startsWith|endsWith|test|isArray|isInteger|isSafeInteger|isFinite)$|^(?:is|valid|supports|uses)[A-Z]/.test(calleeName(node)??'');
  return node.kind===K.TrueKeyword||node.kind===K.FalseKeyword;
 };
 function condition(node){
  let child=node,parent=node.parent;
  while(parent&&(ts.isParenthesizedExpression(parent)||operator(parent,K.AmpersandAmpersandToken)||operator(parent,K.BarBarToken))){child=parent;parent=parent.parent;}
  if(!parent)return false;
  if(ts.isPrefixUnaryExpression(parent))return parent.operator===K.ExclamationToken;
  if(ts.isIfStatement(parent)||ts.isWhileStatement(parent)||ts.isDoStatement(parent))return parent.expression===child;
  if(ts.isConditionalExpression(parent)||ts.isForStatement(parent))return parent.condition===child;
  return ts.isArrowFunction(parent)&&parent.body===child&&ts.isCallExpression(parent.parent)&&['filter','some','every','find','findIndex'].includes(calleeName(parent.parent));
 }
 const droppable=(whole,kept)=>condition(whole)||yesNo(kept);
 // Names shared by every call of the file. A branch of the new game may read them but not change them.
 const shared=[left,right].map(file=>{const set=new Set();for(const statement of file.statements)if(ts.isVariableStatement(statement))for(const d of statement.declarationList.declarations)if(ts.isIdentifier(d.name)&&!own(d.name.text))set.add(d.name.text);return set;});
 const CHANGES=new Set(['sort','reverse','push','pop','shift','unshift','splice','fill','copyWithin','set','add','delete','clear']);
 // The body of a branch runs in the new game only, but it must not end a loop over all games or change shared values.
 function contained(node,side){
  let bad;const root=n=>{n=bare(n);while(ts.isPropertyAccessExpression(n)||ts.isElementAccessExpression(n))n=bare(n.expression);return ts.isIdentifier(n)?n.text:null;};
  const loop=n=>ts.isForStatement(n)||ts.isForOfStatement(n)||ts.isForInStatement(n)||ts.isWhileStatement(n)||ts.isDoStatement(n);
  let outer=node.parent,inLoop=false;while(outer&&!ts.isFunctionLike(outer)&&!inLoop){inLoop=loop(outer);outer=outer.parent;}
  if(ts.isFunctionLike(node))inLoop=false;
  const visit=(n,free,nested)=>{
   if(ts.isVariableDeclarationList(n)&&!(n.flags&ts.NodeFlags.BlockScoped))bad??=n;
   if(inLoop&&!free&&(ts.isReturnStatement(n)||ts.isBreakStatement(n)&&!nested))bad??=n;
   const target=ts.isBinaryExpression(n)&&n.operatorToken.kind>=K.FirstAssignment&&n.operatorToken.kind<=K.LastAssignment?n.left:(ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&[K.PlusPlusToken,K.MinusMinusToken].includes(n.operator)?n.operand
    :ts.isDeleteExpression(n)?n.expression:ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&CHANGES.has(n.expression.name.text)?n.expression.expression:null;
   if(target&&shared[side].has(root(target)))bad??=n;
   ts.forEachChild(n,child=>visit(child,free||ts.isFunctionLike(n),nested||loop(n)||ts.isSwitchStatement(n)));
  };
  visit(node,false,false);return !bad||refuse(bad,'The branch of the new game changes what other games see');
 }
 const ends=statements=>{const last=statements.at(-1);return !!last&&(ts.isReturnStatement(last)||ts.isThrowStatement(last)||ts.isBreakStatement(last)||ts.isContinueStatement(last)||ts.isBlock(last)&&ends(last.statements));};
 const ownKey=node=>node&&(ts.isComputedPropertyName(node)?ownValue(node.expression)||ts.isIdentifier(node.expression)&&strings.has(node.expression.text):(ts.isIdentifier(node)||ts.isStringLiteralLike(node))&&own(node.text));
 // A value that every game evaluates: nothing is drawn, written or read from a missing field.
 const harmless=node=>{
  if(!node)return true;node=bare(node);
  if(functionLike(node)||ts.isLiteralExpression(node)||onlyOwn(node))return true;
  if(ts.isCallExpression(node))return ts.isIdentifier(node.expression)&&node.expression.text==='translateText'&&node.arguments.every(ts.isStringLiteralLike);
  // req.get(NEW_CLIENT_HEADER) === '1'
  if(operator(node,K.EqualsEqualsEqualsToken)&&ts.isStringLiteralLike(bare(node.right))){const call=bare(node.left);if(ts.isCallExpression(call)&&call.expression.getText()==='req.get'&&call.arguments.length===1&&ts.isIdentifier(call.arguments[0])&&strings.has(call.arguments[0].text))return true;}
  return safe(node);
 };
 // A list entry that only the new game has. `side` tells which version holds it.
 function extra(node,side,index,list){
  const unused=text=>!known[1-side].has(text);
  if(ts.isEmptyStatement(node))return true;
  // An import may not take over a name that the other version already uses.
  if(ts.isImportSpecifier(node))return unused(node.name.text)||refuse(node,'The import replaces an existing name');
  if(ts.isImportDeclaration(node)){
   const clause=node.importClause,bound=clause?.namedBindings,locals=[clause?.name,...(bound?ts.isNamespaceImport(bound)?[bound.name]:bound.elements.map(e=>e.name):[])].filter(Boolean);
   return locals.length>0&&locals.every(local=>unused(local.text))||refuse(node,'The import replaces an existing name or only runs a module');
  }
  if(ts.isIfStatement(node))return (!node.elseStatement&&onlyOwn(node.expression)||refuse(node,'The branch is not limited to the new game'))&&contained(node.thenStatement,side);
  if(ts.isFunctionDeclaration(node))return (!!node.name&&unused(node.name.text)||refuse(node,'The function replaces an existing name'))&&contained(node,side);
  if(ts.isMethodDeclaration(node)||ts.isPropertyDeclaration(node))
   return (ts.isIdentifier(node.name)&&names.has(node.name.text)&&(!ts.isPropertyDeclaration(node)||harmless(node.initializer))||refuse(node,'The class member does not belong to the new game'))&&contained(node,side);
  if(ts.isVariableStatement(node))return !!(node.declarationList.flags&ts.NodeFlags.Const)&&node.declarationList.declarations.every(d=>extra(d,side))||refuse(node,'The value is not limited to the new game');
  if(ts.isVariableDeclaration(node))return ts.isIdentifier(node.name)&&unused(node.name.text)&&harmless(node.initializer)||refuse(node,'The value is not limited to the new game');
  if(ts.isExportSpecifier(node))return own(node.name.text)||refuse(node,'The export does not belong to the new game');
  if(ts.isPropertyAssignment(node)||ts.isShorthandPropertyAssignment(node))return ownKey(node.name)&&(ts.isShorthandPropertyAssignment(node)||harmless(node.initializer))||refuse(node,'The entry does not belong to the new game or runs shared code');
  if(ts.isCaseClause(node))return ownValue(node.expression)&&(!node.statements.length||ends(node.statements))&&(!index||ends(list[index-1].statements))&&node.statements.every(part=>contained(part,side))||refuse(node,'The case changes how other cases run');
  if(ts.isParameter(node))return ts.isIdentifier(node.name)&&names.has(node.name.text)&&!node.dotDotDotToken&&harmless(node.initializer)||refuse(node,'The parameter does not belong to the new game');
  const parent=node.parent;
  // An entry in the middle would move the others for a reader that counts positions.
  if(ts.isArrayLiteralExpression(parent)){
   let holder=parent.parent;const set=ts.isNewExpression(holder)&&holder.expression.getText()==='Set',lookup=ts.isPropertyAccessExpression(holder)&&['includes','some'].includes(holder.name.text);
   return ownValue(node)&&(index===list.length-1||set||lookup)||refuse(node,'A list may only get the id of the new game, as its last entry');
  }
  if((ts.isCallExpression(parent)||ts.isNewExpression(parent))&&parent.arguments?.includes(node))return mentions(node)&&!functionLike(bare(node))&&!list.slice(0,index).some(ts.isSpreadElement)&&harmless(node)||refuse(node,'The argument does not belong to the new game');
  return refuse(node,'The change is not a registration of the new game');
 }
 // What a node is for every other game: the new game's condition is removed around it.
 function unwrap(node){
  if(ts.isConditionalExpression(node))return onlyOwn(node.condition)?node.whenFalse:exceptOwn(node.condition)?node.whenTrue:undefined;
  if(ts.isIfStatement(node))return node.elseStatement&&onlyOwn(node.expression)?node.elseStatement:undefined;
  if(operator(node,K.BarBarToken))return onlyOwn(node.left)?node.right:onlyOwn(node.right)&&droppable(node,node.left)?node.left:undefined;
  if(operator(node,K.AmpersandAmpersandToken))return exceptOwn(node.left)?node.right:ownCheck(node.right)||exceptOwn(node.right)&&droppable(node,node.left)?node.left:undefined;
  if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.name.text==='filter'&&node.arguments.length===1){
   const test=bare(node.arguments[0]);if(ts.isArrowFunction(test)&&!ts.isBlock(test.body)&&exceptOwn(test.body))return node.expression.expression;
  }
 }
 // Which optional parts a node has: for(a;;) and for(;a;) must not look the same.
 const shape=node=>Object.keys(node).filter(key=>key!=='parent'&&key!=='jsDoc'&&node[key]&&(typeof node[key].kind==='number'||Array.isArray(node[key])&&typeof node[key].pos==='number')).sort().join();
 const parts=node=>{const list=[];ts.forEachChild(node,child=>{list.push([child]);},children=>{list.push(children);});return list;};
 function note(b,a,positions){
  if(!positions.length)return;
  const target=ts.isCallExpression(a)||ts.isNewExpression(a)?[inserted.arguments,calleeName(a)]:functionLike(a)||ts.isFunctionDeclaration(a)||ts.isMethodDeclaration(a)?[inserted.parameters,functionName(a)]:null;
  if(target)target[0].push({name:target[1],positions,file:name});
 }
 function lists(b,a,bOwner,aOwner){
  let i=0,j=0;const positions=[],sites=[inserted.parameters.length,inserted.arguments.length];
  while(i<b.length||j<a.length){
   const mark=[inserted.parameters.length,inserted.arguments.length],before=failure;
   if(i<b.length&&j<a.length&&same(b[i],a[j])){i++;j++;failure=before;continue;}
   inserted.parameters.length=mark[0];inserted.arguments.length=mark[1];
   if(j<a.length&&extra(a[j],1,j,a)){if(ts.isParameter(a[j])||aOwner.arguments===a)positions.push(j);j++;failure=before;continue;}
   if(i<b.length&&extra(b[i],0,i,b)){if(ts.isParameter(b[i])||bOwner.arguments===b)return refuse(b[i],'Removing a parameter or an argument needs a recomputation');i++;failure=before;continue;}
   inserted.parameters.length=sites[0];inserted.arguments.length=sites[1];return false;
  }
  // A new parameter comes last, so calls that do not pass it keep their meaning.
  if(positions.length&&aOwner.parameters===a&&positions[0]!==b.length)return refuse(a[positions[0]],'A new parameter must be the last one');
  note(bOwner,aOwner,positions);return true;
 }
 function plain(b,a){
  if(b.kind!==a.kind)return false;
  if(ts.isBinaryExpression(b)&&b.operatorToken.kind!==a.operatorToken.kind)return false;
  if((ts.isPrefixUnaryExpression(b)||ts.isPostfixUnaryExpression(b))&&b.operator!==a.operator)return false;
  if(ts.isVariableDeclarationList(b)&&(b.flags&ts.NodeFlags.BlockScoped)!==(a.flags&ts.NodeFlags.BlockScoped))return false;
  const x=parts(b),y=parts(a);
  if(!x.length&&!y.length)return b.getText(left)===a.getText(right);
  if(ts.isTemplateExpression(b)&&b.getText(left)!==a.getText(right))return false;
  if(x.length!==y.length||shape(b)!==shape(a))return false;
  return x.every((group,k)=>lists(group,y[k],b,a));
 }
 function same(b,a){
  // (a?.b).c fails where a?.b.c does not.
  if(ts.isParenthesizedExpression(b)!==ts.isParenthesizedExpression(a)&&(ts.isOptionalChain(bare(b))||ts.isOptionalChain(bare(a))))return refuse(a,'Shared code changed for every game');
  b=bare(b);a=bare(a);
  const mark=[inserted.parameters.length,inserted.arguments.length];
  if(plain(b,a))return true;
  inserted.parameters.length=mark[0];inserted.arguments.length=mark[1];
  const smaller=unwrap(a);if(smaller&&same(b,smaller))return true;
  const previous=unwrap(b);if(previous&&same(previous,a))return true;
  return b.kind===a.kind&&parts(a).length?false:refuse(a,'Shared code changed for every game');
 }
 if(!same(left,right))throw Error(name+': '+(failure?.text??'shared code changed for every game')+'. This is a change of the common mathematics: recompute the proofs of every game');
 const methods=node=>{if(ts.isMethodDeclaration(node)&&ts.isIdentifier(node.name))inserted.methods.push({name:node.name.text,file:name});ts.forEachChild(node,methods);};methods(right);
 return inserted;
}
/** An inserted argument must reach the inserted parameter, otherwise the arguments of other games would shift. */
export function checkPositions(results){
 const parameters=new Map();
 for(const {name,positions,file} of results.flatMap(r=>r.parameters)){
  const text=positions.join();assert(name&&(!parameters.has(name)||parameters.get(name)===text),file+': unclear new parameter of '+(name??'a function')+': recompute the proofs of every game');parameters.set(name,text);
 }
 const declared=results.flatMap(r=>r.methods),changed=results.flatMap(r=>r.parameters);
 for(const {name,positions,file} of results.flatMap(r=>r.arguments)){
  assert(declared.filter(m=>m.name===name).length<=Math.max(1,changed.filter(m=>m.name===name).length),file+': '+name+' names several methods and only one has the new parameter: recompute the proofs of every game');
  assert(name&&parameters.get(name)===positions.join(),file+': the new argument of '+(name??'a call')+' does not match its new parameter: recompute the proofs of every game');
 }
}

const HASH=/^[a-f0-9]{64}$/;
export async function readRegistrations(root){
 const directory=resolve(root,REGISTRATIONS),files=(await readdir(directory).catch(error=>{if(error.code==='ENOENT')return [];throw error;})).filter(name=>/^[a-z\d-]+-\d{2}\.json$/.test(name)).sort();
 return Promise.all(files.map(async file=>{
  const record=JSON.parse(await readFile(resolve(directory,file),'utf8')),match=/^(.+)-(\d{2})\.json$/.exec(file);
  assert(record.schemaVersion===1&&match[1]===record.game,'Unreadable game registration: '+file);
  assert(Array.isArray(record.names)&&record.names.every(name=>typeof name==='string'&&name),'Damaged names in '+file);
  for(const [name,entry] of Object.entries(record.files))assert(HASH.test(entry.before)&&HASH.test(entry.after)&&entry.before!==entry.after&&Array.isArray(entry.edits),'Damaged entry '+name+' in '+file);
  return {...record,file,number:Number(match[2])};
 }));
}
/** What identifies a game: read from the policy and from its own sources, never from a record. */
export async function gameIdentity(root,policy,game){
 const entries=(id)=>[policy.profiles?.[id],...Object.values(policy.versionProfiles?.[id]??{}),policy.stakePolicies?.[id]].filter(Boolean),all=new Set([...Object.keys(policy.profiles??{}),...Object.keys(policy.stakePolicies??{})]);
 const files=new Set(entries(game).flatMap(entry=>[...entry.sources]));
 for(const id of all)if(id!==game)for(const entry of entries(id))for(const name of [...entry.sources,entry.qualificationSource])files.delete(name);
 const identity=new Set([game]),strings=new Set(),exported=new Set();
 for(const name of files)if(/\.(?:ts|mjs)$/.test(name)){
  const text=canonical(await readFile(resolve(root,name)).catch(()=>Buffer.from('')));
  for(const match of text.matchAll(/^export\s+(?:async\s+)?(?:const|let|function\*?|class)\s+([\w$]+)/gm))exported.add(match[1]);
  for(const [,constant,,value] of text.matchAll(/^export\s+const\s+([\w$]+)\s*(?::\s*string\s*)?=\s*(['"])([^'"\n]+)\2/gm)){strings.add(constant);if(value===game)identity.add(constant);}
 }
 // The way of calculation counts only while no other game uses it. Games that share it later do not trust the step.
 const kinds=new Set(entries(game).map(entry=>entry.kind).filter(Boolean)),sharing=new Set([...all].filter(id=>id!==game&&entries(id).some(entry=>kinds.has(entry.kind))));
 return {files,identity,strings,exported,kinds,sharing};
}
/** The recorded steps from a file back to its earlier versions, newest first. A step is followed only by exact hash. */
export function registrationSteps(records,name,hash){
 const steps=[],seen=new Set();
 for(let step;!seen.has(hash)&&(seen.add(hash),step=records.find(record=>record.files[name]?.after===hash));hash=step.files[name].before)steps.push(step);
 return steps;
}
/** Verifies every record that still describes the current files and returns the earlier hashes each game may rely on. */
export async function verifiedRegistrations(root,records){
 records??=await readRegistrations(root);
 const accepted=new Map(),results=new Map(),games=new Map();
 if(records.length){const policy=JSON.parse(await readFile(resolve(root,'scripts/game-math/rtp-policy.json'),'utf8'));for(const {game} of records)if(!games.has(game))games.set(game,await gameIdentity(root,policy,game));}
 for(const name of new Set(records.flatMap(record=>Object.keys(record.files)))){
  const current=await readFile(resolve(root,name)).catch(()=>null);if(!current)continue;
  let text=canonical(current);const steps=registrationSteps(records,name,digest(text)),earlier=[];
  for(const record of steps){
   const entry=record.files[name],previous=applyEdits(text,entry.edits);
   assert.equal(digest(previous),entry.before,record.file+': the recorded edits do not restore '+name);
   // A name belongs to the change only when it did not exist before.
   const words=sourceWords(name,previous),game=games.get(record.game),names=new Set(record.names.filter(word=>!words.has(word)));
   const kinds=[...game.kinds].filter(kind=>record.names.includes(kind));
   if(!results.has(record.file))results.set(record.file,[]);
   results.get(record.file).push(compareSources(name,previous,text,{names,identity:new Set([...game.identity,...kinds]),strings:game.strings}));
   earlier.push({game:record.game,hash:entry.before,file:record.file,sharing:kinds.length?game.sharing:new Set()});text=previous;
  }
  if(earlier.length)accepted.set(name,earlier);
 }
 for(const [file,list] of results)try{checkPositions(list);}catch(error){
  // A later change of the common mathematics replaced a part of this record. The rest can no longer be proven alone,
  // so it stops vouching for older proofs. A complete record with such an error is wrong.
  if(list.length===Object.keys(records.find(record=>record.file===file).files).length)throw Error(file+': '+error.message);
  for(const [name,earlier] of accepted){const at=earlier.findIndex(step=>step.file===file);if(at>=0)accepted.set(name,earlier.slice(0,at));}
 }
 return accepted;
}
/** The inputs of a stored proof: a file that differs only by registrations of other games keeps the proven hash. */
export function registeredInputs(gameId,inputs,proof,accepted){
 const sourceHashes={...inputs.sourceHashes};
 for(const name of Object.keys(sourceHashes)){
  const recorded=proof.sourceHashes?.[name];if(!recorded||recorded===sourceHashes[name])continue;
  for(const step of accepted.get(name)??[]){if(step.game===gameId||step.sharing.has(gameId))break;if(step.hash===recorded){sourceHashes[name]=recorded;break;}}
 }
 return {...inputs,sourceHashes};
}
