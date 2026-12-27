import { test, expect, type Page } from '@playwright/test';
import { Game, PALETTE, collisionFor, validState, type Bus, type GameState } from '../src/game';
import type { DepotScene } from '../src/scene';
const key = 'bus-jam-v1';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true });
    const set = Map.prototype.set;
    Map.prototype.set = function(k, value) {
      if (value?.group && value?.halo && value?.tag) Reflect.set(window, '__visuals', this);
      if (value?.mesh && value?.target && 'boarding' in value) Reflect.set(window, '__passengers', this);
      if (value?.segments && value?.frames) Reflect.set(window, '__trafficRoutes', this);
      return set.call(this, k, value);
    };
    let draws = 0;
    for (const name of ['drawElements', 'drawArrays'] as const) {
      const original = WebGL2RenderingContext.prototype[name];
      Reflect.set(WebGL2RenderingContext.prototype, name, function(this: WebGL2RenderingContext, ...args: unknown[]) {
        draws++; return Reflect.apply(original, this, args);
      });
    }
    Reflect.set(window, '__drawCount', () => draws);
  });
});

async function open(page: Page) {
  await page.goto('./');
  await expect(page.locator('#scene')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('#scene canvas')).toBeVisible();
}
const read = (page: Page) => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).active, key);
async function position(page: Page, id?: string) {
  const button = id ? page.locator('[data-bus-id="' + id + '"]') : page.locator('[data-clear="true"][data-status="yard"]').last();
  const point = await button.evaluate(node => ({ id: (node as HTMLElement).dataset.busId!, x: +(node as HTMLElement).dataset.screenX!, y: +(node as HTMLElement).dataset.screenY! }));
  const canvas = (await page.locator('#scene canvas').boundingBox())!;
  return { ...point, x: point.x + canvas.x, y: point.y + canvas.y };
}

test('paints loading feedback while a cold route worker loads and prevents duplicate starts', async ({ page, context }, info) => {
  // Hold the real worker response until feedback has painted. A gate avoids
  // frame-rate assumptions on a busy CI host.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await context.route('**/level.worker-*.js', async route => {
    await gate; await route.continue();
  });
  await page.goto('./');
  await expect(page.locator('#route-loading')).toBeVisible();
  await expect(page.locator('main')).toHaveAttribute('inert', '');
  const frames = await page.evaluate(async () => {
    let count = 0;
    await new Promise<void>(resolve => { const frame = () => { count++; if (count < 3) requestAnimationFrame(frame); else resolve(); }; requestAnimationFrame(frame); });
    return count;
  });
  expect(frames).toBeGreaterThan(2);
  await page.screenshot({ path: 'test-results/' + info.project.name + '-loading.png' });
  release();
  await expect(page.locator('#scene')).toHaveAttribute('aria-busy', 'false');
  await page.locator('#retry').click(); await page.locator('[data-action="restart"]').click();
  await expect(page.locator('#scene')).toHaveAttribute('aria-busy', 'false');
  expect((await read(page)).moves).toBe(0);
  await expect(page.locator('#route-loading')).toBeHidden();
});

test('keeps play available when Worker and Scheduler APIs are unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Worker', { value: class { constructor() { throw new Error('Workers blocked'); } } });
    Object.defineProperty(window, 'scheduler', { value: undefined });
  });
  await open(page);
  const point = await position(page);
  await page.locator('#scene canvas').click({ position: { x: point.x, y: point.y } });
  await expect.poll(async () => (await read(page)).moves).toBe(1);
  await page.locator('#undo').click(); await expect(page.locator('#undo')).toBeDisabled();
});

test('recovers when the worker asset cannot load', async ({ page, context }) => {
  await context.route('**/level.worker-*.js', route => route.abort());
  await open(page); expect((await read(page)).buses).toHaveLength(20);
  await expect(page.locator('#route-loading')).toBeHidden();
});

test('reuses bus resources on repeated undo and leaves a settled board idle', async ({ page }, info) => {
  await open(page);
  // No GPU draws are needed while the board is settled and has no highlight.
  await expect.poll(async () => page.evaluate(async () => {
    const count = Reflect.get(window, '__drawCount'), before = count();
    await new Promise(resolve => setTimeout(resolve, 150)); return count() - before;
  })).toBe(0);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const durations = await page.evaluate(async key => {
    const visuals = Reflect.get(window, '__visuals') as Map<string, { group: { uuid: string } }>;
    const original = new Map([...visuals].map(([id, v]) => [id, v.group.uuid]));
    const results: number[] = [];
    for (let i = 0; i < 8; i++) {
      document.querySelector<HTMLButtonElement>('[data-clear="true"][data-status="yard"]')!.click();
      const start = performance.now();
      const committed = new Promise<number>(resolve => {
        const undo = document.querySelector<HTMLButtonElement>('#undo')!;
        const observer = new MutationObserver(() => {
          if (!undo.disabled) return;
          observer.disconnect(); resolve(performance.now() - start);
        });
        observer.observe(undo, { attributes: true, attributeFilter: ['disabled'] });
      });
      document.querySelector<HTMLButtonElement>('#undo')!.click();
      // Observe the actual UI commit in a microtask, rather than measuring
      // when a later polling timer gets CPU after a software-rendered frame.
      results.push(await committed);
      for (const [id, visual] of visuals) if (visual.group.uuid !== original.get(id)) throw new Error('Undo rebuilt bus ' + id);
      if (JSON.parse(localStorage.getItem(key)!).active.moves !== 0) throw new Error('Undo did not persist');
    }
    return results;
  }, key);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await info.attach('undo-duration-ms-at-4x-cpu', { body: JSON.stringify(durations), contentType: 'application/json' });
  console.log(info.project.name + ' undo UI commits at 4x CPU (ms): ' + durations.map(value => value.toFixed(1)).join(', '));
  expect(Math.max(...durations)).toBeLessThan(250);
  await expect(page.locator('#undo')).toBeDisabled();
});

// Slow software WebGL can spend more than a hold between two input events.
// Pin game time so a test tap lasts exactly as long as the simulated gesture.
async function pauseInputClock(page: Page) {
  const time = new Date('2026-01-01T00:00:00Z');
  await page.clock.install({ time });
  await page.clock.pauseAt(new Date(time.getTime() + 10000));
}

async function hold(page: Page, { x, y }: { x: number; y: number }, touch: boolean, expected = page.locator('#waiting')) {
  await expect(expected).toBeHidden();
  if (touch) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await expect(expected).toBeVisible();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect(expected).toBeVisible();
    await page.mouse.up();
    await page.mouse.move(2, 2);
  }
  await expect(expected).toBeVisible();
}

const markedBuses = (page: Page) => page.evaluate(() => {
  const visuals: DepotScene['buses'] = Reflect.get(window, '__visuals');
  return [...visuals].filter(([, visual]) => visual.halo.visible).map(([id]) => id).sort();
});

async function tapAt(page: Page, point: { x: number; y: number }, touch: boolean) {
  if (touch) await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
}

async function chooseCount(page: Page, color: keyof typeof PALETTE, touch: boolean) {
  const button = page.locator('#waiting button').filter({ has: page.locator('[data-route="' + color + '"]') });
  if (touch) await button.tap();
  else await button.click();
}

const palette = Object.keys(PALETTE) as (keyof typeof PALETTE)[];

function countSlots(page: Page) {
  return page.locator('#waiting [data-route]').evaluateAll(faces => Object.fromEntries(faces.map(face => {
    const { x, y, width, height } = face.parentElement!.getBoundingClientRect();
    const number = face.querySelector('strong')!.getBoundingClientRect();
    return [face.getAttribute('data-route')!, {
      x: number.x + number.width / 2, y: number.y + number.height / 2, target: [x, y, width, height],
    }];
  })));
}

test('holding a bus reveals counts without a color and the first tap drives normally', async ({ page }, info) => {
  const mobile = info.project.name === 'mobile';
  await open(page);
  const initial: GameState = await read(page);
  const target = page.locator('[data-status="yard"][data-clear="true"][data-matches="true"]').last();
  const point = await position(page, (await target.getAttribute('data-bus-id'))!);
  const guide = page.locator('#waiting');
  await hold(page, point, mobile);
  await expect(guide.getByRole('button', { pressed: true })).toHaveCount(0);
  await expect(guide.locator('[data-selected]')).toHaveCount(0);
  await expect.poll(() => markedBuses(page)).toEqual([]);
  await expect(page.locator('#settings')).toBeEnabled();
  expect(await read(page)).toEqual(initial);

  await tapAt(page, point, mobile);
  await expect.poll(async () => (await read(page)).moves).toBe(initial.moves + 1);
  await expect.poll(async () => (await read(page)).boarded).toBeGreaterThan(initial.boarded);
  await expect(guide).toBeVisible();
  await expect(guide.locator('[data-selected]')).toHaveCount(0);
  const undo = page.locator('#undo');
  if (mobile) await undo.tap();
  else await undo.click();
  await expect(guide).toBeHidden();
  await expect(undo).toBeDisabled();
  expect((await read(page)).buses).toEqual(initial.buses);
});

test('only a number can focus a color, and a dimmed bus still drives on its first tap', async ({ page }, info) => {
  const mobile = info.project.name === 'mobile';
  await open(page);
  const initial: GameState = await read(page);
  const target = page.locator('[data-status="yard"][data-clear="true"][data-matches="true"]').last();
  const point = await position(page, (await target.getAttribute('data-bus-id'))!);
  const bus = initial.buses.find(bus => bus.id === point.id)!;
  const other = initial.queue.find(person => person.color !== bus.color)!.color;
  const guide = page.locator('#waiting');
  const selected = guide.locator('[data-selected]');
  await hold(page, point, mobile);
  await expect(selected).toHaveCount(0);
  await chooseCount(page, other, mobile);
  await expect(selected).toHaveAttribute('data-route', other);
  expect(await read(page)).toEqual(initial);
  await tapAt(page, point, mobile);
  await expect.poll(async () => (await read(page)).moves).toBe(initial.moves + 1);
  await expect(selected).toHaveAttribute('data-route', other);
  await expect.poll(async () => (await read(page)).boarded).toBeGreaterThan(initial.boarded);
  await expect(guide).toBeVisible();
  await expect(selected).toHaveAttribute('data-route', other);
});

test('a number widens on activation and stays selected as matching passengers board', async ({ page }, info) => {
  const mobile = info.project.name === 'mobile';
  await open(page);
  const initial: GameState = await read(page);
  const target = page.locator('[data-status="yard"][data-clear="true"][data-matches="true"]').last();
  const id = (await target.getAttribute('data-bus-id'))!;
  const { color } = initial.buses.find(bus => bus.id === id)!;
  const guide = page.locator('#waiting');
  const selected = guide.locator('[data-selected]');
  const counts = () => guide.locator('[data-route]').evaluateAll(nodes =>
    Object.fromEntries(nodes.map(node => [node.getAttribute('data-route'), Number(node.querySelector('strong')!.textContent)])));
  const expected = (state: GameState) => Object.fromEntries(palette.map(key =>
    [key, state.queue.filter(person => person.color === key).length]));
  const point = await position(page, id);
  await hold(page, point, mobile);
  expect(await counts()).toEqual(expected(initial));
  const slots = await countSlots(page);
  await expect(selected).toHaveCount(0);
  await chooseCount(page, color, mobile);
  await expect(selected).toHaveAttribute('data-route', color);
  await expect(selected).toHaveText(String(expected(initial)[color]));
  expect(await countSlots(page)).toEqual(slots);
  expect(await guide.locator('[data-route]').evaluateAll(nodes => {
    const active = nodes.find(node => node.hasAttribute('data-selected'))!;
    return nodes.some(node => node !== active) && nodes.every(node => node === active || active.clientWidth > node.clientWidth);
  })).toBe(true);
  await expect(page.locator('#waiting-total')).toContainText('Selected ' + PALETTE[color].name + ', ' + expected(initial)[color] + ' waiting');
  await expect(target).toHaveAccessibleDescription(expected(initial)[color] + ' waiting');
  await expect.poll(() => markedBuses(page)).toEqual(initial.buses.filter(bus => bus.color === color).map(bus => bus.id).sort());
  expect(await read(page)).toEqual(initial);
  await expect.poll(() => page.evaluate(async () => {
    const draws = Reflect.get(window, '__drawCount'), start = draws();
    await new Promise(resolve => setTimeout(resolve, 150));
    return draws() - start;
  })).toBe(0);

  // Holding a different bus returns to counts without selecting that bus.
  const other = initial.buses.find(bus => bus.color !== color)!;
  await hold(page, await position(page, other.id), mobile, page.locator('#waiting:not(:has([data-selected]))'));
  await expect(selected).toHaveCount(0);
  await expect.poll(() => markedBuses(page)).toEqual([]);
  expect(await counts()).toEqual(expected(initial));
  expect(await read(page)).toEqual(initial);
  await chooseCount(page, color, mobile);
  await expect(page.locator('#undo')).toBeDisabled();

  await tapAt(page, point, mobile);
  await expect(selected).toBeVisible();
  await expect(selected).toHaveAttribute('data-route', color);
  await expect.poll(async () => (await read(page)).boarded).toBeGreaterThan(0);
  await expect(page.locator('[data-status="docked"][data-matches="true"]')).toHaveCount(0);
  await expect(page.locator('#scene')).toHaveAttribute('data-boarding', 'false');
  const after: GameState = await read(page);
  expect(after.moves).toBe(initial.moves + 1);
  await expect(guide).toBeVisible();
  await expect(selected).toHaveAttribute('data-route', color);
  expect(await counts()).toEqual(expected(after));
  expect(await countSlots(page)).toEqual(slots);
  await expect.poll(() => markedBuses(page)).toEqual(after.buses
    .filter(bus => bus.color === color && bus.status === 'yard').map(bus => bus.id).sort());
  const undo = page.locator('#undo');
  const box = (await undo.boundingBox())!;
  const undoPoint = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await tapAt(page, undoPoint, mobile);
  await expect(guide).toBeHidden();
  expect((await read(page)).moves).toBe(after.moves);
  await tapAt(page, undoPoint, mobile);
  await expect(undo).toBeDisabled();
  await page.keyboard.press('m');
  expect(await counts()).toEqual(expected(initial));
  expect(await countSlots(page)).toEqual(slots);
});

test('floating counts keep fixed positions through color changes and clearing the highlight', async ({ page }, info) => {
  const mobile = info.project.name === 'mobile';
  await open(page);
  const initial: GameState = await read(page);
  await hold(page, { x: 12, y: 130 }, mobile);
  const slots = await countSlots(page);
  expect(Object.keys(slots)).toEqual(palette);
  const guide = page.locator('#waiting');
  const pressed = guide.getByRole('button', { pressed: true });
  const tapCount = async (color: keyof typeof PALETTE) => {
    const count = initial.queue.filter(person => person.color === color).length;
    const name = PALETTE[color].name + ', ' + count + ' waiting';
    // Keep tapping the original coordinates, even if the previous selection widened.
    await tapAt(page, slots[color], mobile);
    expect(await countSlots(page)).toEqual(slots);
    return name;
  };
  await expect(pressed).toHaveCount(0);
  const bubbles = await guide.locator('[data-route]').evaluateAll(faces =>
    faces.map(face => face.getBoundingClientRect().toJSON()));
  for (const [i, bubble] of bubbles.entries()) {
    expect(bubble.width).toBe(32);
    expect(bubble.height).toBeLessThanOrEqual(26);
    if (i) expect(bubble.left - bubbles[i - 1].right).toBe(2);
  }
  for (const color of palette) {
    const name = await tapCount(color);
    await expect(pressed).toHaveAccessibleName(name);
    await expect(pressed.locator('[data-selected]')).toHaveAttribute('data-route', color);
    await expect.poll(() => markedBuses(page)).toEqual(initial.buses.filter(bus => bus.color === color).map(bus => bus.id).sort());
    expect(await read(page)).toEqual(initial);
  }
  await tapCount(palette[palette.length - 1]);
  await expect(guide).toBeVisible();
  await expect(pressed).toHaveCount(0);
  await expect(guide.locator('[data-route]')).toHaveCount(palette.length);
  await expect.poll(() => markedBuses(page)).toEqual([]);
  await tapAt(page, { x: 12, y: 130 }, mobile);
  await expect(guide).toBeHidden();
  expect(await read(page)).toEqual(initial);
});

test('the wider count stays on screen when a landscape route reopens on a narrow phone', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 320, height: 568 });
  const active = new Game(18, undefined, { width: 22.5, height: 10.5, busTarget: 100 }, 931246422).state;
  const save = { version: 7, active, completed: [], best: {}, fast: false, sound: false };
  await page.addInitScript(({ key, save }) => localStorage.setItem(key, JSON.stringify(save)), { key, save });
  await open(page);
  await page.keyboard.press('m');
  const guide = page.locator('#waiting');
  await expect(guide).toBeVisible();
  await page.keyboard.press('ArrowRight');
  // Measure on the same frame as the click, before a later layout can correct the position.
  const bounds = await guide.evaluate(root => {
    const before = root.getBoundingClientRect();
    const button = root.querySelectorAll('button')[1];
    const face = button.querySelector('[data-route]')!;
    const narrow = face.clientWidth;
    button.click();
    const { left, right } = root.getBoundingClientRect();
    return { stable: left === before.left && right === before.right, left, right, wider: face.clientWidth > narrow };
  });
  expect(bounds.wider).toBe(true);
  expect(bounds.stable).toBe(true);
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(320);
});

test('holding empty space shows waiting colors and a tap outside dismisses the guide', async ({ page }, info) => {
  const mobile = info.project.name === 'mobile';
  if (mobile) await page.setViewportSize({ width: 568, height: 320 });
  await open(page);
  const initial: GameState = await read(page);
  const empty = { x: 16, y: 115 }; // Includes the margin outside the canvas on a short screen.
  const settings = (await page.locator('#settings').boundingBox())!;
  await hold(page, empty, mobile);
  const guide = page.locator('#waiting');
  const selected = guide.locator('[data-selected]');
  await expect(selected).toHaveCount(0);
  await expect(guide.locator('[data-route]')).toHaveCount(palette.length);
  const slots = await countSlots(page);
  const absent = initial.buses.find(bus => !initial.queue.some(person => person.color === bus.color))!;
  const zero = guide.locator('[data-route="' + absent.color + '"]');
  await expect(zero).toHaveText('0');
  // Empty colors keep their full fill, and the board shows through between buttons.
  const fill = await zero.evaluate(node => getComputedStyle(node).backgroundColor);
  await expect(guide).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  expect(await guide.evaluate(root => getComputedStyle(root, '::before').backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  await chooseCount(page, absent.color, mobile);
  await expect(selected).toHaveAttribute('data-route', absent.color);
  await expect(selected).toHaveCSS('background-color', fill);
  await tapAt(page, empty, mobile);
  await expect(guide).toBeHidden();

  await hold(page, await position(page, absent.id), mobile);
  await expect(selected).toHaveCount(0);
  await expect(zero).toHaveText('0');
  expect(await countSlots(page)).toEqual(slots);
  await chooseCount(page, initial.queue[0].color, mobile);
  const settingsPoint = { x: settings.x + settings.width / 2, y: settings.y + settings.height / 2 };
  await tapAt(page, settingsPoint, mobile);
  await expect(guide).toBeHidden();
  await expect(page.locator('#settings-panel')).toBeHidden();
  await expect.poll(() => markedBuses(page)).toEqual([]);
  expect(await read(page)).toEqual(initial);
  await tapAt(page, settingsPoint, mobile);
  await expect(page.locator('#settings-panel')).toBeVisible();
});

test('holding a blocked bus clears a hint and a normal tap still names the blocker', async ({ page }, info) => {
  const compact = info.project.name === 'mobile';
  if (compact) await page.setViewportSize({ width: 568, height: 320 });
  await open(page);
  const initial: GameState = await read(page);
  const guide = page.locator('#waiting');
  const hinted = page.locator('#bus-controls .hinted');
  const status = page.locator('#status');
  await page.keyboard.press('m');
  await page.locator('#hint').click();
  await expect(guide).toBeHidden();
  const suggested = await hinted.getAttribute('data-bus-id');
  const hint = initial.buses.find(bus => bus.id === suggested)!;
  await expect(status).toHaveText('Try the glowing ' + PALETTE[hint.color].name.toLowerCase() + ' bus.');
  if (compact) {
    // A second line covers the lower row of buses on short screens.
    const lines = await status.evaluate(node => Math.round(node.clientHeight / parseFloat(getComputedStyle(node).lineHeight)));
    expect(lines).toBe(1);
  }
  await expect.poll(() => markedBuses(page)).toEqual([suggested]);
  const bus = initial.buses.find(bus => collisionFor(bus, initial.buses))!;
  const { blocker } = collisionFor(bus, initial.buses)!;
  const point = await position(page, bus.id);
  await hold(page, point, compact);
  await expect(hinted).toHaveCount(0);
  await expect(status).toBeHidden();
  expect(await read(page)).toEqual(initial);
  await tapAt(page, point, compact);
  await expect(guide).toBeVisible();
  await expect(guide.locator('[data-selected]')).toHaveCount(0);
  await expect(status).toHaveText('A bump! Move the ' + PALETTE[blocker.color].name.toLowerCase() + ' bus first.');
  expect((await read(page)).moves).toBe(0);
});

test('the half-second hold cancels on drag, Escape or rotation and consumes the release', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const point = await position(page);
  const initial = await read(page);
  const guide = page.locator('#waiting');
  await pauseInputClock(page);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 24, point.y);
  await page.mouse.move(point.x, point.y);
  await page.clock.fastForward(550);
  await page.mouse.up();
  await expect(guide).toBeHidden();

  await page.mouse.down();
  await page.keyboard.press('Escape');
  await page.clock.fastForward(550);
  await page.mouse.up();
  await expect(guide).toBeHidden();

  await page.mouse.down();
  await page.clock.fastForward(499);
  await expect(guide).toBeHidden();
  await page.clock.fastForward(1);
  await expect(guide).toBeVisible();
  await page.mouse.up();
  await expect(guide).toBeVisible();
  await page.keyboard.press('m');
  await expect(guide).toBeHidden();

  const { width, height } = page.viewportSize()!;
  await page.mouse.down();
  await page.setViewportSize({ width: height, height: width });
  await expect.poll(() => page.locator('#scene canvas').evaluate(node => node.clientWidth)).not.toBe(width);
  await page.clock.fastForward(550);
  await page.mouse.up();
  await expect(guide).toBeHidden();
  expect(await read(page)).toEqual(initial);
});

test('shows press feedback, tolerates finger jitter, and ignores drags or cancelled touches', async ({ page }, info) => {
  await open(page);
  const point = await position(page);
  const cdp = await page.context().newCDPSession(page);
  await pauseInputClock(page);
  if (info.project.name === 'mobile') {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y }] });
  } else { await page.mouse.move(point.x, point.y); await page.mouse.down(); }
  await page.clock.fastForward(80);
  expect(await page.evaluate(id => Reflect.get(window, '__visuals').get(id).halo.visible, point.id)).toBe(true);
  if (info.project.name === 'mobile') {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x + 4, y: point.y + 3 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else { await page.mouse.move(point.x + 4, point.y + 3); await page.mouse.up(); }
  await expect(page.locator('#waiting')).toBeHidden();
  await page.clock.resume();
  await expect.poll(async () => (await read(page)).moves).toBe(1);
  expect((await read(page)).buses.find((bus: Bus) => bus.id === point.id).status).not.toBe('yard');
  await page.locator('#undo').click(); await expect(page.locator('#undo')).toBeDisabled();
  const next = await position(page), before = await read(page);
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(now + 10000));
  if (info.project.name === 'mobile') {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: next.x, y: next.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: next.x + 40, y: next.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: next.x, y: next.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  } else { await page.mouse.move(next.x, next.y); await page.mouse.down(); await page.mouse.move(next.x + 40, next.y); await page.mouse.up(); }
  await page.clock.fastForward(550);
  await expect(page.locator('#waiting')).toBeHidden();
  expect((await read(page)).moves).toBe(before.moves); expect((await read(page)).bumps).toBe(before.bumps);
});

test('accepts a bumped bus immediately after its blocker starts leaving', async ({ page }) => {
  await open(page);
  const state = await read(page), buses: Bus[] = state.buses;
  const bus = buses.find(bus => {
    const collision = collisionFor(bus, buses);
    return collision && !collisionFor(collision.blocker, buses) && !collisionFor(bus, buses.filter(other => other.id !== collision.blocker.id));
  })!;
  expect(bus).toBeDefined();
  const blocker = collisionFor(bus, buses)!.blocker;
  const after = await page.evaluate(({ bus, blocker, key }) => {
    for (const id of [bus, blocker, bus]) document.querySelector<HTMLButtonElement>('[data-bus-id="' + id + '"]')!.click();
    return JSON.parse(localStorage.getItem(key)!).active;
  }, { bus: bus.id, blocker: blocker.id, key });
  expect(after.bumps).toBe(1); expect(after.moves).toBe(2);
  expect(after.buses.find((other: Bus) => other.id === bus.id).status).toBe('arriving');
});

test('continues an interrupted bump from its visible position without snapping back', async ({ page }) => {
  await page.clock.install({ time: new Date('2030-01-01T10:00:00Z') });
  await open(page);
  await page.clock.pauseAt(new Date('2030-01-01T10:01:00Z'));
  const buses: Bus[] = (await read(page)).buses;
  const bus = buses.find(bus => {
    const collision = collisionFor(bus, buses);
    return collision && collision.distance > .3 && !collisionFor(collision.blocker, buses) && !collisionFor(bus, buses.filter(other => other.id !== collision.blocker.id));
  })!;
  expect(bus).toBeDefined();
  const blocker = collisionFor(bus, buses)!.blocker;
  await page.evaluate(id => {
    const group = Reflect.get(window, '__visuals').get(id).group;
    Reflect.set(window, '__bumpOrigin', { x: group.position.x, z: group.position.z });
    document.querySelector<HTMLButtonElement>('[data-bus-id="' + id + '"]')!.click();
  }, bus.id);
  await page.clock.runFor(150);
  const movement = await page.evaluate(({ bus, blocker }) => {
    const group = Reflect.get(window, '__visuals').get(bus).group, origin = Reflect.get(window, '__bumpOrigin');
    const before = { x: group.position.x, z: group.position.z };
    document.querySelector<HTMLButtonElement>('[data-bus-id="' + blocker + '"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-bus-id="' + bus + '"]')!.click();
    return { before, after: { x: group.position.x, z: group.position.z }, origin,
      reservedOrigin: Reflect.get(window, '__trafficRoutes').get(bus)?.points[0] };
  }, { bus: bus.id, blocker: blocker.id });
  expect(Math.hypot(movement.before.x - movement.origin.x, movement.before.z - movement.origin.z)).toBeGreaterThan(.08);
  expect(movement.after).toEqual(movement.before);
  expect(movement.reservedOrigin).toEqual(movement.origin);
  expect((await read(page)).moves).toBe(2);
  await page.clock.runFor(16);
  const firstFrame = await page.evaluate(id => {
    const position = Reflect.get(window, '__visuals').get(id).group.position;
    return { x: position.x, z: position.z };
  }, bus.id);
  const initialGap = Math.hypot(movement.before.x - movement.origin.x, movement.before.z - movement.origin.z);
  expect(Math.hypot(firstFrame.x - movement.origin.x, firstFrame.z - movement.origin.z)).toBeGreaterThan(initialGap * .5);
  await page.clock.runFor(130);
  const routeOrigin = await page.evaluate(id => Reflect.get(window, '__trafficRoutes').get(id)?.points[0], bus.id);
  expect(routeOrigin).toEqual(movement.origin);
});

test('handles two overlapping finger taps independently', async ({ page }) => {
  await open(page);
  const ids = await page.locator('[data-clear="true"][data-status="yard"]').evaluateAll(nodes => nodes.slice(-2).map(node => (node as HTMLElement).dataset.busId!));
  const a = await position(page, ids[0]), b = await position(page, ids[1]);
  const cdp = await page.context().newCDPSession(page);
  await pauseInputClock(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 0, x: a.x, y: a.y }, { id: 1, x: b.x, y: b.y }] });
  await page.clock.fastForward(80);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.locator('#waiting')).toBeHidden();
  await page.clock.resume();
  await expect.poll(async () => (await read(page)).moves).toBe(2);
  for (const id of ids) expect((await read(page)).buses.find((bus: Bus) => bus.id === id).status).not.toBe('yard');
});

test('offers a saved-progress reload when the graphics context is lost', async ({ page }) => {
  await open(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-clear="true"][data-status="yard"]')!.click());
  await page.evaluate(() => document.querySelector<HTMLCanvasElement>('#scene canvas')!.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await expect(page.locator('#loading-title')).toHaveText('The graphics paused');
  await expect(page.locator('#loading-detail')).toContainText('Your route is saved');
  await expect(page.locator('main')).toHaveAttribute('inert', '');
  await page.getByRole('button', { name: 'Reload game' }).click();
  await expect(page.locator('#scene')).toHaveAttribute('aria-busy', 'false');
  expect((await read(page)).moves).toBe(1);
});

test('undo during group boarding preserves passengers and cancels stale animations', async ({ page }) => {
  await open(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-clear="true"][data-matches="true"][data-status="yard"]')!.click());
  await page.waitForFunction(() => document.querySelector<HTMLElement>('#scene')!.dataset.boarding === 'true');
  const { before, after, boarding } = await page.evaluate(async key => {
    const before = JSON.parse(localStorage.getItem(key)!).active;
    document.querySelector<HTMLButtonElement>('[data-clear="true"][data-status="yard"]')!.click();
    const scene = document.querySelector<HTMLElement>('#scene')!;
    // Capture the undo commit before the next frame legitimately boards another group.
    const committed = new Promise<void>(resolve => {
      const observer = new MutationObserver(() => {
        if (JSON.parse(localStorage.getItem(key)!).active.moves !== before.moves) return;
        observer.disconnect(); resolve();
      });
      observer.observe(scene, { attributes: true, attributeFilter: ['data-boarding'] });
    });
    document.querySelector<HTMLButtonElement>('#undo')!.click();
    await committed;
    return { before, after: JSON.parse(localStorage.getItem(key)!).active, boarding: scene.dataset.boarding };
  }, key);
  expect(before.boarded).toBeGreaterThan(0);
  expect(validState(after)).toBe(true);
  expect(after).toEqual(new Game(after.level, before).state);
  expect(boarding).toBe('false');
  await page.locator('#undo').click(); await expect(page.locator('#undo')).toBeDisabled();
  expect((await read(page)).boarded).toBe(0);
});

test('waiting passengers stay put while refills walk into the empty spots', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async key => {
    const people: DepotScene['people'] = Reflect.get(window, '__passengers');
    const queueIds = new Set<number>(JSON.parse(localStorage.getItem(key)!).active.queue.map((p: { id: number }) => p.id));
    const start = new Map([...people].map(([id, p]) => [id, p.mesh.position.clone()]));
    const initialSpots = new Set([...queueIds].map(id => start.get(id)!.toArray().join(',')));
    const bus = document.querySelector<HTMLButtonElement>('[data-clear="true"][data-matches="true"][data-status="yard"]')!;
    bus.click();
    let refill = 0, waiting = 0, largestColumnShift = 0, largestSway = 0, largestWaiterMove = 0;
    const deadline = performance.now() + 45_000;
    while (performance.now() < deadline) {
      await new Promise(requestAnimationFrame);
      refill = 0; waiting = 0;
      let moving = false;
      for (const [id, p] of people) {
        if (p.boarding) continue;
        const origin = start.get(id);
        largestSway = Math.max(largestSway, Math.abs(p.mesh.rotation.z), Math.abs(p.mesh.position.y - p.target.y));
        if (queueIds.has(id) && p.color !== bus.dataset.color) {
          waiting++; largestWaiterMove = Math.max(largestWaiterMove, origin!.distanceTo(p.mesh.position));
        } else if (!queueIds.has(id) && Math.abs(p.target.x) < 2) {
          refill++;
        } else if (origin && Math.abs(p.target.x) > 3) {
          largestColumnShift = Math.max(largestColumnShift, Math.abs(origin.x - p.target.x));
        }
        moving ||= !p.mesh.position.equals(p.target);
      }
      if (!moving && refill > 0 && document.querySelector<HTMLElement>('#scene')!.dataset.boarding === 'false') {
        const slots = new Set([...people.values()].filter(p => !p.boarding && Math.abs(p.target.x) < 2)
          .map(p => p.mesh.position.toArray().join(',')));
        const filledOriginalSpots = slots.size === initialSpots.size && [...slots].every(slot => initialSpots.has(slot));
        return { refill, waiting, largestColumnShift, largestSway, largestWaiterMove, filledOriginalSpots };
      }
    }
    throw new Error('Passengers did not settle after boarding');
  }, key);
  expect(result.refill).toBeGreaterThan(0);
  expect(result.waiting).toBeGreaterThan(0);
  expect(result.filledOriginalSpots).toBe(true);
  expect(result.largestWaiterMove).toBe(0);
  expect(result.largestSway).toBe(0);
  // The curved side rail shifts a column by at most .2 across the entire lane.
  expect(result.largestColumnShift).toBeLessThanOrEqual(.201);
});
