// Run with the pinned preview dependencies and Chromium installed:
// node --test --test-concurrency=1 automation/preview/supply_demand.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright';

const root = path.resolve(import.meta.dirname, '../..');
const modules = path.join(import.meta.dirname, 'node_modules');

async function openDashboard(browser, width, beforeData) {
  const mobile = width === 320;
  const context = await browser.newContext({
    viewport: {width, height: 900}, isMobile: mobile, hasTouch: mobile,
    timezoneId: mobile ? 'Asia/Tokyo' : 'America/New_York', serviceWorkers: 'block'
  });
  await context.addInitScript("try{localStorage.setItem('skipgc','t')}catch{}");
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (/(^|\.)(gc\.zgo\.at|goatcounter\.com)\.?$/i.test(url.hostname)) return route.abort();
    const file = path.basename(url.pathname);
    if (file === 'chart.umd.min.js') return route.fulfill({path: path.join(modules, 'chart.js/dist/chart.umd.js')});
    if (file === 'chartjs-adapter-date-fns.bundle.min.js') {
      return route.fulfill({path: path.join(modules, 'chartjs-adapter-date-fns/dist', file)});
    }
    if (url.hostname === 'supply.test') {
      if (file === 'data-manifest.json') {
        await gate;
        return route.fulfill({status: 404}); // Unpackaged preview
      }
      if (file === 'supply_demand_webapp.html' || file === 'data-update.json' || file.endsWith('.csv')) {
        return route.fulfill({path: path.join(root, file)});
      }
    }
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto('https://supply.test/supply_demand_webapp.html', {waitUntil: 'domcontentloaded'});
  try {
    if (beforeData) await beforeData(page);
  } finally {
    resume();
  }
  await page.waitForFunction(() => window.Chart?.getChart('mainChart'));
  await page.evaluate(() => {
    const chart = Chart.getChart('mainChart');
    chart.options.animation = false;
    chart.update('none');
  });
  if (mobile) await page.locator('#mobileToggle').click();
  return page;
}

test('Phone keeps the last range tapped before the data arrive', async t => {
  const browser = await chromium.launch({channel: process.env.CHROME_CHANNEL});
  t.after(() => browser.close());
  const page = await openDashboard(browser, 320, async p => {
    await p.locator('#mobileToggle').tap();
    await p.locator('input[value="quarterly"]').tap();
    for (const name of ['5Y', '1Y']) await p.getByRole('button', {name, exact: true}).tap();
    await p.locator('#mobileToggle').tap();
  });
  assert.equal(await page.locator('.preset-chips .active').textContent(), '1Y');
  assert.equal(await page.evaluate(() => Chart.getChart('mainChart').data.datasets[0].data.length), 4);
});

test('Year-over-year chart and CSV retain missing months and measured zeros', async t => {
  const browser = await chromium.launch({channel: process.env.CHROME_CHANNEL});
  t.after(() => browser.close());
  const page = await openDashboard(browser, 1440);
  await page.getByRole('button', {name: 'All', exact: true}).click();
  const values = () => page.evaluate(() => {
    const {datasets} = Chart.getChart('mainChart').data;
    return Object.fromEntries(datasets[0].data.map(({x}, i) =>
      [x.slice(0, 7), datasets.map(d => d.data[i].y)]));
  });
  const chart = await values();
  const download = page.waitForEvent('download');
  await page.getByText('Chart data (CSV)', {exact: true}).click();
  const csv = (await readFile(await (await download).path(), 'utf8')).trim().split(/\r?\n/);
  assert.equal(csv[0], 'date,Demand-driven,Ambiguous,Supply-driven');
  for (let month = 1; month <= 11; month++) {
    const date = '1969-' + String(month).padStart(2, '0');
    assert.deepEqual(chart[date], [null, null, null], date);
    assert.equal(csv[month], date + ',,,');
  }
  assert.ok(chart['1969-12'].every(Number.isFinite));
  assert.equal(csv[12], '1969-12,' + chart['1969-12'].join(','));
  // Use a measured zero from this release so historical revisions can move it.
  const source = await readFile(path.join(root, 'supply_demand_ambiguous.csv'), 'utf8');
  const [header, ...rows] = source.trim().split(/\r?\n/).map(line => line.split(','));
  const amb = header.indexOf('amb_hdln_yoy');
  const zero = rows.find(row => row[amb] === '0');
  assert.ok(zero, 'Expected a measured zero in the ambiguous series');
  const [year, month] = zero[0].split('m');
  const date = year + '-' + month.padStart(2, '0');
  assert.equal(chart[date][1], 0);
  assert.equal(csv.find(line => line.startsWith(date + ',')).split(',')[2], '0');

  await page.locator('input[value="monthly"]').check();
  assert.ok((await values())['1969-01'].every(Number.isFinite));
  await page.locator('input[value="yearly"]').check();
  assert.deepEqual((await values())['1969-01'], [null, null, null]);
  await page.locator('#breakdown').selectOption('precision');
  for (const filter of ['all', 'high_and_above', 'very_high']) {
    await page.locator('input[name="mainPrecisionFilter"][value="' + filter + '"]').check();
    const precision = await values();
    assert.ok(precision['1969-01'].every(v => v === null), filter);
    assert.ok(precision['1969-12'].every(Number.isFinite), filter);
  }
});

test('Core PCE monthly PNG title identifies the selected model', async t => {
  const browser = await chromium.launch({channel: process.env.CHROME_CHANNEL});
  t.after(() => browser.close());
  const page = await openDashboard(browser, 1100);
  await page.locator('input[value="core"]').check();
  await page.locator('input[value="monthly"]').check();
  await page.getByRole('button', {name: '1Y', exact: true}).click();
  // Inspect the text painted onto the PNG, independently of its filename.
  await page.evaluate(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const fillText = proto.fillText;
    window.exportTitles = [];
    proto.fillText = function (text, ...args) {
      if (!this.canvas.isConnected && text.includes('Core PCE')) window.exportTitles.push(text);
      return fillText.call(this, text, ...args);
    };
  });
  for (const [value, label] of [['levels', 'Log levels'], ['differences', 'Growth rates']]) {
    await page.locator('#modelSpec').selectOption(value);
    const download = page.waitForEvent('download');
    await page.locator('#save-chart-image-btn').click();
    await download;
    const title = await page.evaluate(() => window.exportTitles.shift());
    assert.ok(title?.includes(label), `Missing ${label} in PNG title: ${title}`);
  }
  // Switch to levels while the growth-rates image is being encoded.
  const pending = page.waitForEvent('download');
  await page.evaluate(async () => {
    const saving = shareChart('download');
    const model = document.getElementById('modelSpec');
    model.value = 'levels';
    model.dispatchEvent(new Event('change'));
    await saving;
  });
  assert.match((await pending).suggestedFilename(), /^fd_supply_demand_/);
  assert.match(await page.evaluate(() => window.exportTitles.shift()), /Growth rates/);
});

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

    if (width === 320) {
      await page.getByRole('button', {name: '5Y', exact: true}).press('Enter');
      await page.waitForFunction(() => {
        const chart = Chart.getChart('mainChart');
        return chart.data.datasets[0].data.length === 60 && chart.tooltip.opacity === 0 &&
          !chart.tooltip.getActiveElements().length;
      });
      await year();
      await canvas.tap({position});
      await page.waitForFunction(() => Chart.getChart('mainChart').tooltip.opacity === 1);
      await page.locator('#chartHeading').tap();
      await page.waitForFunction(() => {
        const chart = Chart.getChart('mainChart');
        return chart.tooltip.opacity === 0 && !chart.getActiveElements().length &&
          !chart.tooltip.getActiveElements().length;
      });
    }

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

test('Phone distinguishes tiny signed contributions, exact zeros and gaps in an isolated series', async t => {
  const browser = await chromium.launch({channel: process.env.CHROME_CHANNEL});
  t.after(() => browser.close());
  const page = await openDashboard(browser, 320);
  await page.locator('input[value="core"]').check();
  await page.locator('input[value="monthly"]').check();
  await page.locator('#modelSpec').selectOption('differences');
  await page.locator('#breakdown').selectOption('housing');
  const readings = await page.evaluate(() => {
    const chart = Chart.getChart('mainChart');
    const rows = getSheetData('monthly', 'housing', true);
    const select = row => {
      dateSelection.start = dateSelection.end = row.date.slice(0, 7);
      updateCharts('none');
      chart.setDatasetVisibility(0, false);
      chart.setDatasetVisibility(2, false);
      chart.update('none');
    };
    const titleVisible = () => {
      const png = renderExportChart(chart);
      const visible = [chart, png].map(c => c.titleBlock.height > 0);
      png.destroy();
      return visible;
    };
    const tiny = rows.find(row => row.amb_hous_core_mom < 0 && row.amb_hous_core_mom > -0.005);
    select(tiny);
    const callbacks = chart.options.plugins.tooltip.callbacks;
    const item = {chart, dataset: chart.data.datasets[1], dataIndex: 0, parsed: {y: tiny.amb_hous_core_mom}};
    const label = callbacks.label(item);
    const footer = callbacks.footer([item]);
    const nonzero = titleVisible();
    select(rows.find(row => row.amb_hous_core_mom === 0));
    const zero = titleVisible();
    const title = chart.titleBlock.options.text;
    document.querySelector('input[value="yearly"]').checked = true;
    select(rows[0]);
    return {label, footer, expected: tiny.amb_hous_core_mom.toPrecision(1), nonzero, zero, title, gap: titleVisible()};
  });
  assert.equal(readings.label, 'Ambiguous: ' + readings.expected + ' pp');
  assert.equal(readings.footer, 'Visible subtotal: ' + readings.expected + ' pp');
  assert.deepEqual(readings.nonzero, [false, false]);
  assert.deepEqual(readings.zero, [true, true]);
  assert.equal(readings.title, 'All visible contributions are zero');
  assert.deepEqual(readings.gap, [false, false]);
});

test('Phone PNG keeps live axes and distinct, compact precision labels', async t => {
  const browser = await chromium.launch({channel: process.env.CHROME_CHANNEL});
  t.after(() => browser.close());
  const page = await openDashboard(browser, 320);
  await page.locator('#breakdown').selectOption('precision');
  await page.locator('input[value="high_and_above"]').check();
  await page.waitForFunction(() => Chart.getChart('mainChart').height === 410);
  const geometry = () => page.evaluate(() => {
    const chart = Chart.getChart('mainChart');
    chart.update('none');
    return [chart.options.scales.x.ticks.font.size, chart.chartArea.width, chart.scales.x.ticks.map(t => t.label)];
  });
  const before = await geometry();
  const image = page.waitForEvent('download');
  await page.evaluate(() => shareChart('download'));
  const png = await readFile(await (await image).path());
  assert.equal(png.readUInt32BE(16), 2400);
  assert.deepEqual(await geometry(), before, 'PNG changed live axes');
  const point = await page.evaluate(() => {
    const bar = Chart.getChart('mainChart').getDatasetMeta(0).data.at(-2);
    return {x: bar.x, y: (bar.y + bar.base) / 2};
  });
  await page.locator('#mainChart').tap({position: point});
  await page.waitForFunction(() => Chart.getChart('mainChart').tooltip.opacity === 1);
  const lines = await page.evaluate(() => Chart.getChart('mainChart').tooltip.body.flatMap(row => row.lines));
  assert.deepEqual(lines.map(line => line.split(':')[0]), ['Demand (high+)', 'Ambiguous', 'Supply (high+)']);
  assert.ok(lines.every(line => line.endsWith(' pp') && line.length < 30));

  await page.setViewportSize({width: 844, height: 390});
  await page.waitForFunction(() => {
    const chart = Chart.getChart('mainChart');
    return chart.width > 600 && chart.tooltip.opacity === 0 &&
      !chart.tooltip.getActiveElements().length && !chart.getActiveElements().length;
  });
  await page.setViewportSize({width: 320, height: 900});
  await page.waitForFunction(() => Chart.getChart('mainChart').width < 320);
  const range = await page.evaluate(() => {
    const chart = Chart.getChart('mainChart');
    chart.data.datasets.forEach((_, i) => chart.setDatasetVisibility(i, false));
    chart.update('none');
    window.exportText = [];
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(text, ...args) {
      if (!this.canvas.isConnected) window.exportText.push(text);
      return fill.call(this, text, ...args);
    };
    return ['start', 'end'].map(side => document.getElementById(side + 'DateInput').value).join(' to ');
  });
  const hiddenImage = page.waitForEvent('download');
  await page.evaluate(() => shareChart('download'));
  await hiddenImage;
  const texts = await page.evaluate(() => window.exportText);
  assert.ok(texts.includes('All series hidden'));
  assert.ok(texts.at(-1).includes(range));
  assert.doesNotMatch(texts.join(' '), /Data through/);
});
