/** Largest on-screen size of the paper: a little smaller than real size. Print and PDF are unaffected. */
const MAX_SCALE = 0.76;

/** Scale for a page in a pane `avail` px wide: fills a narrow pane, never exceeds MAX_SCALE. */
export const previewScale = (avail: number, pageWidthPx: number): number =>
  Math.min(MAX_SCALE, avail / pageWidthPx);
