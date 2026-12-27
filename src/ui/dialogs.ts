import { installInstructions, publicGameUrl, type setupInstall } from '../install';
import type { Game } from '../game';
import { currentYard } from './shell';
import { el, icon } from './dom';

export type DialogKind = 'help' | 'level' | 'retry' | 'won' | 'jammed' | 'install' | 'update' | 'share';
type DialogOptions = {
  game: Game;
  installFlow: ReturnType<typeof setupInstall>;
  restart: (level?: number, switchLevel?: boolean, yard?: ReturnType<typeof currentYard>) => void;
  closeDialog: () => void;
  doUndo: () => void;
  applyUpdate: (button: HTMLButtonElement) => void;
};

export function renderDialog(kind: DialogKind, options: DialogOptions) {
  const { game, installFlow, restart, closeDialog, doUndo, applyUpdate } = options;
  const dialog = el<HTMLDialogElement>('#dialog');
  const content = el('#dialog-content'); el('#dialog-close').hidden = kind === 'jammed' || kind === 'won' || kind === 'install';
  if (kind === 'install') dialog.setAttribute('aria-describedby', 'install-description');
  else dialog.removeAttribute('aria-describedby');
  if (kind === 'level') {
    // Measure the play area before focusing the number field opens a phone keyboard.
    const yard = currentYard(), shellWidth = el('.app-shell').clientWidth;
    content.innerHTML = '<h2 id="dialog-title">Change level</h2><form id="level-form">' +
      '<label for="level-number">Level number</label><input id="level-number" name="level" type="number" inputmode="numeric" min="1" max="9999" step="1" required autofocus>' +
      '<button type="submit" class="dialog-primary">Play level</button>' +
      '<button type="button" class="dialog-secondary" data-action="close">Cancel</button></form>';
    const input = el<HTMLInputElement>('#level-number'); input.valueAsNumber = game.state.level;
    el('#level-form').addEventListener('submit', event => {
      event.preventDefault(); void restart(input.valueAsNumber, true, shellWidth === el('.app-shell').clientWidth ? yard : undefined);
    });
  } else if (kind === 'share') {
    content.innerHTML = '<h2 id="dialog-title">Share Bus Jam</h2><label for="share-link">Copy this game link</label>' +
      '<input id="share-link" type="url" readonly autofocus value="' + publicGameUrl + '">' +
      '<button class="dialog-primary" data-action="close">Done</button>';
  } else if (kind === 'help') {
    content.innerHTML = '<div class="dialog-emblem">' + icon('bus') + '</div><h2 id="dialog-title">How to play</h2>' +
      '<p>Get every passenger home by clearing the depot.</p><ol class="help-rules">' +
      '<li><strong>Follow the arrow.</strong> Tap a bus to drive forward. If another bus blocks it, it bumps and returns to its spot.</li>' +
      '<li><strong>Leave room.</strong> Each bus reserves one of five stops as soon as it leaves the yard.</li>' +
      '<li><strong>Match the middle group.</strong> Hold anywhere on the board to see the waiting counts. Each color has a fixed spot. Tap a number to highlight its color, then tap it again to clear the highlight. You can still drive any bus. Tap empty space to hide the counts.</li>' +
      '<li><strong>Fill the bus.</strong> Only matching passengers in the middle can board. The side lines refill the middle. A full bus drives off and frees its stop.</li></ol>' +
      '<p class="help-note">Use Hint to find a clear exit or Undo to take back a move. Press M for the match guide. Settings also has the guide and a keyboard bus list.</p>' +
      '<button class="dialog-primary" data-action="close">Let’s roll ' + icon('arrow') + '</button>';
  } else if (kind === 'retry') {
    content.innerHTML = '<div class="dialog-emblem">' + icon('reset') + '</div><div class="eyebrow">A FRESH PERSPECTIVE</div><h2 id="dialog-title">Take it from the top?</h2>' +
      '<p>Restart this route with all buses and passengers back in place. Your completed routes stay saved.</p>' +
      '<button class="dialog-primary" data-action="restart">Restart route ' + icon('reset') + '</button><button class="dialog-secondary" data-action="close">Keep playing</button>';
  } else if (kind === 'jammed') {
    const canUndo = game.history.length > 0;
    content.innerHTML = '<div class="dialog-emblem warm">' + icon('people') +
      '</div><div class="eyebrow">A LITTLE TRAFFIC JAM</div><h2 id="dialog-title">Time for a little rewind.</h2>' +
      '<p>All five stops are occupied, and nobody in the middle matches those buses. ' +
      (canUndo
        ? 'Undo a dispatch to make room for another color.</p>' +
          '<button class="dialog-primary" data-action="undo">Undo last dispatch ' + icon('undo') + '</button>'
        : 'Restart this route to try a different order.</p>') +
      '<button class="' + (canUndo ? 'dialog-secondary' : 'dialog-primary') + '" data-action="restart">Try this route again</button>';
  } else if (kind === 'install') {
    installFlow.clearMessage();
    content.innerHTML = '<div class="dialog-emblem">' + icon('download') + '</div><h2 id="dialog-title">Install Bus Jam</h2>' +
      '<p id="install-description">Keep Bus Jam on your home screen and play offline after your first visit.</p>' +
      '<div id="install-manual">' + installInstructions(installFlow.externalLaunch) +
      '<details id="install-copy"' + (installFlow.externalLaunch ? ' open' : '') + '><summary>Copy the game link</summary>' +
      '<input id="install-link" aria-label="Game link" readonly value="' + publicGameUrl + '">' +
      '<button class="dialog-secondary" id="copy-install-link">Copy link</button><p role="status" id="install-copy-status"></p></details></div>' +
      '<button class="dialog-primary" data-action="install" id="guide-install">Install app</button><p role="status" id="install-status"></p>' +
      '<button class="dialog-secondary" data-action="close">Not now</button>';
    const input = el<HTMLInputElement>('#install-link'), status = el('#install-copy-status');
    input.addEventListener('focus', () => input.select());
    el('#copy-install-link').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(publicGameUrl); status.textContent = 'Link copied.'; }
      catch { input.focus(); input.select(); status.textContent = 'Use your device’s Copy command to copy the selected link.'; }
    });
    syncInstallDialog(installFlow);
    el<HTMLButtonElement>('#guide-install').autofocus = installFlow.canPrompt();
  } else if (kind === 'update') {
    content.innerHTML = '<div class="dialog-emblem">' + icon('reset') + '</div><h2 id="dialog-title">A new version is ready</h2>' +
      '<p>Update Bus Jam to get the latest changes. Your progress will be saved before reloading.</p>' +
      '<button class="dialog-primary" data-action="update" autofocus>Update now ' + icon('reset') + '</button>' +
      '<button class="dialog-secondary" data-action="close">Later</button>';
  } else {
    content.innerHTML = '<div class="win-mark" aria-hidden="true"><svg viewBox="0 0 80 80" width="80" height="80"><path d="M23 15H12v10c0 11 8 17 18 17m27-27h11v10c0 11-8 17-18 17" fill="none" stroke="#d99b24" stroke-width="6" stroke-linecap="round"/><path d="M23 10h34v23c0 12-8 21-17 21s-17-9-17-21Z" fill="#ffcf48" stroke="#dda227" stroke-width="3"/><path d="M40 54v12m-13 4h26" fill="none" stroke="#d99b24" stroke-width="7" stroke-linecap="round"/><path d="m40 19 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z" fill="#fff6c2"/></svg></div>' +
      '<div class="eyebrow">Level ' + game.state.level + ' complete</div><h2 id="dialog-title">You win!</h2>' +
      '<div class="win-stats"><span><strong>' + game.state.buses.length + '</strong>buses cleared</span><span><strong>' + game.state.boarded +
      '</strong>happy passengers</span><span><strong>' + game.state.bumps + '</strong>' + (game.state.bumps === 1 ? 'bump' : 'bumps') + '</span></div>' +
      (game.state.level < 9999 ? '<button class="dialog-primary" data-action="next" autofocus>On to route ' + (game.state.level + 1) + ' ' + icon('arrow') + '</button>' : '') +
      '<button class="dialog-secondary" data-action="restart">Play this one again</button>';
  }
  content.querySelectorAll<HTMLButtonElement>('[data-action]').forEach(button => button.addEventListener('click', () => {
    switch (button.dataset.action) {
      case 'close': closeDialog(); break;
      case 'restart': restart(); break;
      case 'next': restart(game.state.level + 1); break;
      case 'undo': doUndo(); break;
      case 'install': void installFlow.request(); break;
      case 'update': applyUpdate(button); break;
    }
  }));
  dialog.showModal();
  if (kind === 'share') el<HTMLInputElement>('#share-link').select();
}

export function syncInstallDialog(installFlow: ReturnType<typeof setupInstall>) {
  const native = installFlow.canPrompt() || installFlow.busy;
  const button = el<HTMLButtonElement>('#guide-install');
  const manual = el('#install-manual'), focused = document.activeElement;
  manual.hidden = native;
  button.hidden = !native;
  button.setAttribute('aria-disabled', String(installFlow.busy));
  button.textContent = installFlow.busy ? 'Installing…' : 'Install app';
  el('#install-status').textContent = installFlow.message;
  if (native && manual.contains(focused)) button.focus();
  if (!native && focused === button) el('#install-copy summary').focus();
}
