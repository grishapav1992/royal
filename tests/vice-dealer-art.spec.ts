import { test, expect, type Page } from '@playwright/test';

const probe = `<!doctype html><html lang="ru"><head><meta charset="utf-8"></head><body style="background:#272934"><div id="dealer" style="width:640px"></div><div id="host"></div><script type="module">
import { CardDealerStage } from '/src/ui/CardDealerStage.ts';
import { ViceDealerStage } from '/src/ui/ViceDealerStage.ts';
const host = document.getElementById('host'), dealer = document.getElementById('dealer');
new CardDealerStage(dealer, 'variant-blackjack-target', host);
window.vice = ViceDealerStage.attach(dealer, 'variant-blackjack-target', host);
</script></body></html>`;
const painted = (page: Page, canvas: string) => page.locator(canvas).evaluate((element: HTMLCanvasElement) => {
  const { data } = element.getContext('2d')!.getImageData(0, 0, element.width, element.height);
  let filled = 0; for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) filled++;
  return filled / (data.length / 4);
});

for (const motion of ['reduce', 'no-preference'] as const) {
  test(`a dealer whose picture failed once appears without a reload (motion: ${motion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion });
    // Idle habits start at a random moment; here the dealer always begins with the plain pose whose picture failed.
    await page.addInitScript(() => { Math.random = () => 0; });
    await page.route('**/vice-art-probe', route => route.fulfill({ contentType: 'text/html', body: probe }));
    const requests: string[] = [];
    page.on('request', request => { if (request.resourceType() === 'image' && /\/vice-(dealers|decor)\/[^?]+\.webp/.test(request.url())) requests.push(request.url()); });
    for (const picture of ['**/vice-dealers/gluttony-idle.webp*', '**/vice-decor/gluttony-1.webp*']) {
      // Vite asks for the same address as a module first; only the picture itself fails.
      let failed = false;
      await page.route(picture, route => {
        if (failed || route.request().resourceType() !== 'image') return route.fallback();
        failed = true;
        return route.abort('failed');
      });
    }
    await page.goto('/vice-art-probe');
    await expect.poll(() => requests.length).toBeGreaterThan(48);
    expect(await painted(page, '.vice-dealer-portrait')).toBe(0);
    await expect.poll(() => painted(page, '.vice-dealer-portrait'), { timeout: 10000 }).toBeGreaterThan(.2);
    const repeated = () => requests.filter((url, index) => requests.indexOf(url) !== index).map(url => /[^/]+\.webp/.exec(url)![0]).sort();
    await expect.poll(repeated).toEqual(['gluttony-1.webp', 'gluttony-idle.webp']);
  });
}
