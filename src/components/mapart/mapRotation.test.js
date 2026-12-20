import { mapQuarterTurns, rotateMapTiles, withMapTurned } from "./mapRotation";

/* Two maps side by side; every pixel holds its own index so moves are visible. */
const makeImage = () => {
  const data = new Uint8ClampedArray(256 * 128 * 4);
  const pixels = new Uint32Array(data.buffer);
  for (let i = 0; i < pixels.length; i++) pixels[i] = i;
  return { data, pixels };
};
const at = (pixels, x, y) => pixels[y * 256 + x];

test("a quarter turn moves the top-left corner of a map to its top-right", () => {
  const { data, pixels } = makeImage();
  const before = (x, y) => y * 256 + x;
  expect(rotateMapTiles(data, 2, 1, { "1,0": 1 })).toBe(true);
  // The first map is untouched.
  expect(at(pixels, 0, 0)).toBe(before(0, 0));
  // Second map: old top-left (128, 0) is now top-right (255, 0); old bottom-left now top-left.
  expect(at(pixels, 255, 0)).toBe(before(128, 0));
  expect(at(pixels, 128, 0)).toBe(before(128, 127));
});

test("half and three-quarter turns", () => {
  const { data, pixels } = makeImage();
  rotateMapTiles(data, 2, 1, { "0,0": 2 });
  expect(at(pixels, 127, 127)).toBe(0);
  const second = makeImage();
  rotateMapTiles(second.data, 2, 1, { "0,0": 3 });
  // Three clockwise turns: old top-left goes to bottom-left.
  expect(at(second.pixels, 0, 127)).toBe(0);
});

test("four quarter turns give the picture back; bad values are ignored", () => {
  let rotations = {};
  for (let i = 0; i < 4; i++) rotations = withMapTurned(rotations, 1, 0);
  expect(rotations).toEqual({});
  expect(mapQuarterTurns({ "0,0": 7 }, 0, 0)).toBe(0);
  expect(mapQuarterTurns({ "0,0": "1" }, 0, 0)).toBe(0);
  const { data } = makeImage();
  expect(rotateMapTiles(data, 2, 1, { "0,0": 9 })).toBe(false);
});
