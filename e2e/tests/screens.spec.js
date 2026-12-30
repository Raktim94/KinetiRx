import AxeBuilder from '@axe-core/playwright';
import { test, expect, signIn, go } from './app.js';

const SCREENS = ['Dashboard & Analytics', 'Daily Sales Register', 'POS', 'Due Register', 'OPD & Re-visits',
  'Patient Profiles', 'Special Need Orders', 'Medicine Stock', 'OCR Purchase Bills', 'Daily Expenditures',
  'Doctor Campaigns', 'Employee Control', 'Settings'];

for (const dark of [false, true]) {
  test(`main screens have no accessibility or console errors (${dark ? 'dark' : 'light'})`, async ({ page, api, errors }) => {
    test.setTimeout(180_000);
    await signIn(page);
    await page.evaluate(on => document.documentElement.classList.toggle('dark', on), dark);
    const found = [];
    for (const screen of SCREENS) {
      await go(page, screen);
      await page.waitForTimeout(700);
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      found.push(...violations.map(v => `${screen}: ${v.id} ${v.nodes[0].target}`));
    }
    expect(found).toEqual([]);
    expect(errors).toEqual([]);
  });
}
