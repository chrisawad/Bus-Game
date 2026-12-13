import { test, expect, type Page } from '@playwright/test';
import { Game } from '../src/game';
import { fitYard, yardForLevel } from '../src/yard';
import { SAVE_KEY, type Save } from '../src/storage';

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
});

async function play(page: Page) {
  await page.goto('./');
  await expect(page.locator('#scene')).toHaveAttribute('aria-busy', 'false');
}

const save = (page: Page): Promise<Save> =>
  page.evaluate(key => JSON.parse(localStorage.getItem(key)!), SAVE_KEY);

test('a stale tab cannot roll back a newer move when leaving last', async ({ page, context }) => {
  await play(page);
  const other = await context.newPage();
  await play(other);
  await page.bringToFront();
  await page.locator('[data-status="yard"][data-clear="true"]').last().evaluate(node => (node as HTMLElement).click());
  expect((await save(page)).active.moves).toBe(1);
  await page.goto('about:blank');
  expect((await save(other)).active.moves).toBe(1);
  await other.goto('about:blank');
  await play(page);
  expect((await save(page)).active.moves).toBe(1);
  await page.locator('#undo').click();
  await expect.poll(async () => (await save(page)).active.moves).toBe(0);
});

function beforeJam(): Game {
  const game = new Game(1, undefined, yardForLevel(1, fitYard(390, 670)), 4);
  for (const id of [8, 11, 13, 7, 6, 18, 1]) {
    const bus = 'bus-' + id;
    expect(game.dispatch(bus).type).toBe('drive');
    game.arrive(bus);
    for (let wave = game.boardAvailable(); wave; wave = game.boardAvailable()) {
      for (const full of wave.fullBuses) game.depart(full.id);
    }
  }
  return game;
}

test('avoids a losing hint, then recovers an actual jam after reload', async ({ page }) => {
  const game = beforeJam();
  const start: Save = { version: 7, active: game.state, completed: [], best: {}, sound: false, fast: true };
  await page.addInitScript(({ key, start }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(start));
  }, { key: SAVE_KEY, start });
  await play(page);
  await page.locator('#hint').click();
  const hinted = await page.locator('.hinted').getAttribute('data-bus-id');
  expect(hinted).not.toBe('bus-0');
  await page.locator('[data-bus-id="bus-0"]').evaluate(node => (node as HTMLElement).click());
  const undo = page.getByRole('button', { name: 'Undo last dispatch' });
  await expect(undo).toBeVisible();
  await page.reload();
  await expect(page.locator('#scene')).toHaveAttribute('aria-busy', 'false');
  await undo.click();
  await expect(page.locator('#dialog')).not.toBeVisible();
  await expect.poll(async () => (await save(page)).active).toEqual(game.state);
  await page.locator('[data-bus-id="bus-14"]').evaluate(node => (node as HTMLElement).click());
  await expect.poll(async () => (await save(page)).active.buses.find(bus => bus.id === 'bus-14')?.status).toBe('gone');
  expect((await save(page)).active.phase).toBe('playing');
});
