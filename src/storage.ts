import { makeLevel, validState, validCheckpoint, DEFAULT_YARD, type GameState, type UndoCheckpoint, type YardSize } from './game';
import { yardForLevel } from './yard';
export const SAVE_KEY = 'bus-jam-v1';
export const LEGACY_SAVE_KEY = 'bus-bloom-v1';
export type Save = {
  version: 7; active: GameState; completed: number[]; best: Record<string, number>;
  sound: boolean; fast: boolean; winVoice?: boolean; matchGuide?: boolean; undo?: UndoCheckpoint;
};
export function readSave(yard: YardSize = DEFAULT_YARD): (Save & { migrated?: boolean }) | null {
  return decodeSave(readSaveText(), yard);
}
function currentText() {
  return localStorage.getItem(SAVE_KEY) || localStorage.getItem(LEGACY_SAVE_KEY) || null;
}
export function readSaveText(): string | null {
  try { return currentText(); }
  catch { return null; }
}
export function decodeSave(raw: string | null, yard: YardSize = DEFAULT_YARD): (Save & { migrated?: boolean }) | null {
  try {
    const s = JSON.parse(raw || 'null');
    if (!s || ![1, 2, 3, 4, 5, 6, 7].includes(s.version) || !Array.isArray(s.completed) ||
      !s.completed.every((n: number) => Number.isInteger(n) && n > 0 && n <= 9999) || typeof s.sound !== 'boolean' ||
      typeof s.fast !== 'boolean' || !s.best || typeof s.best !== 'object' || Array.isArray(s.best) ||
      !Object.entries(s.best).every(([level, moves]) => /^[1-9]\d{0,3}$/.test(level) && Number.isInteger(moves) && (moves as number) >= 0)) return null;
    if (s.version < 7) {
      const level = s.active?.level;
      if (!Number.isInteger(level) || level < 1 || level > 9999) return null;
      return { version: 7, active: makeLevel(level, yardForLevel(level, yard), Math.floor(Math.random() * 0x100000000)), completed: s.completed, best: {}, sound: s.sound, fast: s.fast, migrated: true };
    }
    if (!validState(s.active)) return null;
    if (s.undo !== undefined && !validCheckpoint(s.undo, s.active)) delete s.undo;
    if (typeof s.winVoice !== 'boolean') delete s.winVoice;
    if (typeof s.matchGuide !== 'boolean') delete s.matchGuide;
    delete s.migrated;
    return s;
  } catch { return null; }
}
export function writeSave(save: Save): boolean {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); return true; }
  catch { return false; }
}

type Preferences = Pick<Save, 'fast' | 'sound' | 'winVoice' | 'matchGuide'>;

function mergeProgress(remote: Save, local: Save, previous: Preferences, conflict: boolean): Save {
  const best = { ...remote.best };
  for (const [route, moves] of Object.entries(local.best)) {
    best[route] = Math.min(best[route] ?? Infinity, moves);
  }
  return {
    ...(conflict ? remote : local),
    completed: [...new Set([...remote.completed, ...local.completed])], best,
    sound: local.sound === previous.sound ? remote.sound : local.sound,
    fast: local.fast === previous.fast ? remote.fast : local.fast,
    winVoice: Boolean(local.winVoice) === Boolean(previous.winVoice) ? remote.winVoice : local.winVoice,
    matchGuide: (local.matchGuide ?? true) === (previous.matchGuide ?? true) ? remote.matchGuide : local.matchGuide,
  };
}

const routeKey = (level: number) => SAVE_KEY + '-route-' + level;

// One manager per window. Capture the exact revision before the async level load.
// A move count can't identify a revision because undo and restart both lower it.
export class SaveManager {
  private revision: string | null = null;
  private previous?: Preferences;
  private merged?: Save;
  private parked?: { level: number; revision: string | null };
  private readonly sessionRoutes = new Map<number, string | null>();
  conflict = false;

  readSaveText() {
    this.previous = undefined;
    this.merged = undefined;
    this.parked = undefined;
    this.conflict = false;
    this.revision = readSaveText();
    return this.revision;
  }

  writeSave(save: Save, force = false): boolean {
    try {
      const current = currentText();
      if (current !== this.revision) {
        const base = decodeSave(this.revision), remote = decodeSave(current);
        if (!base || !remote || base.migrated || remote.migrated) {
          this.conflict = true;
          return false;
        }
        // Keep the newer board and its undo together, even if this tab keeps playing.
        this.conflict ||= JSON.stringify(base.active) !== JSON.stringify(remote.active) ||
          JSON.stringify(base.undo) !== JSON.stringify(remote.undo);
        this.previous ??= base;
        this.merged = remote;
      }
      if (this.conflict && !this.merged) return false;
      const next = this.merged && this.previous
        ? mergeProgress(this.merged, save, this.previous, this.conflict) : save;
      const raw = JSON.stringify(next);
      if (force || raw !== current) {
        // Another window could have progressed during validation of a large route.
        if (current !== currentText()) return false;
        localStorage.setItem(SAVE_KEY, raw);
      }
      this.revision = raw;
      this.previous = { sound: save.sound, fast: save.fast, winVoice: save.winVoice, matchGuide: save.matchGuide };
      if (this.merged) this.merged = next;
      return !this.conflict;
    } catch { return false; }
  }

  readParkedRoute(level: number): string | null {
    if (this.sessionRoutes.has(level)) return this.sessionRoutes.get(level) ?? null;
    try {
      const revision = localStorage.getItem(routeKey(level));
      this.parked = { level, revision };
      return revision;
    } catch { return null; }
  }

  parkRoute(save: Save) {
    const level = save.active.level, key = routeKey(level);
    const saved = this.writeSave(save);
    if (this.conflict) return;
    const raw = save.active.phase === 'won' ? null : saved ? this.revision : JSON.stringify(save);
    // A failed or superseded active save must not publish an older parked route.
    if (!saved) {
      this.sessionRoutes.set(level, raw);
      return;
    }
    try {
      const current = localStorage.getItem(key);
      if (currentText() !== this.revision || (this.parked?.level === level && this.parked.revision !== current)) return;
      if (raw !== current) {
        if (raw === null) localStorage.removeItem(key);
        else localStorage.setItem(key, raw);
      }
      this.parked = { level, revision: raw };
      this.sessionRoutes.delete(level);
    } catch { this.sessionRoutes.set(level, raw); }
  }
}
