import { expect, test as base } from '@playwright/test';

export const PASSWORD = 'Synthetic-pass-1';
const NAME = 'Synthetic Admin';

let cached;
/** Signs in once per run (logins are rate limited); creates the admin on an empty database. */
async function token(request) {
  if (cached) return cached;
  const status = await (await request.get('/api/auth/setup-status')).json();
  const body = status.needsSetup
    ? await request.post('/api/auth/setup', { data: { name: NAME, password: PASSWORD } })
    : await request.post('/api/auth/login', { data: { identifier: NAME, password: PASSWORD } });
  expect(body.ok()).toBeTruthy();
  cached = (await body.json()).accessToken;
  return cached;
}

export const test = base.extend({
  api: async ({ request }, use) => {
    const auth = { Authorization: `Bearer ${await token(request)}` };
    const call = async (method, path, data) => {
      const res = await request.fetch('/api' + path, { method, data, headers: auth });
      expect(res.ok(), `${method} ${path}: ${res.status()}`).toBeTruthy();
      return res.status() === 204 ? null : res.json();
    };
    await use(call);
  },
  errors: async ({ page }, use) => {
    const errors = [];
    page.on('console', m => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', e => errors.push(e.message));
    await use(errors);
  },
});

export { expect };

export async function signIn(page) {
  await page.addInitScript(t => localStorage.setItem('kinetirx_token', t), cached);
  await page.goto('/');
  await expect(page.locator('#app-header')).toBeVisible();
}

export const go = (page, name) =>
  page.locator('nav button, aside button')
    .filter({ hasText: new RegExp(`^\\s*${name}(\\s*(Live|\\d+))?\\s*$`) })
    .first()
    .click();

export const unique = prefix => `${prefix} ${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

export const nextYear = () => `${new Date().getFullYear() + 1}-06`;

export async function addMedicine(api, extra = {}) {
  const name = extra.name ?? unique('Synthetic Med');
  return api('POST', '/medicines', { stock: 20, mrp: 50, tabsPerStrip: 10, batch: unique('B'), expiry: nextYear(), gst: 12, ...extra, name });
}
