/* ==========================================================================
   autoTune.js — the "Auto" buttons next to the settings.

   Two steps:

     analyseImage()      looks at the picture and measures it: how light it
                         is, how much contrast and colour it has, how noisy
                         it is, whether it is a drawing with flat colours
                         or a photo, how much of it looks like skin.

     recommendSettings() turns those numbers, the size of the palette and
                         the "person or character" switch into a value for
                         every setting that changes how the map looks.

   The values for dithering and for "Fit to palette" come from measurements
   on portraits with the flat 16-colour carpet palette: every step less of
   dither strength removes grain and costs some colour accuracy, and there
   is no setting that gives both. The choices below sit in the middle of
   that trade for small palettes and lean towards accuracy for large ones,
   where the grain is small anyway.

   Nothing here touches the page, so all of it is tested without a browser.
   ========================================================================== */

import ColourMethods from "./json/colourMethods.json";
import DitherMethods from "./json/ditherMethods.json";

/* The longer side of the copy of the picture that is analysed. */
export const AUTO_ANALYSIS_SIZE = 320;

/* A palette with at most this many tones is "small": flat carpets (16),
   or a handful of blocks without staircasing. */
const SMALL_PALETTE = 32;
const MEDIUM_PALETTE = 96;

const roundTo = (value, step) => Math.round(value / step) * step;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function percentile(histogram, total, share) {
  const wanted = total * share;
  let seen = 0;
  for (let value = 0; value < histogram.length; value++) {
    seen += histogram[value];
    if (seen >= wanted) return value;
  }
  return histogram.length - 1;
}

/**
 * Measures a picture.
 *
 * @param {{data: Uint8ClampedArray, width: number, height: number}} image
 * @returns {object|null} the measurements, or null for an empty picture
 */
export function analyseImage(image) {
  if (!image || !image.data || !(image.width > 0) || !(image.height > 0)) return null;
  const { data, width, height } = image;
  const count = width * height;
  const luma = new Float32Array(count);
  const lumaHistogram = new Uint32Array(256);
  const skinHistogram = new Uint32Array(256);
  const colourBins = new Uint32Array(4096);
  let visible = 0;
  let chromaSum = 0;
  let lumaSum = 0;
  let lumaSquares = 0;
  let skin = 0;
  for (let index = 0; index < count; index++) {
    const offset = index * 4;
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    const value = 0.299 * red + 0.587 * green + 0.114 * blue;
    luma[index] = value;
    if (data[offset + 3] < 128) continue;
    visible += 1;
    lumaHistogram[Math.round(value)] += 1;
    lumaSum += value;
    lumaSquares += value * value;
    chromaSum += Math.max(red, green, blue) - Math.min(red, green, blue);
    colourBins[((red >> 4) << 8) | ((green >> 4) << 4) | (blue >> 4)] += 1;
    /* The usual range of skin in YCbCr. It covers skin of every darkness
       and also the peach tones of drawn characters. */
    const cb = 128 - 0.168736 * red - 0.331264 * green + 0.5 * blue;
    const cr = 128 + 0.5 * red - 0.418688 * green - 0.081312 * blue;
    if (cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 && red > 60) {
      skin += 1;
      skinHistogram[Math.round(value)] += 1;
    }
  }
  if (visible === 0) return null;

  /* How many of the 4096 coarse colours are needed to cover 90% of the
     picture. A drawing with flat colours needs a few dozen, a photo
     hundreds. */
  const sortedBins = Array.from(colourBins).sort((first, second) => second - first);
  let covered = 0;
  let dominantColours = 0;
  while (dominantColours < sortedBins.length && covered < visible * 0.9) {
    covered += sortedBins[dominantColours];
    dominantColours += 1;
  }

  /* Around every pixel: how much the lightness changes within 3x3. */
  let interior = 0;
  let flat = 0;
  let edges = 0;
  const residualHistogram = new Uint32Array(256);
  let residualCount = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const index = y * width + x;
      let low = 255;
      let high = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const value = luma[index + dy * width + dx];
          if (value < low) low = value;
          if (value > high) high = value;
        }
      }
      const range = high - low;
      interior += 1;
      if (range <= 3) flat += 1;
      if (range > 24) edges += 1;
      if (range <= 24) {
        /* Away from edges, what is left after subtracting the neighbours
           is mostly noise. */
        const around = (luma[index - 1] + luma[index + 1] + luma[index - width] + luma[index + width]) / 4;
        residualHistogram[Math.min(255, Math.round(Math.abs(luma[index] - around) * 8))] += 1;
        residualCount += 1;
      }
    }
  }
  const medianResidual = residualCount ? percentile(residualHistogram, residualCount, 0.5) / 8 : 0;

  const mean = lumaSum / visible;
  return {
    width,
    height,
    low: percentile(lumaHistogram, visible, 0.01),
    median: percentile(lumaHistogram, visible, 0.5),
    high: percentile(lumaHistogram, visible, 0.99),
    mean,
    contrast: Math.sqrt(Math.max(0, lumaSquares / visible - mean * mean)),
    colourfulness: chromaSum / visible,
    dominantColours,
    flatShare: interior ? flat / interior : 0,
    edgeShare: interior ? edges / interior : 0,
    /* Standard deviation of the noise, in levels of 0–255. */
    noise: medianResidual / 0.754,
    skinShare: skin / visible,
    skinMedian: skin ? percentile(skinHistogram, skin, 0.5) : null,
  };
}

/* What kind of picture it is:
     "pixelArt"     — already made of big square pixels;
     "illustration" — a drawing: large areas of one colour, few colours;
     "photo"        — everything else. */
export function classifyImage(stats, context = {}) {
  if (context.pixelArt) return "pixelArt";
  if (!stats) return "photo";
  if (stats.flatShare >= 0.5 && stats.dominantColours <= 90) return "illustration";
  if (stats.flatShare >= 0.7) return "illustration";
  return "photo";
}

/**
 * The value of every look setting that should suit the picture best.
 *
 * @param {object|null} stats result of analyseImage()
 * @param {object} context
 * @param {number}  context.tones    how many tones the palette has
 * @param {boolean} context.person   the picture shows a person or character
 * @param {boolean} context.pixelArt the picture is pixel art
 * @returns {object} option key → value
 */
export function recommendSettings(stats, context = {}) {
  const tones = context.tones > 0 ? context.tones : 61;
  const person = !!context.person;
  const kind = classifyImage(stats, context);
  const small = tones <= SMALL_PALETTE;
  const medium = !small && tones <= MEDIUM_PALETTE;
  const measured = stats || {
    low: 0,
    median: 128,
    high: 255,
    contrast: 60,
    colourfulness: 60,
    noise: 0,
    skinShare: 0,
  };
  const result = {};

  /* ---------------------------------------------------------------- scaling */
  /* Shrinking a photo by dropping pixels leaves jagged lines and grain;
     pixel art, on the contrary, has to keep its pixels as they are. */
  result.optionValue_resizeMethod = kind === "pixelArt" ? "pixel" : "lanczos";

  /* ---------------------------------------------------------- preprocessing */
  if (kind === "pixelArt") {
    result.preProcessingValue_brightness = 100;
    result.preProcessingValue_contrast = 100;
    result.preProcessingValue_saturation = 100;
    result.preProcessingValue_gamma = 100;
    result.preProcessingValue_autoLevels = false;
  } else {
    const range = measured.high - measured.low;
    /* A dull picture: the darkest and the lightest parts are far from
       black and white. */
    const autoLevels = range < 170;
    result.preProcessingValue_autoLevels = autoLevels;
    result.preProcessingValue_brightness = 100;

    /* Too dark or too light as a whole: the middle of the picture is
       moved a part of the way back to the middle. The picture as a whole
       is judged, never the skin alone — a person with dark skin must not
       be made lighter. */
    let gamma = 1;
    const median = clamp(measured.median, 1, 254) / 255;
    if (median < 0.3 && measured.high < 215) {
      const wanted = median + (0.38 - median) * 0.6;
      gamma = Math.log(median) / Math.log(wanted);
    } else if (median > 0.75 && measured.low > 40) {
      const wanted = median + (0.66 - median) * 0.6;
      gamma = Math.log(median) / Math.log(wanted);
    }
    result.preProcessingValue_gamma = clamp(roundTo(gamma * 100, 5), 70, 150);

    /* Little difference between light and dark, and auto levels are not
       going to stretch it: a bit more contrast. */
    let contrast = 100;
    if (!autoLevels && measured.contrast < 40) contrast = 100 + (40 - measured.contrast) * 1.2;
    result.preProcessingValue_contrast = clamp(roundTo(contrast, 5), 100, 125);

    /* Washed-out colours get a little more colour. Not for photos of
       people: more saturation turns skin orange. Not for pictures that
       are grey anyway: there it only colours the noise. */
    let saturation = 100;
    const washedOut = measured.colourfulness >= 10 && measured.colourfulness < 45;
    if (washedOut && !(person && kind === "photo")) saturation = 100 + (45 - measured.colourfulness) * 0.6;
    result.preProcessingValue_saturation = clamp(roundTo(saturation, 5), 100, 120);
  }
  result.optionValue_preprocessingEnabled =
    result.preProcessingValue_autoLevels ||
    result.preProcessingValue_brightness !== 100 ||
    result.preProcessingValue_contrast !== 100 ||
    result.preProcessingValue_saturation !== 100 ||
    result.preProcessingValue_gamma !== 100;

  /* ----------------------------------------------------------- fit to palette */
  result.optionValue_paletteFit_enabled = true;
  result.optionValue_paletteFit_strength = 100;
  if (kind === "pixelArt") {
    result.optionValue_paletteFit_solid = 0;
    result.optionValue_paletteFit_smooth = 0;
    result.optionValue_paletteFit_detail = 0;
  } else {
    /* Solid areas: a drawing is made of areas of one colour, and they
       should come out as one block each. A photo keeps most of its
       shading. With a large palette little needs to be pulled.
       For a drawn character the pull is weaker: a small palette has no
       block of the colour of light skin, and a strong pull turns a face
       white. */
    let solid;
    if (kind === "illustration") {
      if (person) solid = small ? 40 : medium ? 30 : 20;
      else solid = small ? 60 : medium ? 40 : 25;
    } else {
      solid = small ? (person ? 30 : 25) : medium ? 20 : 10;
    }
    result.optionValue_paletteFit_solid = solid;

    /* Smoothing follows the noise of the picture. Skin and flat colour
       show grain first, so they always get some. */
    let smooth = measured.noise * 10;
    if (kind === "illustration") smooth = Math.max(smooth, 25);
    else if (person) smooth = Math.max(smooth, 35);
    else smooth = Math.max(smooth, 15);
    result.optionValue_paletteFit_smooth = clamp(roundTo(smooth, 5), 0, 70);

    /* Detail: a shrunk photo needs its eyes and mouth sharpened a bit.
       The lines of a drawing are sharp already, and noise should not be
       sharpened at all. */
    let detail = kind === "illustration" ? 15 : 25;
    if (measured.noise > 5) detail -= 10;
    result.optionValue_paletteFit_detail = clamp(detail, 0, 50);
  }

  /* ------------------------------------------------------------------ colour */
  /* Measured: none of the other ways of comparing colours was better in
     both accuracy and grain. */
  result.optionValue_betterColour = ColourMethods.MapartCraftDefault.uniqueId;

  /* --------------------------------------------------------------- dithering */
  if (kind === "pixelArt") {
    result.optionValue_dithering = DitherMethods.None.uniqueId;
    result.optionValue_dithering_strength = 100;
  } else {
    /* Floyd-Steinberg keeps colours best of all methods; the patterns
       (Bayer and others) pick poor pairs from a small palette. How much
       grain it makes is set with the strength. */
    result.optionValue_dithering = DitherMethods.FloydSteinberg.uniqueId;
    /* Skin is the reason for the two "person" values: its colour is made
       by mixing blocks, and with less dithering a face goes pale. The
       flat areas of a drawing stay clean anyway, "Solid areas" sees to
       that. */
    let strength;
    if (kind === "illustration") {
      if (person) strength = 100;
      else strength = small ? 60 : medium ? 75 : 90;
    } else if (person) {
      strength = small ? 80 : 100;
    } else {
      strength = small ? 85 : 100;
    }
    result.optionValue_dithering_strength = strength;
  }
  result.optionValue_dithering_propagation_red = 100;
  result.optionValue_dithering_propagation_green = 100;
  result.optionValue_dithering_propagation_blue = 100;
  result.optionValue_improvedPatternDithering = true;
  result.optionValue_patternPairMode = "nearest";
  result.optionValue_dithering_rotation = 0;
  /* Background clean-up: no stray blocks in the background. A drawing has
     a plain background and a clear outline, so it can be cleaned firmly.
     In a photo the edge between the subject and the background is soft
     and the two are harder to tell apart: only what is nearly one colour
     already is made solid. */
  result.optionValue_dithering_background = kind === "pixelArt" ? 0 : kind === "illustration" ? 60 : 40;

  /* ----------------------------------------------------------------- cleanup */
  /* "Fit to palette" already smooths; the extra noise filter is only for
     a really noisy picture. */
  const noisy = kind !== "pixelArt" && measured.noise > 6;
  result.optionValue_cleanup_denoiseMethod = "bilateral";
  result.optionValue_cleanup_denoise = noisy ? 30 : 0;
  result.optionValue_cleanup_edges = kind === "illustration" ? 80 : 60;
  /* Lone blocks of a stray colour are removed in drawings, where they are
     compression dirt. In a photo they are part of the shading (measured:
     removing them changes nothing there), and in pixel art they are
     drawn on purpose. */
  result.optionValue_cleanup_despeckle = kind === "illustration" ? 2 : 0;
  result.optionValue_cleanup_islandsSmart = kind === "illustration";
  result.optionValue_cleanup_paletteIslands = true;
  result.optionValue_cleanup_colours = 0;
  result.optionValue_cleanup_coloursPerceptual = false;
  result.optionValue_cleanup_adaptiveDither = true;
  result.optionValue_cleanup_enabled = result.optionValue_cleanup_denoise > 0 || result.optionValue_cleanup_despeckle > 0;

  return result;
}

/* Every setting that has an Auto button. */
export const AUTO_OPTION_KEYS = Object.keys(recommendSettings(null, {}));

/* A setting that only works while another one is switched on. Pressing Auto
   on such a setting also switches that one on. */
export const AUTO_PARENT_KEYS = {
  preProcessingValue_brightness: "optionValue_preprocessingEnabled",
  preProcessingValue_contrast: "optionValue_preprocessingEnabled",
  preProcessingValue_saturation: "optionValue_preprocessingEnabled",
  preProcessingValue_gamma: "optionValue_preprocessingEnabled",
  preProcessingValue_autoLevels: "optionValue_preprocessingEnabled",
  optionValue_paletteFit_strength: "optionValue_paletteFit_enabled",
  optionValue_paletteFit_solid: "optionValue_paletteFit_enabled",
  optionValue_paletteFit_smooth: "optionValue_paletteFit_enabled",
  optionValue_paletteFit_detail: "optionValue_paletteFit_enabled",
  optionValue_cleanup_denoiseMethod: "optionValue_cleanup_enabled",
  optionValue_cleanup_denoise: "optionValue_cleanup_enabled",
  optionValue_cleanup_edges: "optionValue_cleanup_enabled",
  optionValue_cleanup_despeckle: "optionValue_cleanup_enabled",
  optionValue_cleanup_islandsSmart: "optionValue_cleanup_enabled",
  optionValue_cleanup_paletteIslands: "optionValue_cleanup_enabled",
  optionValue_cleanup_colours: "optionValue_cleanup_enabled",
  optionValue_cleanup_coloursPerceptual: "optionValue_cleanup_enabled",
  optionValue_cleanup_adaptiveDither: "optionValue_cleanup_enabled",
};

/* How many tones a palette has: one per chosen block without staircasing,
   three with it. */
export function countPaletteTones(selectedBlocks, staircasingOff) {
  let colours = 0;
  for (const blockId of Object.values(selectedBlocks || {})) {
    if (String(blockId) !== "-1") colours += 1;
  }
  return colours * (staircasingOff ? 1 : 3);
}

/**
 * The state to set when Auto or Reset is pressed on one setting.
 *
 * @param {string} key the setting
 * @param {object} target values to take the setting from (recommended
 *        values for Auto, default values for Reset)
 * @param {object} current the current values
 * @param {boolean} enableParent switch on the setting this one depends on
 * @returns {object} option key → value; empty if there is nothing to set
 */
export function singleOptionChange(key, target, current, enableParent) {
  if (!target || target[key] === undefined) return {};
  const change = { [key]: target[key] };
  const parent = AUTO_PARENT_KEYS[key];
  if (enableParent && parent && current && !current[parent]) change[parent] = true;
  return change;
}
