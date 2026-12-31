// The scrollable surface extends behind HDS. Its first row starts below the
// title, the segmented control and the gradient's short fade-out.
export const DOWNLOAD_TABS_HEIGHT: number = 60;
export const DOWNLOAD_TOP_GAP: number = 12;
export const DOWNLOAD_BOTTOM_GAP: number = 16;
export const DOWNLOAD_SECTION_GAP: number = 14;
export const DOWNLOAD_TOOLBAR_ROW: number = 44;
export const DOWNLOAD_TOOLBAR_GAP: number = 8;
export const DOWNLOAD_MENU_DIAMETER: number = 28;
export const DOWNLOAD_MENU_TARGET: number = 44;
export const DOWNLOAD_MENU_OFFSET: number = (DOWNLOAD_MENU_DIAMETER - DOWNLOAD_MENU_TARGET) / 2;

export function downloadBodyWidth(viewport: number): number {
  const gutter = viewport < 360 ? 12 : viewport < 600 ? 16 : 24;
  return Math.max(1, Math.min(920, viewport - gutter * 2));
}

export function downloadCompact(width: number): boolean {
  return width < 380;
}

export function downloadToolbarHeight(width: number, active: boolean): number {
  // Leave 4 vp on each side of the native material's outline.
  return 8 + DOWNLOAD_TOOLBAR_ROW + (active && downloadCompact(width) ? DOWNLOAD_TOOLBAR_GAP + DOWNLOAD_TOOLBAR_ROW : 0);
}

export function downloadCardPadding(width: number): number {
  return width < 320 ? 14 : width < 600 ? 18 : 22;
}
