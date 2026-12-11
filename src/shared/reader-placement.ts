// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

export type ReaderPlacement = 'camera' | 'desktop';
export interface ReaderRect { x: number; y: number; width: number; height: number }
export interface ReaderDisplay { id: number; internal: boolean; bounds: ReaderRect; workArea: ReaderRect }
export interface DesktopSpot extends ReaderRect { displayId: number }
export interface ReaderPreferences { placement: ReaderPlacement; desktop: DesktopSpot | null }

export function isPlacement(value: unknown): value is ReaderPlacement {
  return value === 'camera' || value === 'desktop';
}

export function readReaderPreferences(value: unknown): ReaderPreferences {
  const data = value as Partial<ReaderPreferences> | null;
  const spot = data?.desktop;
  let desktop: DesktopSpot | null = null;
  if (spot && [spot.x, spot.y, spot.width, spot.height, spot.displayId].every(Number.isSafeInteger) && spot.width > 0 && spot.height > 0) {
    const { x, y, width, height, displayId } = spot;
    desktop = { x, y, width, height, displayId };
  }
  return { placement: isPlacement(data?.placement) ? data.placement : 'camera', desktop };
}

export function desktopSpot(rect: ReaderRect, display: ReaderDisplay): DesktopSpot {
  return { x: rect.x - display.workArea.x, y: rect.y - display.workArea.y, width: rect.width, height: rect.height, displayId: display.id };
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)));

export function readerLayout(prefs: ReaderPreferences, displays: readonly ReaderDisplay[], owner: ReaderDisplay, mac: boolean) {
  const camera = prefs.placement === 'camera';
  const spot = camera ? null : prefs.desktop;
  const display = (camera ? displays.find(d => d.internal) : displays.find(d => d.id === spot?.displayId)) ?? owner;
  const area = display.workArea;
  const atCameraEdge = camera && mac && display.internal;
  // On macOS the work area excludes the camera housing. Fill that strip with black and start the script beneath it.
  const top = atCameraEdge ? display.bounds.y : area.y;
  const cameraInset = area.y - top;
  const width = clamp(spot?.width ?? (camera ? 390 : 520), 330, area.width);
  const height = clamp(spot?.height ?? (camera ? 166 : 186), 166, area.height) + cameraInset;
  // The lens aligns with the display center, even when a side Dock shifts the workspace.
  const x = camera ? display.bounds.x + (display.bounds.width - width) / 2 : area.x + (spot?.x ?? (area.width - width) / 2);
  const y = camera ? top : area.y + (spot?.y ?? (area.height - height) / 3);
  const bounds = { x: clamp(x, area.x, area.x + area.width - width), y: clamp(y, top, area.y + area.height - height), width, height };
  return { bounds, cameraInset, atCameraEdge };
}
