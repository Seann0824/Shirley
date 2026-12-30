/**
 * Callback ref that focuses the element when it mounts.
 *
 * Replaces the `autoFocus` attribute (`jsx-a11y/no-autofocus`): focus moves only inside
 * inline editors / dialogs that mount on demand, never on initial page load.
 */
export function focusOnMount(element: HTMLElement | null): void {
  element?.focus({ preventScroll: true });
}
