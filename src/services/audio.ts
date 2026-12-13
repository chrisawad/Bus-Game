import { createWinAudio } from '../win-audio';
import type { Save } from '../storage';

export function createGameAudio(progress: Pick<Save, 'sound' | 'winVoice'>) {
  let audioContext: AudioContext | undefined;
  let audioReady = false;
  const winAudio = createWinAudio();
  function tone(kind: 'tap' | 'bump' | 'board' | 'depart' | 'win' | 'full') {
    if (!progress.sound || !audioReady) return;
    try {
      const context = audioContext ??= new AudioContext();
      void context.resume().catch(() => {});
      if (kind === 'win') {
        void winAudio.play(context, progress.winVoice === true).catch(() => {});
        return;
      }
      const now = context.currentTime;
      if (kind === 'full') {
        const notes = [
          { delay: 0, from: 392, to: 349, duration: .08 },
          { delay: .105, from: 294, to: 220, duration: .14 },
        ];
        for (const note of notes) {
          const oscillator = context.createOscillator(), gain = context.createGain();
          const start = now + note.delay, end = start + note.duration;
          oscillator.type = 'sine';
          oscillator.frequency.setValueAtTime(note.from, start);
          oscillator.frequency.exponentialRampToValueAtTime(note.to, end);
          gain.gain.setValueAtTime(0, start);
          gain.gain.linearRampToValueAtTime(.06, start + .006);
          gain.gain.exponentialRampToValueAtTime(.001, end - .008);
          gain.gain.linearRampToValueAtTime(0, end);
          oscillator.connect(gain); gain.connect(context.destination); oscillator.start(start); oscillator.stop(end);
        }
        return;
      }
      const oscillator = context.createOscillator(), gain = context.createGain();
      oscillator.type = kind === 'bump' ? 'triangle' : 'sine';
      const freq = { tap: 390, bump: 110, board: 640, depart: 440 }[kind];
      oscillator.frequency.setValueAtTime(freq, now);
      oscillator.frequency.exponentialRampToValueAtTime(kind === 'bump' ? 55 : freq * 1.4, now + .12);
      gain.gain.setValueAtTime(kind === 'board' ? .025 : .065, now);
      gain.gain.exponentialRampToValueAtTime(.001, now + .18);
      oscillator.connect(gain); gain.connect(context.destination); oscillator.start(now); oscillator.stop(now + .2);
    } catch { /* Play remains available without audio. */ }
  }
  return {
    tone,
    enable() { audioReady = true; },
    stopWin() { winAudio.stop(); },
  };
}
