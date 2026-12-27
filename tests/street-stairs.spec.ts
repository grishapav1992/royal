import { test, expect } from '@playwright/test';

const probe = `<!doctype html><html><body><script type="module">
import * as Phaser from '/node_modules/phaser/dist/phaser.esm.js';
import {StreetRoofStairs} from '/src/game/RooftopRenderer.ts';
import {StreetView} from '/src/game/streetView.ts';
class Probe extends Phaser.Scene {
  create(){
    const view=new StreetView();view.side='rear';
    const before=this.children.list.length,stairs=new StreetRoofStairs(this,()=>{});
    stairs.update(false,view);
    window.probe={scene:this,stairs,view,pieces:()=>this.children.list.slice(before).filter(o=>o.type==='Image')};
  }
}
new Phaser.Game({type:Phaser.WEBGL,width:400,height:300,scene:Probe,audio:{noAudio:true},banner:false});
</script></body></html>`;

test('the fire escape is shown from a few ready pictures, each painted whole', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/__street-stairs', route => route.fulfill({ contentType: 'text/html', body: probe }));
  await page.goto('/__street-stairs');
  await page.waitForFunction(() => Boolean((window as any).probe));
  const result = await page.evaluate(() => {
    const { scene, stairs, view, pieces } = (window as any).probe;
    const painted = [...new Set<string>(pieces().map((p: any) => p.texture.key))].map(key => {
      const canvas = scene.textures.get(key).getSourceImage() as HTMLCanvasElement, { width, height } = canvas;
      const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
      let left = width, right = 0, top = height, bottom = 0;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (pixels[(y * width + x) * 4 + 3]! > 40) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
      return { key, margins: [left, top, width - 1 - right, height - 1 - bottom] };
    });
    const shown = pieces().filter((p: any) => p.visible).length, count = pieces().length;
    stairs.update(true, view);
    return { painted, shown, count, overview: pieces().filter((p: any) => p.visible).length };
  });
  expect(result.count).toBeGreaterThan(15);
  expect(result.painted.length, 'repeated flights share a picture').toBeLessThan(8);
  for (const { key, margins } of result.painted) for (const margin of margins) {
    expect(margin, `${key} is not cut off`).toBeGreaterThan(0);
    expect(margin, `${key} fills its picture`).toBeLessThan(40);
  }
  expect(result.shown).toBe(result.count);
  expect(result.overview, 'the map draws its own plan').toBe(0);
  expect(errors).toEqual([]);
});
