import fs from "fs";
import path from "path";

import MapWorker from "./workers/mapCanvas";

import coloursJSON from "./json/coloursJSON.json";
import MapModes from "./json/mapModes.json";
import WhereSupportBlocksModes from "./json/whereSupportBlocksModes.json";
import ColourMethods from "./json/colourMethods.json";
import DitherMethods from "./json/ditherMethods.json";
import palettePresets from "../../presets/palettePresets.json";
import enStrings from "../../locale/en/strings.json";
import ruStrings from "../../locale/ru/strings.json";

import { OPTION_SCHEMA, OPTION_TABS, OPTION_GROUP_TITLES, PERSISTED_OPTION_KEYS } from "./optionSchema";

/* ==========================================================================
   Palette fit: the preprocessing step that moves the picture into the range
   of colours the palette can reproduce. The worker cannot export anything
   (it is turned into a string), so the fit functions are cut out of its
   source the same way stage3Features.test.js cuts out the blue noise.
   ========================================================================== */

const workerSource = fs.readFileSync(path.join(__dirname, "workers/mapCanvas.js"), "utf-8");

const carpetPreset = palettePresets.find((preset) => preset.id === "carpets");
const CARPETS = carpetPreset.settings.blocks.map(([colourSetId]) => ({
  colourSetId: String(colourSetId),
  rgb: coloursJSON[colourSetId].tonesRGB.normal,
}));
const carpet = (name) => CARPETS.find((entry) => coloursJSON[entry.colourSetId].colourName.toLowerCase().startsWith(name)).rgb;

/* The fit functions of the worker, bound to a list of tones. */
function loadFit(tones) {
  const start = workerSource.indexOf("var optionValue_paletteFit_enabled = false;");
  const end = workerSource.indexOf("function cleanupClamp");
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const flatToneList = tones.map((rgb, index) => ({ rgb, colourSetId: String(index), tone: "normal" }));
  return new Function(
    "flatToneList",
    "alphaColorIdx",
    `${workerSource.slice(start, end)}
    return { fitBuildModel, fitIntoRange, fitColour, fitSolidify, fitInsideHull, fitRgbToOklab, fitOklabToRgb, fitSmooth, fitDetail, fitSnap };`
  )(flatToneList, 61);
}

const carpetFit = loadFit(CARPETS.map((entry) => entry.rgb));
const carpetModel = carpetFit.fitBuildModel();
const FULL_RANGE = [0, 1];

const hueOf = (fit, rgb) => {
  const lab = fit.fitRgbToOklab(rgb[0], rgb[1], rgb[2], [0, 0, 0]);
  return (Math.atan2(lab[2], lab[1]) * 180) / Math.PI;
};

/* A loose inside test: the lookup table and the rounding may leave a colour
   a fraction of a level outside. */
function insideHull(model, rgb, slack) {
  const planes = model.planes;
  for (let index = 0; index < planes.length; index += 4) {
    if (planes[index] * rgb[0] + planes[index + 1] * rgb[1] + planes[index + 2] * rgb[2] > planes[index + 3] + slack) return false;
  }
  return true;
}

test("the 16 flat carpets are found in the palette preset", () => {
  expect(CARPETS).toHaveLength(16);
  expect(carpet("white")).toEqual([220, 220, 220]);
  expect(carpet("black")).toEqual([21, 21, 21]);
});

test("the hull contains every carpet and nothing the carpets cannot mix", () => {
  expect(carpetModel.solid).toBe(true);
  for (const entry of CARPETS) {
    expect(carpetFit.fitInsideHull(carpetModel.planes, entry.rgb[0], entry.rgb[1], entry.rgb[2])).toBe(true);
  }
  // a mix of two carpets is inside
  const white = carpet("white");
  const orange = carpet("orange");
  expect(carpetFit.fitInsideHull(carpetModel.planes, (white[0] + orange[0]) / 2, (white[1] + orange[1]) / 2, (white[2] + orange[2]) / 2)).toBe(true);
  // brighter than the white carpet, darker than the black one, purer than any dye
  for (const rgb of [[255, 255, 255], [0, 0, 0], [255, 0, 0], [0, 0, 255], [0, 255, 0]]) {
    expect(carpetFit.fitInsideHull(carpetModel.planes, rgb[0], rgb[1], rgb[2])).toBe(false);
  }
});

test("at full strength every colour ends up inside the hull", () => {
  const out = [0, 0, 0];
  let outside = 0;
  for (let red = 0; red <= 255; red += 15) {
    for (let green = 0; green <= 255; green += 15) {
      for (let blue = 0; blue <= 255; blue += 15) {
        carpetFit.fitIntoRange(carpetModel, red, green, blue, FULL_RANGE, out);
        if (!insideHull(carpetModel, out, 0.05)) outside++;
      }
    }
  }
  expect(outside).toBe(0);
});

test("a colour well inside the palette is left alone", () => {
  /* The picture already sits in the tone range of the palette, so only the
     colour range could move anything, and these mixes are far from the hull. */
  const range = [carpetModel.darkLightness, carpetModel.lightLightness];
  const out = [0, 0, 0];
  for (const rgb of [[128, 128, 128], [150, 130, 120], [120, 120, 140], [110, 125, 105]]) {
    carpetFit.fitIntoRange(carpetModel, rgb[0], rgb[1], rgb[2], range, out);
    expect(Math.abs(out[0] - rgb[0])).toBeLessThan(0.5);
    expect(Math.abs(out[1] - rgb[1])).toBeLessThan(0.5);
    expect(Math.abs(out[2] - rgb[2])).toBeLessThan(0.5);
  }
});

test("the tone range ends at the lightest and the darkest carpet", () => {
  const out = [0, 0, 0];
  let previous = -1;
  for (let value = 0; value <= 255; value += 5) {
    carpetFit.fitIntoRange(carpetModel, value, value, value, FULL_RANGE, out);
    // grey stays grey
    expect(Math.abs(out[0] - out[1])).toBeLessThan(0.5);
    expect(Math.abs(out[1] - out[2])).toBeLessThan(0.5);
    // and the ramp never turns around
    expect(out[0]).toBeGreaterThanOrEqual(previous);
    previous = out[0];
    expect(out[0]).toBeGreaterThanOrEqual(21 - 0.5);
    expect(out[0]).toBeLessThanOrEqual(220 + 0.5);
  }
  carpetFit.fitIntoRange(carpetModel, 255, 255, 255, FULL_RANGE, out);
  expect(out[0]).toBeGreaterThan(215);
  carpetFit.fitIntoRange(carpetModel, 0, 0, 0, FULL_RANGE, out);
  expect(out[0]).toBeLessThan(26);
});

test("the midtones keep most of their contrast", () => {
  const low = carpetFit.fitIntoRange(carpetModel, 110, 110, 110, FULL_RANGE, [0, 0, 0])[0];
  const high = carpetFit.fitIntoRange(carpetModel, 150, 150, 150, FULL_RANGE, [0, 0, 0])[0];
  // a straight squeeze from 0..255 into 21..220 would leave 31 of the 40 levels
  expect(high - low).toBeGreaterThan(34);
});

test("a colour outside the palette keeps its hue and stays colourful", () => {
  const cases = [
    { rgb: [255, 0, 0], near: carpet("red") },
    { rgb: [228, 110, 60], near: carpet("orange") },
    { rgb: [90, 150, 235], near: carpet("light blue") },
    { rgb: [250, 220, 40], near: carpet("yellow") },
  ];
  for (const { rgb, near } of cases) {
    const out = carpetFit.fitIntoRange(carpetModel, rgb[0], rgb[1], rgb[2], FULL_RANGE, [0, 0, 0]);
    let hueShift = Math.abs(hueOf(carpetFit, out) - hueOf(carpetFit, rgb));
    if (hueShift > 180) hueShift = 360 - hueShift;
    expect(hueShift).toBeLessThan(12);
    // it lands next to the carpet of its hue instead of in a pale mix
    const nearest = CARPETS.map((entry) => entry.rgb).sort(
      (first, second) =>
        Math.hypot(first[0] - out[0], first[1] - out[1], first[2] - out[2]) -
        Math.hypot(second[0] - out[0], second[1] - out[1], second[2] - out[2])
    )[0];
    expect(nearest).toEqual(near);
  }
});

test("skin tones are inside the palette and are barely touched", () => {
  const range = [carpetModel.darkLightness, carpetModel.lightLightness];
  for (const rgb of [[205, 160, 135], [170, 115, 85], [120, 80, 60]]) {
    const out = carpetFit.fitIntoRange(carpetModel, rgb[0], rgb[1], rgb[2], range, [0, 0, 0]);
    expect(Math.hypot(out[0] - rgb[0], out[1] - rgb[1], out[2] - rgb[2])).toBeLessThan(6);
  }
});

test("solid areas pull a colour onto the palette colour it looks like", () => {
  const orange = carpet("orange");
  const nearOrange = [orange[0] + 6, orange[1] - 5, orange[2] + 7];
  // off: nothing moves
  expect(carpetFit.fitColour(carpetModel, ...nearOrange, FULL_RANGE, 0, 0, [0, 0, 0])).toEqual(nearOrange);
  // on: the distance to the carpet shrinks, and shrinks more at a higher setting
  const distance = (solid) => {
    const out = carpetFit.fitColour(carpetModel, ...nearOrange, FULL_RANGE, 0, solid, [0, 0, 0]);
    return Math.hypot(out[0] - orange[0], out[1] - orange[1], out[2] - orange[2]);
  };
  const before = Math.hypot(6, 5, 7);
  expect(distance(0.25)).toBeLessThan(before);
  expect(distance(1)).toBeLessThan(distance(0.25));
  expect(distance(1)).toBeLessThan(1);
});

test("solid areas match by hue: a skin shadow goes to a warm carpet, not to grey", () => {
  const shadow = [170, 130, 115];
  const out = carpetFit.fitColour(carpetModel, ...shadow, FULL_RANGE, 0, 1, [0, 0, 0]);
  const grey = carpet("light gray");
  const toGrey = Math.hypot(out[0] - grey[0], out[1] - grey[1], out[2] - grey[2]);
  const toGreyBefore = Math.hypot(shadow[0] - grey[0], shadow[1] - grey[1], shadow[2] - grey[2]);
  expect(toGrey).toBeGreaterThan(toGreyBefore);
  // warmer than before: more red than blue
  expect(out[0] - out[2]).toBeGreaterThan(shadow[0] - shadow[2]);
});

test("solid areas are continuous: neighbouring colours stay neighbours", () => {
  const first = [0, 0, 0];
  const second = [0, 0, 0];
  let largestJump = 0;
  // a walk from the orange to the pink carpet crosses the border between them
  const orange = carpet("orange");
  const pink = carpet("pink");
  for (let step = 0; step < 400; step++) {
    const at = (share) => orange.map((channel, index) => channel + (pink[index] - channel) * share);
    carpetFit.fitColour(carpetModel, ...at(step / 400), FULL_RANGE, 0, 1, first);
    carpetFit.fitColour(carpetModel, ...at((step + 1) / 400), FULL_RANGE, 0, 1, second);
    largestJump = Math.max(largestJump, Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2]));
  }
  // one step of the walk is a quarter of a level; no step may tear
  expect(largestJump).toBeLessThan(4);
});

test("a palette without a volume still works: black and white only", () => {
  const fit = loadFit([[21, 21, 21], [220, 220, 220]]);
  const model = fit.fitBuildModel();
  expect(model.solid).toBe(false);
  for (const rgb of [[255, 0, 0], [0, 200, 255], [128, 128, 128], [255, 255, 255], [0, 0, 0]]) {
    const out = fit.fitIntoRange(model, rgb[0], rgb[1], rgb[2], FULL_RANGE, [0, 0, 0]);
    expect(Math.abs(out[0] - out[1])).toBeLessThan(0.01);
    expect(Math.abs(out[1] - out[2])).toBeLessThan(0.01);
    expect(out[0]).toBeGreaterThanOrEqual(21);
    expect(out[0]).toBeLessThanOrEqual(220);
  }
});

test("a single tone and an empty palette do not break the fit", () => {
  const single = loadFit([[88, 132, 186]]);
  const singleModel = single.fitBuildModel();
  expect(single.fitColour(singleModel, 10, 200, 30, FULL_RANGE, 1, 1, [0, 0, 0])).toEqual([88, 132, 186]);
  expect(loadFit([]).fitBuildModel()).toBeNull();
});

test("the whole block palette with three tones builds a hull quickly", () => {
  const tones = [];
  for (const colourSetId of Object.keys(coloursJSON)) {
    for (const tone of ["dark", "normal", "light"]) {
      const rgb = coloursJSON[colourSetId].tonesRGB[tone];
      if (rgb && rgb.every((channel) => channel >= 0 && channel <= 255)) tones.push(rgb);
    }
  }
  expect(tones.length).toBeGreaterThan(150);
  const fit = loadFit(tones);
  const started = Date.now();
  const model = fit.fitBuildModel();
  expect(Date.now() - started).toBeLessThan(2000);
  expect(model.solid).toBe(true);
  // a large palette is searched through its outermost tones first, but the
  // hull that comes out is the exact one: no tone is left outside
  let outside = 0;
  for (const rgb of tones) {
    if (!insideHull(model, rgb, 0.001)) outside++;
  }
  expect(outside).toBe(0);
  // a large palette reaches much further than the carpets
  const out = fit.fitIntoRange(model, 240, 240, 240, FULL_RANGE, [0, 0, 0]);
  expect(out[0]).toBeGreaterThan(225);
});

test("every built-in palette, flat and staircased, keeps the fitted colours inside its hull", () => {
  for (const preset of palettePresets) {
    for (const toneKeys of [["normal"], ["dark", "normal", "light"]]) {
      const tones = [];
      for (const [colourSetId] of preset.settings.blocks) {
        for (const toneKey of toneKeys) {
          const rgb = coloursJSON[colourSetId].tonesRGB[toneKey];
          if (rgb && rgb.every((channel) => channel >= 0 && channel <= 255)) tones.push(rgb);
        }
      }
      const fit = loadFit(tones);
      const model = fit.fitBuildModel();
      expect(model.solid).toBe(true);
      const out = [0, 0, 0];
      let outside = 0;
      let broken = 0;
      for (let red = 0; red <= 255; red += 51) {
        for (let green = 0; green <= 255; green += 51) {
          for (let blue = 0; blue <= 255; blue += 51) {
            fit.fitColour(model, red, green, blue, FULL_RANGE, 1, 0.5, out);
            if (!out.every((channel) => Number.isFinite(channel))) broken++;
            else if (!insideHull(model, out, 0.05)) outside++;
          }
        }
      }
      expect(`${preset.id}/${toneKeys.length}: ${broken} broken, ${outside} outside`).toBe(`${preset.id}/${toneKeys.length}: 0 broken, 0 outside`);
    }
  }
});

test("a palette colour is always matched to itself by the solid areas", () => {
  const out = [0, 0, 0];
  for (const entry of CARPETS) {
    carpetFit.fitColour(carpetModel, entry.rgb[0], entry.rgb[1], entry.rgb[2], FULL_RANGE, 0, 1, out);
    expect(out.map((channel) => Math.round(channel))).toEqual(entry.rgb);
  }
});

test("smoothing evens out noise and keeps an edge", () => {
  const width = 32;
  const height = 32;
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 7;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const noise = ((seed >> 16) % 13) - 6;
      const base = x < width / 2 ? 60 : 190;
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = base + noise;
      data[i + 3] = 255;
    }
  }
  const spread = (pixels, fromX, toX) => {
    let min = 255;
    let max = 0;
    for (let y = 4; y < height - 4; y++) {
      for (let x = fromX; x < toX; x++) {
        const value = pixels[(y * width + x) * 4];
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }
    return max - min;
  };
  const before = spread(data, 2, 12);
  carpetFit.fitSmooth(data, width, height, 1, carpetModel.spacing);
  expect(spread(data, 2, 12)).toBeLessThan(before / 2);
  // the two halves did not bleed into each other
  expect(data[(16 * width + 14) * 4]).toBeLessThan(75);
  expect(data[(16 * width + 17) * 4]).toBeGreaterThan(175);
});

test("detail raises the contrast of an edge and leaves a flat area flat", () => {
  const width = 32;
  const height = 32;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = x < width / 2 ? 100 : 140;
      data[i + 3] = 255;
    }
  }
  carpetFit.fitDetail(data, width, height, 1);
  const row = 16 * width;
  // darker on the dark side of the edge, lighter on the light side
  expect(data[(row + 15) * 4]).toBeLessThan(100);
  expect(data[(row + 16) * 4]).toBeGreaterThan(140);
  // far from the edge only the wide pass can move anything, and only a little
  expect(Math.abs(data[(row + 2) * 4] - 100)).toBeLessThan(8);
});

/* --------------------------------------------------------------------------
   The same through the worker, the way the preview calls it.
   -------------------------------------------------------------------------- */

const W = 128;
const H = 128;

function solidImage(rgb) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    data[i * 4] = rgb[0];
    data[i * 4 + 1] = rgb[1];
    data[i * 4 + 2] = rgb[2];
    data[i * 4 + 3] = 255;
  }
  return { data, width: W, height: H };
}

function noiseImage(seed) {
  const data = new Uint8ClampedArray(W * H * 4);
  let s = seed;
  for (let i = 0; i < W * H; i++) {
    s = (s * 1103515245 + 12345) % 2147483648;
    data[i * 4] = (s >> 16) & 0xff;
    data[i * 4 + 1] = (s >> 8) & 0xff;
    data[i * 4 + 2] = s & 0xff;
    data[i * 4 + 3] = 255;
  }
  return { data, width: W, height: H };
}

function carpetBody(imageData, extra) {
  const selectedBlocks = {};
  const disabledTones = {};
  for (const id of Object.keys(coloursJSON)) {
    selectedBlocks[id] = "-1";
    disabledTones[id] = new Set();
  }
  for (const [colourSetId, blockId] of carpetPreset.settings.blocks) selectedBlocks[colourSetId] = String(blockId);
  return {
    coloursJSON,
    MapModes,
    WhereSupportBlocksModes,
    ColourMethods,
    DitherMethods,
    canvasImageData: imageData,
    selectedBlocks,
    disabledTones,
    optionValue_modeNBTOrMapdat: MapModes.SCHEMATIC_NBT.uniqueId,
    optionValue_mapSize_x: 1,
    optionValue_mapSize_y: 1,
    optionValue_staircasing: MapModes.SCHEMATIC_NBT.staircaseModes.OFF.uniqueId,
    optionValue_whereSupportBlocks: WhereSupportBlocksModes.NONE.uniqueId,
    optionValue_transparency: false,
    optionValue_transparencyTolerance: 128,
    optionValue_betterColour: ColourMethods.MapartCraftDefault.uniqueId,
    optionValue_dithering: DitherMethods.FloydSteinberg.uniqueId,
    optionValue_dithering_propagation_red: 100,
    optionValue_dithering_propagation_green: 100,
    optionValue_dithering_propagation_blue: 100,
    optionValue_dithering_strength: 100,
    optionValue_improvedPatternDithering: false,
    optionValue_patternPairMode: "nearest",
    optionValue_cleanup_enabled: false,
    optionValue_style: "custom",
    pixelEdits: {},
    ...extra,
  };
}

function runWorker(body) {
  MapWorker();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("worker timeout")), 30000);
    const originalPostMessage = window.postMessage;
    window.postMessage = (message) => {
      if (!message || typeof message !== "object") return;
      if (message.head === "ERROR") {
        clearTimeout(timeout);
        window.postMessage = originalPostMessage;
        reject(new Error(message.body && message.body.message ? message.body.message : "worker error"));
        return;
      }
      if (message.head !== "PIXELS_MATERIALS_CURRENTSELECTEDBLOCKS") return;
      clearTimeout(timeout);
      window.postMessage = originalPostMessage;
      resolve(message);
    };
    window.onmessage({ data: { head: "PIXELS", body } });
  });
}

/* The share of every carpet in the rendered map, by colour name. */
async function carpetShares(imageData, extra) {
  const result = await runWorker(carpetBody(imageData, extra));
  const pixels = result.body.pixels.data;
  const counts = {};
  for (let i = 0; i < pixels.length; i += 4) {
    const entry = CARPETS.find((item) => item.rgb[0] === pixels[i] && item.rgb[1] === pixels[i + 1] && item.rgb[2] === pixels[i + 2]);
    // every pixel of the map has to be a carpet
    expect(entry).toBeTruthy();
    const name = coloursJSON[entry.colourSetId].colourName;
    counts[name] = (counts[name] || 0) + 1;
  }
  const shares = {};
  for (const name of Object.keys(counts)) shares[name] = counts[name] / (W * H);
  return shares;
}

const share = (shares, name) => {
  const key = Object.keys(shares).find((entry) => entry.toLowerCase().startsWith(name));
  return key ? shares[key] : 0;
};

test("the fit is off unless it is asked for", async () => {
  const plain = await runWorker(carpetBody(noiseImage(3)));
  const off = await runWorker(
    carpetBody(noiseImage(3), {
      optionValue_paletteFit_enabled: false,
      optionValue_paletteFit_strength: 100,
      optionValue_paletteFit_solid: 100,
      optionValue_paletteFit_smooth: 100,
      optionValue_paletteFit_detail: 100,
    })
  );
  expect(Array.from(off.body.pixels.data)).toEqual(Array.from(plain.body.pixels.data));

  const on = await runWorker(carpetBody(noiseImage(3), { optionValue_paletteFit_enabled: true }));
  let different = 0;
  for (let i = 0; i < on.body.pixels.data.length; i++) {
    if (on.body.pixels.data[i] !== plain.body.pixels.data[i]) different++;
  }
  expect(different).toBeGreaterThan(0);
}, 60000);

test("pure red is built from the red carpet with the fit, from the orange one without", async () => {
  const red = [255, 0, 0];
  const without = await carpetShares(solidImage(red));
  // the error diffusion can never pay off the error, so it never leaves the nearest carpet
  expect(share(without, "red")).toBe(0);
  const fitted = await carpetShares(solidImage(red), { optionValue_paletteFit_enabled: true });
  expect(share(fitted, "red")).toBeGreaterThan(0.6);
}, 60000);

test("a sky that is nearly light blue becomes a solid light blue area", async () => {
  const sky = [90, 150, 235];
  const dithered = await carpetShares(solidImage(sky), { optionValue_paletteFit_enabled: true, optionValue_paletteFit_solid: 0 });
  expect(share(dithered, "light blue")).toBeLessThan(1);
  const solid = await carpetShares(solidImage(sky), { optionValue_paletteFit_enabled: true, optionValue_paletteFit_solid: 25 });
  expect(share(solid, "light blue")).toBe(1);
}, 60000);

test("solid areas work without the range fit, and every slider can be zero", async () => {
  const nearPink = carpet("pink").map((channel) => channel + 4);
  const solidOnly = await carpetShares(solidImage(nearPink), {
    optionValue_paletteFit_enabled: true,
    optionValue_paletteFit_strength: 0,
    optionValue_paletteFit_solid: 50,
  });
  expect(share(solidOnly, "pink")).toBe(1);

  const plain = await runWorker(carpetBody(noiseImage(5)));
  const allZero = await runWorker(
    carpetBody(noiseImage(5), {
      optionValue_paletteFit_enabled: true,
      optionValue_paletteFit_strength: 0,
      optionValue_paletteFit_solid: 0,
      optionValue_paletteFit_smooth: 0,
      optionValue_paletteFit_detail: 0,
    })
  );
  expect(Array.from(allZero.body.pixels.data)).toEqual(Array.from(plain.body.pixels.data));
}, 60000);

test("the fit follows the palette: a new palette gets a new hull", async () => {
  /* Carpets first, then the same picture with only black and white. */
  const withCarpets = await carpetShares(solidImage([255, 0, 0]), { optionValue_paletteFit_enabled: true });
  expect(share(withCarpets, "red")).toBeGreaterThan(0.6);

  const body = carpetBody(solidImage([255, 0, 0]), { optionValue_paletteFit_enabled: true });
  for (const id of Object.keys(body.selectedBlocks)) body.selectedBlocks[id] = "-1";
  const white = CARPETS.find((entry) => entry.rgb[0] === 220).colourSetId;
  const black = CARPETS.find((entry) => entry.rgb[0] === 21).colourSetId;
  body.selectedBlocks[white] = "1";
  body.selectedBlocks[black] = "1";
  const result = await runWorker(body);
  const pixels = result.body.pixels.data;
  for (let i = 0; i < pixels.length; i += 4) {
    expect(pixels[i] === 220 || pixels[i] === 21).toBe(true);
  }
}, 60000);

test("transparent pixels are not touched by the fit", async () => {
  const image = solidImage([255, 0, 0]);
  for (let i = 0; i < 64; i++) image.data[i * 4 + 3] = 0;
  const result = await runWorker(
    carpetBody(image, {
      optionValue_modeNBTOrMapdat: MapModes.MAPDAT.uniqueId,
      optionValue_staircasing: MapModes.MAPDAT.staircaseModes.OFF.uniqueId,
      optionValue_transparency: true,
      optionValue_paletteFit_enabled: true,
      optionValue_paletteFit_solid: 50,
      optionValue_paletteFit_smooth: 50,
      optionValue_paletteFit_detail: 50,
    })
  );
  const pixels = result.body.pixels.data;
  for (let i = 0; i < 64; i++) {
    expect(pixels[i * 4 + 3]).toBe(0);
  }
  expect(pixels[64 * 4 + 3]).toBe(255);
}, 60000);

/* --------------------------------------------------------------------------
   The settings.
   -------------------------------------------------------------------------- */

const FIT_KEYS = [
  "optionValue_paletteFit_enabled",
  "optionValue_paletteFit_strength",
  "optionValue_paletteFit_solid",
  "optionValue_paletteFit_smooth",
  "optionValue_paletteFit_detail",
];

const localeValue = (strings, key) => key.split("/").reduce((node, part) => (node && typeof node === "object" ? node[part] : undefined), strings);

test("the fit has its own group in the image tab and every option is saved", () => {
  const imageTab = OPTION_TABS.find((tab) => tab.id === "image");
  expect(imageTab.groups).toContain("paletteFit");
  const options = OPTION_SCHEMA.filter((option) => option.group === "paletteFit");
  expect(options.map((option) => option.key)).toEqual(FIT_KEYS);
  for (const key of FIT_KEYS) expect(PERSISTED_OPTION_KEYS).toContain(key);
});

test("the sliders are locked while the fit is off", () => {
  const sliders = OPTION_SCHEMA.filter((option) => option.group === "paletteFit" && option.type === "range");
  expect(sliders).toHaveLength(4);
  for (const slider of sliders) {
    expect(slider.disabled({ optionValue_paletteFit_enabled: false })).toBe(true);
    expect(slider.disabled({ optionValue_paletteFit_enabled: true })).toBe(false);
    expect(slider.min).toBe(0);
    expect(slider.max).toBe(100);
  }
});

test("every label and tooltip of the fit is translated", () => {
  const keys = [OPTION_GROUP_TITLES.paletteFit];
  for (const option of OPTION_SCHEMA.filter((entry) => entry.group === "paletteFit")) {
    keys.push(option.labelKey, option.tooltipKey);
  }
  for (const key of keys) {
    expect(typeof localeValue(enStrings, key)).toBe("string");
    expect(typeof localeValue(ruStrings, key)).toBe("string");
    expect(localeValue(enStrings, key).length).toBeGreaterThan(0);
    expect(localeValue(ruStrings, key).length).toBeGreaterThan(0);
  }
});

test("the preview sends the fit to the worker and redraws when it changes", () => {
  const preview = fs.readFileSync(path.join(__dirname, "mapPreview.js"), "utf-8");
  const displayProps = preview.slice(preview.indexOf("const DISPLAY_PROPS = ["), preview.indexOf("];", preview.indexOf("const DISPLAY_PROPS = [")));
  const sourceProps = preview.slice(preview.indexOf("const SOURCE_PROPS = ["), preview.indexOf("];", preview.indexOf("const SOURCE_PROPS = [")));
  for (const key of FIT_KEYS) {
    expect(displayProps).toContain(`"${key}"`);
    // the fit runs in the worker: the source canvas does not have to be redrawn
    expect(sourceProps).not.toContain(`"${key}"`);
    expect(preview).toContain(`${key}: ${key}`);
  }
  const controller = fs.readFileSync(path.join(__dirname, "mapartController.js"), "utf-8");
  for (const key of FIT_KEYS) {
    expect(controller).toContain(`${key}={${key}}`);
  }
});
