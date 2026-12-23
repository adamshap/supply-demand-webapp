// Run with the pinned preview dependencies and Chromium installed:
// node --test --test-concurrency=1 automation/preview/supply_demand.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright';

const root = path.resolve(import.meta.dirname, '../..');
const modules = path.join(import.meta.dirname, 'node_modules');

async function openDashboard(browser, width) {
  const mobile = width === 320;
  const context = await browser.newContext({
    viewport: {width, height: 900}, isMobile: mobile, hasTouch: mobile,
    timezoneId: mobile ? 'Asia/Tokyo' : 'America/New_York', serviceWorkers: 'block'
  });
  await context.addInitScript(() => localStorage.setItem('skipgc', 't'));
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (/(^|\.)(gc\.zgo\.at|goatcounter\.com)\.?$/i.test(url.hostname)) return route.abort();
    const file = path.basename(url.pathname);
    if (file === 'chart.umd.min.js') return route.fulfill({path: path.join(modules, 'chart.js/dist/chart.umd.js')});
    if (file === 'chartjs-adapter-date-fns.bundle.min.js') {
      return route.fulfill({path: path.join(modules, 'chartjs-adapter-date-fns/dist', file)});
    }
    if (url.hostname === 'supply.test') {
      if (file === 'data-manifest.json') return route.fulfill({status: 404}); // Unpackaged preview
      if (file === 'supply_demand_webapp.html' || file === 'data-update.json' || file.endsWith('.csv')) {
        return route.fulfill({path: path.join(root, file)});
      }
    }
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto('https://supply.test/supply_demand_webapp.html');
  await page.waitForFunction(() => window.Chart?.getChart('mainChart'));
  await page.evaluate(() => {
    const chart = Chart.getChart('mainChart');
    chart.options.animation = false;
    chart.update('none');
  });
  if (mobile) await page.locator('#mobileToggle').click();
  return page;
}

for (const width of [320, 1440]) {
  test('Supply and demand ranges, dates, CSV and tooltip at ' + width + 'px', async t => {
    const browser = await chromium.launch({channel: process.env.CHROME_CHANNEL});
    t.after(() => browser.close());
    const page = await openDashboard(browser, width);
    const radio = value => page.locator('input[name="frequency"][value="' + value + '"]').check();
    const breakdown = value => page.locator('#breakdown').selectOption(value);
    const year = () => page.getByRole('button', {name: '1Y', exact: true}).click();
    const view = () => page.evaluate(() => {
      const chart = Chart.getChart('mainChart');
      return {
        names: chart.data.datasets.map(d => d.label),
        dates: chart.data.datasets[0].data.map(p => Date.parse(p.x)),
        ticks: chart.scales.x.ticks.map(t => t.value)
      };
    });

    await radio('quarterly');
    await year();
    const quarter = await view();
    assert.deepEqual(quarter.names, ['Demand-driven', 'Supply-driven']);
    assert.equal(quarter.dates.length, 4);
    assert.deepEqual(quarter.ticks, quarter.dates);
    const download = page.waitForEvent('download');
    await page.getByText('Chart data (CSV)', {exact: true}).click();
    const rows = (await readFile(await (await download).path(), 'utf8')).trim().split(/\r?\n/);
    assert.equal(rows.length, 5);
    assert.equal(rows[0], 'date,Demand-driven,Supply-driven');

    await radio('monthly');
    const monthly = await view();
    assert.equal(monthly.dates.length, 12);
    assert.ok(monthly.names.includes('Ambiguous'));
    assert.equal(monthly.ticks[0], monthly.dates[0]);
    assert.equal(monthly.ticks.at(-1), monthly.dates.at(-1));
    await year();
    assert.deepEqual(await view(), monthly);
    await radio('quarterly');
    assert.deepEqual(await view(), quarter);
    await breakdown('services');
    assert.ok(await page.locator('input[value="yearly"]').isChecked());
    assert.deepEqual((await view()).dates, monthly.dates);

    await radio('monthly');
    const position = await page.evaluate(() => {
      const bar = Chart.getChart('mainChart').getDatasetMeta(0).data.at(-2);
      return {x: bar.x, y: (bar.base + bar.y) / 2};
    });
    const canvas = page.locator('#mainChart');
    if (width === 320) await canvas.tap({position});
    else await canvas.hover({position});
    await page.waitForFunction(() => Chart.getChart('mainChart').tooltip.opacity === 1);
    const fits = await page.evaluate(() => {
      const {tooltip, width} = Chart.getChart('mainChart');
      return tooltip.body.length === 3 && tooltip.x >= 0 && tooltip.x + tooltip.width <= width;
    });
    assert.ok(fits, 'The Services tooltip must fit inside the canvas');

    if (width === 1440) {
      await breakdown('baseline');
      await page.locator('.custom-date-range summary').click();
      const start = page.locator('#startDateInput');
      await start.fill(await page.locator('#endDateInput').inputValue());
      await start.press('Tab');
      const single = await view();
      assert.deepEqual(single.ticks, [monthly.dates.at(-1)]);
      assert.deepEqual(single.dates, single.ticks);
      await radio('yearly');
      assert.deepEqual((await view()).dates, single.dates);
      assert.equal(await page.locator('.preset-chips .active').count(), 0);
    }
  });
}
