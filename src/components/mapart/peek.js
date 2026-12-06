/* Peek: hold the eye next to a setting (or a group of settings) to see the
   map as it would be with that setting at its default value. Letting go
   shows the map as it is again.

   This module only works out WHAT to show: which settings can be peeked at
   and which values the peek render uses. The render itself is done by the
   map preview (mapPreview.js, startPeek), on a canvas that lies over the
   map, so the map, the materials and the export never see a peek. */

import { DISPLAY_PROPS, SOURCE_PROPS } from "./renderProps";

/* Settings that do change how the map looks but cannot be peeked at:
   - the map size changes the size of the map, the peek must cover it 1:1;
   - the version swaps the whole palette (coloursJSON);
   - blocks, tones, the picture and pixel edits are not settings. */
const NOT_PEEKABLE = new Set([
  "coloursJSON",
  "selectedBlocks",
  "disabledTones",
  "uploadedImage",
  "pixelEdits",
  "optionValue_mapSize_x",
  "optionValue_mapSize_y",
]);

export const PEEKABLE_KEYS = new Set([...SOURCE_PROPS, ...DISPLAY_PROPS].filter((key) => !NOT_PEEKABLE.has(key)));

/* Settings that always change together: peeking at one of them has to put
   back the other one too, or the peek would show a state the program never
   gets into. The pixel-perfect switch is the old name of "Scaling: pixel". */
const LINKED_KEYS = {
  optionValue_resizeMethod: ["optionValue_pixelPerfect"],
  optionValue_pixelPerfect: ["optionValue_resizeMethod"],
};

/* The settings of a style preset (applyStylePreset in the controller). The
   eye of the style cards peeks at all of them together. */
export const STYLE_KEYS = [
  "optionValue_style",
  "optionValue_dithering",
  "optionValue_betterColour",
  "optionValue_dithering_propagation_red",
  "optionValue_dithering_propagation_green",
  "optionValue_dithering_propagation_blue",
  "optionValue_improvedPatternDithering",
  "optionValue_patternPairMode",
  "optionValue_paletteStrategy",
  "optionValue_maxTones",
];

/* Values come from selects (strings), sliders (numbers) and switches; a
   select may hand back "3" for a setting that starts as 3. */
const sameValue = (a, b) => a === b || (a !== null && b !== null && typeof a !== "object" && typeof b !== "object" && String(a) === String(b));

/* The keys among `keys` whose value differs from the default. An eye is only
   shown when this is not empty: there is nothing to compare otherwise. */
export function changedPeekKeys(keys, values, defaults) {
  if (!keys || !values || !defaults) return [];
  return keys.filter(
    (key) => PEEKABLE_KEYS.has(key) && defaults[key] !== undefined && values[key] !== undefined && !sameValue(values[key], defaults[key])
  );
}

/* The values the peek render uses instead of the current ones: the default
   of every changed key, and of the keys that go with it. */
export function peekPatch(keys, values, defaults) {
  const patch = {};
  for (const key of changedPeekKeys(keys, values, defaults)) {
    patch[key] = defaults[key];
    for (const linked of LINKED_KEYS[key] || []) {
      if (defaults[linked] !== undefined) patch[linked] = defaults[linked];
    }
  }
  return patch;
}

/* A stable name for a patch, used to keep finished peeks: the same eye held
   again shows its picture at once. */
export function peekKey(patch) {
  return JSON.stringify(Object.keys(patch).sort().map((key) => [key, patch[key]]));
}

/* Whether a peek needs its own copy of the picture before conversion
   (scaling, crop, brightness...) or can reuse the one of the map. */
export function peekNeedsSource(patch) {
  return Object.keys(patch).some((key) => SOURCE_PROPS.includes(key));
}
