import {SlotAssets,type SlotAssetState} from '../../src/ui/slotKit/SlotAssets';
import {SlotCascadeBoard,type SlotCascadeCallbacks} from '../../src/ui/slotKit/SlotCascadeBoard';
import {nitroSymbolName} from '../../src/ui/NitroArtwork';
import {NITRO_ASSETS} from '../../src/ui/NitroRunAssets';

/** Module-owned symbol atlas: each regular symbol has its own accent colour. */
export const NITRO_PALETTE_ASSETS={...NITRO_ASSETS,symbols:'/assets/nitro-run/v2/symbols.webp'} as const;
// Crops hold exactly one symbol each: the atlas places neighbours edge to edge.
const crops=[[25,20,380,398],[430,30,400,390],[851,30,409,380],[18,430,402,388],[402,500,440,275],[842,505,418,265],[20,818,393,407],[413,825,444,398],[858,813,402,430]];
// The turbine outlet and the blue coupe's rear overlap in x, so these two clips step around each other.
const outlines:Record<number,string>={3:'18,430 420,430 420,640 401,640 401,818 18,818',4:'421,500 842,500 842,775 402,775 402,640 421,640'};
let next=0;
export function nitroSymbol(symbol:number){
 const index=crops[symbol]?symbol:0,[x,y,w,h]=crops[index],id=`nr-crop-${next++}`;
 return `<svg class="cc-symbol nr-symbol" data-nr-symbol="${index}" viewBox="${x} ${y} ${w} ${h}" preserveAspectRatio="xMidYMid meet" aria-hidden="true"><defs><clipPath id="${id}">${outlines[index]?`<polygon points="${outlines[index]}"/>`:`<rect x="${x}" y="${y}" width="${w}" height="${h}"/>`}</clipPath></defs><image href="${NITRO_PALETTE_ASSETS.symbols}" width="1280" height="1280" clip-path="url(#${id})"/></svg>`;
}
export class NitroPaletteAssets extends SlotAssets<keyof typeof NITRO_PALETTE_ASSETS>{
 constructor(changed:(state:SlotAssetState)=>void){super(NITRO_PALETTE_ASSETS,changed);}
}
export class NitroPaletteBoard extends SlotCascadeBoard {
 constructor(host:HTMLElement,callbacks:SlotCascadeCallbacks){super(host,callbacks,{symbol:nitroSymbol,name:nitroSymbolName,preview:Array.from({length:30},(_,i)=>(i+2*Math.floor(i/6))%6),strip:column=>[column%6,3,1,6,4,2,5,7,8]});}
}
