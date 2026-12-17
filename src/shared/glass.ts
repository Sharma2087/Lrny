// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

/** The slider controls how much of the system material shows through our own tint. */
export const DEFAULT_TRANSPARENCY = 80;

export function glassTransparency(stored: string | null): number {
  if (stored === null || !/^\d{1,3}$/.test(stored)) return DEFAULT_TRANSPARENCY;
  return Math.min(100, Number(stored));
}

/** Only the main window can request a material. The OS owns the backdrop. */
export type WindowMaterial = 'solid' | 'reduced' | 'frosted' | 'native';

/** A tint in the preview can't show the actual desktop. Make the distinction visible beside the switch. */
export function glassCaption(material: WindowMaterial, level: number, mismatch: boolean): string {
  if (material === 'reduced') return 'Paused by system';
  if (material === 'solid') return '';
  if (level === 0) return 'Opaque at 0%';
  if (material === 'frosted') return 'Tint only';
  return mismatch ? 'Extra tint for contrast' : 'System blur';
}

interface MaterialWindow {
  setVibrancy(value: 'sidebar' | null): void;
  setBackgroundMaterial(value: 'acrylic' | 'none'): void;
  setBackgroundColor(value: string): void;
}

/** No transparent window flag, screen sampling, or opacity changes to the text layer. */
export function windowGlass(win: MaterialWindow, platform: string, release: string) {
  const acrylic = platform === 'win32' && Number(release.split('.')[2]) >= 22621;
  const mac = platform === 'darwin';
  let active = false;

  function restore() {
    try {
      if (mac) win.setVibrancy(null);
      if (acrylic) win.setBackgroundMaterial('none');
    } catch { /* The renderer also paints a fully opaque base. */ }
    try { win.setBackgroundColor('#000000'); } catch { /* Window closing. */ }
    active = false;
  }

  return (enabled: boolean, reduced: boolean): WindowMaterial => {
    if (enabled !== true || reduced) {
      if (active) restore();
      return enabled === true ? 'reduced' : 'solid';
    }
    if (!mac && !acrylic) return 'frosted';
    if (!active) {
      try {
        if (mac) win.setVibrancy('sidebar');
        // Mica samples wallpaper. Acrylic lets the actual window behind Lrny show through.
        else win.setBackgroundMaterial('acrylic');
        win.setBackgroundColor('#00000000');
        active = true;
      } catch {
        restore();
        return 'frosted';
      }
    }
    return 'native';
  };
}
