/* ==========================================================================
   mapView.js — how the map preview is zoomed, and the list of checkpoints.

   The zoom here only changes the size of the map on screen: buttons and
   settings keep their size, unlike the zoom of the browser. A scale of 1
   means one block of the map takes one pixel of the screen, 0.25 shows a
   map four times smaller, 4 shows it four times bigger.

   Everything in this file is plain arithmetic, so it can be tested without
   a browser.
   ========================================================================== */

export const MIN_VIEW_SCALE = 0.01;
export const MAX_VIEW_SCALE = 8;

/* The steps of the − and + buttons. Above 1 only whole numbers are used, so
   every block of the map covers the same number of screen pixels. */
export const VIEW_SCALE_STEPS = [0.01, 0.02, 0.03, 0.05, 0.075, 0.1, 0.125, 0.167, 0.25, 0.333, 0.5, 0.667, 0.75, 1, 2, 3, 4, 5, 6, 7, 8];

export function clampViewScale(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1;
  const clamped = Math.max(MIN_VIEW_SCALE, Math.min(MAX_VIEW_SCALE, number));
  return Math.round(clamped * 1000) / 1000;
}

/* The next step up (direction > 0) or down from the current scale. */
export function stepViewScale(scale, direction) {
  const current = clampViewScale(scale);
  const tolerance = 0.0005;
  if (direction > 0) {
    for (const step of VIEW_SCALE_STEPS) {
      if (step > current + tolerance) return step;
    }
    return MAX_VIEW_SCALE;
  }
  for (let index = VIEW_SCALE_STEPS.length - 1; index >= 0; index--) {
    if (VIEW_SCALE_STEPS[index] < current - tolerance) return VIEW_SCALE_STEPS[index];
  }
  return MIN_VIEW_SCALE;
}

/* The largest scale at which the whole map fits into the given area. */
export function fitViewScale(mapWidth, mapHeight, availableWidth, availableHeight) {
  if (!(mapWidth > 0) || !(mapHeight > 0) || !(availableWidth > 0) || !(availableHeight > 0)) return 1;
  const scale = Math.min(availableWidth / mapWidth, availableHeight / mapHeight);
  if (scale >= 1) return Math.min(MAX_VIEW_SCALE, Math.floor(scale));
  /* Rounded down, so the map never ends up one pixel too wide. */
  return Math.max(MIN_VIEW_SCALE, Math.floor(scale * 1000) / 1000);
}

/* Zoom with Ctrl/⌘ + mouse wheel or with a pinch on a touchpad. A notch of a
   mouse wheel moves one step; a pinch sends many small values and changes
   the scale smoothly. */
export function wheelViewScale(scale, deltaY) {
  const current = clampViewScale(scale);
  if (!deltaY) return current;
  if (Math.abs(deltaY) >= 40) return stepViewScale(current, deltaY < 0 ? 1 : -1);
  return clampViewScale(current * Math.exp(-deltaY * 0.01));
}

export function formatViewScale(scale) {
  const percent = clampViewScale(scale) * 100;
  return `${percent < 10 ? Math.round(percent * 10) / 10 : Math.round(percent)}%`;
}

/* -------------------------------------------------------------------------
   Checkpoints: remembered pictures of the map to compare with later.

   A checkpoint keeps every pixel of the map, so a few of them for a very
   large map would take gigabytes. The list is therefore limited both by
   the number of checkpoints and by the memory they take together; the
   oldest ones are dropped first.
   ------------------------------------------------------------------------- */

export const CHECKPOINT_LIMITS = {
  maxCount: 12,
  maxBytes: 384 * 1024 * 1024,
};

export function checkpointBytes(width, height) {
  return Math.max(0, width || 0) * Math.max(0, height || 0) * 4;
}

/**
 * Adds a checkpoint to the list.
 *
 * @param {Array} list  checkpoints, oldest first; every entry has `bytes`
 * @param {object} entry the new checkpoint
 * @param {object} [limits]
 * @returns {{list: Array, dropped: Array, added: boolean}}
 */
export function addCheckpoint(list, entry, limits = CHECKPOINT_LIMITS) {
  if (!entry || entry.bytes > limits.maxBytes) return { list, dropped: [], added: false };
  const next = [...list, entry];
  const dropped = [];
  let total = next.reduce((sum, item) => sum + (item.bytes || 0), 0);
  while (next.length > 1 && (next.length > limits.maxCount || total > limits.maxBytes)) {
    const removed = next.shift();
    total -= removed.bytes || 0;
    dropped.push(removed);
  }
  return { list: next, dropped, added: true };
}
