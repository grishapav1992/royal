/** Counts the pictures the opening of the game asks for, so the loading card can show real progress. */
export class LoadTracker {
  private urls=new Set<string>();private finished=new Set<string>();
  constructor(private changed:()=>void){}
  get total(){return this.urls.size;}
  get done(){return this.finished.size;}
  begin(url:string){if(this.urls.has(url))return;this.urls.add(url);this.changed();}
  end(url:string){if(this.finished.has(url))return;this.finished.add(url);this.changed();}
}
let current:LoadTracker|undefined;
export const activeTracker=()=>current;
/** Every picture of the opening is requested synchronously, so the scoped tracker sees the complete list. */
export function trackLoads<T>(tracker:LoadTracker,start:()=>Promise<T>):Promise<T>{const previous=current;current=tracker;try{return start();}finally{current=previous;}}
