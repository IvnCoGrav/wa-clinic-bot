/**
 * panelResize.ts — geometri resize panel samping kanonis (murni, tanpa DOM).
 *
 * Dipakai sidebar kanan Live Chat agar lebar panel dapat digeser admin tanpa
 * ada logika pembatasan yang tersebar di komponen. Pemanggil bertanggung
 * jawab memasang pointer/keyboard listener dan persistensi.
 */
export const RIGHT_SIDEBAR_DEFAULT_WIDTH = 320;
export const RIGHT_SIDEBAR_MIN_WIDTH = 280;
export const RIGHT_SIDEBAR_MAX_WIDTH = 560;
const VIEWPORT_MAX_RATIO = 0.55;

export function clampRightSidebarWidth(width: number, viewportWidth = 0): number {
  if (!Number.isFinite(width)) return RIGHT_SIDEBAR_DEFAULT_WIDTH;
  const viewportCap =
    viewportWidth > 0 ? Math.round(viewportWidth * VIEWPORT_MAX_RATIO) : RIGHT_SIDEBAR_MAX_WIDTH;
  const max = Math.max(RIGHT_SIDEBAR_MIN_WIDTH, Math.min(RIGHT_SIDEBAR_MAX_WIDTH, viewportCap));
  return Math.round(Math.min(max, Math.max(RIGHT_SIDEBAR_MIN_WIDTH, width)));
}

export function widthFromDrag(
  startWidth: number,
  startX: number,
  currentX: number,
  viewportWidth = 0
): number {
  return clampRightSidebarWidth(startWidth + (startX - currentX), viewportWidth);
}
