import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 393, height: 852 }, screen: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
const probe = `<!doctype html><html><body><script type="module">
import * as Phaser from '/node_modules/phaser/dist/phaser.esm.js';
import {parkTextures,savePhoneMemory,trimTextures,withTextures} from '/src/game/phoneTextures.ts';
import {skipOffscreen} from '/src/game/offscreen.ts';
class Probe extends Phaser.Scene {
  create(){
    savePhoneMemory(this.game);skipOffscreen(this);
    const paint=(key,size,color)=>{const t=this.textures.createCanvas(key,size,size);t.context.fillStyle=color;t.context.fillRect(0,0,size,size);t.refresh();};
    paint('first',800,'#d04020');paint('second',600,'#20a050');paint('both',300,'#3060d0');paint('small',64,'#e0d020');paint('pose',400,'#803090');
    const first=[this.add.image(0,0,'first').setOrigin(0).setDisplaySize(200,300),this.add.container(0,0,[this.add.image(200,0,'both').setOrigin(0)]),this.add.image(0,250,'small').setOrigin(0)];
    const second=[this.add.image(0,0,'second').setOrigin(0).setDisplaySize(200,300).setVisible(false)];
    const people=this.add.image(300,200,'small').setOrigin(0).setVisible(false);
    window.probe={scene:this,first,second,people,parkTextures,trimTextures,withTextures};
  }
}
new Phaser.Game({type:Phaser.WEBGL,width:400,height:300,scene:Probe,audio:{noAudio:true},banner:false,render:{preserveDrawingBuffer:true}});
</script></body></html>`;

test('a phone gives back the graphics memory of a floor out of sight and shows it again unchanged', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/__phone-textures', route => route.fulfill({ contentType: 'text/html', body: probe }));
  await page.goto('/__phone-textures');
  await page.waitForFunction(() => Boolean((window as any).probe));
  const result = await page.evaluate(() => {
    const { scene, first, second, people, parkTextures, trimTextures, withTextures } = (window as any).probe, renderer = scene.game.renderer, gl = renderer.gl;
    scene.game.loop.stop();
    const shot = () => { renderer.preRender(); scene.sys.render(renderer); renderer.postRender(); const pixels = new Uint8Array(400 * 300 * 4); gl.readPixels(0, 0, 400, 300, gl.RGBA, gl.UNSIGNED_BYTE, pixels); return Array.from(pixels).join(); };
    const parked = () => ['first', 'second', 'both', 'small', 'pose'].filter(key => !scene.textures.get(key).source[0].glTexture.pixels);
    const show = (on: any[], off: any[]) => { parkTextures(scene, new Set(off)); for (const o of off) o.setVisible(false); for (const o of on) o.setVisible(true); };
    const before = shot();
    show(second, first); const away = parked(), other = shot();
    show(first, second); const back = shot(), left = parked();
    people.setTexture('both'); show(second, first); shot(); const shared = parked(); people.setTexture('small');
    // A window of the casino draws a floor that is out of sight.
    let during: string[] = [];
    withTextures(first, () => { during = parked(); });
    const after = parked();
    // Nothing is taken while it is drawn or fits; what has not been drawn for long goes first.
    const now = performance.now(), textures = (budget: number, at: number) => { trimTextures(scene.game, at, budget); return parked(); };
    people.setTexture('pose').setVisible(true); shot();
    const drawn = textures(0, now + 1000), fits = textures(1e9, now + 60_000), full = textures(0, now + 60_000), again = (shot(), parked());
    return { drawn, fits, full, again, same: before === back, changed: before !== other, away, left, shared, during, after, error: gl.getError() };
  });
  expect(result.away, 'also a picture nobody shows').toEqual(['first', 'both', 'pose']);
  expect(result.changed).toBe(true);
  expect(result.same, 'the floor looks the same after coming back').toBe(true);
  expect(result.left).toEqual(['second', 'pose']);
  expect(result.shared, 'a picture somebody still uses stays').toEqual(['first', 'pose']);
  expect(result.during).toEqual(['pose']);
  expect(result.after, 'only what was brought back for the window leaves again').toEqual(['first', 'pose']);
  expect(result.drawn).toEqual(['first']);
  expect(result.fits).toEqual(['first']);
  expect(result.full).toEqual(['first', 'second', 'both', 'pose']);
  expect(result.again, 'what is shown comes back').toEqual(['first', 'both']);
  expect(result.error).toBe(0);
  expect(errors).toEqual([]);
});
