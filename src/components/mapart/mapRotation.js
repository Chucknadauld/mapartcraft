/* Per-map rotation: each 128×128 map of the picture can be turned on its
   own. Rotations are stored as { "column,row": quarterTurnsClockwise }; a
   missing key means 0. */

export const mapRotationKey = (column, row) => `${column},${row}`;

/* Quarter turns (0-3) of one map. Settings come from saved sessions and
   project files, so anything that is not 1, 2 or 3 counts as 0. */
export const mapQuarterTurns = (rotations, column, row) => {
  const turns = rotations ? rotations[mapRotationKey(column, row)] : 0;
  return turns === 1 || turns === 2 || turns === 3 ? turns : 0;
};

/* The rotations with one map turned a further 90° clockwise. */
export const withMapTurned = (rotations, column, row) => {
  const next = { ...(rotations || {}) };
  const turns = (mapQuarterTurns(rotations, column, row) + 1) % 4;
  if (turns === 0) delete next[mapRotationKey(column, row)];
  else next[mapRotationKey(column, row)] = turns;
  return next;
};

/* Turns every map of `data` (RGBA, mapsX·128 × mapsY·128) clockwise by its
   quarter turns, in place. Returns false when no map is turned. */
export const rotateMapTiles = (data, mapsX, mapsY, rotations) => {
  const width = mapsX * 128;
  const tile = new Uint32Array(128 * 128);
  const pixels = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
  let changed = false;
  for (let row = 0; row < mapsY; row++) {
    for (let column = 0; column < mapsX; column++) {
      const turns = mapQuarterTurns(rotations, column, row);
      if (turns === 0) continue;
      changed = true;
      const origin = row * 128 * width + column * 128;
      for (let y = 0; y < 128; y++) {
        for (let x = 0; x < 128; x++) tile[y * 128 + x] = pixels[origin + y * width + x];
      }
      for (let y = 0; y < 128; y++) {
        for (let x = 0; x < 128; x++) {
          // The pixel that lands on (x, y) after `turns` clockwise quarter turns.
          let sx = x;
          let sy = y;
          if (turns === 1) {
            sx = y;
            sy = 127 - x;
          } else if (turns === 2) {
            sx = 127 - x;
            sy = 127 - y;
          } else {
            sx = 127 - y;
            sy = x;
          }
          pixels[origin + y * width + x] = tile[sy * 128 + sx];
        }
      }
    }
  }
  return changed;
};
