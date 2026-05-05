/**
 * background-policy — pure helpers extracted from AppShell for testability
 * (TASK #v2.21, AREA v2-4).
 *
 * The minimize / restore policy depends on `settings.backgroundMode`:
 *   - false (default, FR-P-07): minimize emits a synthetic PAUSE_TOGGLE.
 *   - true: minimize keeps tracking; emits `lifecycle:background-mode-entered`
 *     and (if `ghostOverlay.enabled`) opens the ghost window.
 *
 * The implementation lives in AppShell so it can wire the real reducer/ghost,
 * but the BRANCH LOGIC is captured here as pure functions so unit tests can
 * verify each path without spinning up the full electron mock surface.
 */

export type BackgroundAction =
  | { kind: 'pause_toggle' }
  | { kind: 'enter_background'; openGhost: boolean };

export function decideMinimizeAction(settings: {
  backgroundMode?: boolean;
  ghostOverlay?: { enabled?: boolean };
}): BackgroundAction {
  if (settings.backgroundMode !== true) {
    return { kind: 'pause_toggle' };
  }
  return {
    kind: 'enter_background',
    openGhost: settings.ghostOverlay?.enabled === true,
  };
}

export type RestoreAction =
  | { kind: 'noop' }
  | { kind: 'exit_background'; closeGhost: boolean };

export function decideRestoreAction(
  settings: { backgroundMode?: boolean },
  ghostIsOpen: boolean,
): RestoreAction {
  if (settings.backgroundMode === true) {
    return { kind: 'exit_background', closeGhost: ghostIsOpen };
  }
  // Even when not in bg mode, if a ghost was somehow open we still close it.
  if (ghostIsOpen) {
    return { kind: 'exit_background', closeGhost: true };
  }
  return { kind: 'noop' };
}
