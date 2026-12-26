import { STOP_COUNT } from '../engine/model';
import { fitYard } from '../yard';
import { el, icon } from './dom';

export function playArea(includeGuide = true) {
  const board = el('#scene').getBoundingClientRect();
  const overlaps = (box: DOMRect) => box.right > board.left && box.left < board.right && box.width > 0;
  const boxes = (selectors: string) => Array.from(document.querySelectorAll(selectors), node => node.getBoundingClientRect()).filter(overlaps);
  const header = '.brand, .level-header, .header-actions' + (includeGuide ? ', #waiting' : '');
  const top = Math.max(0, ...boxes(header).map(box => box.bottom - board.top)) + 4;
  const bottom = Math.max(0, ...boxes('.control-bar, .app-actions, .bottom-actions .stop-readout').map(box => board.bottom - box.top)) + 4;
  return { width: Math.max(1, board.width - 8), height: Math.max(1, board.height - top - bottom), centerOffset: (top - bottom) / 2 };
}
export function currentYard() {
  // The optional guide affects the camera, never the shape of a new puzzle.
  const { width, height } = playArea(false);
  return fitYard(width, height);
}

export function mountGame() {
  // The header and compact action row share the same readout. The live label stays on the board.
  const stopReadout = '<div class="stop-readout" aria-hidden="true"><span class="stat-label">STOPS</span>' +
    '<span class="count"></span><span class="berths">' + '<i></i>'.repeat(STOP_COUNT) + '</span></div>';
  el('#app').innerHTML = `
<div class="app-shell">
  <header class="site-header">
    <a class="brand flex items-center gap-3" href="./" aria-label="Bus Jam home" title="Bus Jam">
      <span class="brand-mark">${icon('bus')}</span>
      <span>Bus <span class="brand-light">Jam</span><span class="brand-period">.</span></span>
    </a>
    <div class="level-header flex items-center justify-between">
      <div class="flex items-center gap-3"><button class="level-badge" id="level-badge" type="button" aria-label="Change level" aria-haspopup="dialog" title="Change level"><span class="small-level">LEVEL</span> <b id="current-level">01</b></button>
        <div><div class="eyebrow level-eyebrow">LEVEL</div><h1 id="level-name"></h1></div>
      </div>
      <div class="level-stats flex items-center">
        <div><span class="stat-label">BUSES LEFT</span><strong id="buses-left"></strong></div>
        <span class="stat-divider"></span>
        <div><span class="stat-label">BOARDED</span><strong><span id="boarded">0</span><span class="stat-total" id="total"></span></strong></div>
        <span class="stat-divider stop-divider"></span>${stopReadout}
      </div>
      <div id="waiting" class="waiting-board" role="group" aria-label="Waiting in the middle. Choose a shape to highlight matching buses.">
        <span class="waiting-label">${icon('people')}<span>Waiting</span></span>
      </div>
    </div>
    <div class="header-actions flex items-center">
      <button class="icon-button settings-trigger" id="settings" type="button" popovertarget="settings-panel" aria-controls="settings-panel" aria-expanded="false" aria-label="Settings">${icon('settings')}</button>
    </div>
  </header>
  <main class="game-layout">
    <section class="play-column" aria-label="Bus puzzle">
      <div class="board-card">
        <span class="sr-only" id="stops-status"></span>
        <div id="scene" class="scene" aria-busy="true"></div>
        <div class="board-progress" role="progressbar" aria-label="Passengers boarded" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span id="progress-bar"></span></div>
      </div>
      <div class="status-strip" id="status-strip" hidden>
        <p id="status" role="status" aria-live="polite"></p>
      </div>
      <div class="bottom-actions">
        ${stopReadout}
        <div class="app-actions">
          <button class="share-button" id="share" type="button">${icon('share')}<span>Share</span></button>
          <button class="install-button" id="install" type="button" aria-haspopup="dialog" aria-label="Install Bus Jam">${icon('download')} Install</button>
        </div>
        <div class="control-bar flex items-center justify-between">
          <div class="flex items-center gap-2">
            <button class="tool-button" id="undo" type="button" disabled>${icon('undo')}<span>Undo</span><kbd>Z</kbd></button>
            <button class="tool-button restart-button" id="retry" type="button" aria-label="Restart route" title="Restart route (R)">${icon('reset')}<span>Restart</span></button>
          </div>
          <div class="flex items-center gap-2">
            <button class="hint-button" id="hint" type="button">${icon('hint')} Hint</button>
          </div>
        </div>
      </div>
      <div class="play-footer"><span>${icon('check')} <span id="offline-state">Saved on this device</span></span>
      </div>
    </section>
  </main>
  <section class="settings-panel" id="settings-panel" popover="auto" aria-labelledby="settings-title">
    <div class="settings-heading"><h2 id="settings-title">Settings</h2><button class="icon-button" id="settings-close" type="button" aria-label="Close settings">${icon('close')}</button></div>
    <div class="settings-options">
      <button class="setting-row" id="sound" type="button" aria-label="Sound" aria-pressed="false" autofocus><span class="setting-icon">${icon('mute')}</span><span>Sound</span><span class="setting-value" id="sound-value">Off</span></button>
      <button class="setting-row" id="speed" type="button" aria-label="Double speed" aria-pressed="false"><span class="setting-icon">${icon('speed')}</span><span>Double speed</span><span class="setting-value" id="speed-value">1×</span></button>
      <button class="setting-row" id="win-voice" type="button" aria-label="You win voice" aria-pressed="false"><span class="setting-icon">${icon('sound')}</span><span>“You win!” voice</span><span class="setting-value" id="voice-value">Off</span></button>
      <button class="setting-row" id="match-guide" type="button" aria-pressed="true" aria-controls="waiting"><span class="setting-icon">${icon('people')}</span><span>Match guide</span><span class="setting-value" id="match-value" aria-hidden="true">On</span></button>
      <button class="setting-row" id="choose-level" type="button" aria-haspopup="dialog"><span class="setting-icon">${icon('bus')}</span><span>Change level</span>${icon('arrow')}</button>
      <button class="setting-row" id="help" type="button"><span class="setting-icon">${icon('help')}</span><span>How to play</span>${icon('arrow')}</button>
      <button class="setting-row" id="update" type="button" hidden><span class="setting-icon">${icon('reset')}</span><span>Update available</span>${icon('arrow')}</button>
      <details class="keyboard-panel" id="keyboard-panel">
        <summary class="setting-row" aria-label="Bus list and keyboard controls"><span class="setting-icon">${icon('bus')}</span><span>Bus list</span>${icon('arrow')}</summary>
        <div class="bus-controls" id="bus-controls"></div>
      </details>
    </div>
    <p class="settings-saved" id="save-state">${icon('check')} Progress saved</p>
  </section>
  <dialog id="dialog" aria-labelledby="dialog-title"><canvas id="win-confetti" aria-hidden="true" hidden></canvas><button class="dialog-close icon-button" id="dialog-close" type="button" aria-label="Close dialog">${icon('close')}</button><div id="dialog-content"></div></dialog>
  <div class="route-loading" id="route-loading" role="status" aria-live="polite"><div class="route-loading-card"><span class="loading-bus">${icon('bus')}</span><strong id="loading-title">Opening the depot…</strong><span id="loading-detail">Getting your buses and passengers ready.</span><span class="loading-track" aria-hidden="true"></span><button class="dialog-primary" id="loading-reload" type="button" hidden>Reload game ${icon('reset')}</button><button class="dialog-secondary" id="loading-install-help" type="button" hidden>Install</button></div></div>
</div>`;
  // Some installed Android browsers report a layout viewport taller than the
  // visible game window. Ignore pinch zoom so it can magnify the existing board.
  function fitVisibleViewport() {
    const viewport = window.visualViewport;
    if (viewport && viewport.scale !== 1) return;
    const height = Math.min(window.innerHeight, viewport?.height ?? window.innerHeight);
    if (height > 0) el('#app').style.setProperty('--visible-height', height + 'px');
  }
  fitVisibleViewport();
  window.visualViewport?.addEventListener('resize', fitVisibleViewport);
  window.addEventListener('resize', fitVisibleViewport);
  window.addEventListener('pageshow', fitVisibleViewport);
}
