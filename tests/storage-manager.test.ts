import { afterEach, describe, expect, it, vi } from 'vitest';
import { Game, makeLevel } from '../src/game';
import { decodeSave, SaveManager, SAVE_KEY, type Save } from '../src/storage';
import { fitYard, yardForLevel } from '../src/yard';

function setup() {
  const initial: Save = {
    version: 7, active: makeLevel(1, yardForLevel(1, fitYard(390, 670)), 4),
    completed: [], best: {}, sound: false, fast: false,
  };
  const data = new Map([[SAVE_KEY, JSON.stringify(initial)]]);
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: vi.fn((key: string, raw: string) => { data.set(key, raw); }),
    removeItem: (key: string) => data.delete(key),
  };
  vi.stubGlobal('localStorage', storage);
  function openTab() {
    const manager = new SaveManager();
    const save = decodeSave(manager.readSaveText())!;
    return { manager, save };
  }
  return { data, storage, openTab, latest: () => decodeSave(data.get(SAVE_KEY)!)! };
}

function dispatch(save: Save) {
  const game = new Game(save.active.level, save.active);
  game.dispatch(game.movable[0].id);
  save.active = game.state;
  save.undo = game.undoCheckpoint;
}

afterEach(() => vi.unstubAllGlobals());

describe('independent Bus Jam windows', () => {
  it('does not overwrite the first save while another empty window finishes preparing its board', () => {
    const { data, openTab, latest } = setup();
    const { save } = openTab();
    data.clear();
    const first = new SaveManager(), slow = new SaveManager();
    expect(first.readSaveText()).toBeNull();
    expect(slow.readSaveText()).toBeNull();
    const untouched = structuredClone(save);
    dispatch(save);
    expect(first.writeSave(save)).toBe(true);
    expect(slow.writeSave(untouched)).toBe(false);
    expect(slow.conflict).toBe(true);
    expect(latest().active.moves).toBe(1);
  });

  it('protects a newer parked route when its level was already open here', () => {
    const { data, openTab } = setup();
    const { manager, save } = openTab();
    expect(manager.readParkedRoute(1)).toBeNull();
    const newer = structuredClone(save);
    dispatch(newer);
    data.set(SAVE_KEY + '-route-1', JSON.stringify(newer));
    manager.parkRoute(save);
    expect(decodeSave(manager.readParkedRoute(1))?.active.moves).toBe(1);
  });

  it('protects a newer board during async boot, stale edits, tab closure and route changes', () => {
    const { data, openTab, latest } = setup();
    const a = openTab(), b = openTab();
    dispatch(a.save);
    expect(a.manager.writeSave(a.save)).toBe(true);
    expect(b.manager.writeSave(b.save)).toBe(false);
    expect(b.manager.conflict).toBe(true);
    b.save.active.bumps++;
    b.save.sound = true;
    expect(b.manager.writeSave(b.save)).toBe(false);
    b.manager.parkRoute(b.save);
    expect(data.has(SAVE_KEY + '-route-1')).toBe(false);
    expect(latest().active).toEqual(a.save.active);
    expect(latest().undo).toEqual(a.save.undo);
    expect(latest().sound).toBe(true);
    expect(a.manager.writeSave(a.save)).toBe(true);
    expect(latest().sound).toBe(true);
  });

  it('merges independent preferences and keeps completion records across later saves', () => {
    const { openTab, latest } = setup();
    const a = openTab(), b = openTab();
    a.save.fast = true;
    a.save.completed.push(3);
    a.save.best[3] = 4;
    a.manager.writeSave(a.save);
    b.save.sound = true;
    b.save.completed.push(2);
    b.save.best = { 2: 3, 3: 5 };
    expect(b.manager.writeSave(b.save)).toBe(true);
    dispatch(b.save);
    expect(b.manager.writeSave(b.save)).toBe(true);
    expect(latest()).toMatchObject({ fast: true, sound: true, best: { 2: 3, 3: 4 } });
    expect(latest().completed.sort()).toEqual([2, 3]);
  });

  it('keeps an independently changed match guide when an older tab saves another preference', () => {
    const { openTab, latest } = setup();
    const a = openTab(), b = openTab();
    a.save.matchGuide = false;
    expect(a.manager.writeSave(a.save)).toBe(true);
    // An absent value in old v7 saves means the guide is on.
    b.save.matchGuide = true;
    b.save.fast = true;
    expect(b.manager.writeSave(b.save)).toBe(true);
    expect(latest()).toMatchObject({ matchGuide: false, fast: true });
    a.save.matchGuide = true;
    expect(a.manager.writeSave(a.save)).toBe(true);
    expect(latest()).toMatchObject({ matchGuide: true, fast: true });
    expect(decodeSave(JSON.stringify({ ...a.save, matchGuide: 'no' }))?.matchGuide).toBeUndefined();
  });

  it('keeps the last undo checkpoint for both active and parked routes, ignoring invalid ones', () => {
    const { data, openTab, latest } = setup();
    const { manager, save } = openTab();
    dispatch(save);
    manager.writeSave(save);
    manager.parkRoute(save);
    for (const restored of [latest(), decodeSave(manager.readParkedRoute(1))!]) {
      const game = new Game(1, restored.active);
      game.restoreUndo(restored.undo);
      expect(game.undo()).toBe(true);
      expect(game.state.moves).toBe(0);
    }
    data.set(SAVE_KEY, JSON.stringify({ ...save, undo: { invalid: true } }));
    expect(latest().undo).toBeUndefined();
    expect(latest().active.moves).toBe(1);
  });

  it('skips identical writes but verifies a forced save and allows a retry', () => {
    const { storage, openTab } = setup();
    const { manager, save } = openTab();
    expect(manager.writeSave(save)).toBe(true);
    expect(storage.setItem).not.toHaveBeenCalled();
    storage.setItem.mockImplementationOnce(() => { throw new Error('Quota exceeded'); });
    expect(manager.writeSave(save, true)).toBe(false);
    expect(manager.conflict).toBe(false);
    expect(manager.writeSave(save, true)).toBe(true);
    expect(storage.setItem).toHaveBeenCalledTimes(2);
  });

  it('retains unsaved parked routes within the tab when storage is denied', () => {
    const { openTab } = setup();
    const { manager, save } = openTab();
    vi.stubGlobal('localStorage', undefined);
    dispatch(save);
    expect(manager.writeSave(save)).toBe(false);
    manager.parkRoute(save);
    expect(decodeSave(manager.readParkedRoute(1))?.active).toEqual(save.active);
  });
});
