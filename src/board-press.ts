const HOLD_MS = 500;
const TAP_SLOP = 12;

type BoardPoint = { x: number; y: number };
type Press = BoardPoint & { id?: string; timer: number };
export type BoardActions = {
  tap: (id?: string) => void;
  hold: (id?: string) => void;
};

// Listen on the whole play area so the blank margins also work on short screens.
// A pointer can finish exactly once, as a tap, a hold, or a cancellation.
export function bindBoardPress(surface: HTMLElement, hit: (event: PointerEvent) => string | undefined,
  actions: BoardActions, invalidate: () => void) {
  const active = new Map<number, Press>();
  const isBoard = (target: EventTarget | null) =>
    target instanceof Element && !target.closest('button, a, .control-bar, #waiting');
  const moved = (event: PointerEvent, press: Press) =>
    Math.hypot(event.clientX - press.x, event.clientY - press.y) > TAP_SLOP;

  function take(pointerId: number) {
    const press = active.get(pointerId);
    if (!press) return;
    clearTimeout(press.timer);
    active.delete(pointerId);
    invalidate();
    return press;
  }
  function cancel() {
    for (const id of active.keys()) take(id);
  }

  surface.addEventListener('pointerdown', event => {
    if (event.button !== 0 || (!event.isPrimary && event.pointerType !== 'touch') || !isBoard(event.target)) return;
    const { pointerId, clientX: x, clientY: y } = event;
    const id = hit(event);
    surface.setPointerCapture(pointerId);
    const timer = window.setTimeout(() => {
      const press = take(pointerId);
      if (press) actions.hold(press.id);
    }, HOLD_MS);
    active.set(pointerId, { id, x, y, timer });
    invalidate();
  });
  surface.addEventListener('pointermove', event => {
    const press = active.get(event.pointerId);
    if (press && moved(event, press)) take(event.pointerId);
  });
  surface.addEventListener('pointerup', event => {
    const press = take(event.pointerId);
    if (press && event.button === 0 && !moved(event, press)) actions.tap(press.id);
  });
  surface.addEventListener('pointercancel', event => take(event.pointerId));
  surface.addEventListener('lostpointercapture', event => take(event.pointerId));
  // Board touches are handled by pointerup. A synthesized click can be
  // retargeted to a control that the dismissal just made interactive again.
  surface.addEventListener('touchend', event => {
    if (event.cancelable && isBoard(event.target)) event.preventDefault();
  }, { passive: false });
  surface.addEventListener('contextmenu', event => {
    if (isBoard(event.target)) event.preventDefault();
  });
  window.addEventListener('blur', cancel);
  document.addEventListener('visibilitychange', cancel);
  return { active, cancel };
}
