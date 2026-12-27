import './style.css';
import { registerSW } from 'virtual:pwa-register';
import { Game, PALETTE, collisionFor, type Bus } from './game';
import { RouteSession, type RouteEvent } from './engine/route-session';
import { DepotScene } from './scene';
import { SaveManager, type Save } from './storage';
import { createWinCelebration } from './celebration';
import { createGameAudio } from './services/audio';
import { setupSettings } from './settings';
import { setupInstall, publicGameUrl } from './install';
import { prepareLevel } from './level-loader';
import { afterPaint, createFrameLoop } from './scheduling';
import { el, icon } from './ui/dom';
import { mountGame, currentYard, playArea } from './ui/shell';
import { createHud, say, updatePreferences } from './ui/hud';
import { renderDialog, syncInstallDialog, type DialogKind } from './ui/dialogs';

const newCrowdSeed = () => Math.floor(Math.random() * 0x100000000);
let game: Game;
const progress: Omit<Save, 'active' | 'undo'> = { version: 7, completed: [], best: {}, sound: false, fast: false };
let scene: DepotScene;
let ready = false, transitioning = true;
let graphicsFailed = false;
let session: RouteSession;
let modal: DialogKind | null = null;
let updateAvailable: (() => void) | null = null;
let updatePrompted = false, applyingUpdate = false;
const saves = new SaveManager();
const audio = createGameAudio(progress);
const { tone } = audio;

mountGame();
const hud = createHud(selectBus, color => scene.showMatches(color));
const settings = setupSettings(el<HTMLButtonElement>('#settings'), el('#settings-panel'), el<HTMLButtonElement>('#settings-close'), () => queueMicrotask(showPendingNotice));
const confettiCanvas = el<HTMLCanvasElement>('#win-confetti');
const celebration = createWinCelebration(confettiCanvas);
function stopCelebration() {
  celebration.stop(); audio.stopWin(); confettiCanvas.hidden = true;
}

// Sleep between actions. A resize can still reframe a paused board.
const frames = createFrameLoop((dt, now) => {
  if (!ready || transitioning) return false;
  scene.advanceView(now);
  if (modal && modal !== 'won') {
    if (scene.dirty) scene.render();
    return scene.needsViewFrame;
  }
  const elapsed = dt * (progress.fast ? 2 : 1);
  scene.update(elapsed);
  if (!modal) session.advance(elapsed);
  return scene.needsFrame || (!modal && session.needsFrame);
});
document.addEventListener('visibilitychange', frames.wake);
window.addEventListener('pageshow', frames.wake);

function setLoading(active: boolean, title = 'Opening the depot…', detail = 'Getting your buses and passengers ready.') {
  if (graphicsFailed && !active) return;
  transitioning = active;
  if (active) cancelBoardInput();
  if (!active) {
    frames.wake();
    queueMicrotask(showPendingNotice);
  }
  el('#loading-title').textContent = title; el('#loading-detail').textContent = detail;
  el('#route-loading').hidden = !active;
  el('#route-loading').setAttribute('role', 'status'); el('#route-loading').dataset.failed = 'false';
  el('#loading-reload').hidden = true; el('.loading-track').hidden = false;
  el('#scene').setAttribute('aria-busy', String(active));
  el('main').inert = active; el('header').inert = active;
}
function showFailure(title: string, detail: string) {
  settings.close();
  if (modal !== 'install') closeDialog();
  setLoading(true, title, detail);
  graphicsFailed = true;
  el('#route-loading').setAttribute('role', 'alert'); el('#route-loading').dataset.failed = 'true';
  el('.loading-track').hidden = true; el('#loading-reload').hidden = false; el('#loading-reload').focus();
  el('#loading-install-help').hidden = installFlow.isInstalled();
  showPendingNotice();
}
el('#loading-reload').addEventListener('click', () => location.reload());
setLoading(true);

function snapshot(): Save {
  return { ...progress, active: game.state, undo: game.undoCheckpoint };
}

let saveStatus = '';
function persist(force = false) {
  if (!game) return false;
  const ok = saves.writeSave(snapshot(), force);
  const status = ok ? 'Progress saved' : saves.conflict ? 'Newer progress in another tab. Reload to continue.' : 'Save unavailable';
  if (status !== saveStatus) {
    saveStatus = status;
    el('#save-state').innerHTML = icon(ok ? 'check' : 'help') + status;
    el('#save-state').title = ok ? 'Saved locally on this device' : status;
    if (saves.conflict) say(status, true, 0);
  }
  return ok;
}

function sync(reason: RouteEvent['type'] | 'reset') {
  const s = game.state;
  scene.state = s;
  scene.dirty = true;
  hud.update(session, scene, reason === 'reset' || reason === 'dispatched');
  if (s.phase === 'won') {
    if (!progress.completed.includes(s.level)) progress.completed.push(s.level);
    progress.best[s.level] = Math.min(progress.best[s.level] ?? Infinity, s.moves);
  }
  if (reason !== 'refilled') persist();
  if (s.phase !== 'playing' && modal !== s.phase) {
    showDialog(s.phase);
    if (s.phase === 'won' && reason === 'departed') {
      confettiCanvas.hidden = false;
      celebration.play();
      tone('win');
    }
  }
  frames.wake();
}

function handleRouteEvent(event: RouteEvent) {
  switch (event.type) {
    case 'dispatched':
      tone('tap');
      el('#status-strip').hidden = true;
      scene.drive(event.bus, event.arrive, event.points);
      break;
    case 'boarding':
      el('#scene').dataset.boarders = String(event.wave.boardings.length);
      scene.boardWave(event.wave.boardings, event.finish);
      tone('board');
      break;
    case 'refilled':
      scene.syncPeople();
      for (const { bus, depart } of event.departures) scene.departure(bus, depart);
      if (event.departures.length) tone('depart');
      break;
    case 'arrived':
    case 'departed':
    case 'jammed':
      break;
  }
  sync(event.type);
}

function describeBus(bus: Bus) {
  return PALETTE[bus.color].name.toLowerCase() + ' bus';
}

function cancelBoardInput() {
  scene?.cancelPresses();
  hud.guide.close();
}

function openGuide(id?: string, keyboard = false) {
  if (!ready || transitioning || modal || settings.isOpen() || game.state.phase !== 'playing') return;
  scene.clearHint();
  const color = id ? game.state.buses.find(bus => bus.id === id)?.color : null;
  hud.guide.open(scene.guideAnchor(), color ?? null, keyboard);
}

function tapBoard(id?: string) {
  const guide = hud.guide;
  if (guide.isOpen()) {
    const bus = id && game.state.buses.find(bus => bus.id === id);
    if (!bus) { guide.close(); scene.pointerLeave(); return; }
    if (bus.color !== guide.selected) { guide.select(bus.color); return; }
  }
  if (id) selectBus(id);
}

function selectBus(id: string) {
  audio.enable();
  if (!ready || transitioning || modal || game.state.phase !== 'playing') return;
  const bus = game.state.buses.find(bus => bus.id === id);
  const stops = game.availableStops;
  if (bus && stops.length && scene.bumping.has(id)) {
    if (collisionFor(bus, game.state.buses)) { say('That bus is still blocked. Clear the bus ahead first.', true); return; }
    scene.cancelBump(bus);
  }
  const plan = stops.length && bus?.status === 'yard' && !collisionFor(bus, game.state.buses) ? scene.planArrival(bus, stops) : undefined;
  const result = session.dispatch(id, plan ?? undefined);
  if (result.type === 'full') { tone('full'); say('All five stops are full. Wait for a bus to leave or use Undo.', true); return; }
  if (result.type === 'busy') { say('That bus is already on its way. Choose a bus in the jam.'); return; }
  if (result.type === 'bump') {
    tone('bump');
    say('A bump! Move the ' + describeBus(result.collision.blocker) + ' first.', true);
    scene.bump(result.bus, result.collision.distance, () => {
      try { navigator.vibrate?.(45); } catch { /* Haptics are optional on this device. */ }
    }, () => frames.wake());
    frames.wake();
    persist(); return;
  }
}

function startSession(next: Game) {
  game = next;
  session = new RouteSession(game, handleRouteEvent);
  sync('reset');
}

async function doUndo() {
  if (!ready || transitioning) return;
  cancelBoardInput();
  if (!game.undo()) { say('Your first move is still ahead of you.'); return; }
  transitioning = true;
  const notice = setTimeout(() => setLoading(true, 'Rewinding your last move…', 'Putting your buses and passengers back.'), 120);
  closeDialog();
  try {
    await scene.reset(game.state); startSession(game); say('A little rewind. Try a different bus.');
  } catch {
    showFailure('The graphics paused', 'Reload to restore the last saved route.');
  } finally { clearTimeout(notice); setLoading(false); }
}
async function restart(level = game.state.level, switchLevel = false, yardBeforeKeyboard?: ReturnType<typeof currentYard>) {
  if (!ready || transitioning) return;
  if (switchLevel && level === game.state.level) { closeDialog(); return; }
  if (level !== game.state.level) saves.parkRoute(snapshot());
  closeDialog();
  settings.close(); setLoading(true, 'Making room for a fresh start…', 'Arranging the jam and shuffling both queues.');
  try {
    await afterPaint();
    const options = { level, yard: yardBeforeKeyboard ?? currentYard(), crowdSeed: newCrowdSeed() };
    const { saved, state } = await prepareLevel(switchLevel || level !== game.state.level
      ? { ...options, type: 'load', raw: saves.readParkedRoute(level) } : { ...options, type: 'level' });
    const next = new Game(level, state);
    next.restoreUndo(saved?.undo);
    await scene.reset(next.state);
    hud.reset();
    startSession(next);
    scene.update(0);
    await afterPaint();
    if (!saves.conflict) say('A fresh start. Find a bus with a clear exit.');
  } catch (error) {
    console.error('Could not restart the route', error);
    showFailure('This route could not be prepared', 'Reload to restore the last saved route.');
  } finally { setLoading(false); }
}

function applyUpdate(button: HTMLButtonElement) {
  if (applyingUpdate) return;
  if (!persist(true)) {
    el('#dialog-content p').textContent = saves.conflict
      ? 'Progress changed in another tab. Reload to open the latest save.'
      : 'Your progress could not be saved. Keep playing, or try saving again before updating.';
    button.textContent = 'Try saving again';
    return;
  }
  applyingUpdate = true;
  button.textContent = 'Updating…';
  button.setAttribute('aria-disabled', 'true');
  updateAvailable?.();
}

function showDialog(kind: DialogKind) {
  if (kind === 'install' && installFlow.isInstalled()) return;
  cancelBoardInput();
  settings.close();
  const dialog = el<HTMLDialogElement>('#dialog');
  if (dialog.open) closeDialog();
  modal = kind;
  renderDialog(kind, { game, installFlow, restart, closeDialog, doUndo, applyUpdate });
}
function closeDialog() { stopCelebration(); el<HTMLDialogElement>('#dialog').close(); modal = null; }
el('#dialog').addEventListener('close', () => {
  if (el<HTMLDialogElement>('#dialog').open) return;
  stopCelebration();
  modal = null;
  frames.wake();
  showPendingNotice();
});
el('#dialog-close').addEventListener('click', closeDialog);
el<HTMLDialogElement>('#dialog').addEventListener('cancel', event => {
  if (modal === 'jammed' || modal === 'won') event.preventDefault(); else modal = null;
});
el('#help').addEventListener('click', () => showDialog('help')); el('#retry').addEventListener('click', () => showDialog('retry'));
el('#loading-install-help').addEventListener('click', () => showDialog('install'));
for (const selector of ['#settings', '#share', '#install']) el(selector).addEventListener('click', cancelBoardInput);
el('#share').addEventListener('click', async () => {
  const data = { title: 'Bus Jam', url: publicGameUrl };
  if (navigator.share && (!navigator.canShare || navigator.canShare(data))) {
    try { await navigator.share(data); return; }
    catch (error) { if (error instanceof DOMException && error.name === 'AbortError') return; }
  }
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(publicGameUrl);
      say('Bus Jam link copied.');
      return;
    } catch { /* The link can still be copied by hand. */ }
  }
  if (!modal) showDialog('share');
});
for (const id of ['#level-badge', '#choose-level']) el(id).addEventListener('click', () => showDialog('level'));
el('#undo').addEventListener('click', doUndo);
el('#hint').addEventListener('click', () => {
  cancelBoardInput();
  scene.clearHint();
  const bus = game.hint();
  if (bus) {
    scene.hint(bus.id);
    frames.wake();
    hud.highlight(bus.id, 'Try the glowing ' + describeBus(bus) + '.');
  } else say('Let the stops empty, or undo a dispatch to make room.', true);
});
el('#sound').addEventListener('click', () => { audio.enable(); progress.sound = !progress.sound; tone('tap'); updatePreferences(progress); persist(); });
el('#win-voice').addEventListener('click', () => { progress.winVoice = !progress.winVoice; updatePreferences(progress); persist(); });
el('#match-guide').addEventListener('click', () => {
  settings.close();
  openGuide(undefined, true);
});
el('#speed').addEventListener('click', () => { progress.fast = !progress.fast; updatePreferences(progress); persist(); });
window.addEventListener('keydown', event => {
  if (!ready || transitioning || modal || settings.isOpen() || event.ctrlKey || event.metaKey || event.altKey || /INPUT|TEXTAREA|SELECT/.test((event.target as HTMLElement)?.tagName)) return;
  if (event.key === 'Escape') { cancelBoardInput(); scene.clearHint(); }
  const key = event.key.toLowerCase();
  if (key === 'm' && !event.repeat) {
    scene.cancelPresses();
    if (hud.guide.isOpen()) hud.guide.close();
    else openGuide(undefined, true);
  }
  if (key === 'z') { event.preventDefault(); doUndo(); } if (key === 'h') el<HTMLButtonElement>('#hint').click(); if (key === 'r') showDialog('retry');
});
const installFlow = setupInstall(el<HTMLButtonElement>('#install'), () => showDialog('install'), () => el('#settings').focus(), installed => {
  el('#loading-install-help').hidden = !graphicsFailed || installed;
  if (modal !== 'install') return;
  if (installed) { closeDialog(); (graphicsFailed ? el('#loading-reload') : el('#settings')).focus(); }
  else syncInstallDialog(installFlow);
});
void installFlow.checkVisit();
window.addEventListener('pageshow', event => { if (event.persisted) void installFlow.checkVisit(); });
document.addEventListener('visibilitychange', showPendingNotice);
function showPendingNotice() {
  if (document.hidden || modal || applyingUpdate || settings.isOpen()) return;
  if (!graphicsFailed && (!ready || transitioning || game.state.phase !== 'playing')) return;
  if (updateAvailable && !updatePrompted) { updatePrompted = true; showDialog('update'); return; }
}
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() { updatePrompted = false; updateAvailable = () => void updateSW(true); el('#update').hidden = false; showPendingNotice(); },
  onRegisteredSW(_url, registration) {
    const check = () => { if (registration && navigator.onLine && !document.hidden) void registration.update().catch(() => {}); };
    window.addEventListener('focus', check); window.addEventListener('online', check);
    document.addEventListener('visibilitychange', check);
    setInterval(check, 5 * 60 * 1000);
  },
  onOfflineReady() { el('#offline-state').textContent = 'Offline ready · Saved on this device'; },
  onRegisterError(error) { console.warn('Offline support could not start.', error); },
});
el('#update').addEventListener('click', () => showDialog('update'));
window.addEventListener('offline', () => { el('#offline-state').textContent = 'Playing offline · Progress saved'; });
window.addEventListener('online', () => { el('#offline-state').textContent = 'Saved on this device'; });
window.addEventListener('pagehide', stopCelebration);
el('#scene').addEventListener('graphicslost', () => {
  const saved = persist();
  showFailure('The graphics paused', saved ? 'Your route is saved. Reload to continue where you left off.' : 'Reload to restore the graphics. Browser storage is unavailable, so unsaved moves will be lost.');
});

async function boot() {
  try {
    await afterPaint();
    const { saved, state } = await prepareLevel({ type: 'load', raw: saves.readSaveText(), yard: currentYard(), crowdSeed: newCrowdSeed() });
    if (saved) Object.assign(progress, {
      completed: saved.completed, best: saved.best, sound: saved.sound, fast: saved.fast,
      winVoice: saved.winVoice === true,
    });
    game = new Game(state.level, state);
    game.restoreUndo(saved?.undo);
    updatePreferences(progress);
    scene = new DepotScene(el('#scene'), game.state, { tap: tapBoard, hold: openGuide }, playArea);
    for (const selector of ['.site-header', '.level-header', '.control-bar', '.app-actions']) scene.resizeObserver.observe(el(selector));
    await scene.reset(game.state);
    scene.onWake = frames.wake;
    scene.onHintEnd = hud.clearHint;
    scene.onViewSettled = () => {
      if (!transitioning) hud.updateView(game, scene);
    };
    scene.onHover = (bus: Bus | null) => {
      if (!modal) el('#scene').setAttribute('title', bus ? PALETTE[bus.color].name + ' bus · ' + bus.capacity + ' seats · ' +
        (hud.guide.isOpen() && hud.guide.selected !== bus.color ? 'Click to focus' : 'Click to drive · Hold to match') : '');
    };
    startSession(game);
    scene.renderer.domElement.hidden = false;
    scene.update(0); await afterPaint(); ready = true; setLoading(false);
    if (saved?.migrated) say('Your completed routes are saved. This route now has shuffled lines and a smaller middle group.', false, 6000);
  } catch (error) {
    console.error('3D renderer could not start', error);
    showFailure('The depot could not open', 'Try reloading. If this keeps happening, check that hardware acceleration and WebGL 2 are enabled in your browser.');
  }
}
void boot();
