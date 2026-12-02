/**
 * Platform-aware shortcut keycap formatting and ARIA shortcut formatting.
 * Keeps shortcut tooltips and the cheatsheet crisp (`⌘Z` on macOS, `Ctrl+Z`
 * on Windows/Linux) instead of showing raw `Shift+Ctrl/⌘+Z` strings.
 */

function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? nav.platform ?? nav.userAgent ?? '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** Format a raw keycap string (e.g. `Shift+Ctrl/⌘+Z`) for display on the current OS. */
export function formatKeycap(raw: string): string {
  const mac = isApplePlatform();
  if (mac) {
    return raw
      .replace(/Shift\+Ctrl\/⌘\+/g, '⇧⌘')
      .replace(/Ctrl\/⌘\+/g, '⌘')
      .replace(/Alt\+/g, '⌥')
      .replace(/Shift\+/g, '⇧');
  }
  return raw.replace(/Shift\+Ctrl\/⌘\+/g, 'Ctrl+Shift+').replace(/Ctrl\/⌘\+/g, 'Ctrl+');
}

/** Convert a key table string (e.g. `R / Delete`) into ARIA `aria-keyshortcuts`. */
export function ariaKeyShortcuts(keys: string): string {
  return keys.replace(/ \/ /g, ' ').replace('Ctrl/⌘', 'Control');
}
