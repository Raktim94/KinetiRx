import { test, expect, signIn, go, addMedicine, unique, nextYear, PASSWORD } from './app.js';

const sold = async (api, medicine) =>
  (await api('GET', '/sales')).filter(s => s.items.includes(medicine.name));

async function addByKeyboard(page, name) {
  await page.locator('#pos-search-input').fill(name);
  await page.keyboard.press('Enter');
}

test('a sale is finished by keyboard alone and a double press saves it once', async ({ page, api, errors }) => {
  const good = await addMedicine(api);
  const expired = await addMedicine(api, { expiry: '2020-01' });
  await signIn(page);
  await page.evaluate(() => { window.print = () => {}; });
  await go(page, 'POS');
  await expect(page.locator('#pos-search-input')).toBeFocused();

  await addByKeyboard(page, expired.name);
  await expect(page.getByText(/cannot be sold/)).toBeVisible();
  await addByKeyboard(page, good.name);
  await page.keyboard.press('F9');
  await page.keyboard.press('F9');

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: /^Print / })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#pos-search-input')).toBeFocused();
  expect(await sold(api, good)).toHaveLength(1);
  expect(await sold(api, expired)).toHaveLength(0);
  expect(errors).toEqual([]);
});

test('a lost reply is retried without selling twice', async ({ page, api }) => {
  const med = await addMedicine(api);
  await signIn(page);
  await page.evaluate(() => { window.print = () => {}; });
  await go(page, 'POS');
  await addByKeyboard(page, med.name);
  // The server saves the sale but the answer never reaches the till.
  await page.route('**/api/checkout', async route => {
    await route.fetch();
    await route.abort('connectionreset');
  }, { times: 1 });
  await page.keyboard.press('F9');
  await page.getByRole('button', { name: /Retry saving this bill/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await sold(api, med)).toHaveLength(1);
});

test('a return without a new purchase is saved', async ({ page, api }) => {
  const med = await addMedicine(api);
  const { sale } = await api('POST', '/checkout', {
    idempotencyKey: unique('k'), lines: [{ medicineId: med.id, unit: 'pack', qty: 1 }], payment: { method: 'cash' },
  });
  await signIn(page);
  await page.evaluate(() => { window.print = () => {}; });
  await go(page, 'POS');
  await page.getByRole('button', { name: 'Return items' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input').first().fill(sale.invoiceNo);
  await page.keyboard.press('Enter');
  await dialog.locator('input[type=number]').first().fill('1');
  await dialog.getByRole('button', { name: /add to bill/i }).click();
  await page.keyboard.press('F9');
  await expect(page.getByRole('dialog').getByRole('button', { name: /^Print / })).toBeVisible();
  expect((await sold(api, med)).map(s => s.kind).sort()).toEqual(['return', 'sale']);
});

test('the counter shows expired, near-expiry and recalled batches apart', async ({ page, api }) => {
  const soon = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const tag = unique('Shelf');
  await addMedicine(api, { name: `${tag} expired`, expiry: '2020-01' });
  await addMedicine(api, { name: `${tag} near`, expiry: soon });
  const recalled = await addMedicine(api, { name: `${tag} recalled` });
  await api('POST', `/medicines/${recalled.id}/recall`, { recalled: true, reason: 'Synthetic recall' });
  await signIn(page);
  await go(page, 'POS');
  await page.locator('#pos-search-input').fill(tag);
  const row = name => page.getByRole('row', { name: new RegExp(`${tag} ${name}`) });
  await expect(row('expired')).toContainText('Expired 2020-01');
  await expect(row('near')).toContainText(`Expires ${soon}`);
  await expect(row('expired').getByRole('button', { name: 'Strip' })).toBeDisabled();
  await expect(row('recalled').getByRole('button', { name: 'Strip' })).toBeDisabled();
  await expect(row('near').getByRole('button', { name: 'Strip' })).toBeEnabled();
});

test('text in a product name is printed, never run', async ({ page, api }) => {
  const med = await addMedicine(api, { name: `${unique('X')} <img src=x onerror="window.pwned=1">` });
  await signIn(page);
  await page.evaluate(() => { window.print = () => {}; });
  await go(page, 'POS');
  await addByKeyboard(page, med.name);
  await page.keyboard.press('F9');
  const html = await page.locator('iframe[title="Invoice preview"]').getAttribute('srcdoc');
  expect(html).toContain('&lt;img');
  expect(html).not.toContain('<img src=x');
  expect(html).toContain(`Batch ${med.batch}`);
  expect(html).toContain(`Exp ${med.expiry}`);
});

test('a barcode label prints the name as text, with scripts and network blocked', async ({ page, api }) => {
  const name = `${unique('Label')} <img src=x onerror="window.pwned=1">`;
  await addMedicine(api, { name, barcode: String(Date.now()).padStart(13, '2').slice(-13) });
  await signIn(page);
  await go(page, 'Medicine Stock');
  await page.getByPlaceholder(/search/i).first().fill(name.split(' <')[0]);
  await page.getByRole('row', { name: new RegExp(name.split(' <')[0]) }).getByRole('button', { name: /barcode/i }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: /print/i }).click();
  const printed = page.locator('iframe[aria-hidden="true"]');
  await expect(printed).toHaveAttribute('srcdoc', /&lt;img/);
  const html = await printed.getAttribute('srcdoc');
  expect(html).toContain("default-src 'none'");
  expect(html).not.toContain('<img src=x');
  expect(html).not.toContain('<script');
});

test('an order is marked as ordered only when someone says so', async ({ page, api }) => {
  const item = unique('Order Item');
  const patient = unique('Private Person');
  await api('POST', '/needed-meds', { id: unique('nm'), med: item, name: patient, dist: item + ' Supplier', qty: 2, status: 'Pending' });
  await signIn(page);
  // WhatsApp opens as a blocked pop-up; printing does nothing.
  await page.evaluate(() => { window.open = url => { window.shared = url; return null; }; window.print = () => {}; });
  await go(page, 'Special Need Orders');
  const status = async () => (await api('GET', '/needed-meds')).find(o => o.med === item).status;
  const card = page.locator('div').filter({ hasText: item + ' Supplier' }).filter({ has: page.getByRole('button', { name: /purchase order|Print PO/ }) }).last();
  await card.getByRole('button', { name: 'Create purchase order' }).click();
  await card.getByRole('button', { name: 'Print PO' }).click();
  const printed = page.locator('iframe[aria-hidden="true"]');
  await expect(printed).toHaveAttribute('srcdoc', new RegExp(item));
  expect(await printed.getAttribute('srcdoc')).not.toContain(patient);
  await card.getByRole('button', { name: 'WhatsApp' }).click();
  const shared = decodeURIComponent(await page.evaluate(() => window.shared));
  expect(shared).toContain(item);
  expect(shared).not.toContain(patient);
  const download = page.waitForEvent('download');
  await card.getByRole('button', { name: 'Download' }).click();
  const file = await (await download).path();
  const { readFile } = await import('node:fs/promises');
  expect(await readFile(file, 'utf8')).not.toContain(patient);
  expect(await status()).toBe('Pending');

  await page.route('**/api/purchase-orders/*/confirm', route => route.abort('failed'), { times: 1 });
  await card.getByRole('button', { name: 'Mark as ordered' }).click();
  await expect(page.getByText(/did not answer|could not|failed/i).first()).toBeVisible();
  expect(await status()).toBe('Pending');
  await card.getByRole('button', { name: 'Mark as ordered' }).click();
  await expect.poll(status).toBe('Distributor Ordered');
});

test('a till that lost its connection catches up', async ({ page, api, context }) => {
  await signIn(page);
  await go(page, 'Daily Expenditures');
  const desc = unique('Offline expense');
  await context.setOffline(true);
  await api('POST', '/expenses', { id: unique('ex'), date: new Date().toISOString().slice(0, 10), cat: 'Other', desc, amt: 5 });
  await expect(page.getByText(desc)).toHaveCount(0);
  await context.setOffline(false);
  await expect(page.getByText(desc).first()).toBeVisible({ timeout: 30_000 });
});

test('a factory reset deletes nothing unless a server backup was downloaded', async ({ page, api }) => {
  const med = await addMedicine(api);
  await signIn(page);
  await go(page, 'Settings');
  await page.locator('#btn-goto-system-reset').click();
  await page.locator('#input-admin-pass-unlock').fill(PASSWORD);
  await page.locator('#btn-unlock-admin-reset').click();
  await page.locator('#new-org-name').fill('Synthetic Pharmacy');
  await page.locator('#new-org-phone').fill('+919000000000');
  await page.locator('#new-org-address').fill('Synthetic Street');
  await page.locator('#input-confirm-reset').fill('RESET');
  await page.route('**/api/backup/download', route => route.fulfill({ status: 500, body: '{}' }));
  const warned = page.waitForEvent('dialog');
  await page.locator('#btn-execute-factory-reset').click();
  const warning = await warned;
  expect(warning.message()).toContain('Nothing was deleted');
  await warning.accept();
  expect((await api('GET', '/medicines')).some(m => m.id === med.id)).toBe(true);
});

test('the earliest batch is picked first, and archives print names as text', async ({ page, api }) => {
  const name = `${unique('Fefo')} <b>x</b>`;
  await addMedicine(api, { name, batch: 'LATE', expiry: '2029-01' });
  const early = await addMedicine(api, { name, batch: 'EARLY', expiry: nextYear() });
  await api('POST', '/checkout', {
    idempotencyKey: unique('k'), lines: [{ medicineId: early.id, unit: 'pack', qty: 1 }], payment: { method: 'cash' },
  });
  await signIn(page);
  await go(page, 'POS');
  await page.locator('#pos-search-input').fill(name);
  await page.keyboard.press('Enter');
  await expect(page.getByText(/B: EARLY/)).toBeVisible();
  await go(page, 'Settings');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /PDF Batch/ }).click();
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(await (await download).path(), 'utf8');
  expect(html).toContain('&lt;b&gt;');
  expect(html).not.toContain('<b>x</b>');
  expect(html).toContain("default-src 'none'");
});

test('manual stock entry never invents an expiry or a batch', async ({ page, api }) => {
  const name = unique('Manual');
  await signIn(page);
  await go(page, 'Medicine Stock');
  await page.getByRole('button', { name: /Add New Stock/ }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Medicine Name').fill(name);
  await expect(form.getByLabel('Expiry Date (YYYY-MM)')).toHaveValue('');
  await expect(form.getByLabel('Batch Number')).toHaveValue('');
  await form.locator('button[type=submit]').click();
  await expect(form).toBeVisible();
  expect((await api('GET', '/medicines')).some(m => m.name === name)).toBe(false);
});

test('a pasted bill with missing figures adds nothing to stock', async ({ page, api }) => {
  const name = unique('SCANNED').toUpperCase();
  await signIn(page);
  await go(page, 'OCR Purchase Bills');
  await page.getByRole('button', { name: /Paste Text/ }).click();
  await page.locator('textarea').first().fill(`Distributor: Synthetic Supply\n${name}, qty: 10, mrp: 30, batch: N/A, exp: N/A`);
  await page.getByRole('button', { name: /Process|Extract|Parse|Read/ }).first().click();
  await expect(page.getByText(/Needs a batch/)).toBeVisible();
  await page.getByRole('button', { name: /Add to Stock|Integrate|Commit|Confirm/i }).first().click();
  await expect(page.getByText(/Nothing was added/)).toBeVisible();
  expect((await api('GET', '/medicines')).some(m => m.name === name)).toBe(false);
});

test('a browser snapshot keeps no patient or sales records', async ({ page, api }) => {
  const patient = unique('Snapshot Person');
  await api('POST', '/needed-meds', { id: unique('nm'), med: 'x', name: patient, dist: 'y', qty: 1, status: 'Pending' });
  await signIn(page);
  await go(page, 'Settings');
  await page.locator('#btn-goto-system-reset').click();
  await page.locator('#input-admin-pass-unlock').fill(PASSWORD);
  await page.locator('#btn-unlock-admin-reset').click();
  await page.getByRole('button', { name: /Browser snapshots/ }).click();
  await page.locator('#btn-create-instant-snapshot').click();
  const stored = () => page.evaluate(() => localStorage.getItem('pcp_backup_snapshots_v1'));
  await expect.poll(stored).toContain('medicines');
  expect(await stored()).not.toContain(patient);
  expect(await stored()).not.toContain('salesHistory');
});

test('a snapshot the browser cannot store is not reported as created', async ({ page, api }) => {
  await api('GET', '/medicines');
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'pcp_backup_snapshots_v1' && String(value).length > 2) throw new DOMException('full', 'QuotaExceededError');
      return set.call(this, key, value);
    };
  });
  await signIn(page);
  await go(page, 'Settings');
  await page.locator('#btn-goto-system-reset').click();
  await page.locator('#input-admin-pass-unlock').fill(PASSWORD);
  await page.locator('#btn-unlock-admin-reset').click();
  await page.getByRole('button', { name: /Browser snapshots/ }).click();
  await page.locator('#btn-create-instant-snapshot').click();
  await expect(page.getByRole('alert').filter({ hasText: /could not store/ }).first()).toBeVisible();
  expect(await page.locator('body').innerText()).not.toMatch(/created successfully/);
});
