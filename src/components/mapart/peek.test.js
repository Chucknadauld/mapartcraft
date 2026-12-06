import fs from "fs";
import path from "path";

import { changedPeekKeys, PEEKABLE_KEYS, peekKey, peekNeedsSource, peekPatch, STYLE_KEYS } from "./peek";
import { DISPLAY_PROPS } from "./renderProps";

const defaults = {
  optionValue_dithering_strength: 100,
  optionValue_resizeMethod: "pixel",
  optionValue_pixelPerfect: true,
  optionValue_cleanup_enabled: false,
  optionValue_dithering: 0,
  optionValue_mapSize_x: 1,
  preProcessingValue_brightness: 100,
};

test("only settings that differ from their default get an eye", () => {
  const values = { ...defaults, optionValue_dithering_strength: 80, optionValue_cleanup_enabled: false };
  expect(changedPeekKeys(["optionValue_dithering_strength", "optionValue_cleanup_enabled"], values, defaults)).toEqual([
    "optionValue_dithering_strength",
  ]);
});

test("a value from a select counts as the same as a number default", () => {
  expect(changedPeekKeys(["optionValue_dithering"], { ...defaults, optionValue_dithering: "0" }, defaults)).toEqual([]);
});

test("the map size, blocks and the picture can never be peeked at", () => {
  for (const key of ["optionValue_mapSize_x", "optionValue_mapSize_y", "selectedBlocks", "coloursJSON", "uploadedImage", "pixelEdits"]) {
    expect(PEEKABLE_KEYS.has(key)).toBe(false);
  }
  expect(changedPeekKeys(["optionValue_mapSize_x"], { ...defaults, optionValue_mapSize_x: 11 }, defaults)).toEqual([]);
});

test("every peekable setting makes the preview render again", () => {
  const { SOURCE_PROPS } = require("./renderProps");
  for (const key of PEEKABLE_KEYS) {
    expect([...SOURCE_PROPS, ...DISPLAY_PROPS]).toContain(key);
  }
});

test("the patch puts back the defaults, with the settings that go together", () => {
  const values = { ...defaults, optionValue_resizeMethod: "lanczos", optionValue_pixelPerfect: false, optionValue_dithering_strength: 80 };
  expect(peekPatch(["optionValue_resizeMethod", "optionValue_dithering_strength"], values, defaults)).toEqual({
    optionValue_resizeMethod: "pixel",
    optionValue_pixelPerfect: true,
    optionValue_dithering_strength: 100,
  });
  expect(peekPatch(["optionValue_dithering_strength"], defaults, defaults)).toEqual({});
});

test("the same patch always gets the same name, whatever the order", () => {
  expect(peekKey({ a: 1, b: "x" })).toBe(peekKey({ b: "x", a: 1 }));
  expect(peekKey({ a: 1 })).not.toBe(peekKey({ a: 2 }));
});

test("only settings applied before conversion need a picture of their own", () => {
  expect(peekNeedsSource({ preProcessingValue_brightness: 100 })).toBe(true);
  expect(peekNeedsSource({ optionValue_resizeMethod: "pixel" })).toBe(true);
  expect(peekNeedsSource({ optionValue_dithering_strength: 100 })).toBe(false);
});

test("the style eye covers everything a style preset sets", () => {
  const controller = fs.readFileSync(path.join(__dirname, "mapartController.js"), "utf-8");
  const apply = controller.slice(controller.indexOf("applyStylePreset = (styleId) => {"));
  const body = apply.slice(0, apply.indexOf("  };"));
  const setKeys = [...body.matchAll(/(optionValue_\w+):/g)].map((match) => match[1]);
  expect(setKeys.length).toBeGreaterThan(5);
  for (const key of setKeys) expect(STYLE_KEYS).toContain(key);
});

test("the eye, the Auto label and the checkpoint button have English and Russian text", () => {
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, "../../locale/en/strings.json"), "utf-8"));
  const ru = JSON.parse(fs.readFileSync(path.join(__dirname, "../../locale/ru/strings.json"), "utf-8"));
  const keys = [
    "PEEK/TT",
    "PEEK/GROUP-TT",
    "PEEK/RENDERING",
    "PEEK/SHOWING",
    "PEEK/FAILED",
    "AUTO/ONE-TT",
    "AUTO/ONE-HINT",
    "AUTO/ONE-SET",
    "AUTO/LEGEND-AUTO",
    "AUTO/LEGEND-RESET",
    "AUTO/LEGEND-PEEK",
    "STUDIO/STYLE",
    "MAP-PREVIEW/CHECKPOINT-RESTORE",
  ];
  const get = (strings, key) => key.split("/").reduce((node, part) => (node ? node[part] : undefined), strings);
  for (const key of keys) {
    for (const strings of [en, ru]) {
      expect(typeof get(strings, key)).toBe("string");
      expect(get(strings, key).length).toBeGreaterThan(0);
    }
  }
  /* The checkpoint button names the checkpoint it goes back to. */
  expect(get(en, "MAP-PREVIEW/CHECKPOINT-RESTORE")).toContain("{n}");
  expect(get(ru, "MAP-PREVIEW/CHECKPOINT-RESTORE")).toContain("{n}");
});
