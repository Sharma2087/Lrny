// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

/** Only the main window can request a material. The OS owns the backdrop. */
export type WindowMaterial = 'solid' | 'reduced' | 'frosted' | 'native';

interface MaterialWindow {
  setVibrancy(value: 'sidebar' | null): void;
  setBackgroundMaterial(value: 'mica' | 'none'): void;
  setBackgroundColor(value: string): void;
}

/** No transparent window flag, screen sampling, or opacity changes to the text layer. */
export function windowGlass(win: MaterialWindow, platform: string, release: string) {
  const mica = platform === 'win32' && Number(release.split('.')[2]) >= 22621;
  const mac = platform === 'darwin';
  let active = false;

  function restore() {
    try {
      if (mac) win.setVibrancy(null);
      if (mica) win.setBackgroundMaterial('none');
    } catch { /* The renderer also paints a fully opaque base. */ }
    try { win.setBackgroundColor('#000000'); } catch { /* Window closing. */ }
    active = false;
  }

  return (enabled: boolean, reduced: boolean): WindowMaterial => {
    if (enabled !== true || reduced) {
      if (active) restore();
      return enabled === true ? 'reduced' : 'solid';
    }
    if (!mac && !mica) return 'frosted';
    if (!active) {
      try {
        if (mac) win.setVibrancy('sidebar');
        else win.setBackgroundMaterial('mica');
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
