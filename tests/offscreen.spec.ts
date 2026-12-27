import { test, expect } from '@playwright/test';

const probe = `<!doctype html><html><body><script type="module">
import * as Phaser from '/node_modules/phaser/dist/phaser.esm.js';
import {skipOffscreen} from '/src/game/offscreen.ts';
class Probe extends Phaser.Scene {
  create(){
    const all=(children,camera)=>children.filter(child=>child.willRender(camera));
    skipOffscreen(this);const near=this.cameras.getVisibleChildren;
    const paint=this.textures.createCanvas('paint',40,60);paint.context.fillStyle='#d08040';paint.context.fillRect(0,0,40,60);paint.refresh();
    for(let x=0;x<2000;x+=250)for(let y=0;y<1200;y+=200){
      this.add.image(x,y,'paint').setOrigin(.5,1).setAngle(x/9).setScale(1.5,-1);
      this.add.ellipse(x+90,y+40,70,30,0x4488cc).setStrokeStyle(8,0xffffff);
      this.add.circle(x+30,y+90,14,0x88cc44);
      this.add.graphics().fillStyle(0xcc4477).fillRoundedRect(x+120,y+10,60,40,9).lineStyle(6,0x223344).strokeCircle(x+150,y+110,22);
      this.add.graphics({x:x+60,y:y+120}).setAngle(30).fillStyle(0x7744cc).fillTriangle(0,0,50,10,20,60);
      const group=this.add.container(x+200,y+150);group.add([this.add.rectangle(60,0,20,50,0xeecc33),this.add.graphics().fillStyle(0x33aa99).fillCircle(-50,20,16)]);
    }
    const moved=this.add.graphics();moved.translateCanvas(700,500);moved.fillStyle(0xffffff).fillRect(0,0,30,30);
    this.add.text(10,10,'fixed').setScrollFactor(0);
    window.probe={scene:this,all,near};
  }
}
new Phaser.Game({type:Phaser.WEBGL,width:400,height:300,scene:Probe,audio:{noAudio:true},banner:false,render:{preserveDrawingBuffer:true}});
</script></body></html>`;

test('objects outside the camera are skipped without changing the picture', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/__offscreen', route => route.fulfill({ contentType: 'text/html', body: probe }));
  await page.goto('/__offscreen');
  await page.waitForFunction(() => Boolean((window as any).probe));
  const result = await page.evaluate(() => {
    const { scene, all, near } = (window as any).probe, { renderer, loop } = scene.game, gl = renderer.gl, camera = scene.cameras.main;
    loop.stop();
    const shot = (choose: unknown) => {
      scene.cameras.getVisibleChildren = choose;
      renderer.preRender(); scene.sys.render(renderer); renderer.postRender();
      const pixels = new Uint8Array(400 * 300 * 4); gl.readPixels(0, 0, 400, 300, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels;
    };
    const differ = (a: Uint8Array, b: Uint8Array, limit: number) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i]! - b[i]!), Math.abs(a[i + 1]! - b[i + 1]!), Math.abs(a[i + 2]! - b[i + 2]!)) > limit) n++; return n; };
    let views = 0, skipped = 0, arcs = 0, most = 0;
    for (const zoom of [1, 1.7]) for (let x = 0; x <= 2000; x += 170) for (let y = 0; y <= 1200; y += 130) {
      camera.setZoom(zoom).centerOn(x, y);
      const before = shot(all), chosen = shot(near), after = shot(all);
      views++; if (differ(chosen, after, 0)) skipped++;
      arcs = Math.max(arcs, differ(before, chosen, 40));
      most = Math.max(most, near(scene.children.list, camera).length);
    }
    camera.setZoom(1).centerOn(1000, 600).setRotation(.3);
    const turned = near(scene.children.list, camera).length === scene.children.list.length;
    return { views, skipped, arcs, most, total: scene.children.list.length, turned };
  });
  expect(result.views).toBeGreaterThan(200);
  expect(result.skipped, 'views where a visible object was skipped').toBe(0);
  expect(result.arcs, 'pixels changed by shorter arcs').toBeLessThan(60);
  expect(result.most).toBeLessThan(result.total / 3);
  expect(result.turned).toBe(true);
  expect(errors).toEqual([]);
});
