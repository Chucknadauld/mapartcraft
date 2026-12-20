import NBTWorker from "./workers/nbt";
import coloursJSON from "./json/coloursJSON.json";
import MapModes from "./json/mapModes.json";
import WhereSupportBlocksModes from "./json/whereSupportBlocksModes.json";
import SupportedVersions from "./json/supportedVersions.json";

import { decodeMapartNBT, mapsForPixels, rotatePixels90, shufflePixels } from "./nbtEdit";

const version = Object.values(SupportedVersions).pop();
const tones = ["dark", "normal", "light"];
// Grass Block, Oak Log, Jungle Log, Air.
const selectedBlocks = { 0: "0", 11: "0", 8: "0", 61: "0" };

/* A 256×128 picture (two maps) that uses every tone, with transparent holes. */
function testPicture() {
  const width = 256;
  const height = 128;
  const pixels = new Uint8ClampedArray(width * height * 4);
  const sets = ["0", "11", "8"];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      if ((x * 7 + y * 3) % 23 === 0) continue; // transparent
      const rgb = coloursJSON[sets[(x + (y >> 3)) % 3]].tonesRGB[tones[(x * 5 + y * 11) % 3]];
      pixels.set([...rgb, 255], p);
    }
  }
  return { width, height, pixels };
}

function exportNBT({ width, height, pixels }, staircasing, head = "CREATE_NBT_JOINED") {
  NBTWorker();
  return new Promise((resolve) => {
    const originalPostMessage = window.postMessage;
    window.postMessage = (message) => {
      if (!message || !["NBT_ARRAY", "LITEMATIC_ARRAY"].includes(message.head)) return;
      window.postMessage = originalPostMessage;
      resolve(message.body.NBT_Array || message.body.Litematic_Array);
    };
    window.onmessage({
      data: {
        head,
        body: {
          coloursJSON,
          MapModes,
          WhereSupportBlocksModes,
          optionValue_version: version,
          optionValue_staircasing: staircasing,
          optionValue_whereSupportBlocks: WhereSupportBlocksModes.IMPORTANT.uniqueId,
          optionValue_supportBlock: "cobblestone",
          pixelsData: pixels,
          maps: mapsForPixels(pixels, width, height, coloursJSON),
          currentSelectedBlocks: selectedBlocks,
        },
      },
    });
  });
}

const toBuffer = (bytes) => (bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

test.each(["CLASSIC", "VALLEY"])("an exported %s NBT decodes back to the same picture", async (mode) => {
  const picture = testPicture();
  const nbt = await exportNBT(picture, MapModes.SCHEMATIC_NBT.staircaseModes[mode].uniqueId);
  const decoded = decodeMapartNBT(toBuffer(nbt), coloursJSON, version.MCVersion);
  expect([decoded.width, decoded.height]).toEqual([256, 128]);
  expect(decoded.selectedBlocks).toEqual(selectedBlocks);
  expect(Buffer.from(decoded.pixels).equals(Buffer.from(picture.pixels))).toBe(true);
});

test("a rotated picture survives export and decode", async () => {
  const picture = testPicture();
  const rotated = { width: 128, height: 256, pixels: rotatePixels90(picture.pixels, 256, 128) };
  const nbt = await exportNBT(rotated, MapModes.SCHEMATIC_NBT.staircaseModes.VALLEY.uniqueId);
  const decoded = decodeMapartNBT(toBuffer(nbt), coloursJSON, version.MCVersion);
  expect([decoded.width, decoded.height]).toEqual([128, 256]);
  expect(Buffer.from(decoded.pixels).equals(Buffer.from(rotated.pixels))).toBe(true);
});

test("four quarter turns give the original picture", () => {
  const { pixels } = testPicture();
  let turned = pixels;
  for (let i = 0; i < 4; i++) turned = rotatePixels90(turned, i % 2 ? 128 : 256, i % 2 ? 256 : 128);
  expect(Buffer.from(turned).equals(Buffer.from(pixels))).toBe(true);
});

test("a file that is not a map art is refused", () => {
  const nbt = new Uint8Array([10, 0, 0, 0]); // empty root compound
  expect(() => decodeMapartNBT(toBuffer(nbt), coloursJSON, version.MCVersion)).toThrow("not a structure .nbt");
});

/* Minimal NBT writer for building .schem / .schematic test files. */
const T = { byte: 1, short: 2, int: 3, byteArray: 7, string: 8, compound: 10 };
function writeNBT(rootName, compound) {
  const out = [];
  const u8 = (v) => out.push(v & 255);
  const u16 = (v) => (u8(v >> 8), u8(v));
  const u32 = (v) => (u16(v >>> 16), u16(v));
  const str = (s) => {
    const b = Buffer.from(s, "utf8");
    u16(b.length);
    b.forEach(u8);
  };
  const value = (type, v) => {
    if (type === T.byte) u8(v);
    else if (type === T.short) u16(v);
    else if (type === T.int) u32(v);
    else if (type === T.byteArray) (u32(v.length), v.forEach(u8));
    else if (type === T.string) str(v);
    else {
      for (const [k, [t, inner]] of Object.entries(v)) (u8(t), str(k), value(t, inner));
      u8(0);
    }
  };
  u8(T.compound);
  str(rootName);
  value(T.compound, compound);
  return new Uint8Array(out).buffer;
}

/* The test picture as a flat 3D volume: one block per pixel at a height that
   produces its tone, plus a noobline row; everything else air. */
function pictureVolume({ width, height, pixels }) {
  const toneOf = new Map();
  for (const id of ["0", "11", "8"]) tones.forEach((tone) => toneOf.set(coloursJSON[id].tonesRGB[tone].join(), [id, tone]));
  const sizeY = 2 * height + 2;
  const columns = [];
  for (let x = 0; x < width; x++) {
    let y = height + 1;
    const column = [{ z: 0, y, id: "noob" }];
    for (let z = 0; z < height; z++) {
      const p = (z * width + x) * 4;
      if (pixels[p + 3] === 0) {
        column.push(null);
        continue;
      }
      const [id, tone] = toneOf.get([pixels[p], pixels[p + 1], pixels[p + 2]].join());
      y += tone === "light" ? 1 : tone === "dark" ? -1 : 0;
      column.push({ z: z + 1, y, id });
    }
    columns.push(column);
  }
  return { sizeX: width, sizeY, sizeZ: height + 1, columns };
}

const volumeIndex = (v, x, y, z) => (y * v.sizeZ + z) * v.sizeX + x;

test("a Sponge .schem map art decodes to the same picture", () => {
  // Transparent pixels after a gap reset the staircase, so use a picture without holes.
  const picture = testPicture();
  for (let i = 3; i < picture.pixels.length; i += 4) if (picture.pixels[i] === 0) picture.pixels.set([...coloursJSON["0"].tonesRGB.normal, 255], i - 3);
  const v = pictureVolume(picture);
  const names = { 0: "minecraft:grass_block", 11: "minecraft:oak_log[axis=z]", 8: "minecraft:jungle_log[axis=y]", noob: "minecraft:cobblestone" };
  const paletteIds = { "minecraft:air": 0 };
  Object.values(names).forEach((n, i) => (paletteIds[n] = i + 1));
  const states = new Array(v.sizeX * v.sizeY * v.sizeZ).fill(0);
  v.columns.forEach((column, x) => column.forEach((b) => b && (states[volumeIndex(v, x, b.y, b.z)] = paletteIds[names[b.id]])));
  const data = [];
  for (const s of states) {
    let n = s;
    while (n >= 128) (data.push((n & 127) | 128), (n >>= 7));
    data.push(n);
  }
  const palette = Object.fromEntries(Object.entries(paletteIds).map(([n, i]) => [n, [T.int, i]]));
  const file = writeNBT("Schematic", {
    Version: [T.int, 2],
    DataVersion: [T.int, 4671],
    Width: [T.short, v.sizeX],
    Height: [T.short, v.sizeY],
    Length: [T.short, v.sizeZ],
    Palette: [T.compound, palette],
    BlockData: [T.byteArray, data],
  });
  const decoded = decodeMapartNBT(file, coloursJSON, version.MCVersion);
  expect(decoded.dataVersion).toBe(4671);
  expect(Buffer.from(decoded.pixels).equals(Buffer.from(picture.pixels))).toBe(true);
});

test("an MCEdit .schematic map art decodes to the same picture", () => {
  const picture = testPicture();
  for (let i = 3; i < picture.pixels.length; i += 4) if (picture.pixels[i] === 0) picture.pixels.set([...coloursJSON["0"].tonesRGB.normal, 255], i - 3);
  const v = pictureVolume(picture);
  // grass 2:0, oak log on its side 17:4, jungle log 17:3, cobblestone 4:0
  const legacy = { 0: [2, 0], 11: [17, 4], 8: [17, 3], noob: [4, 0] };
  const ids = new Array(v.sizeX * v.sizeY * v.sizeZ).fill(0);
  const data = new Array(ids.length).fill(0);
  v.columns.forEach((column, x) =>
    column.forEach((b) => {
      if (!b) return;
      const i = volumeIndex(v, x, b.y, b.z);
      [ids[i], data[i]] = legacy[b.id];
    })
  );
  const file = writeNBT("Schematic", {
    Width: [T.short, v.sizeX],
    Height: [T.short, v.sizeY],
    Length: [T.short, v.sizeZ],
    Materials: [T.string, "Alpha"],
    Blocks: [T.byteArray, ids],
    Data: [T.byteArray, data],
  });
  const decoded = decodeMapartNBT(file, coloursJSON, version.MCVersion);
  expect(Buffer.from(decoded.pixels).equals(Buffer.from(picture.pixels))).toBe(true);
});

test("shuffle only moves middle pixels and keeps every colour", () => {
  const { width, height, pixels } = testPicture();
  const margin = 13;
  const shuffled = shufflePixels(pixels, width, height, 1, margin);
  const a = new Uint32Array(pixels.buffer);
  const b = new Uint32Array(shuffled.buffer);
  let moved = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const edge = x < margin || y < margin || x >= width - margin || y >= height - margin;
      if (edge) expect(b[i]).toBe(a[i]);
      else if (b[i] !== a[i]) moved++;
    }
  }
  expect(moved).toBeGreaterThan(0);
  expect(moved).toBeLessThan((width - 2 * margin) * (height - 2 * margin) * 0.6);
  expect([...b].sort()).toEqual([...a].sort());
  expect(Buffer.from(shufflePixels(pixels, width, height, 0, margin)).equals(Buffer.from(pixels))).toBe(true);
  expect(Buffer.from(shufflePixels(pixels, width, height, 0.4, margin)).equals(Buffer.from(shufflePixels(pixels, width, height, 0.4, margin)))).toBe(true);
});

test("an exported .litematic decodes back to the same picture", async () => {
  // A .litematic stores no height for a transparent pixel, so the shade of the
  // pixel south of one depends on the world; use a picture without holes.
  const { pixels } = testPicture();
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] === 0) pixels.set([...coloursJSON["0"].tonesRGB.normal, 255], i - 3);
  // The litematic export writes one file per map, so use the left map alone.
  const left = new Uint8ClampedArray(128 * 128 * 4);
  for (let y = 0; y < 128; y++) left.set(pixels.subarray(y * 256 * 4, (y * 256 + 128) * 4), y * 128 * 4);
  const picture = { width: 128, height: 128, pixels: left };
  const file = await exportNBT(picture, MapModes.SCHEMATIC_NBT.staircaseModes.VALLEY.uniqueId, "CREATE_LITEMATIC_SPLIT");
  const decoded = decodeMapartNBT(toBuffer(file), coloursJSON, version.MCVersion);
  expect([decoded.width, decoded.height]).toEqual([128, 128]);
  expect(Buffer.from(decoded.pixels).equals(Buffer.from(left))).toBe(true);
});

test("a flat map only reports the flat shade, so the editor offers no stepped swatches", async () => {
  const width = 128;
  const height = 128;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) pixels.set([...coloursJSON[["0", "11", "8"][i % 3]].tonesRGB.normal, 255], i * 4);
  const nbt = await exportNBT({ width, height, pixels }, MapModes.SCHEMATIC_NBT.staircaseModes.VALLEY.uniqueId);
  expect(decodeMapartNBT(toBuffer(nbt), coloursJSON, version.MCVersion).usedTones).toEqual(["normal"]);
  const stepped = decodeMapartNBT(toBuffer(await exportNBT(testPicture(), MapModes.SCHEMATIC_NBT.staircaseModes.VALLEY.uniqueId)), coloursJSON, version.MCVersion);
  expect(stepped.usedTones.sort()).toEqual(["dark", "light", "normal"]);
});
