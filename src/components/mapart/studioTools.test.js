/* Tests for the map view (zoom, checkpoints, full screen), the Auto and
   Reset buttons and the background clean-up. */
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

import { OPTION_SCHEMA, PERSISTED_OPTION_KEYS } from "./optionSchema";
import {
  CHECKPOINT_LIMITS,
  MAX_VIEW_SCALE,
  MIN_VIEW_SCALE,
  addCheckpoint,
  checkpointBytes,
  clampViewScale,
  fitViewScale,
  formatViewScale,
  stepViewScale,
  wheelViewScale,
} from "./mapView";
import { drawCompareCheckpoint, drawDownscaled } from "./compareView";
import {
  AUTO_OPTION_KEYS,
  AUTO_PARENT_KEYS,
  analyseImage,
  classifyImage,
  countPaletteTones,
  recommendSettings,
  singleOptionChange,
} from "./autoTune";

const readSource = (name) => fs.readFileSync(path.join(__dirname, name), "utf-8");
const localeValue = (strings, key) => key.split("/").reduce((node, part) => (node && typeof node === "object" ? node[part] : undefined), strings);

/* ------------------------------------------------------------ zoom */

test("the scale of the map stays between the smallest and the largest zoom", () => {
  expect(clampViewScale(0)).toBe(MIN_VIEW_SCALE);
  expect(clampViewScale(50)).toBe(MAX_VIEW_SCALE);
  expect(clampViewScale(0.25)).toBe(0.25);
  expect(clampViewScale("nonsense")).toBe(1);
});

test("the − and + buttons walk through the steps in both directions", () => {
  expect(stepViewScale(1, 1)).toBe(2);
  expect(stepViewScale(1, -1)).toBe(0.75);
  expect(stepViewScale(0.7, 1)).toBe(0.75);
  expect(stepViewScale(0.7, -1)).toBe(0.667);
  expect(stepViewScale(8, 1)).toBe(8);
  expect(stepViewScale(MIN_VIEW_SCALE, -1)).toBe(MIN_VIEW_SCALE);
  /* Zooming out from 1:1 gets to a tenth of the size in a few clicks. */
  let scale = 1;
  let clicks = 0;
  while (scale > 0.1) {
    scale = stepViewScale(scale, -1);
    clicks += 1;
  }
  expect(clicks).toBeLessThan(10);
});

test("fit shows the whole map: it is never wider or taller than the room for it", () => {
  for (const [mapWidth, mapHeight, roomWidth, roomHeight] of [
    [1024, 1280, 1800, 900],
    [128, 128, 800, 600],
    [4096, 2048, 700, 900],
    [16384, 16384, 600, 600],
  ]) {
    const scale = fitViewScale(mapWidth, mapHeight, roomWidth, roomHeight);
    expect(mapWidth * scale).toBeLessThanOrEqual(roomWidth);
    expect(mapHeight * scale).toBeLessThanOrEqual(roomHeight);
    /* ...and it is not needlessly small. */
    const next = scale >= 1 ? scale + 1 : scale * 1.02;
    expect(mapWidth * next > roomWidth || mapHeight * next > roomHeight || scale === MAX_VIEW_SCALE).toBe(true);
  }
  /* Above 1:1 only whole numbers: every block the same size. */
  expect(fitViewScale(128, 128, 700, 700)).toBe(5);
  expect(fitViewScale(0, 128, 700, 700)).toBe(1);
});

test("a wheel notch moves one step, a pinch changes the scale smoothly", () => {
  expect(wheelViewScale(1, -100)).toBe(2);
  expect(wheelViewScale(1, 100)).toBe(0.75);
  const pinched = wheelViewScale(1, -3);
  expect(pinched).toBeGreaterThan(1);
  expect(pinched).toBeLessThan(1.1);
  /* Many small pinch steps do get somewhere. */
  let scale = 3;
  for (let step = 0; step < 40; step++) scale = wheelViewScale(scale, 3);
  expect(scale).toBeLessThan(1.5);
  expect(wheelViewScale(2, 0)).toBe(2);
});

test("the scale is shown as a percentage", () => {
  expect(formatViewScale(1)).toBe("100%");
  expect(formatViewScale(0.25)).toBe("25%");
  expect(formatViewScale(0.075)).toBe("7.5%");
  expect(formatViewScale(4)).toBe("400%");
});

/* ------------------------------------------------------ checkpoints */

test("checkpoints are kept oldest first and the oldest are dropped at the limits", () => {
  const entry = (id, bytes) => ({ id, bytes });
  let list = [];
  for (let index = 0; index < 5; index++) {
    list = addCheckpoint(list, entry(index, 10), { maxCount: 3, maxBytes: 1000 }).list;
  }
  expect(list.map((item) => item.id)).toEqual([2, 3, 4]);

  const byMemory = addCheckpoint([entry("a", 60), entry("b", 30)], entry("c", 50), { maxCount: 10, maxBytes: 100 });
  expect(byMemory.list.map((item) => item.id)).toEqual(["b", "c"]);
  expect(byMemory.dropped.map((item) => item.id)).toEqual(["a"]);

  /* A map too large for one checkpoint is refused and nothing is lost. */
  const refused = addCheckpoint([entry("a", 60)], entry("huge", 500), { maxCount: 10, maxBytes: 100 });
  expect(refused.added).toBe(false);
  expect(refused.list.map((item) => item.id)).toEqual(["a"]);

  expect(checkpointBytes(1024, 1280)).toBe(1024 * 1280 * 4);
  expect(CHECKPOINT_LIMITS.maxCount).toBeGreaterThanOrEqual(8);
});

test("a checkpoint of the same size is copied, of another size it is stretched", () => {
  const calls = [];
  const context = {
    clearRect: () => calls.push("clearRect"),
    putImageData: (...args) => calls.push(["putImageData", ...args]),
    drawImage: (...args) => calls.push(["drawImage", ...args]),
  };
  const imageData = { data: new Uint8ClampedArray(16), width: 2, height: 2 };
  expect(drawCompareCheckpoint(context, imageData, 2, 2)).toBe(true);
  expect(calls[0][0]).toBe("putImageData");

  calls.length = 0;
  const temporary = { getContext: () => ({ putImageData: () => calls.push("temporary") }) };
  expect(drawCompareCheckpoint(context, imageData, 4, 4, () => temporary)).toBe(true);
  expect(calls).toContain("temporary");
  const drawn = calls.find((call) => Array.isArray(call) && call[0] === "drawImage");
  expect(drawn.slice(1)).toEqual([temporary, 0, 0, 4, 4]);

  expect(drawCompareCheckpoint(context, null, 4, 4)).toBe(false);
  expect(drawCompareCheckpoint(null, imageData, 2, 2)).toBe(false);
});

test("the zoomed-out copy is made by halving, so every block takes part", () => {
  const sizes = [];
  const makeCanvas = (width, height) => ({
    width,
    height,
    getContext: () => ({ drawImage: (...args) => sizes.push([args[3], args[4], args[7], args[8]]) }),
  });
  const final = [];
  const context = { clearRect: () => {}, drawImage: (...args) => final.push([args[3], args[4], args[7], args[8]]) };
  expect(drawDownscaled(context, { width: 1024, height: 1280 }, 256, 320, makeCanvas)).toBe(true);
  expect(sizes).toEqual([
    [1024, 1280, 512, 640],
    [512, 640, 256, 320],
  ]);
  expect(final).toEqual([[256, 320, 256, 320]]);
  expect(context.imageSmoothingEnabled).toBe(true);

  /* Less than a halving: drawn in one step. */
  sizes.length = 0;
  final.length = 0;
  drawDownscaled(context, { width: 1024, height: 1280 }, 760, 950, makeCanvas);
  expect(sizes).toEqual([]);
  expect(final).toEqual([[1024, 1280, 760, 950]]);
  expect(drawDownscaled(context, null, 10, 10, makeCanvas)).toBe(false);
});

test("the preview has the view bar, full screen and the comparison canvas", () => {
  const preview = readSource("mapPreview.js");
  const css = readSource("mapPreview.css");
  for (const piece of [
    "mapViewBar",
    "mapViewport",
    "requestFullscreen",
    "fullscreenchange",
    "canvasRef_compare",
    "canvasRef_proxy",
    "addCheckpoint",
    "onCompareTargetChange",
  ]) {
    expect(preview).toContain(piece);
  }
  /* The comparison is drawn on its own canvas: the canvas of the map keeps
     the current result for the editor and the export. */
  expect(preview).not.toContain("drawCompareAfter");
  expect(css).toContain(".mapPreviewFullscreen");
  expect(css).toContain(".mapViewProxy");
  /* The map is no longer squeezed into the column: that is what the zoom is for. */
  expect(css).not.toMatch(/\.mapCanvas \{[^}]*max-width/);
  expect(readSource("mapartController.js")).toContain("clampViewScale(value)");
});

test("a checkpoint keeps the settings that made it, and Restore puts them back", () => {
  const preview = readSource("mapPreview.js");
  const controller = readSource("mapartController.js");
  /* The checkpoint takes the settings from the controller when it is made... */
  expect(preview).toContain("state: this.props.getCheckpointState ? this.props.getCheckpointState() : null");
  /* ...and gives them back on Restore. */
  expect(preview).toContain("this.props.onRestoreCheckpoint(checkpoint.state)");
  expect(preview).toContain("onClick={this.restoreCheckpoint}");
  expect(controller).toContain("getCheckpointState={this.getCheckpointState}");
  expect(controller).toContain("onRestoreCheckpoint={this.restoreCheckpointState}");
  /* Settings, blocks and pixel edits are all part of it; the zoom is not. */
  const restore = controller.slice(controller.indexOf("restoreCheckpointState = "), controller.indexOf("restoreDefaults = "));
  expect(restore).toContain("this.getStateFromSettings(saved.settings)");
  expect(restore).toContain("patch.pixelEdits = saved.pixelEdits || {}");
  expect(restore).toContain("delete patch.optionValue_previewScale");
  const capture = controller.slice(controller.indexOf("getCheckpointState = "), controller.indexOf("restoreCheckpointState = "));
  expect(capture).toContain("this.getSettingsSnapshot()");
  expect(capture).toContain("pixelEdits: this.state.pixelEdits");
});

test("Restore defaults asks first, keeps a checkpoint as the way back and resets everything", () => {
  const controller = readSource("mapartController.js");
  const constructorPart = controller.slice(0, controller.indexOf("const savedSettings = loadSettings();"));
  /* The defaults are taken before the saved session is loaded over them. */
  expect(constructorPart).toContain("this.defaultSettings = this.getSettingsSnapshot();");
  const restore = controller.slice(controller.indexOf("restoreDefaults = "), controller.indexOf("onOptionChange_autoPerson = "));
  expect(restore.indexOf("window.confirm")).toBeGreaterThan(-1);
  expect(restore.indexOf("this.mapPreview.addCheckpoint()")).toBeGreaterThan(restore.indexOf("window.confirm"));
  expect(restore.indexOf("this.setState(patch)")).toBeGreaterThan(restore.indexOf("this.mapPreview.addCheckpoint()"));
  expect(restore).toContain("this.getStateFromSettings(this.defaultSettings)");
  expect(readSource("mapSettings.js")).toContain("onRestoreDefaults");
  for (const strings of [enStrings, ruStrings]) {
    for (const key of [
      "AUTO/DEFAULTS",
      "AUTO/DEFAULTS-TT",
      "AUTO/DEFAULTS-CONFIRM",
      "MAP-PREVIEW/CHECKPOINT-RESTORE",
      "MAP-PREVIEW/CHECKPOINT-RESTORE-TT",
      "MAP-PREVIEW/CHECKPOINT-RESTORED",
    ]) {
      expect(localeValue(strings, key)).toBeTruthy();
    }
  }
});

/* ---------------------------------------------------- auto: analysis */

function makeImage(width, height, colourAt) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rgb = colourAt(x, y);
      const offset = (y * width + x) * 4;
      data[offset] = rgb[0];
      data[offset + 1] = rgb[1];
      data[offset + 2] = rgb[2];
      data[offset + 3] = 255;
    }
  }
  return { data, width, height };
}

function random(seed) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

/* A drawing: a few areas of one colour each. */
const drawing = () =>
  makeImage(96, 96, (x, y) => {
    if (Math.hypot(x - 48, y - 48) < 26) return [255, 222, 196];
    if (y > 70) return [40, 60, 140];
    return [120, 170, 235];
  });

/* A photo: soft changes of light everywhere, with noise on top. */
const photo = (noise = 6, seed = 5) => {
  const next = random(seed);
  return makeImage(96, 96, (x, y) => {
    const base = 60 + 90 * Math.sin(x / 17) * Math.cos(y / 23) + x * 0.6;
    const grain = (next() - 0.5) * 2 * noise;
    return [base + grain + 20, base + grain, base * 0.8 + grain];
  });
};

test("a picture is measured: light, colour, flat areas, noise", () => {
  const flat = analyseImage(makeImage(32, 32, () => [100, 150, 200]));
  expect(flat.flatShare).toBe(1);
  expect(flat.dominantColours).toBe(1);
  expect(flat.noise).toBe(0);
  expect(flat.low).toBe(flat.high);
  expect(flat.colourfulness).toBe(100);

  const quiet = analyseImage(photo(1));
  const noisy = analyseImage(photo(12));
  expect(noisy.noise).toBeGreaterThan(quiet.noise * 3);
  expect(noisy.flatShare).toBeLessThan(0.2);

  expect(analyseImage(null)).toBeNull();
  expect(analyseImage({ data: new Uint8ClampedArray(16), width: 2, height: 2 })).toBeNull(); // all transparent
});

test("skin is counted whatever its darkness", () => {
  for (const tone of [
    [255, 222, 196],
    [224, 172, 140],
    [141, 85, 60],
    [92, 58, 44],
  ]) {
    expect(analyseImage(makeImage(16, 16, () => tone)).skinShare).toBe(1);
  }
  expect(analyseImage(makeImage(16, 16, () => [40, 60, 140])).skinShare).toBe(0);
  expect(analyseImage(makeImage(16, 16, () => [128, 128, 128])).skinShare).toBe(0);
});

test("a drawing, a photo and pixel art are told apart", () => {
  expect(classifyImage(analyseImage(drawing()), {})).toBe("illustration");
  expect(classifyImage(analyseImage(photo()), {})).toBe("photo");
  expect(classifyImage(analyseImage(photo()), { pixelArt: true })).toBe("pixelArt");
  expect(classifyImage(null, {})).toBe("photo");
});

/* ------------------------------------------------- auto: the values */

test("every Auto value is a value its setting can really have", () => {
  const cases = [];
  for (const image of [drawing(), photo(), photo(14), makeImage(32, 32, () => [20, 20, 25]), null]) {
    for (const tones of [16, 61, 183]) {
      for (const person of [true, false]) {
        for (const pixelArt of [true, false]) {
          cases.push(recommendSettings(image ? analyseImage(image) : null, { tones, person, pixelArt }));
        }
      }
    }
  }
  for (const values of cases) {
    expect(Object.keys(values).sort()).toEqual([...AUTO_OPTION_KEYS].sort());
    for (const key of AUTO_OPTION_KEYS) {
      const option = OPTION_SCHEMA.find((entry) => entry.key === key);
      expect(option).toBeTruthy();
      const value = values[key];
      if (option.type === "range" || option.type === "number") {
        expect(value).toBeGreaterThanOrEqual(option.min);
        expect(value).toBeLessThanOrEqual(option.max);
        expect(Number.isInteger(value / (option.step || 1))).toBe(true);
      } else if (option.type === "checkbox") {
        expect(typeof value).toBe("boolean");
      } else if (option.type === "select" && option.options) {
        const entries = option.options({});
        const allowed = entries.length && Array.isArray(entries[0].methods) ? entries.flatMap((group) => group.methods.map((method) => method.uniqueId)) : entries.map((entry) => entry.value);
        expect(allowed).toContain(value);
      }
    }
    expect(["pixel", "smooth", "lanczos"]).toContain(values.optionValue_resizeMethod);
  }
});

test("every setting with an Auto button is saved with the session and can be reset", () => {
  for (const key of AUTO_OPTION_KEYS) expect(PERSISTED_OPTION_KEYS).toContain(key);
  for (const [child, parent] of Object.entries(AUTO_PARENT_KEYS)) {
    expect(AUTO_OPTION_KEYS).toContain(child);
    expect(AUTO_OPTION_KEYS).toContain(parent);
  }
  expect(PERSISTED_OPTION_KEYS).toContain("optionValue_autoPerson");
});

test("a person gets more smoothing, and never less dithering than skin needs", () => {
  const stats = analyseImage(photo(2));
  const person = recommendSettings(stats, { tones: 16, person: true });
  const other = recommendSettings(stats, { tones: 16, person: false });
  expect(person.optionValue_paletteFit_smooth).toBeGreaterThan(other.optionValue_paletteFit_smooth);
  expect(person.optionValue_paletteFit_smooth).toBeGreaterThanOrEqual(35);
  expect(person.optionValue_dithering).toBe(DitherMethods.FloydSteinberg.uniqueId);
  expect(person.optionValue_dithering_strength).toBeGreaterThanOrEqual(70);
  /* More saturation turns skin orange. */
  /* A washed-out photo: little colour, plenty of light and dark. */
  const pale = analyseImage(
    makeImage(48, 48, (x, y) => {
      const light = (x % 7) * 9 + (y % 5) * 5;
      return [150 + light, 140 + light, 130 + light];
    })
  );
  expect(classifyImage(pale, {})).toBe("photo");
  expect(recommendSettings(pale, { tones: 16, person: true }).preProcessingValue_saturation).toBe(100);
  expect(recommendSettings(pale, { tones: 16, person: false }).preProcessingValue_saturation).toBeGreaterThan(100);
});

test("a drawn character keeps the colour of its face on a small palette", () => {
  const stats = analyseImage(drawing());
  const person = recommendSettings(stats, { tones: 16, person: true });
  const other = recommendSettings(stats, { tones: 16, person: false });
  /* Full dithering and a weaker pull to solid colours: a small palette has
     no block of the colour of light skin. */
  expect(person.optionValue_dithering_strength).toBe(100);
  expect(person.optionValue_paletteFit_solid).toBeLessThan(other.optionValue_paletteFit_solid);
  expect(other.optionValue_dithering_strength).toBeLessThan(100);
  /* A drawing gets its stray blocks removed and its background cleaned;
     the background of a photo is cleaned more carefully. */
  expect(person.optionValue_cleanup_despeckle).toBeGreaterThan(0);
  expect(person.optionValue_cleanup_enabled).toBe(true);
  const photoValues = recommendSettings(analyseImage(photo()), { tones: 16, person: true });
  expect(photoValues.optionValue_dithering_background).toBeGreaterThan(0);
  expect(person.optionValue_dithering_background).toBeGreaterThan(photoValues.optionValue_dithering_background);
});

test("a large palette gets full dithering and little pull to solid colours", () => {
  const stats = analyseImage(photo(2));
  const small = recommendSettings(stats, { tones: 16, person: false });
  const large = recommendSettings(stats, { tones: 183, person: false });
  expect(large.optionValue_dithering_strength).toBe(100);
  expect(large.optionValue_paletteFit_solid).toBeLessThan(small.optionValue_paletteFit_solid);
});

test("pixel art is left as it is drawn", () => {
  const values = recommendSettings(analyseImage(drawing()), { tones: 16, person: true, pixelArt: true });
  expect(values.optionValue_resizeMethod).toBe("pixel");
  expect(values.optionValue_dithering).toBe(DitherMethods.None.uniqueId);
  expect(values.optionValue_preprocessingEnabled).toBe(false);
  expect(values.optionValue_paletteFit_smooth).toBe(0);
  expect(values.optionValue_cleanup_enabled).toBe(false);
  expect(values.optionValue_dithering_background).toBe(0);
});

test("only a picture that is dark as a whole is made lighter", () => {
  /* Dark everywhere, no highlights: lifted. */
  const dark = analyseImage(makeImage(64, 64, (x, y) => [20 + x * 0.6, 20 + y * 0.6, 30 + x * 0.3]));
  const lifted = recommendSettings(dark, { tones: 16, person: true });
  expect(lifted.preProcessingValue_gamma).toBeGreaterThan(100);
  expect(lifted.optionValue_preprocessingEnabled).toBe(true);
  /* A light subject on a dark background has its highlights: left alone,
     whatever the darkness of the skin. */
  const portrait = analyseImage(
    makeImage(64, 64, (x, y) => (Math.hypot(x - 32, y - 32) < 14 ? [235, 225, 215] : Math.hypot(x - 32, y - 32) < 20 ? [120, 80, 60] : [18, 18, 24]))
  );
  expect(recommendSettings(portrait, { tones: 16, person: true }).preProcessingValue_gamma).toBe(100);
  /* A well exposed picture needs no preprocessing at all. */
  const fine = analyseImage(makeImage(64, 64, (x, y) => [x * 4, 255 - y * 4, (x + y) * 2]));
  const untouched = recommendSettings(fine, { tones: 16, person: false });
  expect(untouched.preProcessingValue_gamma).toBe(100);
  expect(untouched.preProcessingValue_autoLevels).toBe(false);
  expect(untouched.optionValue_preprocessingEnabled).toBe(false);
});

test("a dull picture gets auto levels, a noisy one more smoothing", () => {
  const dull = analyseImage(makeImage(64, 64, (x, y) => [90 + x, 95 + y, 100 + x * 0.5]));
  const values = recommendSettings(dull, { tones: 16, person: false });
  expect(values.preProcessingValue_autoLevels).toBe(true);
  expect(values.optionValue_preprocessingEnabled).toBe(true);
  const quiet = recommendSettings(analyseImage(photo(1)), { tones: 16, person: false });
  const noisy = recommendSettings(analyseImage(photo(14)), { tones: 16, person: false });
  expect(noisy.optionValue_paletteFit_smooth).toBeGreaterThan(quiet.optionValue_paletteFit_smooth);
  expect(noisy.optionValue_paletteFit_detail).toBeLessThan(quiet.optionValue_paletteFit_detail);
});

test("Auto on one setting switches on the setting it depends on, Reset does not", () => {
  const recommended = recommendSettings(analyseImage(photo()), { tones: 16, person: true });
  const current = { optionValue_paletteFit_enabled: false, optionValue_paletteFit_smooth: 0 };
  expect(singleOptionChange("optionValue_paletteFit_smooth", recommended, current, true)).toEqual({
    optionValue_paletteFit_smooth: recommended.optionValue_paletteFit_smooth,
    optionValue_paletteFit_enabled: true,
  });
  expect(singleOptionChange("optionValue_paletteFit_smooth", { optionValue_paletteFit_smooth: 25 }, current, false)).toEqual({
    optionValue_paletteFit_smooth: 25,
  });
  /* Already on: only the setting itself changes. */
  expect(Object.keys(singleOptionChange("optionValue_paletteFit_smooth", recommended, { optionValue_paletteFit_enabled: true }, true))).toEqual([
    "optionValue_paletteFit_smooth",
  ]);
  expect(singleOptionChange("unknown", recommended, current, true)).toEqual({});
});

test("the tones of the palette are counted with and without staircasing", () => {
  const selectedBlocks = { 0: "-1", 1: "0", 2: "3", 3: "-1", 4: 1 };
  expect(countPaletteTones(selectedBlocks, true)).toBe(3);
  expect(countPaletteTones(selectedBlocks, false)).toBe(9);
  expect(countPaletteTones(null, true)).toBe(0);
});

test("the Auto and Reset buttons are wired into the settings, the studio panel and both languages", () => {
  expect(readSource("optionField.js")).toContain("<OptionTools");
  expect(readSource("studioPanel.js")).toContain('optionKey="optionValue_dithering_strength"');
  const settings = readSource("mapSettings.js");
  for (const piece of ["onAutoAll", "onTogglePerson", "onResetAll"]) expect(settings).toContain(piece);
  const controller = readSource("mapartController.js");
  for (const piece of ["this.defaultOptionValues", "autoAdjustAll", "resetAutoOptions", "auto: this.getAutoPanel()"]) {
    expect(controller).toContain(piece);
  }
  for (const strings of [enStrings, ruStrings]) {
    for (const key of [
      "AUTO/ALL",
      "AUTO/ALL-TT",
      "AUTO/PERSON",
      "AUTO/PERSON-TT",
      "AUTO/RESET-ALL",
      "AUTO/RESET-ALL-TT",
      "AUTO/ONE-TT",
      "AUTO/RESET-TT",
      "AUTO/ON",
      "AUTO/OFF",
      "AUTO/SUMMARY",
      "AUTO/KIND-PHOTO",
      "AUTO/KIND-ILLUSTRATION",
      "AUTO/KIND-PIXELART",
      "MAP-SETTINGS/DITHERING/BACKGROUND",
      "MAP-SETTINGS/DITHERING/BACKGROUND-TT",
      "MAP-PREVIEW/FIT",
      "MAP-PREVIEW/FULLSCREEN",
      "MAP-PREVIEW/FULLSCREEN-EXIT",
      "MAP-PREVIEW/COMPARE-ORIGINAL",
      "MAP-PREVIEW/COMPARE-SHOWING",
      "MAP-PREVIEW/CHECKPOINT",
      "MAP-PREVIEW/CHECKPOINT-ADD",
      "MAP-PREVIEW/CHECKPOINT-SAVED",
    ]) {
      expect(localeValue(strings, key)).toBeTruthy();
    }
  }
});

/* ------------------------------------------------ background clean-up */

const carpetPreset = palettePresets.find((entry) => entry.id === "carpets");
const W = 128;
const H = 128;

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

const DARK = [30, 32, 44]; // nearly the black carpet, a little blue
const PASTEL = [150, 175, 205]; // half-way between the white and the light blue carpet
const BLUE = [44, 65, 153]; // the blue carpet itself

/* A face with an outline and soft shading in the middle of a plain
   background; `body` adds a body that reaches the bottom of the map. */
function portrait(background, body) {
  return makeImage(W, H, (x, y) => {
    const d = Math.hypot(x - 64, y - 56);
    if (d < 28) return [255 - y * 0.5, 222 - y * 0.7, 196 - y * 0.7];
    if (d < 30) return [25, 20, 30];
    if (body && y > 92 && Math.abs(x - 64) < 70 - (128 - y) * 0.6) return [150 + (x % 9), 92 + (y % 7), 60];
    return background;
  });
}

/* Blocks with no neighbour of their own colour: what dithering leaves. */
function loneBlocks(pixels, inside) {
  let lone = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      if (!inside(x, y)) continue;
      const i = (y * W + x) * 4;
      let same = false;
      for (const j of [i - 4, i + 4, i - W * 4, i + W * 4]) {
        if (pixels[j] === pixels[i] && pixels[j + 1] === pixels[i + 1] && pixels[j + 2] === pixels[i + 2]) same = true;
      }
      if (!same) lone += 1;
    }
  }
  return lone;
}

const inFace = (x, y) => Math.hypot(x - 64, y - 56) < 24;
const inBackground = (x, y) => Math.hypot(x - 64, y - 56) > 34 && y < 88;
const inBody = (x, y) => y > 100 && Math.abs(x - 64) < 40;
const render = async (image, extra) => (await runWorker(carpetBody(image, extra))).body.pixels.data;
const same = (first, second) => {
  for (let index = 0; index < first.length; index++) if (first[index] !== second[index]) return false;
  return true;
};

test("background clean-up removes the scattered blocks from the background and leaves the face alone", async () => {
  const dithered = await render(portrait(DARK));
  const cleaned = await render(portrait(DARK), { optionValue_dithering_background: 50 });
  /* The background is nearly black: dithering sprinkles other blocks over it. */
  expect(loneBlocks(dithered, inBackground)).toBeGreaterThan(100);
  expect(loneBlocks(cleaned, inBackground)).toBe(0);
  /* One colour is left there. */
  const colours = new Set();
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (inBackground(x, y)) colours.add(cleaned.slice((y * W + x) * 4, (y * W + x) * 4 + 3).join(","));
    }
  }
  expect([...colours]).toEqual(["21,21,21"]);
  /* The shading of the face is still dithered. */
  expect(loneBlocks(dithered, inFace)).toBeGreaterThan(50);
  expect(loneBlocks(cleaned, inFace)).toBeGreaterThan(loneBlocks(dithered, inFace) * 0.8);
}, 60000);

test("a background half-way between two colours keeps its dithering until the slider is high", async () => {
  const dithered = loneBlocks(await render(portrait(PASTEL)), inBackground);
  const low = loneBlocks(await render(portrait(PASTEL), { optionValue_dithering_background: 20 }), inBackground);
  const full = loneBlocks(await render(portrait(PASTEL), { optionValue_dithering_background: 100 }), inBackground);
  expect(dithered).toBeGreaterThan(500);
  /* Making it one colour would change the picture, not clean it. */
  expect(low).toBeGreaterThan(dithered * 0.8);
  /* At 100 the whole background is free of dithering. */
  expect(full).toBe(0);
}, 60000);

test("a body that reaches the bottom of the map is not background", async () => {
  const dithered = await render(portrait(DARK, true));
  const cleaned = await render(portrait(DARK, true), { optionValue_dithering_background: 100 });
  expect(loneBlocks(cleaned, inBackground)).toBe(0);
  expect(loneBlocks(dithered, inBody)).toBeGreaterThan(100);
  expect(loneBlocks(cleaned, inBody)).toBeGreaterThan(loneBlocks(dithered, inBody) * 0.8);
  expect(loneBlocks(cleaned, inFace)).toBeGreaterThan(loneBlocks(dithered, inFace) * 0.8);
}, 60000);

test("hair that reaches the top and an arm that reaches the side are not background", async () => {
  /* Light grey-blue hair across most of the top, an arm of the colour of
     skin to the left edge, a dark background in the corners and below. */
  const image = () =>
    makeImage(W, H, (x, y) => {
      if (Math.hypot(x - 64, y - 20) < 46 && y < 60) return [200 - (x % 11) * 3, 205 - (y % 7) * 3, 228];
      if (y > 62 && y < 84 && x < 70) return [250 - (84 - y) * 1.2, 214 - (84 - y) * 1.6, 196 - (84 - y) * 1.6];
      return DARK;
    });
  const inHair = (x, y) => Math.hypot(x - 64, y - 20) < 40 && y < 54;
  const inArm = (x, y) => y > 66 && y < 80 && x < 64;
  const inCorner = (x, y) => (x > 112 && y < 60) || y > 96;
  const dithered = await render(image());
  const cleaned = await render(image(), { optionValue_dithering_background: 100 });
  expect(loneBlocks(dithered, inCorner)).toBeGreaterThan(50);
  expect(loneBlocks(cleaned, inCorner)).toBe(0);
  expect(loneBlocks(dithered, inHair)).toBeGreaterThan(100);
  expect(loneBlocks(cleaned, inHair)).toBeGreaterThan(loneBlocks(dithered, inHair) * 0.8);
  expect(loneBlocks(dithered, inArm)).toBeGreaterThan(50);
  expect(loneBlocks(cleaned, inArm)).toBeGreaterThan(loneBlocks(dithered, inArm) * 0.8);
}, 60000);

test("nothing of the colour of skin is ever cleaned, not even a background", async () => {
  const peach = () => makeImage(W, H, (x, y) => (Math.hypot(x - 64, y - 64) < 20 ? [40, 60, 140] : [240, 205, 180]));
  expect(same(await render(peach()), await render(peach(), { optionValue_dithering_background: 100 }))).toBe(true);
}, 60000);

test("background clean-up changes nothing when it is off, without dithering or without a background", async () => {
  expect(same(await render(portrait(DARK)), await render(portrait(DARK), { optionValue_dithering_background: 0 }))).toBe(true);

  const none = { optionValue_dithering: DitherMethods.None.uniqueId };
  expect(same(await render(portrait(DARK), none), await render(portrait(DARK), { ...none, optionValue_dithering_background: 100 }))).toBe(true);

  /* A background that is a colour of the palette already has nothing scattered over it. */
  expect(same(await render(portrait(BLUE)), await render(portrait(BLUE), { optionValue_dithering_background: 0 }))).toBe(true);

  /* Nothing plain anywhere: there is no background to find. */
  const next = random(11);
  const busy = makeImage(W, H, () => [255 * next(), 255 * next(), 255 * next()]);
  const copy = () => ({ data: new Uint8ClampedArray(busy.data), width: W, height: H });
  expect(same(await render(copy()), await render(copy(), { optionValue_dithering_background: 100 }))).toBe(true);
}, 60000);

test("the background option is a slider of the dithering group and reaches the worker", () => {
  const option = OPTION_SCHEMA.find((entry) => entry.key === "optionValue_dithering_background");
  expect(option.group).toBe("dithering");
  expect(option.type).toBe("range");
  expect(option.disabled({ optionValue_dithering: DitherMethods.None.uniqueId })).toBe(true);
  expect(option.disabled({ optionValue_dithering: DitherMethods.FloydSteinberg.uniqueId })).toBe(false);
  expect(readSource("mapPreview.js")).toContain("optionValue_dithering_background: optionValue_dithering_background");
  expect(readSource("workers/mapCanvas.js")).toContain("optionValue_dithering_background = body.optionValue_dithering_background || 0;");
  /* The first attempt at this turned soft fades into bands; nothing of it is left. */
  expect(readSource("workers/mapCanvas.js")).not.toMatch(/glow(Mask|Entries|BuildMask)/);
});
