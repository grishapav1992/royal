import {type GameModuleV1} from '../../src/modules/GameHostContract';
import {GalacticReactorUI} from './GalacticReactorUI';
import {StarSpinLoader,STARTUP_IMAGES} from './StarSpinLoader';
import './reactor.css';
export const gameId='studio-wild-nudge';
export const apiVersion=1;
export const rulesVersion=2;
export const progressVersion=1;
export const mount:GameModuleV1['mount']=(host,context)=>{
 let game=new GalacticReactorUI(host),loader:StarSpinLoader|undefined,paused=false,disposed=false,fresh=0,kept:HTMLImageElement[]=[];
 context?.setTitle?.(game.title);
 const background='/assets/wild-nudge/background.webp';
 const open=()=>{
  const root=host.querySelector<HTMLElement>('.gn')!;
  // The stylesheet keeps a background that failed, so a recovered game asks for it under a fresh address and waits for it.
  const scene=fresh?background+'?fresh='+fresh:background;
  loader=new StarSpinLoader(root,recovered=>{
   if(disposed)return;kept=loader!.pictures();
   // Pictures shown before the retry keep their failed copy: a fresh game reads every picture from the cache.
   if(recovered){fresh++;game.destroy();game=new GalacticReactorUI(host);if(paused)game.pause();open();return;}
   // The game asked for its pictures alongside the loader; one of its own requests may have failed on its own.
   const bg=root.querySelector<HTMLElement>('.gn-bg');if(bg)bg.style.backgroundImage=`url('${scene}')`;
   root.querySelectorAll('img').forEach(image=>{const source=image.getAttribute('src');if(source&&image.complete&&!image.naturalWidth){image.removeAttribute('src');image.setAttribute('src',source);}});
   game.picturesReady();
  },fresh?STARTUP_IMAGES.map(url=>url===background?scene:url):STARTUP_IMAGES);
  void loader.load();
 };
 open();
 return {
  getState:()=>game.getState(),
  pause(){paused=true;game.pause();},
  resume(){paused=false;game.resume();},
  destroy(){disposed=true;loader?.destroy();game.destroy();kept=[];},
 };
};
