import { defineConfig, type Page, type PlaywrightTestConfig } from '@playwright/test';
import { LANGUAGE_KEY } from '../src/i18n/index';

/**
 * The site opens in English. These suites check the Russian texts, so every page of theirs starts with Russian chosen,
 * as a player chooses it in the switcher. A test of the English site adds ?lang=en or stores its own choice.
 */
export function russianPages(config: PlaywrightTestConfig, ...addresses: string[]) {
  const servers = [config.webServer ?? []].flat();
  const urls = [config.use?.baseURL, ...(config.projects ?? []).map(project => project.use?.baseURL), ...addresses,
    ...servers.map(server => server.url ?? (server.port ? `http://127.0.0.1:${server.port}` : undefined))];
  const origins = [...new Set(urls.filter(url => !!url).map(url => new URL(url!).origin))]
    .flatMap(origin => [origin, origin.replace('//127.0.0.1', '//localhost'), origin.replace('//localhost', '//127.0.0.1')]);
  return defineConfig({ ...config, use: { ...config.use, storageState: { cookies: [], origins: [...new Set(origins)]
    .map(origin => ({ origin, localStorage: [{ name: LANGUAGE_KEY, value: 'ru' }] })) } } });
}

/** The same choice for a suite that starts its own server on a free port, which the settings cannot name in advance. */
export const chooseRussian = (page: Page) => page.addInitScript(key => localStorage.setItem(key, 'ru'), LANGUAGE_KEY);
