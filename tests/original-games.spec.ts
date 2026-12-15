import {test, expect} from '@playwright/test';
import {dropOnce, openPlinko} from './plinko-host';

for(const fault of ['stopped frames','canvas failure','early timestamp'] as const) {
  test('Plinko retains the confirmed pocket and one debit with '+fault, async ({page})=>{
    const errors:string[]=[];
    page.on('pageerror',error=>errors.push(error.message));
    const initial=await openPlinko(page);
    await page.evaluate(mode=>{
      if(mode==='stopped frames') window.requestAnimationFrame=()=>0;
      if(mode==='early timestamp') {
        window.requestAnimationFrame=callback=>window.setTimeout(()=>callback(performance.now()-100),16);
        window.cancelAnimationFrame=window.clearTimeout;
      }
      if(mode==='canvas failure'){
        const arc=CanvasRenderingContext2D.prototype.arc;
        CanvasRenderingContext2D.prototype.arc=function(...args: Parameters<typeof arc>){
          if(this.canvas.closest('.vp-board')){
            CanvasRenderingContext2D.prototype.arc=arc;
            throw new Error('Injected crystal frame failure');
          }
          return arc.apply(this,args);
        };
      }
    },fault);
    await dropOnce(page,initial);
    if(fault==='canvas failure')await expect(page.locator('.vp-board canvas')).toHaveAttribute('data-render-error','true');
    expect(errors).toEqual([]);
  });
}
