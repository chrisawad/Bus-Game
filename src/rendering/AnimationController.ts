export type AnimationTrack = {
  duration: number;
  update: (progress: number) => void;
  done?: () => void;
};

type Tick = (seconds: number) => void;

/** All motion shares the game's clock, including pause, fast play, and undo. */
export class AnimationController {
  private readonly jobs = new Set<Tick>();

  constructor(private readonly reduced: boolean, private readonly wake: () => void) {}

  get active() { return this.jobs.size > 0; }

  play(duration: number, update: AnimationTrack['update'], done?: () => void) {
    return this.playGroup([{ duration, update }], done);
  }

  /** Complete once every track and the optional minimum display time have finished. */
  playGroup(tracks: readonly AnimationTrack[], done?: () => void, minimum = 0) {
    const duration = (seconds: number) => this.reduced ? Math.min(seconds, .22) : seconds;
    const remaining = new Set(tracks);
    let elapsed = 0;
    const tick: Tick = dt => {
      elapsed += dt;
      for (const track of remaining) {
        const seconds = duration(track.duration);
        const progress = elapsed >= seconds ? 1 : elapsed / seconds;
        track.update(progress);
        if (!this.jobs.has(tick)) return;
        if (progress === 1) {
          remaining.delete(track);
          track.done?.();
          if (!this.jobs.has(tick)) return;
        }
      }
      if (!remaining.size && elapsed >= duration(minimum)) {
        this.jobs.delete(tick);
        done?.();
      }
    };
    this.jobs.add(tick);
    this.wake();
    return () => { this.jobs.delete(tick); };
  }

  advance(dt: number) {
    // Jobs started by a completion callback begin on the next frame.
    for (const tick of [...this.jobs]) if (this.jobs.has(tick)) tick(dt);
  }

  clear() { this.jobs.clear(); }
}
