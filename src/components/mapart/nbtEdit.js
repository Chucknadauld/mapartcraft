import { ungzip } from "pako";

import NBTReader from "./nbtReader";

/* Map-art schematic <-> exact map colours, for the NBT editor. Reads
   structure .nbt, Litematica .litematic, Sponge/WorldEdit .schem (v2, v3)
   and MCEdit .schematic.
   The picture is kept as RGBA in the exact tone colours of coloursJSON, the
   same form the NBT exporter reads, so export goes through workers/nbt.js. */

export const ALPHA_COLOUR_SET_ID = "61";

// Only these properties change a block's map colour; the rest (axis, half…)
// are ignored when no exact match exists.
const COLOUR_PROPS = ["color", "variant"];

const blockKey = (name, properties, keys = Object.keys(properties)) =>
  `${name.replace(/^minecraft:/, "")}[${keys
    .filter((key) => key in properties)
    .sort()
    .map((key) => `${key}=${properties[key]}`)
    .join(",")}]`;

/* "name[props]" -> [colourSetId, blockId], exact and colour-props-only. The
   preferred versions win when two blocks share a name across versions. */
const buildBlockIndex = (coloursJSON, versions, allVersions) => {
  const exact = new Map();
  const loose = new Map();
  const add = (colourSetId, blockId, block, version) => {
    let data = block.validVersions[version];
    if (typeof data === "string") data = block.validVersions[data.slice(1)];
    if (!data) return;
    const exactKey = blockKey(data.NBTName, data.NBTArgs);
    const looseKey = blockKey(data.NBTName, data.NBTArgs, COLOUR_PROPS);
    if (!exact.has(exactKey)) exact.set(exactKey, [colourSetId, blockId]);
    if (!loose.has(looseKey)) loose.set(looseKey, [colourSetId, blockId]);
  };
  for (const pass of allVersions ? [versions, null] : [versions]) {
    for (const [colourSetId, colourSet] of Object.entries(coloursJSON)) {
      for (const [blockId, block] of Object.entries(colourSet.blocks)) {
        for (const version of pass || Object.keys(block.validVersions)) add(colourSetId, blockId, block, version);
      }
    }
  }
  return (name, properties) => ({
    key: blockKey(name, properties),
    match: exact.get(blockKey(name, properties)) || loose.get(blockKey(name, properties, COLOUR_PROPS)) || null,
  });
};

/* "minecraft:oak_log[axis=x]" -> ["minecraft:oak_log", { axis: "x" }] */
const parseBlockString = (text) => {
  const open = text.indexOf("[");
  if (open === -1) return [text, {}];
  const properties = {};
  for (const pair of text.slice(open + 1, -1).split(",")) {
    const [key, value] = pair.split("=");
    if (key) properties[key.trim()] = (value || "").trim();
  }
  return [text.slice(0, open), properties];
};

// MCEdit .schematic numeric block ids -> 1.12 names, for blocks that have a
// map colour in coloursJSON. Variants come from the data value below.
const COLOURS16 = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "silver", "cyan", "purple", "blue", "brown", "green", "red", "black"];
const WOODS = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak"];
const LEGACY_IDS = {
  0: "air", 1: "stone", 2: "grass", 3: "dirt", 4: "cobblestone", 5: "planks", 7: "bedrock", 8: "water", 9: "water", 10: "lava", 11: "lava",
  12: "sand", 13: "gravel", 17: "log", 18: "leaves", 19: "sponge", 24: "sandstone", 30: "web", 35: "wool", 41: "gold_block", 42: "iron_block",
  44: "stone_slab", 45: "brick_block", 46: "tnt", 47: "bookshelf", 48: "mossy_cobblestone", 49: "obsidian", 51: "fire", 57: "diamond_block",
  58: "crafting_table", 70: "stone_pressure_plate", 72: "wooden_pressure_plate", 78: "snow_layer", 79: "ice", 80: "snow", 82: "clay",
  84: "jukebox", 86: "pumpkin", 87: "netherrack", 88: "soul_sand", 89: "glowstone", 95: "stained_glass", 98: "stonebrick", 101: "iron_bars",
  103: "melon_block", 110: "mycelium", 112: "nether_brick", 117: "brewing_stand", 121: "end_stone", 126: "wooden_slab", 133: "emerald_block",
  138: "beacon", 147: "light_weighted_pressure_plate", 148: "heavy_weighted_pressure_plate", 152: "redstone_block", 155: "quartz_block",
  159: "stained_hardened_clay", 161: "leaves2", 162: "log2", 165: "slime", 167: "iron_trapdoor", 168: "prismarine", 169: "sea_lantern",
  170: "hay_block", 171: "carpet", 172: "hardened_clay", 173: "coal_block", 174: "packed_ice", 179: "red_sandstone", 182: "stone_slab2",
  201: "purpur_block", 205: "purpur_slab", 206: "end_bricks", 213: "magma", 214: "nether_wart_block", 215: "red_nether_brick", 216: "bone_block",
  251: "concrete", 252: "concrete_powder",
};
COLOURS16.forEach((colour, i) => (LEGACY_IDS[235 + i] = `${colour}_glazed_terracotta`));
const LEGACY_VARIANTS = {
  stone: (d) => [null, "granite", "granite", "diorite", "diorite", "andesite", "andesite"][d],
  dirt: (d) => [null, "coarse_dirt", "podzol"][d],
  sand: (d) => (d === 1 ? "red_sand" : null),
  planks: (d) => WOODS[d],
  wooden_slab: (d) => WOODS[d & 7],
  log: (d) => WOODS[d & 3],
  leaves: (d) => WOODS[d & 3],
  log2: (d) => WOODS[4 + (d & 1)],
  leaves2: (d) => WOODS[4 + (d & 1)],
  stone_slab: (d) => ["stone", "sandstone", null, "cobblestone", "brick", "stonebrick", "nether_brick", "quartz"][d & 7],
  stone_slab2: () => "red_sandstone",
  stonebrick: () => "stonebrick",
  red_sandstone: () => "red_sandstone",
  prismarine: (d) => [null, "prismarine_bricks", "dark_prismarine"][d],
};
const legacyBlock = (id, data) => {
  const name = LEGACY_IDS[id];
  if (!name) return [`legacy id ${id}:${data}`, {}];
  if (["wool", "carpet", "stained_glass", "stained_hardened_clay", "concrete", "concrete_powder"].includes(name)) return [name, { color: COLOURS16[data] }];
  const variant = LEGACY_VARIANTS[name] && LEGACY_VARIANTS[name](data);
  return [name, variant ? { variant } : {}];
};

const tagNumber = (tag) => (tag ? tag.value : 0);

/* Reads a varint-packed Sponge BlockData array. */
const readVarints = (bytes, count) => {
  const out = new Int32Array(count);
  let offset = 0;
  for (let i = 0; i < count; i++) {
    let value = 0;
    let shift = 0;
    let byte;
    do {
      byte = bytes[offset++];
      value |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    out[i] = value;
  }
  return out;
};

/* Litematica BlockStates: palette indices packed tightly across longs
   (an entry may span two longs). Longs arrive as [high, low] int pairs. */
const unpackLitematic = (longs, bits, count) => {
  const words = new Uint32Array(longs.length * 2);
  longs.forEach(([high, low], i) => {
    words[2 * i] = low >>> 0;
    words[2 * i + 1] = high >>> 0;
  });
  const out = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const bit = i * bits;
    const word = bit >>> 5;
    const offset = bit & 31;
    let value = words[word] >>> offset;
    if (offset + bits > 32) value |= words[word + 1] << (32 - offset);
    out[i] = value & ((1 << bits) - 1);
  }
  return out;
};

/* Any of the formats -> { sizeX, sizeZ, palette, eachBlock, skipAir, dataVersion }.
   eachBlock(callback(x, y, z, state)) walks every block. */
const readVolume = (root, coloursJSON, MCVersion) => {
  if (root.size && root.palette && root.blocks) {
    const lookup = buildBlockIndex(coloursJSON, [MCVersion], true);
    return {
      sizeX: root.size.value.value[0],
      sizeZ: root.size.value.value[2],
      dataVersion: root.DataVersion ? root.DataVersion.value : null,
      skipAir: false, // MapartCraft writes air where the noobline is; its height counts
      palette: root.palette.value.value.map((item) => {
        const properties = {};
        if (item.Properties) for (const [key, tag] of Object.entries(item.Properties.value)) properties[key] = tag.value;
        return lookup(item.Name.value, properties);
      }),
      eachBlock: (callback) => {
        for (const block of root.blocks.value.value) {
          const [x, y, z] = block.pos.value.value;
          callback(x, y, z, block.state.value);
        }
      },
    };
  }

  if (root.Regions) {
    const lookup = buildBlockIndex(coloursJSON, [MCVersion], true);
    const palette = [];
    const paletteIndex = new Map();
    const regions = Object.values(root.Regions.value).map(({ value: region }) => {
      const pos = ["x", "y", "z"].map((k) => region.Position.value[k].value);
      const size = ["x", "y", "z"].map((k) => region.Size.value[k].value);
      // A negative size grows from the position towards -∞.
      const origin = pos.map((p, i) => (size[i] < 0 ? p + size[i] + 1 : p));
      const [sx, sy, sz] = size.map(Math.abs);
      const states = region.BlockStatePalette.value.value.map((item) => {
        const properties = {};
        if (item.Properties) for (const [key, tag] of Object.entries(item.Properties.value)) properties[key] = tag.value;
        const key = blockKey(item.Name.value, properties);
        if (!paletteIndex.has(key)) {
          paletteIndex.set(key, palette.length);
          palette.push(lookup(item.Name.value, properties));
        }
        return paletteIndex.get(key);
      });
      const bits = Math.max(2, Math.ceil(Math.log2(Math.max(1, states.length))));
      return { origin, sx, sy, sz, states, indices: unpackLitematic(region.BlockStates.value, bits, sx * sy * sz) };
    });
    const min = [0, 1, 2].map((a) => Math.min(...regions.map((r) => r.origin[a])));
    const max = [0, 1, 2].map((a) => Math.max(...regions.map((r) => r.origin[a] + [r.sx, r.sy, r.sz][a])));
    return {
      sizeX: max[0] - min[0],
      sizeZ: max[2] - min[2],
      palette,
      skipAir: true,
      dataVersion: root.MinecraftDataVersion ? root.MinecraftDataVersion.value : null,
      eachBlock: (callback) => {
        for (const r of regions) {
          for (let i = 0; i < r.indices.length; i++) {
            const x = i % r.sx;
            const z = Math.floor(i / r.sx) % r.sz;
            const y = Math.floor(i / (r.sx * r.sz));
            callback(r.origin[0] - min[0] + x, r.origin[1] - min[1] + y, r.origin[2] - min[2] + z, r.states[r.indices[i]]);
          }
        }
      },
    };
  }

  const schematic = root.Schematic ? root.Schematic.value : root; // Sponge v3 nests everything
  const sizeX = tagNumber(schematic.Width);
  const sizeY = tagNumber(schematic.Height);
  const sizeZ = tagNumber(schematic.Length);
  const at = (i) => [i % sizeX, Math.floor(i / (sizeX * sizeZ)), Math.floor(i / sizeX) % sizeZ];

  const spongePalette = schematic.Palette || (schematic.Blocks && schematic.Blocks.value.Palette);
  const spongeData = schematic.BlockData || (schematic.Blocks && schematic.Blocks.value.Data);
  if (spongePalette && spongeData) {
    const lookup = buildBlockIndex(coloursJSON, [MCVersion], true);
    const palette = [];
    for (const [text, tag] of Object.entries(spongePalette.value)) palette[tag.value] = lookup(...parseBlockString(text));
    const states = readVarints(spongeData.value, sizeX * sizeY * sizeZ);
    return {
      sizeX,
      sizeZ,
      palette,
      skipAir: true,
      dataVersion: schematic.DataVersion ? schematic.DataVersion.value : null,
      eachBlock: (callback) => states.forEach((state, i) => callback(...at(i), state)),
    };
  }

  if (schematic.Blocks && schematic.Data && schematic.Blocks.value instanceof Uint8Array) {
    const lookup = buildBlockIndex(coloursJSON, ["1.12.2"], false);
    const ids = schematic.Blocks.value;
    const data = schematic.Data.value;
    const palette = [];
    const stateOf = new Map();
    return {
      sizeX,
      sizeZ,
      palette,
      skipAir: true,
      dataVersion: null,
      eachBlock: (callback) => {
        for (let i = 0; i < ids.length; i++) {
          const legacy = ids[i] * 16 + (data[i] & 15);
          if (!stateOf.has(legacy)) {
            stateOf.set(legacy, palette.length);
            palette.push(lookup(...legacyBlock(ids[i], data[i] & 15)));
          }
          callback(...at(i), stateOf.get(legacy));
        }
      },
    };
  }
  throw new Error("This is not a structure .nbt, .litematic, .schem or .schematic file.");
};

/* Decodes a (gzipped or raw) map-art schematic: 128·n wide and 128·m long,
   plus a noobline row at z = 0 when there is one. The colour of a pixel is
   its highest block; the tone comes from that height against the pixel to
   the north (no noobline: the first row counts as flat). .litematic, .schem
   and .schematic keep no height for a transparent pixel, so the pixel south
   of one counts as flat; in game its shade depends on the ground below.
   shortcut: water depth shading and two blocks of one colour set are not
   read (first block wins); upgrade if water maparts need editing. */
export const decodeMapartNBT = (arrayBuffer, coloursJSON, MCVersion) => {
  let bytes = new Uint8Array(arrayBuffer);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = ungzip(bytes);
  const reader = new NBTReader();
  reader.loadBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const volume = readVolume(reader.getData().value, coloursJSON, MCVersion);

  const { sizeX, sizeZ, palette } = volume;
  const width = sizeX;
  const noobline = sizeZ % 128 === 1 ? 1 : 0;
  const height = sizeZ - noobline;
  if (width <= 0 || height <= 0 || width % 128 !== 0 || height % 128 !== 0) {
    throw new Error(`Size ${sizeX}×${sizeZ} is not a map art (expected 128·n × 128·m, plus 1 for a noobline).`);
  }

  // Highest block of every (x, z), noobline row included.
  const topY = new Int32Array(width * sizeZ).fill(-2147483648);
  const topState = new Int32Array(width * sizeZ).fill(-1);
  volume.eachBlock((x, y, z, state) => {
    const entry = palette[state];
    if (volume.skipAir && entry && entry.match && entry.match[0] === ALPHA_COLOUR_SET_ID) return;
    const i = z * width + x;
    if (y > topY[i]) {
      topY[i] = y;
      topState[i] = state;
    }
  });

  const pixels = new Uint8ClampedArray(width * height * 4);
  const selectedBlocks = { [ALPHA_COLOUR_SET_ID]: "0" };
  const unknown = new Set();
  const usedTones = new Set();
  for (let z = noobline; z < sizeZ; z++) {
    for (let x = 0; x < width; x++) {
      const i = z * width + x;
      const entry = topState[i] === -1 ? null : palette[topState[i]];
      if (!entry || entry.match === null || entry.match[0] === ALPHA_COLOUR_SET_ID) {
        if (entry && entry.match === null) unknown.add(entry.key);
        continue; // transparent pixel
      }
      const [colourSetId, blockId] = entry.match;
      if (!(colourSetId in selectedBlocks)) selectedBlocks[colourSetId] = blockId;
      const north = i - width;
      const tone = north < 0 || topState[north] === -1 || topY[i] === topY[north] ? "normal" : topY[i] > topY[north] ? "light" : "dark";
      usedTones.add(tone);
      const rgb = coloursJSON[colourSetId].tonesRGB[tone];
      const p = ((z - noobline) * width + x) * 4;
      pixels[p] = rgb[0];
      pixels[p + 1] = rgb[1];
      pixels[p + 2] = rgb[2];
      pixels[p + 3] = 255;
    }
  }
  if (unknown.size > 0) {
    throw new Error(`Blocks without a map colour here: ${[...unknown].slice(0, 12).join(", ")}${unknown.size > 12 ? "…" : ""}`);
  }
  // A flat map uses only "normal"; painting other tones would make it stepped.
  usedTones.add("normal");
  return { width, height, pixels, selectedBlocks, usedTones: [...usedTones], dataVersion: volume.dataVersion };
};

/* The picture turned 90° clockwise: width and height swap. */
export const rotatePixels90 = (pixels, width, height) => {
  const source = new Uint32Array(pixels.buffer, pixels.byteOffset, width * height);
  const out = new Uint8ClampedArray(pixels.length);
  const target = new Uint32Array(out.buffer);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) target[x * height + (height - 1 - y)] = source[y * width + x];
  }
  return out;
};

/* The `maps` grid workers/nbt.js expects: materials counted per 128×128 map. */
export const mapsForPixels = (pixels, width, height, coloursJSON) => {
  const colourSetByRGB = new Map();
  for (const [colourSetId, colourSet] of Object.entries(coloursJSON)) {
    for (const rgb of Object.values(colourSet.tonesRGB)) colourSetByRGB.set((rgb[0] << 16) | (rgb[1] << 8) | rgb[2], colourSetId);
  }
  const maps = [];
  for (let row = 0; row < height / 128; row++) {
    maps.push([]);
    for (let column = 0; column < width / 128; column++) {
      const materials = {};
      for (let y = row * 128; y < row * 128 + 128; y++) {
        for (let x = column * 128; x < column * 128 + 128; x++) {
          const p = (y * width + x) * 4;
          const colourSetId =
            pixels[p + 3] === 0 ? ALPHA_COLOUR_SET_ID : colourSetByRGB.get((pixels[p] << 16) | (pixels[p + 1] << 8) | pixels[p + 2]);
          materials[colourSetId] = (materials[colourSetId] || 0) + 1;
        }
      }
      maps[row].push({ materials, supportBlockCount: 0 });
    }
  }
  return maps;
};

/* Swaps a few pixels with a direct neighbour, only inside the middle of the
   picture: a border of `margin` pixels stays exactly as it is. `amount` is
   0–1; at 1 about 30% of the middle pixels move by one step. The same amount
   always gives the same result, so dragging the slider back undoes it. */
export const SHUFFLE_MAX_SHARE = 0.3;
export const shufflePixels = (pixels, width, height, amount, margin = Math.round(Math.min(width, height) * 0.1)) => {
  const out = pixels.slice();
  const cells = new Uint32Array(out.buffer);
  let seed = 0x9e3779b9;
  const random = () => {
    // mulberry32
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const share = Math.max(0, Math.min(1, amount)) * SHUFFLE_MAX_SHARE;
  for (let y = margin; y < height - margin; y++) {
    for (let x = margin; x < width - margin; x++) {
      const roll = random();
      const direction = random();
      if (roll >= share) continue;
      const nx = x + (direction < 0.25 ? 1 : direction < 0.5 ? -1 : 0);
      const ny = y + (direction >= 0.5 ? (direction < 0.75 ? 1 : -1) : 0);
      if (nx < margin || ny < margin || nx >= width - margin || ny >= height - margin) continue;
      const a = y * width + x;
      const b = ny * width + nx;
      const swap = cells[a];
      cells[a] = cells[b];
      cells[b] = swap;
    }
  }
  return out;
};
