// eslint-disable-next-line import/no-anonymous-default-export
// eslint-disable-next-line no-restricted-globals

export default function MapWorker (args) {

var coloursJSON;
var MapModes;
var WhereSupportBlocksModes;
var ColourMethods;
var DitherMethods;
var canvasImageData;
var selectedBlocks;
var disabledTones;
var optionValue_modeNBTOrMapdat;
var optionValue_mapSize_x;
var optionValue_mapSize_y;
var optionValue_staircasing;
var optionValue_whereSupportBlocks;
var optionValue_transparency;
var optionValue_transparencyTolerance;
var optionValue_betterColour;
var chosenColourMethod;
var optionValue_dithering;
var optionValue_dithering_propagation_red;
var optionValue_dithering_propagation_green;
var optionValue_dithering_propagation_blue;
var optionValue_dithering_strength = 100;
var optionValue_improvedPatternDithering = false;
var optionValue_patternPairMode = "nearest";
var optionValue_cleanup_enabled = false;
var optionValue_cleanup_denoise = 0;
var optionValue_cleanup_denoiseMethod = "median";
var optionValue_cleanup_edges = 60;
var optionValue_cleanup_despeckle = 0;
var optionValue_cleanup_paletteIslands = true;
var optionValue_cleanup_colours = 0;
var optionValue_cleanup_coloursPerceptual = false;
var optionValue_cleanup_islandsSmart = false;
var optionValue_cleanup_adaptiveDither = true;
// How many tones of the palette the style may use. The worker works with
// these numbers, not with the style name, so a new style does not need
// changes here.
var optionValue_paletteStrategy = "all";
var optionValue_maxTones = 0;
// Rotation of the dithering pattern in degrees. 0 = the pattern is used as
// it is. The pattern is sampled with interpolation, so a rotated pattern is
// not a permutation of 1..N any more.
var optionValue_dithering_rotation = 0;
var pixelEdits;
var hasPixelEdits = false;
var hasMaskEdits = false;
// The pixel editor edits are kept in two typed arrays instead of a plain
// object: looking up an object key for every one of the 262144 pixels of a
// 512x512 map was one of the hottest lookups of the whole render.
//   kind 0 = no edit, 1 = mask, 2 = protect, 3 = painted colour, 4 = unknown value
var pixelEditKinds = null;
var pixelEditRGB = null;
var pixelEditIndices = null;
// Every tone that can be picked, in one flat list. The colour search used to
// call Object.keys(colourSet.tonesRGB) for every colour set on every pixel,
// which allocated an array per colour set per pixel.
var flatToneList = [];
// Identifies the tone set the colour caches belong to. The caches only depend
// on the tones that can be picked, so changing a dithering slider must not
// throw them away, but changing the palette must.
var flatToneSignature = null;
// The RGB values of the tones that can be picked, as one set. It answers the
// question "is this pixel already exactly a palette colour?" in one lookup,
// which is what the quantisation accuracy is measured with.
var exactToneSet = new Set();
// How many pixels of the last render hit the palette exactly.
var paletteAccuracy = { exact: 0, total: 0, share: 0 };
// The brightness ladder of the palette (stage 3): the tones sorted by their
// lightness. The blue noise and the luma dithering pick a tone by
// brightness and only then look for the right hue among the tones of the
// same lightness.
var lumaLadder = [];
/* Наборы блоков с их оттенком: chroma-safe выбор берёт цвет из
   ближайшего по оттенку набора, а яркость — из лестницы. */
var hueSets = [];
/* Кэш выбора набора по цвету пикселя: у картинки обычно намного меньше
   различных цветов, чем пикселей. */
var hueCache = new Map();
/* Корзины наборов по оттенку: пиксель смотрит только в свою корзину. */
var hueBuckets = new Map();
var HUE_BUCKET_SIZE = 8;
// The blue noise threshold field. It does not depend on the palette, so it
// is calculated once per worker.
var blueNoiseFieldCache = null;
var blueNoiseFieldSize = 0;
var sourceImageData = null;
var cleanupProtectionMask = null;

var colourSetsToUse = []; // colourSetIds and shades to use in map
var exactColourCache = new Map(); // for mapping RGB that exactly matches in coloursJSON to colourSetId and tone
var colourCache = new Map(); // cache for reusing nearest single colours
var colourCache2 = new Map(); // cache for nearest two colours (Bayer dithering)
var colourCache2Improved = new Map(); // cache for nearest two colours with fixed second-best selection
var colourCache2Reflect = new Map(); // cache for nearest colour + its reflected pair
var labCache = new Map();
// The support block rule of every colour set of the current palette.
var supportMandatoryByColourSetId = new Map();
var lab50Cache = new Map();
var lab65Cache = new Map();
var hctCache = new Map();

var maps = [];
// The request the current render belongs to, so that a progress report of a
// render that has been superseded can be ignored by the main thread.
var currentRequestId = null;

let alphaColorIdx = 61;

/*
  'maps' is a matrix with entries accessable via maps[z][x], each of which corresponds to a 128x128 map. A typical entry is:
  { materials: {}, supportBlockCount: 128 }
  'materials' is a dictionary with keys corresponding to colourSetIds and entries being the number of blocks from this colourSet required to make the map.
*/

// rgb2lab conversion based on the one from redstonehelper's program
function rgb2lab(rgb) {
  let val = (rgb[0] << 16) + (rgb[1] << 8) + rgb[2];
  if (labCache.has(val)) return labCache.get(val);

  let r1 = rgb[0] / 255.0;
  let g1 = rgb[1] / 255.0;
  let b1 = rgb[2] / 255.0;

  r1 = 0.04045 >= r1 ? (r1 /= 12.0) : Math.pow((r1 + 0.055) / 1.055, 2.4);
  g1 = 0.04045 >= g1 ? (g1 /= 12.0) : Math.pow((g1 + 0.055) / 1.055, 2.4);
  b1 = 0.04045 >= b1 ? (b1 /= 12.0) : Math.pow((b1 + 0.055) / 1.055, 2.4);
  let f = (0.43605202 * r1 + 0.3850816 * g1 + 0.14308742 * b1) / 0.964221,
    h = 0.22249159 * r1 + 0.71688604 * g1 + 0.060621485 * b1,
    k = (0.013929122 * r1 + 0.097097 * g1 + 0.7141855 * b1) / 0.825211,
    l = 0.008856452 < h ? Math.pow(h, 1 / 3) : (903.2963 * h + 16.0) / 116.0,
    m = 500.0 * ((0.008856452 < f ? Math.pow(f, 1 / 3) : (903.2963 * f + 16.0) / 116.0) - l),
    n = 200.0 * (l - (0.008856452 < k ? Math.pow(k, 1 / 3) : (903.2963 * k + 16.0) / 116.0));

  rgb = [2.55 * (116.0 * l - 16.0) + 0.5, m + 0.5, n + 0.5];
  labCache.set(val, rgb);
  return rgb;
}

//Code based on culori.js - https://culorijs.org/

function labF(y) {
  return (0.00885645167903563081717167575546 < y ? Math.cbrt(y) : (903.2962962962962962962962962963 * y + 16) / 116);
}

function rgb2lab50(rgb) {
  let val = (rgb[0] << 16) + (rgb[1] << 8) + rgb[2];
  if (lab50Cache.has(val)) return lab50Cache.get(val);

  let r1 = rgb[0] / 255.0;
  let g1 = rgb[1] / 255.0;
  let b1 = rgb[2] / 255.0;

  let x = (0.436065742824811 * r1 + 0.3851514688337912 * g1 + 0.14307845442264197 * b1) / 0.96429567642956764295676429567643,
    y = 0.22249319175623702 * r1 + 0.7168870538238823 * g1 + 0.06061979053616537 * b1,
    z = (0.013923904500943465 * r1 + 0.09708128566574634 * g1 + 0.7140993584005155 * b1) / 0.82510460251046025104602510460251;
  let f1 = labF(y);

  let l = 116 * f1 - 16;
  let a = 0;
  let b = 0;

  if (r1 !== g1 || g1 !== b1) {
    let f0 = (0.00885645167903563081717167575546 < x ? Math.cbrt(x) : (903.2962962962962962962962962963 * x + 16) / 116);
    let f2 = (0.00885645167903563081717167575546 < z ? Math.cbrt(z) : (903.2962962962962962962962962963 * z + 16) / 116);
    a = 500 * (f0 - f1);
    b = 200 * (f1 - f2);
  }

  let lab50 = [l, a, b];
  lab50Cache.set(val, lab50);
  return lab50;
}

//Code based on culori.js - https://culorijs.org/
function rgb2lab65(rgb) {
  let val = (rgb[0] << 16) + (rgb[1] << 8) + rgb[2];
  if (lab65Cache.has(val)) return lab65Cache.get(val);

  let r1 = rgb[0] / 255.0;
  let g1 = rgb[1] / 255.0;
  let b1 = rgb[2] / 255.0;

  let x = (0.4123907992659593 * r1 + 0.357584339383878 * g1 + 0.1804807884018343 * b1) / 0.95045592705167173252279635258359,
    y = 0.2126390058715102 * r1 + 0.715168678767756 * g1 + 0.0721923153607337 * b1,
    z = (0.0193308187155918 * r1 + 0.119194779794626 * g1 + 0.9505321522496607 * b1) / 1.0890577507598784194528875379939;
  let f1 = labF(y);

  let l = 116 * f1 - 16;
  let a = 0;
  let b = 0;

  if (r1 !== g1 || g1 !== b1) {
    let f0 = (0.00885645167903563081717167575546 < x ? Math.cbrt(x) : (903.2962962962962962962962962963 * x + 16) / 116);
    let f2 = (0.00885645167903563081717167575546 < z ? Math.cbrt(z) : (903.2962962962962962962962962963 * z + 16) / 116);
    a = 500 * (f0 - f1);
    b = 200 * (f1 - f2);
  }

  let lab65 = [l, a, b];
  lab65Cache.set(val, lab65);
  return lab65;
}

//Code based on material-foundation - https://github.com/material-foundation/material-color-utilities
function linearized(channel) {
  const normalized = channel / 255.0;
  if (normalized <= 0.040449936) {
    return normalized / 12.92;
  } else {
    return Math.pow((normalized + 0.055) / 1.055, 2.4); //NOT multiplied by 100.0
  }
}

function signum(num) {
  if (num < 0) {
    return -1;
  } else if (num > 0) {
    return 1;
  } else {
    return 0;
  }
}

function rgb2xyz(rgb) {
  const r1 = linearized(rgb[0]);
  const g1 = linearized(rgb[1]);
  const b1 = linearized(rgb[2]);

  const x = 0.41233895 * r1 + 0.35762064 * g1 + 0.18051042 * b1;
  const y = 0.2126 * r1 + 0.7152 * g1 + 0.0722 * b1;
  const z = 0.01932141 * r1 + 0.11916382 * g1 + 0.95034478 * b1;

  return [x, y, z]; // NOT multiplied by 100.0
}

function rgb2hct(rgb) {
  const val = (rgb[0] << 16) + (rgb[1] << 8) + rgb[2];
  if (hctCache.has(val)) return hctCache.get(val);

  const xyz = rgb2xyz(rgb);
  const x = xyz[0];
  const y = xyz[1];
  const z = xyz[2];

  const rD = (0.401288 * x + 0.650173 * y - 0.051461 * z) * 1.0211777027575200;
  const gD = (-0.250268 * x + 1.204414 * y + 0.045854 * z) * 0.98630772942801237;
  const bD = (-0.002079 * x + 0.048952 * y + 0.953127 * z) * 0.93396050828022992;

  const rAF = Math.pow((0.38848145378003529 * Math.abs(rD)) / 100.0, 0.42);
  const gAF = Math.pow((0.38848145378003529 * Math.abs(gD)) / 100.0, 0.42);
  const bAF = Math.pow((0.38848145378003529 * Math.abs(bD)) / 100.0, 0.42);

  const rA = (signum(rD) * 400.0 * rAF) / (rAF + 27.13);
  const gA = (signum(gD) * 400.0 * gAF) / (gAF + 27.13);
  const bA = (signum(bD) * 400.0 * bAF) / (bAF + 27.13);

  const a = (11.0 * rA + -12.0 * gA + bA) / 11.0;
  const b = (rA + gA - 2.0 * bA) / 9.0;
  const u = (20.0 * rA + 20.0 * gA + 21.0 * bA) / 20.0;
  const p2 = (40.0 * rA + 20.0 * gA + bA) / 20.0;

  const atan2 = Math.atan2(b, a);
  const atanDegrees = (atan2 * 180.0) / Math.PI;
  const hue = atanDegrees < 0 ? atanDegrees + 360.0 :
      atanDegrees >= 360 ? atanDegrees - 360.0 : atanDegrees;
  const hueRadians = (hue * Math.PI) / 180.0;

  const j = 100.0 * Math.pow(p2 * 0.03391879108791669, 1.3173270022537198);
  const huePrime = hue < 20.14 ? hue + 360 : hue;
  const p1 = 3911.227617099521 * 0.25 * (Math.cos((huePrime * Math.PI) / 180.0 + 2.0) + 3.8);
  const t = (p1 * Math.sqrt(a * a + b * b)) / (u + 0.305);
  const alpha = Math.pow(t, 0.9) * 0.8834525670408592;

  const m = alpha * Math.sqrt(j / 100.0) * 0.78948261793049368;
  const mstar = 43.859649122807014 * Math.log(1.0 + 0.0228 * m);

  const astar = mstar * Math.cos(hueRadians);
  const bstar = mstar * Math.sin(hueRadians);
  const Lstar = 116.0 * labF(y) - 16.0;

  const hct = [Lstar, astar, bstar];
  hctCache.set(val, hct);
  return hct;
}

// The colour space the chosen colour method works in. It is decided once per
// render, because the distance between two colours is calculated for every
// tone of the palette and for every pixel.
var colourMetricKind = "euclidean";

function setupColourMetricKind() {
  const uniqueId = chosenColourMethod.uniqueId;
  if (uniqueId === ColourMethods.MapartCraftDefault.uniqueId) colourMetricKind = "lab";
  else if (uniqueId === ColourMethods.Cie76_Lab50.uniqueId) colourMetricKind = "lab50";
  else if (uniqueId === ColourMethods.Cie76_Lab65.uniqueId) colourMetricKind = "lab65";
  else if (uniqueId === ColourMethods.Hct.uniqueId) colourMetricKind = "hct";
  else if (uniqueId === ColourMethods.Ciede2000_Lab50.uniqueId) colourMetricKind = "ciede2000lab50";
  else if (uniqueId === ColourMethods.Ciede2000_Lab65.uniqueId) colourMetricKind = "ciede2000lab65";
  else colourMetricKind = "euclidean";
}

// The value of a colour in the colour space of the chosen method. The euclidean
// method works on the rgb values directly and needs no conversion.
function convertColourForMetric(rgb) {
  switch (colourMetricKind) {
    case "lab":
      return rgb2lab(rgb);
    case "lab50":
      return rgb2lab50(rgb);
    case "lab65":
      return rgb2lab65(rgb);
    case "hct":
      return rgb2hct(rgb);
    case "ciede2000lab50":
      return rgb2lab50(rgb);
    case "ciede2000lab65":
      return rgb2lab65(rgb);
    default:
      return null;
  }
}

// The squared distance of two values of the same colour space.
function squaredEuclideanMetricConverted(value1, value2) {
  const L = value1[0] - value2[0];
  const a = value1[1] - value2[1];
  const b = value1[2] - value2[2];
  return L * L + a * a + b * b;
}

// The squared euclidean distance of two rgb values.
function squaredEuclideanMetricRGB(rgb1, rgb2) {
  const r = rgb1[0] - rgb2[0];
  const g = rgb1[1] - rgb2[1];
  const b = rgb1[2] - rgb2[2];
  return r * r + g * g + b * b;
}

// CIEDE2000, the colour difference of two Lab values.
//Code based on culori.js - https://culorijs.org/
function ciede2000Distance(pixel1, pixel2) {
  let lStd = pixel1[0];
  let aStd = pixel1[1];
  let bStd = pixel1[2];
  let cStd = Math.sqrt(aStd * aStd + bStd * bStd);

  let lSmp = pixel2[0];
  let aSmp = pixel2[1];
  let bSmp = pixel2[2];
  let cSmp = Math.sqrt(aSmp * aSmp + bSmp * bSmp);
  let cAvg = (cStd + cSmp) / 2;

  let cAvgPow7 = Math.pow(cAvg, 7);
  let G =
    0.5 *
    (1 -
      Math.sqrt(
        cAvgPow7 /
        (cAvgPow7 + Math.pow(25, 7))
      ));

  let apStd = aStd * (1 + G);
  let apSmp = aSmp * (1 + G);

  let cpStd = Math.sqrt(apStd * apStd + bStd * bStd);
  let cpSmp = Math.sqrt(apSmp * apSmp + bSmp * bSmp);

  let hpStd =
    Math.abs(apStd) + Math.abs(bStd) === 0
      ? 0
      : Math.atan2(bStd, apStd);
  hpStd += (hpStd < 0) * 2 * Math.PI;

  let hpSmp =
    Math.abs(apSmp) + Math.abs(bSmp) === 0
      ? 0
      : Math.atan2(bSmp, apSmp);
  hpSmp += (hpSmp < 0) * 2 * Math.PI;

  let dL = lSmp - lStd;
  let dC = cpSmp - cpStd;

  let cpStdtimescpSmpZero = (cpStd === 0 && cpSmp === 0);
  let dhp = cpStdtimescpSmpZero ? 0 : hpSmp - hpStd;
  dhp -= (dhp > Math.PI) * 2 * Math.PI;
  dhp += (dhp < -Math.PI) * 2 * Math.PI;

  let dH = 2 * Math.sqrt(cpStd * cpSmp) * Math.sin(dhp / 2);

  let Lp = (lStd + lSmp) / 2;
  let Cp = (cStd + cSmp) / 2;

  let hp;
  if (cpStdtimescpSmpZero) {
    hp = hpStd + hpSmp;
  } else {
    hp = (hpStd + hpSmp) / 2;
    hp -= (Math.abs(hpStd - hpSmp) > Math.PI) * Math.PI;
    hp += (hp < 0) * 2 * Math.PI;
  }

  let Lpminus50 = Lp - 50;
  let Lpm50 = Lpminus50 * Lpminus50;
  let T =
    1 -
    0.17 * Math.cos(hp - Math.PI / 6) +
    0.24 * Math.cos(2 * hp) +
    0.32 * Math.cos(3 * hp + Math.PI / 30) -
    0.2 * Math.cos(4 * hp - (63 * Math.PI) / 180);

  let Sl = 1 + (0.015 * Lpm50) / Math.sqrt(20 + Lpm50);
  let Sc = 1 + 0.045 * Cp;
  let Sh = 1 + 0.015 * Cp * T;

  let deltaTheta =
    ((30 * Math.PI) / 180) *
    Math.exp(-1 * Math.pow(((180 / Math.PI) * hp - 275) / 25, 2));
  let Rc =
    2 *
    Math.sqrt(Math.pow(Cp, 7) / (Math.pow(Cp, 7) + Math.pow(25, 7)));
  let Rt = -1 * Math.sin(2 * deltaTheta) * Rc;

  let dLdivSl = dL / Sl;
  let dCdivSc = dC / Sc;
  let dHdivSh = dH / Sh;
  return dLdivSl * dLdivSl + dCdivSc * dCdivSc + dHdivSh * dHdivSh +
      (((Rt * dC) / Sc) * dH) / Sh;
}

// The distance of two colours, for the places that compare two colours that
// are not tones of the palette.
function squaredEuclideanMetricColours(pixel1, pixel2) {
  if (colourMetricKind === "euclidean") {
    return squaredEuclideanMetricRGB(pixel1, pixel2);
  }
  const converted1 = convertColourForMetric(pixel1);
  const converted2 = convertColourForMetric(pixel2);
  if (colourMetricKind === "ciede2000lab50" || colourMetricKind === "ciede2000lab65") {
    return ciede2000Distance(converted1, converted2);
  }
  return squaredEuclideanMetricConverted(converted1, converted2);
}

// The distance of a tone of the palette to a pixel. The colour space value of
// the tone is already known, only the pixel has to be converted.
function metricForTone(entry, pixelRGB, pixelValue) {
  if (colourMetricKind === "euclidean") {
    return squaredEuclideanMetricRGB(entry.rgb, pixelRGB);
  }
  if (colourMetricKind === "ciede2000lab50" || colourMetricKind === "ciede2000lab65") {
    return ciede2000Distance(entry.metricValue, pixelValue);
  }
  return squaredEuclideanMetricConverted(entry.metricValue, pixelValue);
}

function findClosestColourSetIdAndToneAndRGBTo(pixelRGB) {
  let RGBBinary = (pixelRGB[0] << 16) + (pixelRGB[1] << 8) + pixelRGB[2]; // injective mapping RGB to concatenated binaries
  if (colourCache.has(RGBBinary)) {
    return colourCache.get(RGBBinary);
  } else {
    let shortestDistance = 9999999;
    let closestPixel;
    const tones = flatToneList;
    const pixelValue = convertColourForMetric(pixelRGB);

    for (let index = 0; index < tones.length; index++) {
      const entry = tones[index];
      let squareDistance = metricForTone(entry, pixelRGB, pixelValue);
      if (squareDistance < shortestDistance) {
        shortestDistance = squareDistance;
        closestPixel = {
          colourSetId: entry.colourSetId,
          tone: entry.tone,
        };
      }
    }
    colourCache.set(RGBBinary, closestPixel);
    return closestPixel;
  }
}

function findClosest2ColourSetIdAndToneAndRGBTo(pixelRGB) {
  let RGBBinary = (pixelRGB[0] << 16) + (pixelRGB[1] << 8) + pixelRGB[2];
  if (colourCache2.has(RGBBinary)) {
    return colourCache2.get(RGBBinary);
  } else {
    let shortestDistance1 = 9999999;
    let shortestDistance2 = 9999999;
    let closestPixel1 = { colourSetId: null, tone: null }; // best colour
    let closestPixel2 = { colourSetId: null, tone: null }; // second best colour
    let closestRGB1 = null; // the rgb of closestPixel1, to skip the same colour twice
    const tones = flatToneList;
    const pixelValue = convertColourForMetric(pixelRGB);

    for (let index = 0; index < tones.length; index++) {
      const entry = tones[index];
      let squareDistance = metricForTone(entry, pixelRGB, pixelValue);
      if (squareDistance < shortestDistance1) {
        shortestDistance2 = shortestDistance1;
        closestPixel2 = closestPixel1;
        shortestDistance1 = squareDistance;
        closestPixel1 = {
          colourSetId: entry.colourSetId,
          tone: entry.tone,
        };
        closestRGB1 = entry.rgb;
      }
      else if (squareDistance < shortestDistance2 && closestRGB1 !== entry.rgb) {
        shortestDistance2 = squareDistance;
        closestPixel2 = {
          colourSetId: entry.colourSetId,
          tone: entry.tone,
        };
      }
    }
    if (
      shortestDistance2 !== 9999999 && // to make sure closestPixel2.colourSetId/tone is not null
      squaredEuclideanMetricColours(
        colourSetIdAndToneToRGB(closestPixel1.colourSetId, closestPixel1.tone),
        colourSetIdAndToneToRGB(closestPixel2.colourSetId, closestPixel2.tone)
      ) <= shortestDistance2
    ) {
      closestPixel2 = closestPixel1; // if closestPixel1 is a better fit to closestPixel2 than closestPixel2 is to the actual pixel
    }
    if (!closestPixel2 || closestPixel2.colourSetId === null || closestPixel2.tone === null) {
      closestPixel2 = closestPixel1;
    }
    let newPixels = [shortestDistance1, shortestDistance2, closestPixel1, closestPixel2];
    colourCache2.set(RGBBinary, newPixels);
    return newPixels;
  }
}

// Fixed pair selection: the second colour is a true second-nearest, unlike the
// MapartCraft original where the runner-up can be silently replaced.
function findClosest2Improved(pixelRGB) {
  let RGBBinary = (pixelRGB[0] << 16) + (pixelRGB[1] << 8) + pixelRGB[2];
  if (colourCache2Improved.has(RGBBinary)) {
    return colourCache2Improved.get(RGBBinary);
  }
  let shortestDistance1 = 9999999;
  let shortestDistance2 = 9999999;
  let closestPixel1 = { colourSetId: null, tone: null };
  let closestPixel2 = { colourSetId: null, tone: null };
  const tones = flatToneList;
  const pixelValue = convertColourForMetric(pixelRGB);

  for (let index = 0; index < tones.length; index++) {
    const entry = tones[index];
    let squareDistance = metricForTone(entry, pixelRGB, pixelValue);
    if (squareDistance < shortestDistance1) {
      shortestDistance2 = shortestDistance1;
      closestPixel2 = closestPixel1;
      shortestDistance1 = squareDistance;
      closestPixel1 = {
        colourSetId: entry.colourSetId,
        tone: entry.tone,
      };
    } else if (squareDistance < shortestDistance2) {
      shortestDistance2 = squareDistance;
      closestPixel2 = {
        colourSetId: entry.colourSetId,
        tone: entry.tone,
      };
    }
  }
  if (!closestPixel2 || closestPixel2.colourSetId === null || closestPixel2.tone === null) {
    closestPixel2 = closestPixel1;
  }
  let pair = [closestPixel1, closestPixel2];
  colourCache2Improved.set(RGBBinary, pair);
  return pair;
}

// Reflect pair selection: the second colour is the closest to the pixel
// mirrored through the first choice, giving a contrasting pair instead of two
// neighbours.
function findClosest2Reflect(pixelRGB) {
  let RGBBinary = (pixelRGB[0] << 16) + (pixelRGB[1] << 8) + pixelRGB[2];
  if (colourCache2Reflect.has(RGBBinary)) {
    return colourCache2Reflect.get(RGBBinary);
  }
  const closestPixel1 = findClosestColourSetIdAndToneAndRGBTo(pixelRGB);
  const rgb1 = colourSetIdAndToneToRGB(closestPixel1.colourSetId, closestPixel1.tone);
  const reflectedTarget = [2 * pixelRGB[0] - rgb1[0], 2 * pixelRGB[1] - rgb1[1], 2 * pixelRGB[2] - rgb1[2]];
  let shortestDistance2 = 9999999;
  let closestPixel2 = { colourSetId: null, tone: null };
  const tones = flatToneList;
  const reflectedValue = convertColourForMetric(reflectedTarget);

  for (let index = 0; index < tones.length; index++) {
    const entry = tones[index];
    let squareDistance = metricForTone(entry, reflectedTarget, reflectedValue);
    if (squareDistance < shortestDistance2) {
      shortestDistance2 = squareDistance;
      closestPixel2 = {
        colourSetId: entry.colourSetId,
        tone: entry.tone,
      };
    }
  }
  if (!closestPixel2 || closestPixel2.colourSetId === null || closestPixel2.tone === null) {
    closestPixel2 = closestPixel1;
  }
  let pair = [closestPixel1, closestPixel2];
  colourCache2Reflect.set(RGBBinary, pair);
  return pair;
}

// Improved pattern discriminator: project the pixel colour onto the segment
// between the two chosen palette colours, then compare the position with the
// pattern threshold. Brightness ordering prevents the pattern from flipping
// depending on which colour happens to be closest.
function findBestPatternImproved(pixelRGB, threshold, ditherStrength, patsize) {
  if (ditherStrength <= 0) {
    return findClosestColourSetIdAndToneAndRGBTo(pixelRGB);
  }
  let pair =
    optionValue_patternPairMode === "reflect" ? findClosest2Reflect(pixelRGB) : findClosest2Improved(pixelRGB);
  let colour1 = pair[0];
  let colour2 = pair[1];
  const rgb1 = colourSetIdAndToneToRGB(colour1.colourSetId, colour1.tone);
  const rgb2 = colourSetIdAndToneToRGB(colour2.colourSetId, colour2.tone);

  const tvecR = pixelRGB[0] - rgb1[0];
  const tvecG = pixelRGB[1] - rgb1[1];
  const tvecB = pixelRGB[2] - rgb1[2];
  const cvecR = rgb2[0] - rgb1[0];
  const cvecG = rgb2[1] - rgb1[1];
  const cvecB = rgb2[2] - rgb1[2];
  const colourDot = cvecR * cvecR + cvecG * cvecG + cvecB * cvecB;
  let projected = colourDot !== 0 ? (tvecR * cvecR + tvecG * cvecG + tvecB * cvecB) / colourDot : 0;

  if (projected <= 0) {
    return colour1; // no point between the two choices is closer than colour1
  }
  // always put the lower brightness colour on the lower end of the threshold,
  // to prevent the pattern flipping depending on which colour is closer
  if (rgb1[0] + rgb1[1] + rgb1[2] > rgb2[0] + rgb2[1] + rgb2[2]) {
    const swap = colour1;
    colour1 = colour2;
    colour2 = swap;
    projected = 1.0 - projected;
  }
  return projected * (patsize + 1) * ditherStrength > threshold ? colour2 : colour1;
}

function setupColourSetsToUse() {
  let colourSetIdsToUse = []; // get selected colour sets
  Object.keys(selectedBlocks).forEach((key) => {
    if (selectedBlocks[key] !== "-1") {
      colourSetIdsToUse.push(key);
    }
  });

  // now get appropriate shades
  const toneKeys = Object.values(Object.values(MapModes).find((mapMode) => mapMode.uniqueId === optionValue_modeNBTOrMapdat).staircaseModes).find(
    (staircaseMode) => staircaseMode.uniqueId === optionValue_staircasing
  ).toneKeys;

  for (const colourSetId of colourSetIdsToUse) {
    let tonesRGB = {};
    for (const toneKey of toneKeys) {
      if (disabledTones[colourSetId].has(toneKey))
        continue;

      tonesRGB[toneKey] = coloursJSON[colourSetId].tonesRGB[toneKey];
    }

    if (Object.keys(tonesRGB).length === 0)
      continue;

    colourSetsToUse.push({
      colourSetId: colourSetId,
      tonesRGB: tonesRGB,
    });
  }
}

function flattenColourTones() {
  const entries = [];
  colourSetsToUse.forEach((colourSet) => {
    // The alpha colour set uses sentinel RGB values (-100) for map.dat
    // transparency. It is not a real block colour and must never be used as
    // one of the two Retro 1-bit tones or as a Low-Block palette colour.
    if (colourSet.colourSetId === alphaColorIdx.toString()) return;
    Object.keys(colourSet.tonesRGB).forEach((tone) => {
      const rgb = colourSet.tonesRGB[tone];
      if (!rgb || rgb.some((channel) => !Number.isFinite(channel) || channel < 0 || channel > 255)) return;
      entries.push({
        colourSetId: colourSet.colourSetId,
        tone,
        rgb,
        luminance: 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2],
      });
    });
  });
  return entries;
}

function groupColourTones(entries) {
  const grouped = new Map();
  entries.forEach((entry) => {
    if (!grouped.has(entry.colourSetId)) {
      grouped.set(entry.colourSetId, { colourSetId: entry.colourSetId, tonesRGB: {} });
    }
    grouped.get(entry.colourSetId).tonesRGB[entry.tone] = entry.rgb;
  });
  return Array.from(grouped.values());
}

function applyStyleColourLimit() {
  /* Сколько тонов палитры разрешено использовать, решают числа, а не
     название стиля: новый стиль не требует правок воркера. */
  if (optionValue_paletteStrategy === "all") {
    return;
  }

  const entries = flattenColourTones();
  if (entries.length === 0) return;

  if (optionValue_paletteStrategy === "twoTones") {
    const sorted = [...entries].sort((a, b) => a.luminance - b.luminance);
    const dark = sorted[0];
    let light = sorted[sorted.length - 1];
    if (light.colourSetId === dark.colourSetId && light.tone === dark.tone) {
      light = sorted.find((entry) => entry.rgb[0] !== dark.rgb[0] || entry.rgb[1] !== dark.rgb[1] || entry.rgb[2] !== dark.rgb[2]);
    }
    const chosen = [dark];
    if (light && (light.colourSetId !== dark.colourSetId || light.tone !== dark.tone)) {
      chosen.push(light);
    }
    colourSetsToUse = groupColourTones(chosen);
    return;
  }

  /* "luminance": берём тоны по яркости, каждый раз самый далёкий от уже
     выбранных. */
  const target = Math.min(optionValue_maxTones > 0 ? optionValue_maxTones : entries.length, entries.length);
  const sorted = [...entries].sort((a, b) => a.luminance - b.luminance);
  const chosen = [sorted[0]];
  while (chosen.length < target) {
    let best = null;
    let bestDistance = -1;
    for (const entry of entries) {
      if (chosen.includes(entry)) continue;
      let nearest = Infinity;
      for (const selected of chosen) {
        const dr = entry.rgb[0] - selected.rgb[0];
        const dg = entry.rgb[1] - selected.rgb[1];
        const db = entry.rgb[2] - selected.rgb[2];
        nearest = Math.min(nearest, dr * dr + dg * dg + db * db);
      }
      if (nearest > bestDistance) {
        bestDistance = nearest;
        best = entry;
      }
    }
    if (!best) break;
    chosen.push(best);
  }
  colourSetsToUse = groupColourTones(chosen);
}

function setupExactColourCache() {
  // we do not care what staircasing option is selected etc as this does not matter
  // this is for exactly matching colours, whose values are never repeated in coloursJSON
  for (const [colourSetId, colourSet] of Object.entries(coloursJSON)) {
    for (const [toneKey, toneRGB] of Object.entries(colourSet.tonesRGB)) {
      const RGBBinary = (toneRGB[0] << 16) + (toneRGB[1] << 8) + toneRGB[2];
      exactColourCache.set(RGBBinary, {
        colourSetId: colourSetId,
        tone: toneKey,
      });
    }
  }
}

// Builds the flat list of tones that the colour search walks over. The order
// is the same as the old nested loop over the colour sets, so the result of
// the search does not change.
function buildFlatToneList() {
  const tones = [];
  const exactTones = new Set();
  for (const colourSet of colourSetsToUse) {
    const toneKeys = Object.keys(colourSet.tonesRGB);
    for (const toneKey of toneKeys) {
      const toneRGB = colourSet.tonesRGB[toneKey];
      tones.push({
        rgb: toneRGB,
        colourSetId: colourSet.colourSetId,
        tone: toneKey,
        // The colour space value of the tone is calculated once per palette
        // instead of once per tone and pixel.
        metricValue: convertColourForMetric(toneRGB),
      });
      exactTones.add((toneRGB[0] << 16) + (toneRGB[1] << 8) + toneRGB[2]);
    }
  }
  flatToneList = tones;
  exactToneSet = exactTones;
}

/* --------------------------------------------------------------------------
   Точность квантования (этап 4, пункт 4.4).

   Считает, сколько пикселей картинки попали в палитру точно, без
   приближения. Остальные пиксели дизеринг размазывает между двумя
   тонами — это нормально, но по этой цифре видно, насколько сильно
   картинка «перекрашивается».

   Считается по картинке после очистки, но до дизеринга: в цикле рендера
   цвет пикселя меняется на лету (диффузия ошибки), и там исходного цвета
   уже нет.

   Кроме самой цифры собираются оттенки, которые не попали: сколько
   пикселей каждого цвета и какой блок к нему ближе всего. Без этого
   непонятно, откуда взялись, скажем, 10% промаха: то ли таких оттенков
   нет в Minecraft, то ли цвета сдвинула предобработка.
   -------------------------------------------------------------------------- */

/* Ближайший оттенок палитры для цвета, который в неё не попал. Ищется по
   ВСЕМ наборам и тонам, а не только по выбранным: в отчёте видно, какой
   блок стоило бы добавить. Результат кэшируется: у картинки обычно
   намного меньше различных цветов, чем пикселей. */
var nearestToneCache = new Map();

function nearestPaletteTone(rgb) {
  const key = (rgb[0] << 16) + (rgb[1] << 8) + rgb[2];
  if (nearestToneCache.has(key)) return nearestToneCache.get(key);
  let best = null;
  let bestDistance = Infinity;
  for (const colourSetId of Object.keys(coloursJSON)) {
    const colourSet = coloursJSON[colourSetId];
    for (const toneKey of Object.keys(colourSet.tonesRGB)) {
      const toneRGB = colourSet.tonesRGB[toneKey];
      /* Тон с «чадлой» альфой (цвет прозрачности) — не настоящий цвет. */
      if (!toneRGB || toneRGB.some((channel) => !Number.isFinite(channel) || channel < 0 || channel > 255)) continue;
      const dr = rgb[0] - toneRGB[0];
      const dg = rgb[1] - toneRGB[1];
      const db = rgb[2] - toneRGB[2];
      const distance = dr * dr + dg * dg + db * db;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { colourSetId: colourSetId, tone: toneKey, rgb: toneRGB };
      }
    }
  }
  if (!best) {
    nearestToneCache.set(key, null);
    return null;
  }
  /* Насколько сильно цвет отличается от ближайшего оттенка: по самой
     большой разнице каналов (0..255). */
  const difference = Math.max(
    Math.abs(rgb[0] - best.rgb[0]),
    Math.abs(rgb[1] - best.rgb[1]),
    Math.abs(rgb[2] - best.rgb[2])
  );
  const result = {
    colourSetId: best.colourSetId,
    tone: best.tone,
    blockName: blockNameForColourSet(best.colourSetId),
    difference: difference,
  };
  nearestToneCache.set(key, result);
  return result;
}

/* Название блока набора: выбранный, а если его нет — первый в наборе. */
function blockNameForColourSet(colourSetId) {
  const colourSet = coloursJSON[colourSetId];
  if (!colourSet || !colourSet.blocks) return null;
  const selectedId = selectedBlocks[colourSetId];
  const block =
    selectedId !== undefined && selectedId !== "-1" && colourSet.blocks[selectedId]
      ? colourSet.blocks[selectedId]
      : colourSet.blocks[Object.keys(colourSet.blocks)[0]];
  return block ? block.displayName : null;
}

function countExactPalettePixels() {
  const data = canvasImageData.data;
  const pixelCount = data.length / 4;
  let exact = 0;
  let total = 0;
  /* Счётчик промахов: ключ — цвет, значение — сколько таких пикселей. */
  const misses = new Map();
  for (let index = 0; index < pixelCount; index++) {
    const offset = index * 4;
    if (data[offset + 3] === 0) continue; // прозрачные пиксели не считаются
    total++;
    const rgb = (data[offset] << 16) + (data[offset + 1] << 8) + data[offset + 2];
    if (exactToneSet.has(rgb)) {
      exact++;
    } else {
      const count = misses.get(rgb);
      if (count === undefined) misses.set(rgb, 1);
      else misses.set(rgb, count + 1);
    }
  }
  /* Четыре самых частых промаха: больше не нужно, подсказка короткая. */
  const topMisses = [...misses.entries()]
    .sort((first, second) => second[1] - first[1])
    .slice(0, 4)
    .map(([rgb, count]) => {
      const rgbValues = [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];
      const nearest = nearestPaletteTone(rgbValues);
      return {
        count: count,
        rgb: rgbValues,
        colourSetId: nearest ? nearest.colourSetId : null,
        tone: nearest ? nearest.tone : null,
        blockName: nearest ? nearest.blockName : null,
        difference: nearest ? nearest.difference : null,
      };
    });
  paletteAccuracy = {
    exact: exact,
    total: total,
    share: total > 0 ? exact / total : 0,
    missed: total - exact,
    misses: topMisses,
  };
  return paletteAccuracy;
}

/* --------------------------------------------------------------------------
   Этап 3 — дизеринг по яркости: «синий шум» и chroma-safe.

   Обычный упорядоченный дизеринг смешивает два ближайших по цвету тона.
   Для map art это плохо: два близких по цвету тона могут сильно отличаться
   по яркости, и полутона превращаются в цветной шум.

   Здесь выбирается иначе:
     1. по яркости пикселя находится его место в «лестнице» яркости палитры;
     2. порог (матрица Байера или поле синего шума) решает, взять ли более
        светлый тон или более тёмный — доля светлого тона равна доле пути
        между двумя ступенями;
     3. из тонов той же яркости выбирается тот, чей оттенок ближе к
        исходному пикселю.
   -------------------------------------------------------------------------- */

/* Лестница яркости: тоны палитры, отсортированные по светлоте (L*). */
function buildLumaLadder() {
  const entries = [];
  for (let index = 0; index < flatToneList.length; index++) {
    const entry = flatToneList[index];
    /* Набор прозрачности (Air) хранит фиктивные значения -100. Это не
       цвет: его яркость посчиталась бы как отрицательная, и тёмный пиксель
       выбрал бы «воздух» — то есть чёрный пиксель, которого нет в палитре. */
    if (entry.colourSetId === alphaColorIdx.toString()) continue;
    entries.push({
      entryIndex: index,
      colourSetId: entry.colourSetId,
      tone: entry.tone,
      rgb: entry.rgb,
      luma: rgb2lab(entry.rgb)[0],
    });
  }
  entries.sort((first, second) => first.luma - second.luma);
  lumaLadder = entries;

  /* Наборы блоков с их оттенком: chroma-safe выбор берёт цвет из
     ближайшего по оттенку набора, а яркость — из лестницы. */
  hueSets = [];
  for (const colourSet of colourSetsToUse) {
    if (colourSet.colourSetId === alphaColorIdx.toString()) continue;
    const tones = [];
    for (const tone of Object.keys(colourSet.tonesRGB)) {
      const rgb = colourSet.tonesRGB[tone];
      if (!rgb || rgb.some((channel) => !Number.isFinite(channel) || channel < 0 || channel > 255)) continue;
      tones.push({ tone, rgb, luma: rgb2lab(rgb)[0] });
    }
    if (tones.length === 0) continue;
    /* Оттенок набора задаёт его обычный тон: у «Magenta Concrete» и
       «Magenta Wool» он один и тот же. */
    const representative = tones.find((tone) => tone.tone === "normal") || tones[0];
    const lab = rgb2lab(representative.rgb);
    hueSets.push({ colourSetId: colourSet.colourSetId, lab, tones });
  }
  hueCache.clear();
  buildHueBuckets();
}

/* Ключ корзины по оттенку (a, b) в Lab. */
function hueBucketKey(a, b) {
  const bucketA = Math.round(a / HUE_BUCKET_SIZE) + 64;
  const bucketB = Math.round(b / HUE_BUCKET_SIZE) + 64;
  return bucketA * 256 + bucketB;
}

/* Каждый набор попадает в девять корзин: свою и соседние — иначе
   пиксель у края корзины не нашёл бы «свой» оттенок. */
function buildHueBuckets() {
  hueBuckets.clear();
  for (let index = 0; index < hueSets.length; index++) {
    const lab = hueSets[index].lab;
    const bucketA = Math.round(lab[1] / HUE_BUCKET_SIZE);
    const bucketB = Math.round(lab[2] / HUE_BUCKET_SIZE);
    for (let da = -1; da <= 1; da++) {
      for (let db = -1; db <= 1; db++) {
        const key = (bucketA + da + 64) * 256 + (bucketB + db + 64);
        if (!hueBuckets.has(key)) hueBuckets.set(key, []);
        hueBuckets.get(key).push(index);
      }
    }
  }
}

/* Где в лестнице яркости находится пиксель: индекс ступени под яркостью и
   доля пути до следующей ступени. */
function locateLuma(luma) {
  const ladder = lumaLadder;
  if (ladder.length === 0) return { index: 0, fraction: 0 };
  if (luma <= ladder[0].luma) return { index: 0, fraction: 0 };
  const last = ladder.length - 1;
  if (luma >= ladder[last].luma) return { index: last, fraction: 0 };
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (ladder[middle].luma <= luma) low = middle;
    else high = middle;
  }
  const below = ladder[low].luma;
  const above = ladder[high].luma;
  return { index: low, fraction: above > below ? (luma - below) / (above - below) : 0 };
}

/* Тон набора с яркостью, ближайшей к заданной. */
function pickToneNearLuma(hueSet, targetLuma) {
  let best = hueSet.tones[0];
  let bestDistance = Math.abs(hueSet.tones[0].luma - targetLuma);
  for (let index = 1; index < hueSet.tones.length; index++) {
    const distance = Math.abs(hueSet.tones[index].luma - targetLuma);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = hueSet.tones[index];
    }
  }
  return best;
}

/* Ближайший по оттенку набор блоков. Оттенок сравнивается в Lab без
   учёта яркости: яркость решает дизеринг, а не выбор блока.

   Палитра делится на «корзины» по оттенку: у картинки обычно десятки
   тысяч различных цветов, а наборов блоков — около шестидесяти. Без
   корзин каждый пиксель перебирал бы всю палитру, и на большой карте это
   занимало бы секунды. */
function findNearestHueSet(pixelRGB, targetLuma, ladderIndex) {
  /* Ключ кэша — цвет пикселя И ступень яркости: один и тот же цвет
     может требовать разных блоков на разных ступенях лестницы. */
  const key = (((pixelRGB[0] << 16) + (pixelRGB[1] << 8) + pixelRGB[2]) * 4096 + ladderIndex);
  const cached = hueCache.get(key);
  if (cached) return cached;
  const pixelLab = rgb2lab(pixelRGB);
  const bucket = hueBucketKey(pixelLab[1], pixelLab[2]);
  const candidates = hueBuckets.get(bucket);
  const pool = candidates && candidates.length > 0 ? candidates : null;
  let best = null;
  let bestScore = Infinity;
  const count = pool ? pool.length : hueSets.length;
  for (let position = 0; position < count; position++) {
    const hueSet = pool ? hueSets[pool[position]] : hueSets[position];
    const da = pixelLab[1] - hueSet.lab[1];
    const db = pixelLab[2] - hueSet.lab[2];
    const chromaDistance = da * da + db * db;
    /* Набор без тона нужной яркости хуже, чем набор с подходящим
       оттенком: яркость важнее оттенка. */
    const tone = pickToneNearLuma(hueSet, targetLuma);
    const lumaDistance = tone.luma - targetLuma;
    const score = chromaDistance + lumaDistance * lumaDistance;
    if (score < bestScore) {
      bestScore = score;
      best = hueSet;
    }
  }
  hueCache.set(key, best);
  return best;
}

/* Выбор тона по яркости с порогом дизеринга.
   threshold — порог из матрицы или поля синего шума, значение в (0, 1).
   strength — сила дизеринга (1 = как в пресете). */
function selectLumaDitheredTone(pixelRGB, threshold, strength) {
  if (lumaLadder.length === 0 || hueSets.length === 0) return null;
  const luma = rgb2lab(pixelRGB)[0];
  const location = locateLuma(luma);
  let ladderIndex = location.index;
  if (strength > 0) {
    /* Доля более светлого тона равна доле пути между ступенями; сила
       дизеринга масштабирует её, как и в обычном упорядоченном дизеринге. */
    if (threshold < location.fraction * strength && location.index + 1 < lumaLadder.length) {
      ladderIndex = location.index + 1;
    }
  } else if (location.fraction >= 0.5 && location.index + 1 < lumaLadder.length) {
    /* Без дизеринга берётся ближайшая по яркости ступень. */
    ladderIndex = location.index + 1;
  }
  const targetLuma = lumaLadder[ladderIndex].luma;
  /* Цвет берётся из ближайшего по оттенку блока, яркость — из лестницы:
     дизеринг меняет только светлоту, а оттенок остаётся исходным. */
  const hueSet = findNearestHueSet(pixelRGB, targetLuma, ladderIndex);
  if (!hueSet) return null;
  const tone = pickToneNearLuma(hueSet, targetLuma);
  return { colourSetId: hueSet.colourSetId, tone: tone.tone };
}

/* --------------------------------------------------------------------------
   Синий шум (void and cluster, Ulichney 1993).

   Копия алгоритма из src/components/mapart/workers/blueNoise.js: файл
   воркера не может импортировать модули — он собирается в функцию и
   уходит в воркер строкой. Тест stage3.test.js сверяет копию с общим
   модулем, чтобы они не разошлись.
   -------------------------------------------------------------------------- */
function voidAndClusterRanks(M, N, options) {
  const settings = options || {};
  const radius = settings.radius === undefined ? 2 : settings.radius;
  const sigma = settings.sigma === undefined ? 1.5 : settings.sigma;
  const MN = M * N;
  const half = Math.floor(MN / 2);

  const kernel = [];
  for (let dy = -radius; dy <= radius; dy++) {
    const row = [];
    for (let dx = -radius; dx <= radius; dx++) {
      row.push(Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma)));
    }
    kernel.push(row);
  }

  const wrap = (value, size) => ((value % size) + size) % size;

  /* Отфильтрованное значение клетки — взвешенная сумма соседей.
     Оно пересчитывается не для всех клеток, а только для затронутых: после
     изменения одной клетки меняются значения её соседей, и больше
     ничего. Без этого генерация 32x32 занимала бы сотни миллисекунд. */
  const filtered = new Float64Array(MN);
  const filteredValue = (binary, cx, cy) => {
    let sum = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const x = wrap(cx + dx, M);
        const y = wrap(cy + dy, N);
        sum += binary[y][x] * kernel[dy + radius][dx + radius];
      }
    }
    return sum;
  };

  const recomputeAll = () => {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < M; x++) {
        filtered[y * M + x] = filteredValue(binary, x, y);
      }
    }
  };

  /* Клетка изменилась на delta: поправляем значения её соседей. */
  const updateNeighbourhood = (cx, cy, delta) => {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const x = wrap(cx - dx, M);
        const y = wrap(cy - dy, N);
        filtered[y * M + x] += delta * kernel[dy + radius][dx + radius];
      }
    }
  };

  const binary = [];
  for (let y = 0; y < N; y++) binary.push(new Array(M).fill(0));
  const rank = [];
  for (let y = 0; y < N; y++) rank.push(new Array(M).fill(-1));

  // A "cluster" is a tight group of minority '1's, so the tightest cluster is
  // the '1' with the MOST '1's in its neighbourhood (highest filtered value).
  // A "void" is a large empty space, so the largest void is the '0' with the
  // FEWEST '1's around it (lowest filtered value).
  const largestVoid = () => {
    let best = null;
    let bestValue = Infinity;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < M; x++) {
        if (binary[y][x]) continue;
        const value = filtered[y * M + x];
        if (value < bestValue - 1e-12) {
          bestValue = value;
          best = [x, y];
        }
      }
    }
    return best;
  };

  const tightestCluster = () => {
    let best = null;
    let bestValue = -Infinity;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < M; x++) {
        if (!binary[y][x]) continue;
        const value = filtered[y * M + x];
        if (value > bestValue + 1e-12) {
          bestValue = value;
          best = [x, y];
        }
      }
    }
    return best;
  };

  // Initial Binary Pattern: grow to `half` dots by always filling the largest void.
  binary[0][0] = 1;
  recomputeAll();
  let count = 1;
  while (count < half) {
    const voidCell = largestVoid();
    if (!voidCell) break;
    binary[voidCell[1]][voidCell[0]] = 1;
    updateNeighbourhood(voidCell[0], voidCell[1], 1);
    count += 1;
  }

  // Phase I: assign ranks half-1 .. 0 by removing the tightest cluster each step.
  for (let r = half; r >= 1; r--) {
    const cluster = tightestCluster();
    if (!cluster) break;
    rank[cluster[1]][cluster[0]] = r - 1;
    binary[cluster[1]][cluster[0]] = 0;
    updateNeighbourhood(cluster[0], cluster[1], -1);
  }

  // Phase II: rebuild the prototype to `half` dots. These are the same cells
  // Phase I removed (they were tightest clusters, so they are now the largest
  // voids); their ranks were already recorded above.
  count = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < M; x++) count += binary[y][x];
  while (count < half) {
    const voidCell = largestVoid();
    if (!voidCell) break;
    binary[voidCell[1]][voidCell[0]] = 1;
    updateNeighbourhood(voidCell[0], voidCell[1], 1);
    count += 1;
  }

  // Phase III: ranks half .. MN-1, adding a dot at the largest void each step.
  for (let r = half; r < MN; r++) {
    const voidCell = largestVoid();
    if (!voidCell) break;
    binary[voidCell[1]][voidCell[0]] = 1;
    updateNeighbourhood(voidCell[0], voidCell[1], 1);
    rank[voidCell[1]][voidCell[0]] = r;
  }

  return rank;
}

/* Поле порогов синего шума: значения распределены равномерно, но разложены
   по плоскости в «синем» порядке — без регулярной сетки. */
function buildBlueNoiseField(size) {
  const ranks = voidAndClusterRanks(size, size);
  const field = new Float32Array(size * size);
  const total = size * size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      field[y * size + x] = (ranks[y][x] + 0.5) / total;
    }
  }
  return field;
}

function getBlueNoiseField(size) {
  if (blueNoiseFieldCache && blueNoiseFieldSize === size) return blueNoiseFieldCache;
  blueNoiseFieldSize = size;
  blueNoiseFieldCache = buildBlueNoiseField(size);
  return blueNoiseFieldCache;
}

/* --------------------------------------------------------------------------
   Поворот узора дизеринга.

   Матрица повторяется по всей карте, поэтому поворачивается не сама
   матрица, а её периодическое продолжение: порог берётся из точки,
   повёрнутой на угол относительно центра ячейки, со сглаживанием по
   четырём соседям. */
function rotatedPatternThreshold(matrix, x, y, cosAngle, sinAngle) {
  const rows = matrix.length;
  const cols = matrix[0].length;
  const centreX = (cols - 1) / 2;
  const centreY = (rows - 1) / 2;
  const dx = (x % cols) - centreX;
  const dy = (y % rows) - centreY;
  /* Обратный поворот: ищем, какая точка исходного узтора попала в
     повёрнутую ячейку. */
  const sourceX = centreX + dx * cosAngle + dy * sinAngle;
  const sourceY = centreY - dx * sinAngle + dy * cosAngle;

  const x0 = Math.floor(sourceX);
  const y0 = Math.floor(sourceY);
  const tx = sourceX - x0;
  const ty = sourceY - y0;
  const wrap = (value, size) => ((value % size) + size) % size;

  const topLeft = matrix[wrap(y0, rows)][wrap(x0, cols)];
  const topRight = matrix[wrap(y0, rows)][wrap(x0 + 1, cols)];
  const bottomLeft = matrix[wrap(y0 + 1, rows)][wrap(x0, cols)];
  const bottomRight = matrix[wrap(y0 + 1, rows)][wrap(x0 + 1, cols)];

  const top = topLeft + (topRight - topLeft) * tx;
  const bottom = bottomLeft + (bottomRight - bottomLeft) * tx;
  return top + (bottom - top) * ty;
}

// A fingerprint of the tones that can be picked. The colour caches are only
// valid for the tone set they were built with, so they are thrown away when
// this changes and kept when only the dithering settings change.
function toneSetSignature() {
  // the colour method changes the colour space the tones are measured in
  let signature = colourMetricKind + "|";
  for (const colourSet of colourSetsToUse) {
    signature += colourSet.colourSetId + ":";
    const toneKeys = Object.keys(colourSet.tonesRGB);
    for (const toneKey of toneKeys) {
      const rgb = colourSet.tonesRGB[toneKey];
      signature += toneKey + "," + rgb[0] + "." + rgb[1] + "." + rgb[2] + ";";
    }
    signature += "|";
  }
  return signature;
}

// Converts the plain pixel edit object of the main thread into two typed
// arrays, so that the render loop does not have to look up an object key for
// every pixel.
function setupPixelEdits(edits, pixelCount) {
  const entries = Object.entries(edits || {});
  if (entries.length === 0) {
    pixelEditKinds = null;
    pixelEditRGB = null;
    pixelEditIndices = null;
    hasPixelEdits = false;
    hasMaskEdits = false;
    return;
  }
  const kinds = new Uint8Array(pixelCount);
  const rgbValues = new Uint8Array(pixelCount * 3);
  const indices = [];
  let used = false;
  let hasMask = false;
  for (const [index, value] of entries) {
    const pixel = parseInt(index, 10);
    if (!Number.isInteger(pixel) || pixel < 0 || pixel >= pixelCount) continue;
    if (value === "mask") {
      kinds[pixel] = 1;
      hasMask = true;
      used = true;
    } else if (value === "protect") {
      kinds[pixel] = 2;
      used = true;
    } else {
      const parsed = hexToRGB(value);
      if (!parsed) {
        // An edit the worker does not understand still counts as an edited
        // pixel for the island cleanup, it just does not change the colour.
        kinds[pixel] = 4;
        used = true;
        continue;
      }
      kinds[pixel] = 3;
      rgbValues[pixel * 3] = parsed[0];
      rgbValues[pixel * 3 + 1] = parsed[1];
      rgbValues[pixel * 3 + 2] = parsed[2];
      used = true;
    }
    indices.push(pixel);
  }
  hasPixelEdits = used;
  hasMaskEdits = hasMask;
  pixelEditKinds = used ? kinds : null;
  pixelEditRGB = used ? rgbValues : null;
  pixelEditIndices = used ? Int32Array.from(indices) : null;
}

// Whether the pixel has any edit at all, protect edits included.
function pixelHasEdit(pixel) {
  return pixelEditKinds !== null && pixelEditKinds[pixel] !== 0;
}

function exactRGBToColourSetIdAndTone(pixelRGB) {
  const RGBBinary = (pixelRGB[0] << 16) + (pixelRGB[1] << 8) + pixelRGB[2];
  return exactColourCache.get(RGBBinary);
}

// The same lookup without building an rgb array for every pixel.
function exactRGBChannelsToColourSetIdAndTone(red, green, blue) {
  return exactColourCache.get((red << 16) + (green << 8) + blue);
}

function hexToRGB(hex) {
  if (Array.isArray(hex)) return hex;
  const match = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || "");
  if (!match) return null;
  return [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)];
}

function isSupportBlockMandatoryForColourSetIdAndTone(colourSetIdAndTone) {
  if (!colourSetIdAndTone) return false;
  const colourSetId = colourSetIdAndTone.colourSetId;
  // The rule only depends on the colour set, not on the tone. The answer is
  // therefore looked up once per render instead of once per pixel.
  const cached = supportMandatoryByColourSetId.get(colourSetId);
  if (cached !== undefined) return cached;
  return computeSupportBlockMandatory(colourSetId);
}

function computeSupportBlockMandatory(colourSetId) {
  const colourSet = coloursJSON[colourSetId];
  if (!colourSet) return false;
  const blockId = selectedBlocks[colourSetId];
  // The exact colour cache holds every colour set, so a colour can resolve to
  // a colour set that is not part of the current palette.
  if (blockId === undefined || blockId === "-1") return false;
  const block = colourSet.blocks[blockId];
  return !!(block && block.supportBlockMandatory);
}

// Fills the cache of the support block rule for the current palette.
function setupSupportMandatoryCache() {
  supportMandatoryByColourSetId.clear();
  for (const colourSetId of Object.keys(selectedBlocks)) {
    supportMandatoryByColourSetId.set(colourSetId, computeSupportBlockMandatory(colourSetId));
  }
}

function colourSetIdAndToneToRGB(colourSetId, tone) {
  return coloursJSON[colourSetId]["tonesRGB"][tone];
}

/* --------------------------------------------------------------------------
   Palette fit: preprocessing that knows which colours can be placed.

   Brightness, contrast, saturation, gamma and auto levels all work towards
   the full 0..255 range. A flat carpet map has 16 colours that only reach
   from about 21 to 220 and are far less saturated than a photo, so a large
   part of the picture asks for colours that no mix of carpets can show.
   Error diffusion then carries an error it can never pay off: highlights
   burn out, shadows close up and saturated areas smear into wrong hues.

   The fit moves the picture into the range the palette can reproduce
   before any dithering happens:

     1. Tone range. Lights above the lightest tone of the palette and darks
        below the darkest one are bent into the range in between. The
        midtones, where faces are, are not touched.
     2. Colour range. Mixing tones can only produce colours inside the
        convex hull of the palette. Colours outside are pulled in with a
        soft knee: colours well inside stay as they are, colours outside
        keep their order instead of all landing on the same spot. They are
        pulled towards the most saturated colour the palette has in their
        hue, so a red stays red instead of turning into a pale mix.
     3. Solid areas. Colours are pulled towards the palette colour they
        look most like, so that an area that is nearly one colour becomes
        exactly that colour and needs no dithering at all.
     4. Smoothing. Differences that are much smaller than the distance
        between two neighbouring palette colours cannot be shown, dithering
        only turns them into grain. They are evened out, edges stay.
     5. Detail. Local contrast is raised so that edges survive the coarse
        palette.

   Steps 1 to 3 only depend on the colour of a pixel, so they are baked
   into a 33x33x33 lookup table. The table is rebuilt when the palette, the
   sliders or the tonal range of the picture change, and a map of any size
   is then a single pass of table lookups. Steps 4 and 5 look at the
   neighbours of a pixel and run before the table.

   The hull is built in gamma encoded sRGB because that is the space the
   dithering below works in: an error diffusion keeps the mean of exactly
   those values.
   -------------------------------------------------------------------------- */
var optionValue_paletteFit_enabled = false;
var optionValue_paletteFit_strength = 100;
var optionValue_paletteFit_smooth = 0;
var optionValue_paletteFit_detail = 0;
var optionValue_paletteFit_solid = 0;
/* The hull and the light-dark axis of the palette. Belongs to the tone set. */
var paletteFitModel = null;
var paletteFitLut = null;
var paletteFitLutKey = "";
var PALETTE_FIT_LUT_SIZE = 33;
/* How far towards the hull a colour may go before the knee starts. */
var PALETTE_FIT_KNEE = 0.75;
/* How wide the bent part of the tone curve is, as a multiple of what has to
   be squeezed into it. */
var PALETTE_FIT_SHOULDER = 2;
/* Where a colour outside the palette is pulled to: 0 is the light-dark
   axis (keeps the lightness, loses the colour), 1 is the cusp of its hue
   (keeps the colour, loses the lightness). */
var PALETTE_FIT_CUSP = 0.75;
/* A colour that is darker than its cusp would have to get lighter to stay
   saturated. A shadow that turns lighter looks wrong sooner than a shadow
   that loses a little colour, so it only goes a part of the way. */
var PALETTE_FIT_CUSP_DARK = 0.25;
var PALETTE_FIT_HUES = 90;
/* How much more saturated a colour counts as when it is matched to a
   colour of a small palette (see fitSolidify). */
var PALETTE_FIT_SOLID_VIVID = 2;
/* How close (in levels per channel) a pixel has to be to a palette colour
   to be set to it after the solid areas pull. */
var PALETTE_FIT_SNAP = 3;
var paletteFitLinearTable = null;

function fitSrgbToLinear(value) {
  const channel = value / 255;
  if (channel <= 0) return 0;
  return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
}

function fitLinearToSrgb(value) {
  if (value <= 0) return 0;
  const channel = value <= 0.0031308 ? value * 12.92 : 1.055 * Math.pow(value, 1 / 2.4) - 0.055;
  return channel * 255;
}

/* sRGB (0..255, may be fractional) to Oklab. Writes into out. */
function fitRgbToOklab(red, green, blue, out) {
  const r = fitSrgbToLinear(red);
  const g = fitSrgbToLinear(green);
  const b = fitSrgbToLinear(blue);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  out[0] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return out;
}

/* Oklab to sRGB (0..255, not clamped). Writes into out. */
function fitOklabToRgb(lightness, a, b, out) {
  const l = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const m = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const s = lightness - 0.0894841775 * a - 1.291485548 * b;
  const l3 = l * l * l;
  const m3 = m * m * m;
  const s3 = s * s * s;
  out[0] = fitLinearToSrgb(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3);
  out[1] = fitLinearToSrgb(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3);
  out[2] = fitLinearToSrgb(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3);
  return out;
}

/* The tones the fit works with: every tone that can be placed, once. */
function fitCollectPoints() {
  const points = [];
  const seen = new Set();
  for (const entry of flatToneList) {
    if (entry.colourSetId === alphaColorIdx.toString()) continue;
    const rgb = entry.rgb;
    if (!rgb || rgb.some((channel) => !Number.isFinite(channel) || channel < 0 || channel > 255)) continue;
    const key = (rgb[0] << 16) + (rgb[1] << 8) + rgb[2];
    if (seen.has(key)) continue;
    seen.add(key);
    points.push([rgb[0], rgb[1], rgb[2]]);
  }
  return points;
}

/* A large palette has far more tones than hull corners. Only the tones that
   are the outermost one in some direction can be a corner, so the rest is
   dropped before the faces are searched. */
function fitExtremePoints(points) {
  if (points.length <= 64) return points;
  const chosen = new Set();
  const directions = 600;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let index = 0; index < directions; index++) {
    const z = 1 - (2 * (index + 0.5)) / directions;
    const radius = Math.sqrt(1 - z * z);
    const x = Math.cos(golden * index) * radius;
    const y = Math.sin(golden * index) * radius;
    let best = 0;
    let bestValue = -Infinity;
    for (let position = 0; position < points.length; position++) {
      const point = points[position];
      const value = point[0] * x + point[1] * y + point[2] * z;
      if (value > bestValue) {
        bestValue = value;
        best = position;
      }
    }
    chosen.add(best);
  }
  return Array.from(chosen).map((position) => points[position]);
}

/* The faces of the convex hull as planes n*x <= d. Every triple of tones
   spans a plane, and it is a face when all other tones are on one side of
   it. The coordinates are integers, so the test is exact. Returns an empty
   list when the tones are all in one plane (or on one line). */
function fitHullPlanes(points) {
  const planes = [];
  const seen = new Set();
  const count = points.length;
  for (let i = 0; i < count; i++) {
    const p = points[i];
    for (let j = i + 1; j < count; j++) {
      const q = points[j];
      const ux = q[0] - p[0];
      const uy = q[1] - p[1];
      const uz = q[2] - p[2];
      for (let k = j + 1; k < count; k++) {
        const r = points[k];
        const vx = r[0] - p[0];
        const vy = r[1] - p[1];
        const vz = r[2] - p[2];
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        if (nx === 0 && ny === 0 && nz === 0) continue; // the three tones are on one line
        let offset = nx * p[0] + ny * p[1] + nz * p[2];
        let above = false;
        let below = false;
        for (let m = 0; m < count; m++) {
          const side = nx * points[m][0] + ny * points[m][1] + nz * points[m][2] - offset;
          if (side > 0) above = true;
          else if (side < 0) below = true;
          if (above && below) break;
        }
        if (above === below) continue; // not a face, or every tone is in this plane
        if (above) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
          offset = -offset;
        }
        const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
        nx /= length;
        ny /= length;
        nz /= length;
        offset /= length;
        // several triples describe the same face
        const key = Math.round(nx * 4096) + "," + Math.round(ny * 4096) + "," + Math.round(nz * 4096) + "," + Math.round(offset * 16);
        if (seen.has(key)) continue;
        seen.add(key);
        planes.push(nx, ny, nz, offset);
      }
    }
  }
  return new Float64Array(planes);
}

/* The hull of all tones. A small palette is searched directly. For a large
   one the faces are built from the outermost tones first, and every tone
   that still sticks out is added until none is left. */
function fitHullOf(points) {
  let corners = fitExtremePoints(points);
  let planes = fitHullPlanes(corners);
  if (corners === points) return planes;
  for (let round = 0; round < 12 && planes.length > 0; round++) {
    const missed = [];
    for (const point of points) {
      for (let index = 0; index < planes.length; index += 4) {
        if (planes[index] * point[0] + planes[index + 1] * point[1] + planes[index + 2] * point[2] > planes[index + 3] + 1e-6) {
          missed.push(point);
          break;
        }
      }
    }
    if (missed.length === 0) break;
    corners = corners.concat(missed);
    planes = fitHullPlanes(corners);
  }
  return planes;
}

function fitBuildModel() {
  const points = fitCollectPoints();
  if (points.length === 0) return null;
  const lab = [0, 0, 0];
  let dark = points[0];
  let light = points[0];
  let darkLightness = Infinity;
  let lightLightness = -Infinity;
  for (const point of points) {
    const lightness = fitRgbToOklab(point[0], point[1], point[2], lab)[0];
    if (lightness < darkLightness) {
      darkLightness = lightness;
      dark = point;
    }
    if (lightness > lightLightness) {
      lightLightness = lightness;
      light = point;
    }
  }
  const planes = fitHullOf(points);

  /* The lightness along the axis from the darkest to the lightest tone.
     The axis is inside the hull, colours are pulled towards it. For the
     carpets this is the grey axis from the black to the white carpet. */
  const steps = 64;
  const axisLightness = new Float64Array(steps + 1);
  for (let step = 0; step <= steps; step++) {
    const share = step / steps;
    axisLightness[step] = fitRgbToOklab(
      dark[0] + (light[0] - dark[0]) * share,
      dark[1] + (light[1] - dark[1]) * share,
      dark[2] + (light[2] - dark[2]) * share,
      lab
    )[0];
  }

  /* How far apart neighbouring palette colours are: the median distance of
     a tone to its nearest other tone. Anything much smaller than this in
     the picture is lost in the dithering. */
  const nearest = [];
  for (let i = 0; i < points.length; i++) {
    let best = Infinity;
    for (let j = 0; j < points.length; j++) {
      if (i === j) continue;
      const dr = points[i][0] - points[j][0];
      const dg = points[i][1] - points[j][1];
      const db = points[i][2] - points[j][2];
      best = Math.min(best, dr * dr + dg * dg + db * db);
    }
    if (best !== Infinity) nearest.push(Math.sqrt(best));
  }
  nearest.sort((first, second) => first - second);
  const spacing = nearest.length > 0 ? nearest[nearest.length >> 1] : 255;

  const model = {
    points: points,
    planes: planes,
    solid: planes.length >= 16, // at least four faces: the hull has a volume
    dark: dark,
    light: light,
    darkLightness: darkLightness,
    lightLightness: lightLightness,
    axisLightness: axisLightness,
    spacing: spacing,
  };
  if (model.solid) fitBuildCusps(model);

  const paletteLab = new Float64Array(points.length * 3);
  for (let index = 0; index < points.length; index++) {
    fitRgbToOklab(points[index][0], points[index][1], points[index][2], lab);
    paletteLab[index * 3] = lab[0];
    paletteLab[index * 3 + 1] = lab[1];
    paletteLab[index * 3 + 2] = lab[2];
  }

  model.lab = paletteLab;

  /* The same spacing as above, measured the way the solid areas compare
     colours. A palette of a few dyes is far more saturated than a photo,
     and the comparison makes up for that; a palette with hundreds of tones
     has a muted tone for every muted colour and needs no help. */
  const labNearest = [];
  for (let i = 0; i < paletteLab.length; i += 3) {
    let best = Infinity;
    for (let j = 0; j < paletteLab.length; j += 3) {
      if (i === j) continue;
      best = Math.min(best, fitLookDistance(paletteLab, j, paletteLab[i], paletteLab[i + 1], paletteLab[i + 2]));
    }
    if (best !== Infinity) labNearest.push(Math.sqrt(best));
  }
  labNearest.sort((first, second) => first - second);
  model.labSpacing = labNearest.length > 0 ? labNearest[labNearest.length >> 1] : 1;
  model.vivid = model.solid ? 1 + (PALETTE_FIT_SOLID_VIVID - 1) * Math.max(0, Math.min(1, (model.labSpacing - 0.03) / 0.05)) : 1;
  return model;
}

/* How different a colour looks from a palette colour (squared, Oklab). The
   hue counts for more than the lightness: dithering can still fix a
   lightness that is a little off, a wrong hue is simply wrong. */
function fitLookDistance(palette, index, lightness, a, b) {
  const dl = palette[index] - lightness;
  const da = palette[index + 1] - a;
  const db = palette[index + 2] - b;
  return dl * dl + 2.5 * (da * da + db * db);
}

function fitInsideHull(planes, red, green, blue) {
  for (let index = 0; index < planes.length; index += 4) {
    if (planes[index] * red + planes[index + 1] * green + planes[index + 2] * blue > planes[index + 3] + 0.01) return false;
  }
  return true;
}

/* The cusp of every hue: the most saturated colour the palette can mix in
   that hue, and how light it is. The orange cusp of the carpets is the
   orange carpet itself, the cusp between two carpets is somewhere on the
   line between them. Hue and saturation are measured from the light-dark
   axis, so this also works for a palette whose axis is not grey. */
function fitBuildCusps(model) {
  const hues = PALETTE_FIT_HUES;
  const levels = 32;
  const cuspLightness = new Float64Array(hues);
  const cuspChroma = new Float64Array(hues);
  const span = model.lightLightness - model.darkLightness;
  const axis = [0, 0, 0];
  const lab = [0, 0, 0];
  const rgb = [0, 0, 0];
  const axisLab = new Float64Array(levels * 3);
  for (let level = 0; level < levels; level++) {
    fitAxisPoint(model, model.darkLightness + (span * (level + 0.5)) / levels, axis);
    fitRgbToOklab(axis[0], axis[1], axis[2], lab);
    axisLab[level * 3] = lab[0];
    axisLab[level * 3 + 1] = lab[1];
    axisLab[level * 3 + 2] = lab[2];
  }
  for (let hue = 0; hue < hues; hue++) {
    const angle = (hue / hues) * 2 * Math.PI;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    let bestChroma = 0;
    let bestLightness = model.darkLightness + span / 2;
    for (let level = 0; level < levels; level++) {
      const lightness = axisLab[level * 3];
      const a = axisLab[level * 3 + 1];
      const b = axisLab[level * 3 + 2];
      // the furthest point of the hull in this hue, found by halving
      let inside = 0;
      let outside = 0.5;
      for (let round = 0; round < 14; round++) {
        const middle = (inside + outside) / 2;
        fitOklabToRgb(lightness, a + cos * middle, b + sin * middle, rgb);
        if (fitInsideHull(model.planes, rgb[0], rgb[1], rgb[2])) inside = middle;
        else outside = middle;
      }
      if (inside > bestChroma) {
        bestChroma = inside;
        bestLightness = lightness;
      }
    }
    cuspLightness[hue] = bestLightness;
    cuspChroma[hue] = bestChroma;
  }
  model.cuspLightness = cuspLightness;
  model.cuspChroma = cuspChroma;
}

/* The point of the light-dark axis with the given lightness. */
function fitAxisPoint(model, lightness, out) {
  const table = model.axisLightness;
  const last = table.length - 1;
  let share;
  if (lightness <= table[0]) share = 0;
  else if (lightness >= table[last]) share = 1;
  else {
    let low = 0;
    let high = last;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (table[middle] <= lightness) low = middle;
      else high = middle;
    }
    const span = table[high] - table[low];
    share = (low + (span > 0 ? (lightness - table[low]) / span : 0)) / last;
  }
  out[0] = model.dark[0] + (model.light[0] - model.dark[0]) * share;
  out[1] = model.dark[1] + (model.light[1] - model.dark[1]) * share;
  out[2] = model.dark[2] + (model.light[2] - model.dark[2]) * share;
  return out;
}

/* How far a ray from a point inside the hull can go before it leaves the
   hull, as a multiple of the direction. */
function fitHullExit(planes, origin, dx, dy, dz) {
  let exit = Infinity;
  for (let index = 0; index < planes.length; index += 4) {
    const along = planes[index] * dx + planes[index + 1] * dy + planes[index + 2] * dz;
    if (along <= 1e-9) continue;
    const room = planes[index + 3] - (planes[index] * origin[0] + planes[index + 1] * origin[1] + planes[index + 2] * origin[2]);
    const reach = room <= 0 ? 0 : room / along;
    if (reach < exit) exit = reach;
  }
  return exit;
}

/* The closest point of the hull, for palettes without a volume (two tones,
   or greys only). Walks towards the tone that is furthest in the direction
   of the target until no tone is closer. */
function fitClosestHullPoint(points, target, out) {
  let x = points[0][0];
  let y = points[0][1];
  let z = points[0][2];
  for (let round = 0; round < 48; round++) {
    const dx = target[0] - x;
    const dy = target[1] - y;
    const dz = target[2] - z;
    let best = null;
    let bestValue = dx * x + dy * y + dz * z + 1e-6;
    for (const point of points) {
      const value = dx * point[0] + dy * point[1] + dz * point[2];
      if (value > bestValue) {
        bestValue = value;
        best = point;
      }
    }
    if (!best) break;
    const sx = best[0] - x;
    const sy = best[1] - y;
    const sz = best[2] - z;
    const length = sx * sx + sy * sy + sz * sz;
    if (length === 0) break;
    const step = Math.max(0, Math.min(1, (dx * sx + dy * sy + dz * sz) / length));
    x += sx * step;
    y += sy * step;
    z += sz * step;
  }
  out[0] = x;
  out[1] = y;
  out[2] = z;
  return out;
}

/* Moves one colour into the palette. range = [low, high] is the lightness
   range of the picture, strength and solid are 0..1. Writes the result
   (sRGB, 0..255) into out. */
function fitColour(model, red, green, blue, range, strength, solid, out) {
  if (strength > 0) {
    fitIntoRange(model, red, green, blue, range, out);
    out[0] = red + (out[0] - red) * strength;
    out[1] = green + (out[1] - green) * strength;
    out[2] = blue + (out[2] - blue) * strength;
  } else {
    out[0] = red;
    out[1] = green;
    out[2] = blue;
  }
  if (solid > 0) fitSolidify(model, solid, out);
  return out;
}

/* Steps 1 and 2: the tone range and the colour range. */
function fitIntoRange(model, red, green, blue, range, out) {
  const lab = fitRgbToOklab(red, green, blue, out);
  const span = model.lightLightness - model.darkLightness;

  /* Tone range. Everything the palette can show stays exactly as it is.
     Only the two ends are bent: the lights above the lightest tone share
     the last stretch below it, the darks below the darkest tone share the
     first stretch above it. A picture that already sits inside the range
     of the palette is left alone. */
  let lightness = lab[0];
  const over = range[1] - model.lightLightness;
  if (over > 0) {
    const room = Math.min(PALETTE_FIT_SHOULDER * over, 0.45 * span);
    const knee = model.lightLightness - room;
    if (lightness > knee) {
      const share = Math.min(1, (lightness - knee) / (range[1] - knee));
      lightness = knee + room * (1 - Math.pow(1 - share, (range[1] - knee) / Math.max(1e-6, room)));
    }
  }
  const under = model.darkLightness - range[0];
  if (under > 0) {
    const room = Math.min(PALETTE_FIT_SHOULDER * under, 0.45 * span);
    const knee = model.darkLightness + room;
    if (lightness < knee) {
      const share = Math.min(1, (knee - lightness) / (knee - range[0]));
      lightness = knee - room * (1 - Math.pow(1 - share, (knee - range[0]) / Math.max(1e-6, room)));
    }
  }
  lightness = Math.max(model.darkLightness, Math.min(model.lightLightness, lightness));
  /* A highlight that gets darker loses its colour in the same proportion,
     the way a dimmer screen would show it. A shadow that is lifted does not
     gain any. */
  const chromaShare = lab[0] > 1e-6 ? Math.min(1, lightness / lab[0]) : 1;
  const a = lab[1] * chromaShare;
  const b = lab[2] * chromaShare;
  fitOklabToRgb(lightness, a, b, out);
  const targetRed = out[0];
  const targetGreen = out[1];
  const targetBlue = out[2];

  if (!model.solid) {
    return fitClosestHullPoint(model.points, [targetRed, targetGreen, targetBlue], out);
  }

  /* Colour range. A colour outside the hull has to give something up.
     Pulling it straight towards the axis keeps its lightness and costs
     nearly all of its colour: an orange suit turns into a pale salmon made
     of three carpets. The colour is pulled towards a point most of the way
     to the cusp of its hue instead, which gives up some lightness and
     keeps the colour, and lands it next to the palette colours of that
     hue. */
  const axis = fitAxisPoint(model, lightness, out);
  const axisLab = fitRgbToOklab(axis[0], axis[1], axis[2], out);
  const offsetA = a - axisLab[1];
  const offsetB = b - axisLab[2];
  const chroma = Math.sqrt(offsetA * offsetA + offsetB * offsetB);
  let originRed;
  let originGreen;
  let originBlue;
  let anchored = false;
  if (chroma > 1e-5) {
    const cusp = fitCuspOf(model, offsetA, offsetB, out);
    const cuspChroma = cusp[0];
    const cuspLightness = cusp[1];
    if (cuspChroma > 1e-4) {
      /* A nearly grey colour keeps its own lightness and the axis as its
         anchor, so that nothing jumps where the hue stops meaning much. */
      const colourful = Math.min(1, chroma / cuspChroma);
      const towards = cuspLightness < lightness ? 1 : PALETTE_FIT_CUSP_DARK;
      const anchorLightness = lightness + (cuspLightness - lightness) * colourful * towards;
      let anchorChroma = Math.min(PALETTE_FIT_CUSP * cuspChroma, 0.6 * chroma);
      fitAxisPoint(model, anchorLightness, out);
      const anchorAxis = fitRgbToOklab(out[0], out[1], out[2], out);
      const anchorAxisLightness = anchorAxis[0];
      const anchorAxisA = anchorAxis[1];
      const anchorAxisB = anchorAxis[2];
      for (let round = 0; round < 6; round++) {
        fitOklabToRgb(
          anchorAxisLightness,
          anchorAxisA + (offsetA / chroma) * anchorChroma,
          anchorAxisB + (offsetB / chroma) * anchorChroma,
          out
        );
        if (fitInsideHull(model.planes, out[0], out[1], out[2])) {
          anchored = true;
          break;
        }
        anchorChroma /= 2; // the cusps are only known every few degrees
      }
      originRed = out[0];
      originGreen = out[1];
      originBlue = out[2];
    }
  }
  if (!anchored) {
    const origin = fitAxisPoint(model, lightness, out);
    originRed = origin[0];
    originGreen = origin[1];
    originBlue = origin[2];
  }
  const origin = [originRed, originGreen, originBlue];
  const dx = targetRed - originRed;
  const dy = targetGreen - originGreen;
  const dz = targetBlue - originBlue;
  const exit = fitHullExit(model.planes, origin, dx, dy, dz);
  let scale = 1;
  if (exit !== Infinity) {
    if (exit <= 1e-9) {
      scale = 0; // the hull has no room at all in this direction
    } else {
      /* position: 1 is the surface of the hull. Up to the knee nothing
         changes, beyond it the colours are squeezed into what is left. */
      const position = 1 / exit;
      if (position > PALETTE_FIT_KNEE) {
        const room = 1 - PALETTE_FIT_KNEE;
        const over = (position - PALETTE_FIT_KNEE) / room;
        const squeezed = PALETTE_FIT_KNEE + (room * over) / Math.pow(1 + Math.pow(over, 1.2), 1 / 1.2);
        scale = squeezed / position;
      }
    }
  }
  out[0] = originRed + dx * scale;
  out[1] = originGreen + dy * scale;
  out[2] = originBlue + dz * scale;
  return out;
}

/* The cusp of the hue that (a, b) points to: out = [chroma, lightness]. */
function fitCuspOf(model, a, b, out) {
  const hues = PALETTE_FIT_HUES;
  const position = ((Math.atan2(b, a) / (2 * Math.PI) + 1) % 1) * hues;
  const hue = Math.floor(position) % hues;
  const next = (hue + 1) % hues;
  const share = position - Math.floor(position);
  out[0] = model.cuspChroma[hue] + (model.cuspChroma[next] - model.cuspChroma[hue]) * share;
  out[1] = model.cuspLightness[hue] + (model.cuspLightness[next] - model.cuspLightness[hue]) * share;
  return out;
}

/* Step 3: solid areas. Every colour is pulled towards the palette colour it
   looks most like. The pull is strong close to that colour and fades to
   nothing halfway to the next one, so areas that are nearly one palette
   colour become exactly that colour and need no dithering, while the
   borders between two colours stay where they were. "Looks most like" is
   measured in Oklab: the plain RGB distance calls a skin tone grey and an
   orange suit pink. */
function fitSolidify(model, solid, out) {
  const red = out[0];
  const green = out[1];
  const blue = out[2];
  const lab = fitRgbToOklab(red, green, blue, out);
  const lightness = lab[0];
  let a = lab[1];
  let b = lab[2];
  const palette = model.lab;
  /* A photo is far less saturated than a palette of dyes: the shadow on a
     face has a third of the colour of the orange carpet and would always
     be matched to grey. A colour that is not close to any palette colour
     is therefore compared as if it were more saturated, which asks "which
     hue is this" instead of "how grey is this". It never counts as more
     saturated than the palette is in that hue, and next to a palette
     colour the plain comparison is used, so that a palette colour is
     always matched to itself. */
  const chroma = Math.sqrt(a * a + b * b);
  if (model.vivid > 1 && chroma > 1e-6) {
    let closest = Infinity;
    for (let index = 0; index < palette.length; index += 3) {
      const distance = fitLookDistance(palette, index, lightness, a, b);
      if (distance < closest) closest = distance;
    }
    const away = Math.min(1, Math.sqrt(closest) / (0.5 * model.labSpacing));
    const limit = fitCuspOf(model, a, b, out)[0];
    const boosted = Math.max(chroma, Math.min(chroma * (1 + (model.vivid - 1) * away), limit));
    a *= boosted / chroma;
    b *= boosted / chroma;
  }
  let best = 0;
  let bestDistance = Infinity;
  let secondDistance = Infinity;
  for (let index = 0; index < palette.length; index += 3) {
    const distance = fitLookDistance(palette, index, lightness, a, b);
    if (distance < bestDistance) {
      secondDistance = bestDistance;
      bestDistance = distance;
      best = index;
    } else if (distance < secondDistance) {
      secondDistance = distance;
    }
  }
  const tone = model.points[best / 3];
  let keep = 1;
  if (secondDistance !== Infinity && secondDistance > 0) {
    const first = Math.sqrt(bestDistance);
    const second = Math.sqrt(secondDistance);
    // 0 on the palette colour, 1 halfway to the next one
    const position = (2 * first) / (first + second);
    keep = Math.pow(position, 3 * solid);
  } else if (secondDistance === Infinity) {
    keep = 1 - solid; // a single tone: there is no border to keep
  }
  out[0] = tone[0] + (red - tone[0]) * keep;
  out[1] = tone[1] + (green - tone[1]) * keep;
  out[2] = tone[2] + (blue - tone[2]) * keep;
  return out;
}

/* The lookup table is 8 levels wide, so right next to a palette colour the
   pull of the solid areas ends a level or two short. An error diffusion
   turns that leftover into a stray dot every few dozen pixels, which is
   exactly the speckle the pull is there to remove. Pixels that ended up
   within a few levels of a palette colour are therefore set to it.

   The palette colours are sorted into a coarse grid, so that a pixel only
   looks at the one or two colours that can be that close. */
function fitBuildSnapGrid(model) {
  const reach = PALETTE_FIT_SNAP;
  const grid = new Array(4096);
  for (let index = 0; index < model.points.length; index++) {
    const point = model.points[index];
    const low = point.map((channel) => Math.max(0, channel - reach) >> 4);
    const high = point.map((channel) => Math.min(255, channel + reach) >> 4);
    for (let red = low[0]; red <= high[0]; red++) {
      for (let green = low[1]; green <= high[1]; green++) {
        for (let blue = low[2]; blue <= high[2]; blue++) {
          const cell = (red << 8) | (green << 4) | blue;
          if (!grid[cell]) grid[cell] = [];
          grid[cell].push(index);
        }
      }
    }
  }
  return grid;
}

function fitSnap(data, model) {
  if (!model.snapGrid) model.snapGrid = fitBuildSnapGrid(model);
  const grid = model.snapGrid;
  const points = model.points;
  const reach = PALETTE_FIT_SNAP;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const red = data[i];
    const green = data[i + 1];
    const blue = data[i + 2];
    const candidates = grid[((red >> 4) << 8) | ((green >> 4) << 4) | (blue >> 4)];
    if (!candidates) continue;
    for (let position = 0; position < candidates.length; position++) {
      const point = points[candidates[position]];
      if (Math.abs(red - point[0]) <= reach && Math.abs(green - point[1]) <= reach && Math.abs(blue - point[2]) <= reach) {
        data[i] = point[0];
        data[i + 1] = point[1];
        data[i + 2] = point[2];
        break;
      }
    }
  }
}

function fitBuildLut(model, range, strength, solid) {
  const size = PALETTE_FIT_LUT_SIZE;
  const lut = new Float32Array(size * size * size * 3);
  const out = [0, 0, 0];
  const step = 255 / (size - 1);
  let index = 0;
  for (let blueStep = 0; blueStep < size; blueStep++) {
    const blue = blueStep * step;
    for (let greenStep = 0; greenStep < size; greenStep++) {
      const green = greenStep * step;
      for (let redStep = 0; redStep < size; redStep++) {
        const red = redStep * step;
        fitColour(model, red, green, blue, range, strength, solid, out);
        lut[index++] = out[0];
        lut[index++] = out[1];
        lut[index++] = out[2];
      }
    }
  }
  return lut;
}

/* The lightness range of the picture: the 0.5% and 99.5% points, so that a
   few stray pixels do not decide how much the whole picture is squeezed. */
function fitImageRange(data) {
  if (!paletteFitLinearTable) {
    paletteFitLinearTable = new Float32Array(256);
    for (let value = 0; value < 256; value++) paletteFitLinearTable[value] = fitSrgbToLinear(value);
  }
  const linear = paletteFitLinearTable;
  const bins = 512;
  const histogram = new Uint32Array(bins);
  const pixelCount = data.length / 4;
  // a quarter of a million samples are plenty for two percentiles
  const stride = Math.max(1, Math.floor(pixelCount / 250000));
  let total = 0;
  for (let pixel = 0; pixel < pixelCount; pixel += stride) {
    const i = pixel * 4;
    if (data[i + 3] < 128) continue;
    const r = linear[data[i]];
    const g = linear[data[i + 1]];
    const b = linear[data[i + 2]];
    const lightness =
      0.2104542553 * Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) +
      0.793617785 * Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) -
      0.0040720468 * Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    histogram[Math.max(0, Math.min(bins - 1, Math.floor(lightness * bins)))]++;
    total++;
  }
  if (total === 0) return [0, 1];
  const edge = total * 0.005;
  let low = 0;
  let high = bins - 1;
  let seen = 0;
  for (let bin = 0; bin < bins; bin++) {
    seen += histogram[bin];
    if (seen > edge) {
      low = bin;
      break;
    }
  }
  seen = 0;
  for (let bin = bins - 1; bin >= 0; bin--) {
    seen += histogram[bin];
    if (seen > edge) {
      high = bin;
      break;
    }
  }
  return [low / bins, (high + 1) / bins];
}

/* Runs every opaque pixel through the lookup table (trilinear). */
function fitApplyLut(data, lut) {
  const size = PALETTE_FIT_LUT_SIZE;
  const last = size - 1;
  const scale = last / 255;
  const strideGreen = size * 3;
  const strideBlue = size * size * 3;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const red = data[i] * scale;
    const green = data[i + 1] * scale;
    const blue = data[i + 2] * scale;
    const redCell = red >= last ? last - 1 : red | 0;
    const greenCell = green >= last ? last - 1 : green | 0;
    const blueCell = blue >= last ? last - 1 : blue | 0;
    const fr = red - redCell;
    const fg = green - greenCell;
    const fb = blue - blueCell;
    const base = redCell * 3 + greenCell * strideGreen + blueCell * strideBlue;
    for (let channel = 0; channel < 3; channel++) {
      const c000 = lut[base + channel];
      const c100 = lut[base + 3 + channel];
      const c010 = lut[base + strideGreen + channel];
      const c110 = lut[base + strideGreen + 3 + channel];
      const c001 = lut[base + strideBlue + channel];
      const c101 = lut[base + strideBlue + 3 + channel];
      const c011 = lut[base + strideBlue + strideGreen + channel];
      const c111 = lut[base + strideBlue + strideGreen + 3 + channel];
      const front = (c000 + (c100 - c000) * fr) * (1 - fg) + (c010 + (c110 - c010) * fr) * fg;
      const back = (c001 + (c101 - c001) * fr) * (1 - fg) + (c011 + (c111 - c011) * fr) * fg;
      data[i + channel] = front + (back - front) * fb; // the clamped array rounds
    }
  }
}

/* Evens out differences the palette cannot show. Two pixels are averaged
   when their colours are closer than a share of the palette spacing, so a
   palette with few colours smooths more than a palette with many. */
function fitSmooth(data, width, height, amount, spacing) {
  const sigma = Math.max(3, Math.min(32, spacing * 0.4)) * amount;
  const tableSize = 1024;
  const tableScale = (tableSize - 1) / (3 * 255 * 255);
  /* The range weights by squared colour distance; the far end is zero. */
  const rangeLimit = Math.min(3 * 255 * 255, 9 * 2 * sigma * sigma);
  const rangeTable = new Float32Array(tableSize);
  for (let index = 0; index < tableSize; index++) {
    const distance = index / tableScale;
    rangeTable[index] = distance > rangeLimit ? 0 : Math.exp(-distance / (2 * sigma * sigma));
  }
  const radius = 2;
  const spatial = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      spatial.push(Math.exp(-(dx * dx + dy * dy) / (2 * 1.5 * 1.5)));
    }
  }
  const original = new Uint8ClampedArray(data);
  for (let y = 0; y < height; y++) {
    const yLow = Math.max(0, y - radius);
    const yHigh = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (original[i + 3] < 128) continue;
      const red = original[i];
      const green = original[i + 1];
      const blue = original[i + 2];
      const xLow = Math.max(0, x - radius);
      const xHigh = Math.min(width - 1, x + radius);
      let sumRed = 0;
      let sumGreen = 0;
      let sumBlue = 0;
      let sumWeight = 0;
      for (let ny = yLow; ny <= yHigh; ny++) {
        const spatialRow = (ny - y + radius) * (2 * radius + 1) + radius - x;
        let j = (ny * width + xLow) * 4;
        for (let nx = xLow; nx <= xHigh; nx++, j += 4) {
          if (original[j + 3] < 128) continue;
          const dr = original[j] - red;
          const dg = original[j + 1] - green;
          const db = original[j + 2] - blue;
          const weight = spatial[spatialRow + nx] * rangeTable[((dr * dr + dg * dg + db * db) * tableScale) | 0];
          sumRed += original[j] * weight;
          sumGreen += original[j + 1] * weight;
          sumBlue += original[j + 2] * weight;
          sumWeight += weight;
        }
      }
      if (sumWeight > 0) {
        data[i] = sumRed / sumWeight;
        data[i + 1] = sumGreen / sumWeight;
        data[i + 2] = sumBlue / sumWeight;
      }
    }
  }
}

/* A box blur of one channel, run three times it is close to a Gaussian. */
function fitBoxBlur(source, target, width, height, radius) {
  const scratch = new Float32Array(source.length);
  const window = 2 * radius + 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let offset = -radius; offset <= radius; offset++) {
      sum += source[row + Math.max(0, Math.min(width - 1, offset))];
    }
    for (let x = 0; x < width; x++) {
      scratch[row + x] = sum / window;
      sum += source[row + Math.min(width - 1, x + radius + 1)] - source[row + Math.max(0, x - radius)];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let offset = -radius; offset <= radius; offset++) {
      sum += scratch[Math.max(0, Math.min(height - 1, offset)) * width + x];
    }
    for (let y = 0; y < height; y++) {
      target[y * width + x] = sum / window;
      sum += scratch[Math.min(height - 1, y + radius + 1) * width + x] - scratch[Math.max(0, y - radius) * width + x];
    }
  }
}

/* Raises the local contrast of the brightness: a fine pass for edges and a
   wide, gentle pass for shapes. Small differences are left alone so that
   noise is not sharpened along with the detail. */
function fitDetail(data, width, height, amount) {
  const pixelCount = width * height;
  const luma = new Float32Array(pixelCount);
  for (let pixel = 0; pixel < pixelCount; pixel++) {
    const i = pixel * 4;
    luma[pixel] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  }
  const fine = new Float32Array(pixelCount);
  fitBoxBlur(luma, fine, width, height, 1);
  fitBoxBlur(fine, fine, width, height, 1);
  const wide = new Float32Array(pixelCount);
  const wideRadius = Math.max(3, Math.round(Math.min(width, height) / 96));
  fitBoxBlur(luma, wide, width, height, wideRadius);
  fitBoxBlur(wide, wide, width, height, wideRadius);
  fitBoxBlur(wide, wide, width, height, wideRadius);
  const fineGain = 1.1 * amount;
  const wideGain = 0.35 * amount;
  for (let pixel = 0; pixel < pixelCount; pixel++) {
    const i = pixel * 4;
    if (data[i + 3] < 128) continue;
    const edge = luma[pixel] - fine[pixel];
    const shape = luma[pixel] - wide[pixel];
    // coring: a difference of a level or two is noise, not detail
    const cored = (edge * Math.abs(edge)) / (Math.abs(edge) + 3);
    let boost = cored * fineGain + shape * wideGain;
    // a halo wider than this is worse than the softness it replaces
    boost = Math.max(-48, Math.min(48, boost));
    data[i] += boost;
    data[i + 1] += boost;
    data[i + 2] += boost;
  }
}

/* The preprocessing step itself. Runs on the source picture before the
   cleanup filters and the dithering. */
function paletteFitApply() {
  if (!optionValue_paletteFit_enabled) return;
  if (flatToneList.length === 0) return;
  if (!paletteFitModel) {
    paletteFitModel = fitBuildModel();
    paletteFitLut = null;
  }
  const model = paletteFitModel;
  if (!model) return;
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  if (data.length !== width * height * 4) return;

  const smooth = Math.max(0, Math.min(100, optionValue_paletteFit_smooth)) / 100;
  const detail = Math.max(0, Math.min(100, optionValue_paletteFit_detail)) / 100;
  const strength = Math.max(0, Math.min(100, optionValue_paletteFit_strength)) / 100;
  const solid = Math.max(0, Math.min(100, optionValue_paletteFit_solid)) / 100;
  // smooth first, so that the detail pass does not sharpen the noise
  if (smooth > 0) fitSmooth(data, width, height, smooth, model.spacing);
  if (detail > 0) fitDetail(data, width, height, detail);
  if (strength > 0 || solid > 0) {
    /* After the detail pass, so that its overshoot is fitted as well. */
    const range = strength > 0 ? fitImageRange(data) : [0, 1];
    const key = strength + "|" + solid + "|" + range[0] + "|" + range[1];
    if (!paletteFitLut || paletteFitLutKey !== key) {
      paletteFitLut = fitBuildLut(model, range, strength, solid);
      paletteFitLutKey = key;
    }
    fitApplyLut(data, paletteFitLut);
    if (solid > 0) fitSnap(data, model);
  }
}


/* ==========================================================================
   Background clean-up: no dither noise in the background.

   Error diffusion does not stop at the edge of an object. The error it
   has collected inside the object runs on into the background and comes
   out there as single blocks of another colour, mostly close to the
   object. The soft rim around an object (anti-aliasing, sharpening) is
   dithered as well and adds a halo of its own.

   Here the background is found and treated differently:
     - a block of the background that is close to a colour of the palette
       simply gets that colour. It takes no error from its neighbours and
       passes none on, so nothing can be scattered over it;
     - a block of the background that lies between two colours (the
       middle of a gradient) is still dithered: turning that into one
       colour would change the picture, not clean it. The slider sets how
       close "close" is; at 100 the whole background is free of dithering;
     - the few blocks of an object right next to the background get their
       nearest colour too, which removes the halo.
   Everything else — the object itself, its shading, skin — is dithered as
   before.

   How the background is found:
     1. from the top and the upper part of the sides of the map inwards,
        over blocks whose colour changes gently; the outline of an object
        stops this. (The bottom and the lower part of the sides are left
        out: in a portrait that is where the body and the shoulders are.)
        The areas found this way are put together by colour, and the
        one family of colours that takes up most of that edge — the
        corners above all — is the background. Hair or an arm that
        reaches the edge is not;
     2. the colours that are common in those areas are the colours of the
        background;
     3. the background is every area of those colours that reaches that
        part of the edge of the map, or is large. Small spots of a background
        colour inside an object — an eye, a button — are left alone, and
        so is everything of the colour of skin.
   ========================================================================== */

var optionValue_dithering_background = 0;
/* Colours of the palette used by the clean-up; backgroundBuildMask() fills it. */
var backgroundEntries = [];

var BACKGROUND_STEP = 10; // the largest change between two neighbouring blocks of the background
var BACKGROUND_SOFT_EDGE = 20; // the largest change over four blocks in a row: more is a soft edge
var BACKGROUND_COMMON_SHARE = 0.004; // a colour this common in the area at the edges is a background colour
var BACKGROUND_POCKET_SHARE = 0.003; // an area of background colour this large (share of the map) is background anywhere
var BACKGROUND_MIN_SHARE = 0.01; // less area than this at the edges: there is no background to speak of
var BACKGROUND_SIDE_SHARE = 0.67; // how far down the sides of the map the background is looked for
var BACKGROUND_EDGE_SHARE = 0.3; // the background takes up at least this much of that edge
var BACKGROUND_FAMILY = 40; // areas whose average colours are this close are the same background

/* Skin, of any darkness, and the peach tones of drawn characters. A small
   palette makes the colour of a face out of a few blocks sprinkled over
   another colour — exactly what this clean-up removes. So a block of a
   skin colour is never treated as background, even where the background
   itself is beige or pink: that background is then simply not cleaned. */
function backgroundIsSkin(red, green, blue) {
  if (red <= 60) return false;
  const cb = 128 - 0.168736 * red - 0.331264 * green + 0.5 * blue;
  const cr = 128 + 0.5 * red - 0.418688 * green - 0.081312 * blue;
  return cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173;
}

/* The neighbour of a block on one of its four sides, or -1 at the edge. */
function backgroundNeighbour(pixel, side, width, count) {
  if (side === 0) return pixel % width === 0 ? -1 : pixel - 1;
  if (side === 1) return pixel % width === width - 1 ? -1 : pixel + 1;
  if (side === 2) return pixel < width ? -1 : pixel - width;
  return pixel + width >= count ? -1 : pixel + width;
}

/* Returns, for every block of the map, 0 or the number (from 1) of the
   colour in backgroundEntries that the block gets without dithering.
   Returns null if there is nothing to clean. */
function backgroundBuildMask() {
  backgroundEntries = [];
  const amount = Math.max(0, Math.min(100, optionValue_dithering_background || 0));
  if (amount <= 0 || optionValue_dithering === DitherMethods.None.uniqueId) return null;
  if (flatToneList.length === 0) return null;
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  const count = width * height;
  const queue = new Int32Array(count);

  /* 1. The areas at the edge: from the top and the upper part of the
     sides inwards over gentle changes of colour. Each area is followed on
     its own and gets a score for how much of that edge it takes up. The
     corners count for more than the middle of the top: hair reaches the
     top in the middle, the background fills the corners.
     Blocks of an area are remembered in `area` (its number from 1). */
  const area = new Uint16Array(count);
  const sideRows = Math.max(1, Math.round(height * BACKGROUND_SIDE_SHARE));
  const areas = []; // { score, size, red, green, blue } — the colour is the average
  let head = 0;
  let tail = 0;
  const follow = (start) => {
    if (area[start] !== 0 || data[start * 4 + 3] < 128 || areas.length >= 65000) return;
    const number = areas.length + 1;
    head = 0;
    tail = 0;
    area[start] = number;
    queue[tail++] = start;
    let score = 0;
    let red = 0;
    let green = 0;
    let blue = 0;
    while (head < tail) {
      const pixel = queue[head++];
      const i = pixel * 4;
      const x = pixel % width;
      red += data[i];
      green += data[i + 1];
      blue += data[i + 2];
      if (pixel < width) {
        score += 0.25 + 0.75 * Math.abs((2 * x) / (width - 1 || 1) - 1);
      } else if ((x === 0 || x === width - 1) && pixel < sideRows * width) {
        score += 1 - (0.75 * Math.floor(pixel / width)) / sideRows;
      }
      for (let side = 0; side < 4; side++) {
        const next = backgroundNeighbour(pixel, side, width, count);
        if (next < 0 || area[next] !== 0) continue;
        const j = next * 4;
        if (
          data[j + 3] < 128 ||
          Math.abs(data[j] - data[i]) > BACKGROUND_STEP ||
          Math.abs(data[j + 1] - data[i + 1]) > BACKGROUND_STEP ||
          Math.abs(data[j + 2] - data[i + 2]) > BACKGROUND_STEP
        ) {
          continue;
        }
        /* The edge of an object in a photo is soft: no single step is
           large, but over a few blocks the colour changes a lot. So the
           block before this one and the block after the next are compared
           as well. */
        const behind = backgroundNeighbour(pixel, side ^ 1, width, count);
        const ahead = backgroundNeighbour(next, side, width, count);
        const from = (behind < 0 ? pixel : behind) * 4;
        const to = (ahead < 0 ? next : ahead) * 4;
        if (
          Math.abs(data[to] - data[from]) > BACKGROUND_SOFT_EDGE ||
          Math.abs(data[to + 1] - data[from + 1]) > BACKGROUND_SOFT_EDGE ||
          Math.abs(data[to + 2] - data[from + 2]) > BACKGROUND_SOFT_EDGE
        ) {
          continue;
        }
        area[next] = number;
        queue[tail++] = next;
      }
    }
    areas.push({ score, size: tail, red: red / tail, green: green / tail, blue: blue / tail });
  };
  for (let x = 0; x < width; x++) follow(x);
  for (let y = 0; y < sideRows; y++) {
    follow(y * width);
    follow(y * width + width - 1);
  }
  if (areas.length === 0) return null;

  /* The background is ONE family of colours: the areas are put together
     by colour, and the family with the highest score is the background.
     Anything else that reaches the edge — hair, an arm, a second colour of
     a poster — is left alone. Cleaning too little is harmless; cleaning a
     part of the subject is not. */
  let totalScore = 0;
  for (const entry of areas) totalScore += entry.score;
  let best = null;
  let bestScore = 0;
  for (const entry of areas) {
    /* Small areas cannot start a family: this loop would take too long. */
    if (entry.score < totalScore * 0.02) continue;
    let family = 0;
    for (const other of areas) {
      if (
        Math.abs(other.red - entry.red) <= BACKGROUND_FAMILY &&
        Math.abs(other.green - entry.green) <= BACKGROUND_FAMILY &&
        Math.abs(other.blue - entry.blue) <= BACKGROUND_FAMILY
      ) {
        family += other.score;
      }
    }
    if (family > bestScore) {
      bestScore = family;
      best = entry;
    }
  }
  if (!best || bestScore < totalScore * BACKGROUND_EDGE_SHARE) return null;
  const inFamily = new Uint8Array(areas.length + 1);
  let edgeArea = 0;
  for (let index = 0; index < areas.length; index++) {
    const other = areas[index];
    if (
      Math.abs(other.red - best.red) <= BACKGROUND_FAMILY &&
      Math.abs(other.green - best.green) <= BACKGROUND_FAMILY &&
      Math.abs(other.blue - best.blue) <= BACKGROUND_FAMILY
    ) {
      inFamily[index + 1] = 1;
      edgeArea += other.size;
    }
  }
  if (edgeArea < count * BACKGROUND_MIN_SHARE) return null;

  /* 2. The colours of the background: the common ones of those areas. A
     colour is a cell of 8 levels a side. Skin is never background: see
     backgroundIsSkin. */
  const cells = new Uint32Array(32768);
  for (let pixel = 0; pixel < count; pixel++) {
    if (!inFamily[area[pixel]]) continue;
    const i = pixel * 4;
    cells[((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3)] += 1;
  }
  const state = new Uint8Array(count);

  /* The colours of the background are the common ones of those areas.
     The cells around a common one count as well, so a little noise does
     not matter. */
  const common = Math.max(4, edgeArea * BACKGROUND_COMMON_SHARE);
  const isBackgroundColour = new Uint8Array(32768);
  for (let cell = 0; cell < 32768; cell++) {
    if (cells[cell] < common) continue;
    const red = cell >> 10;
    const green = (cell >> 5) & 31;
    const blue = cell & 31;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dg = -1; dg <= 1; dg++) {
        for (let db = -1; db <= 1; db++) {
          const r = red + dr;
          const g = green + dg;
          const b = blue + db;
          if (r < 0 || g < 0 || b < 0 || r > 31 || g > 31 || b > 31) continue;
          isBackgroundColour[(r << 10) | (g << 5) | b] = 1;
        }
      }
    }
  }

  /* 3. The background: areas of those colours that reach the top or a
     side of the map, or are large.
       state 2: has a background colour, not looked at yet
       state 3: background          state 4: too small, not background */
  for (let pixel = 0; pixel < count; pixel++) {
    const i = pixel * 4;
    state[pixel] =
      data[i + 3] >= 128 &&
      isBackgroundColour[((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3)] &&
      !backgroundIsSkin(data[i], data[i + 1], data[i + 2])
        ? 2
        : 0;
  }
  const pocketArea = Math.max(150, count * BACKGROUND_POCKET_SHARE);
  let anyBackground = false;
  for (let start = 0; start < count; start++) {
    if (state[start] !== 2) continue;
    head = 0;
    tail = 0;
    state[start] = 4;
    queue[tail++] = start;
    let reachesEdge = false;
    while (head < tail) {
      const pixel = queue[head++];
      const x = pixel % width;
      if (pixel < width || ((x === 0 || x === width - 1) && pixel < sideRows * width)) reachesEdge = true;
      for (let side = 0; side < 4; side++) {
        const next = backgroundNeighbour(pixel, side, width, count);
        if (next < 0 || state[next] !== 2) continue;
        state[next] = 4;
        queue[tail++] = next;
      }
    }
    if (!reachesEdge && tail < pocketArea) continue;
    for (let index = 0; index < tail; index++) state[queue[index]] = 3;
    anyBackground = true;
  }
  if (!anyBackground) return null;

  /* 4. The rim: blocks of an object within a few steps of the background.
     rim[pixel] is that number of steps, 0 further away. */
  const rimWidth = 1 + Math.round(amount / 50);
  const rim = new Uint8Array(count);
  head = 0;
  tail = 0;
  for (let pixel = 0; pixel < count; pixel++) {
    if (state[pixel] === 3) queue[tail++] = pixel;
  }
  while (head < tail) {
    const pixel = queue[head++];
    const steps = rim[pixel];
    if (steps >= rimWidth) continue;
    for (let side = 0; side < 4; side++) {
      const next = backgroundNeighbour(pixel, side, width, count);
      if (next < 0 || state[next] === 3 || rim[next] !== 0 || data[next * 4 + 3] < 128) continue;
      if (backgroundIsSkin(data[next * 4], data[next * 4 + 1], data[next * 4 + 2])) continue;
      rim[next] = steps + 1;
      queue[tail++] = next;
    }
  }

  /* 5. The colour of every cleaned block. How close a block of the
     background is to a colour of the palette is measured against the
     distance from that colour to its nearest neighbour in the palette:
     0 is the colour itself, 0.5 to 0.6 is about half-way to the next
     one. A background that is four fifths one colour with blocks of
     another sprinkled over it sits at about 0.35, so the middle of the
     slider already makes it solid. */
  const spacing = new Map();
  const spacingOf = (entry) => {
    const key = entry.colourSetId + "|" + entry.tone;
    let value = spacing.get(key);
    if (value !== undefined) return value;
    const rgb = colourSetIdAndToneToRGB(entry.colourSetId, entry.tone);
    let nearest = Infinity;
    for (let index = 0; index < flatToneList.length; index++) {
      const other = flatToneList[index].rgb;
      const distance = Math.hypot(other[0] - rgb[0], other[1] - rgb[1], other[2] - rgb[2]);
      if (distance > 0 && distance < nearest) nearest = distance;
    }
    value = nearest === Infinity ? 0 : nearest;
    spacing.set(key, value);
    return value;
  };
  const tolerance = amount >= 100 ? Infinity : amount / 100;
  const mask = new Uint16Array(count);
  const numbers = new Map();
  let any = false;
  for (let pixel = 0; pixel < count; pixel++) {
    const background = state[pixel] === 3;
    if (!background && rim[pixel] === 0) continue;
    const i = pixel * 4;
    const closest = findClosestColourSetIdAndToneAndRGBTo([data[i], data[i + 1], data[i + 2]]);
    if (background && tolerance !== Infinity) {
      const rgb = colourSetIdAndToneToRGB(closest.colourSetId, closest.tone);
      const distance = Math.hypot(data[i] - rgb[0], data[i + 1] - rgb[1], data[i + 2] - rgb[2]);
      /* Between two colours: this block keeps its dithering. */
      if (distance > tolerance * spacingOf(closest)) continue;
    }
    const key = closest.colourSetId + "|" + closest.tone;
    let number = numbers.get(key);
    if (number === undefined) {
      backgroundEntries.push(closest);
      number = backgroundEntries.length;
      numbers.set(key, number);
    }
    mask[pixel] = number;
    any = true;
  }
  return any ? mask : null;
}

function cleanupClamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function cleanupDistance(data, i, j) {
  return Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) + Math.abs(data[i + 2] - data[j + 2]);
}

function cleanupMedianChannel(values, count) {
  values.length = count;
  values.sort((a, b) => a - b);
  return values[(count - 1) >> 1];
}

function cleanupDenoise(radius, strength, preserveEdges) {
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  const original = new Uint8ClampedArray(data);
  const rValues = [];
  const gValues = [];
  const bValues = [];
  const threshold = (strength / 100.0) * (22 + (100 - preserveEdges) * 0.6);
  if (threshold <= 0) return;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (original[i + 3] < 128) continue;
      if (cleanupProtectionMask && cleanupProtectionMask[y * width + x]) continue;
      let n = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const j = (ny * width + nx) * 4;
          if (original[j + 3] < 128) continue;
          rValues[n] = original[j];
          gValues[n] = original[j + 1];
          bValues[n] = original[j + 2];
          n++;
        }
      }
      if (n < 3) continue;
      const mr = cleanupMedianChannel(rValues, n);
      const mg = cleanupMedianChannel(gValues, n);
      const mb = cleanupMedianChannel(bValues, n);
      const dist = Math.abs(original[i] - mr) + Math.abs(original[i + 1] - mg) + Math.abs(original[i + 2] - mb);
      if (dist <= threshold) {
        data[i] = mr;
        data[i + 1] = mg;
        data[i + 2] = mb;
      }
    }
  }
}

function cleanupDespeckle(size) {
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  const original = new Uint8ClampedArray(data);
  const radius = size >= 2 ? 2 : 1;
  const threshold = 48;
  const rValues = [];
  const gValues = [];
  const bValues = [];

  const similar = (i, j) => cleanupDistance(original, i, j) <= threshold;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (original[i + 3] < 128) continue;
      if (cleanupProtectionMask && cleanupProtectionMask[y * width + x]) continue;

      // Do not eat one-pixel lines: if the pixel has matching neighbours on
      // both sides of an axis or diagonal, it is detail rather than an island.
      const left = x > 0 ? i - 4 : -1;
      const right = x + 1 < width ? i + 4 : -1;
      const up = y > 0 ? i - width * 4 : -1;
      const down = y + 1 < height ? i + width * 4 : -1;
      if ((left >= 0 && right >= 0 && similar(i, left) && similar(i, right)) ||
          (up >= 0 && down >= 0 && similar(i, up) && similar(i, down))) {
        continue;
      }
      if (x > 0 && y > 0 && x + 1 < width && y + 1 < height) {
        if (similar(i, i - width * 4 - 4) && similar(i, i + width * 4 + 4)) continue;
        if (similar(i, i - width * 4 + 4) && similar(i, i + width * 4 - 4)) continue;
      }

      let n = 0;
      let centerSupport = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const j = (ny * width + nx) * 4;
          if (original[j + 3] < 128) continue;
          rValues[n] = original[j];
          gValues[n] = original[j + 1];
          bValues[n] = original[j + 2];
          if (similar(i, j)) centerSupport++;
          n++;
        }
      }
      if (n < 5) continue;
      const mr = cleanupMedianChannel(rValues, n);
      const mg = cleanupMedianChannel(gValues, n);
      const mb = cleanupMedianChannel(bValues, n);
      const medianPixel = (y * width + x) * 4;
      const savedR = original[i];
      const savedG = original[i + 1];
      const savedB = original[i + 2];
      original[i] = mr;
      original[i + 1] = mg;
      original[i + 2] = mb;
      let medianSupport = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const j = (ny * width + nx) * 4;
          if (original[j + 3] < 128) continue;
          if (similar(i, j)) medianSupport++;
        }
      }
      original[i] = savedR;
      original[i + 1] = savedG;
      original[i + 2] = savedB;
      let protectDetail = false;
      if (optionValue_cleanup_islandsSmart) {
        const centerLuminance = 0.299 * savedR + 0.587 * savedG + 0.114 * savedB;
        const medianLuminance = 0.299 * mr + 0.587 * mg + 0.114 * mb;
        protectDetail = Math.abs(centerLuminance - medianLuminance) > 70 || (centerLuminance > 215 && medianLuminance < 190);
      }
      if (!protectDetail && centerSupport <= size && medianSupport >= Math.max(6, Math.ceil(n * 0.55))) {
        data[medianPixel] = mr;
        data[medianPixel + 1] = mg;
        data[medianPixel + 2] = mb;
      }
    }
  }
}

function cleanupSimplifyColours(targetCount) {
  const target = Math.max(2, Math.round(targetCount));
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  const pixelCount = width * height;
  const histogramCount = new Uint32Array(32768);
  const histogramR = new Uint32Array(32768);
  const histogramG = new Uint32Array(32768);
  const histogramB = new Uint32Array(32768);
  const binOf = new Uint16Array(pixelCount);

  for (let pixel = 0; pixel < pixelCount; pixel++) {
    const i = pixel * 4;
    if (data[i + 3] < 128) {
      binOf[pixel] = 65535;
      continue;
    }
    const bin = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    binOf[pixel] = bin;
    histogramCount[bin]++;
    histogramR[bin] += data[i];
    histogramG[bin] += data[i + 1];
    histogramB[bin] += data[i + 2];
  }

  const bins = [];
  for (let bin = 0; bin < 32768; bin++) {
    if (histogramCount[bin] === 0) continue;
    bins.push({
      bin,
      count: histogramCount[bin],
      rSum: histogramR[bin],
      gSum: histogramG[bin],
      bSum: histogramB[bin],
    });
  }
  if (bins.length <= target) return;

  let boxes = [bins];
  while (boxes.length < target) {
    let bestIndex = -1;
    let bestChannel = 0;
    let bestScore = -1;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.length < 2) continue;
      let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
      let count = 0;
      for (const item of box) {
        const r = (item.bin >> 10) * 8 + 4;
        const g = ((item.bin >> 5) & 31) * 8 + 4;
        const b = (item.bin & 31) * 8 + 4;
        minR = Math.min(minR, r); maxR = Math.max(maxR, r);
        minG = Math.min(minG, g); maxG = Math.max(maxG, g);
        minB = Math.min(minB, b); maxB = Math.max(maxB, b);
        count += item.count;
      }
      const ranges = [maxR - minR, maxG - minG, maxB - minB];
      const channel = ranges[0] >= ranges[1] && ranges[0] >= ranges[2] ? 0 : ranges[1] >= ranges[2] ? 1 : 2;
      const score = ranges[channel] * Math.log2(count + 2);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = i;
        bestChannel = channel;
      }
    }
    if (bestIndex < 0 || bestScore <= 0) break;

    const box = boxes[bestIndex];
    const sortKey = bestChannel === 0 ? "rSum" : bestChannel === 1 ? "gSum" : "bSum";
    box.sort((a, b) => a[sortKey] / a.count - b[sortKey] / b.count);
    let total = 0;
    for (const item of box) total += item.count;
    let accumulated = 0;
    let split = 0;
    for (let i = 0; i < box.length - 1; i++) {
      accumulated += box[i].count;
      if (accumulated >= total / 2) {
        split = i + 1;
        break;
      }
    }
    if (split <= 0) split = Math.ceil(box.length / 2);
    if (split >= box.length) split = box.length - 1;
    boxes.splice(bestIndex, 1, box.slice(0, split), box.slice(split));
  }

  const mapR = new Uint8Array(32768);
  const mapG = new Uint8Array(32768);
  const mapB = new Uint8Array(32768);
  for (const box of boxes) {
    let count = 0, sumR = 0, sumG = 0, sumB = 0;
    for (const item of box) {
      count += item.count;
      sumR += item.rSum;
      sumG += item.gSum;
      sumB += item.bSum;
    }
    if (!count) continue;
    const r = Math.round(sumR / count);
    const g = Math.round(sumG / count);
    const b = Math.round(sumB / count);
    for (const item of box) {
      mapR[item.bin] = r;
      mapG[item.bin] = g;
      mapB[item.bin] = b;
    }
  }

  for (let pixel = 0; pixel < pixelCount; pixel++) {
    const bin = binOf[pixel];
    if (bin === 65535) continue;
    if (cleanupProtectionMask && cleanupProtectionMask[pixel]) continue;
    const i = pixel * 4;
    data[i] = mapR[bin];
    data[i + 1] = mapG[bin];
    data[i + 2] = mapB[bin];
  }
}

function cleanupSimplifyColoursPerceptual(targetCount) {
  const target = Math.max(2, Math.round(targetCount));
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  const pixelCount = width * height;
  const histogramCount = new Uint32Array(32768);
  const histogramR = new Uint32Array(32768);
  const histogramG = new Uint32Array(32768);
  const histogramB = new Uint32Array(32768);
  const binOf = new Uint16Array(pixelCount);
  let opaqueCount = 0;

  for (let pixel = 0; pixel < pixelCount; pixel++) {
    const i = pixel * 4;
    if (data[i + 3] < 128) {
      binOf[pixel] = 65535;
      continue;
    }
    const bin = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    binOf[pixel] = bin;
    histogramCount[bin]++;
    histogramR[bin] += data[i];
    histogramG[bin] += data[i + 1];
    histogramB[bin] += data[i + 2];
    opaqueCount++;
  }

  const bins = [];
  for (let bin = 0; bin < 32768; bin++) {
    if (histogramCount[bin] === 0) continue;
    const count = histogramCount[bin];
    const red = histogramR[bin] / count;
    const green = histogramG[bin] / count;
    const blue = histogramB[bin] / count;
    const lab = rgb2lab50([red, green, blue]);
    bins.push({ bin, count, rSum: histogramR[bin], gSum: histogramG[bin], bSum: histogramB[bin], lab });
  }
  if (bins.length <= target) return;

  // Keep small but saturated accents (eyes, sparks, tiny details) instead of
  // letting a large flat box absorb them.
  const accentCandidates = bins
    .filter((item) => item.count <= Math.max(2, opaqueCount * 0.0025) && Math.hypot(item.lab[1], item.lab[2]) >= 18)
    .sort(
      (a, b) =>
        Math.hypot(b.lab[1], b.lab[2]) * Math.log2(b.count + 2) -
        Math.hypot(a.lab[1], a.lab[2]) * Math.log2(a.count + 2)
    );
  const accentBudget = Math.max(1, Math.round(target * 0.15));
  const accents = [];
  for (const candidate of accentCandidates) {
    if (accents.length >= accentBudget) break;
    if (
      accents.every(
        (accent) =>
          Math.abs(accent.lab[0] - candidate.lab[0]) +
            Math.abs(accent.lab[1] - candidate.lab[1]) +
            Math.abs(accent.lab[2] - candidate.lab[2]) >
          24
      )
    ) {
      accents.push(candidate);
    }
  }
  const accentBins = new Set(accents.map((accent) => accent.bin));
  const normalBins = bins.filter((item) => !accentBins.has(item.bin));
  let boxes = normalBins.length ? [normalBins] : [];
  const normalTarget = Math.max(1, target - accents.length);

  while (boxes.length < normalTarget) {
    let bestIndex = -1;
    let bestChannel = 0;
    let bestScore = -1;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.length < 2) continue;
      let minL = 100, maxL = 0, minA = 0, maxA = 0, minB = 0, maxB = 0;
      let count = 0;
      for (const item of box) {
        minL = Math.min(minL, item.lab[0]); maxL = Math.max(maxL, item.lab[0]);
        minA = Math.min(minA, item.lab[1]); maxA = Math.max(maxA, item.lab[1]);
        minB = Math.min(minB, item.lab[2]); maxB = Math.max(maxB, item.lab[2]);
        count += item.count;
      }
      const ranges = [maxL - minL, maxA - minA, maxB - minB];
      const channel = ranges[0] >= ranges[1] && ranges[0] >= ranges[2] ? 0 : ranges[1] >= ranges[2] ? 1 : 2;
      const score = ranges[channel] * Math.log2(count + 2);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = i;
        bestChannel = channel;
      }
    }
    if (bestIndex < 0 || bestScore <= 0) break;

    const box = boxes[bestIndex];
    box.sort((a, b) => a.lab[bestChannel] - b.lab[bestChannel]);
    let total = 0;
    for (const item of box) total += item.count;
    let accumulated = 0;
    let split = 0;
    for (let i = 0; i < box.length - 1; i++) {
      accumulated += box[i].count;
      if (accumulated >= total / 2) {
        split = i + 1;
        break;
      }
    }
    if (split <= 0) split = Math.ceil(box.length / 2);
    if (split >= box.length) split = box.length - 1;
    boxes.splice(bestIndex, 1, box.slice(0, split), box.slice(split));
  }

  const mapR = new Uint8Array(32768);
  const mapG = new Uint8Array(32768);
  const mapB = new Uint8Array(32768);
  for (const box of boxes) {
    let count = 0, sumR = 0, sumG = 0, sumB = 0;
    for (const item of box) {
      count += item.count;
      sumR += item.rSum;
      sumG += item.gSum;
      sumB += item.bSum;
    }
    if (!count) continue;
    const r = Math.round(sumR / count);
    const g = Math.round(sumG / count);
    const b = Math.round(sumB / count);
    for (const item of box) {
      mapR[item.bin] = r;
      mapG[item.bin] = g;
      mapB[item.bin] = b;
    }
  }
  for (const accent of accents) {
    const r = Math.round(accent.rSum / accent.count);
    const g = Math.round(accent.gSum / accent.count);
    const b = Math.round(accent.bSum / accent.count);
    mapR[accent.bin] = r;
    mapG[accent.bin] = g;
    mapB[accent.bin] = b;
  }

  for (let pixel = 0; pixel < pixelCount; pixel++) {
    const bin = binOf[pixel];
    if (bin === 65535) continue;
    if (cleanupProtectionMask && cleanupProtectionMask[pixel]) continue;
    const i = pixel * 4;
    data[i] = mapR[bin];
    data[i + 1] = mapG[bin];
    data[i + 2] = mapB[bin];
  }
}

function cleanupBuildEdgeMask() {
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  const mask = new Uint8Array(width * height);
  const threshold = 20 + (100 - optionValue_cleanup_edges) * 0.35;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = y * width + x;
      const i = pixel * 4;
      if (data[i + 3] < 128) continue;
      let diff = 0;
      const left = x > 0 ? i - 4 : -1;
      const right = x + 1 < width ? i + 4 : -1;
      const up = y > 0 ? i - width * 4 : -1;
      const down = y + 1 < height ? i + width * 4 : -1;
      for (const j of [left, right, up, down]) {
        if (j < 0 || data[j + 3] < 128) continue;
        diff = Math.max(
          diff,
          Math.abs(data[i] - data[j]),
          Math.abs(data[i + 1] - data[j + 1]),
          Math.abs(data[i + 2] - data[j + 2])
        );
      }
      let luminanceSum = 0;
      let luminanceSquares = 0;
      let luminanceCount = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const j = (ny * width + nx) * 4;
          if (data[j + 3] < 128) continue;
          const luminance = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
          luminanceSum += luminance;
          luminanceSquares += luminance * luminance;
          luminanceCount++;
        }
      }
      let localVariance = 0;
      if (luminanceCount > 0) {
        const mean = luminanceSum / luminanceCount;
        localVariance = luminanceSquares / luminanceCount - mean * mean;
      }
      const varianceLimit = Math.max(250, 1500 - optionValue_cleanup_edges * 12);
      if (diff >= threshold || localVariance >= varianceLimit) mask[pixel] = 1;
    }
  }
  return mask;
}

function buildSerpentineEdgeMask() {
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  const mask = new Uint8Array(width * height);
  const threshold = 56;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = y * width + x;
      const i = pixel * 4;
      if (data[i + 3] < 128) continue;
      let diff = 0;
      const left = x > 0 ? i - 4 : -1;
      const right = x + 1 < width ? i + 4 : -1;
      const up = y > 0 ? i - width * 4 : -1;
      const down = y + 1 < height ? i + width * 4 : -1;
      for (const j of [left, right, up, down]) {
        if (j < 0 || data[j + 3] < 128) continue;
        diff = Math.max(
          diff,
          Math.abs(data[i] - data[j]),
          Math.abs(data[i + 1] - data[j + 1]),
          Math.abs(data[i + 2] - data[j + 2])
        );
      }
      if (diff >= threshold) mask[pixel] = 1;
    }
  }
  return mask;
}

function diffuseSerpentineError(x, y, direction, quantError, matrix, strength, edgeMask) {
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  // Do not carry error away from strong edges; this keeps line art crisp.
  if (edgeMask[y * width + x]) return;
  for (let row = 0; row < matrix.length; row++) {
    const ny = y + row;
    if (ny >= height) continue;
    for (let column = 0; column < matrix[row].length; column++) {
      const weight = matrix[row][column];
      if (!weight) continue;
      const nx = x + (column - 2) * direction;
      if (nx < 0 || nx >= width) continue;
      const neighborPixel = ny * width + nx;
      if (edgeMask[neighborPixel]) continue;
      const neighborIndex = neighborPixel * 4;
      if (data[neighborIndex + 3] < 128) continue;
      data[neighborIndex] += quantError[0] * weight * strength;
      data[neighborIndex + 1] += quantError[1] * weight * strength;
      data[neighborIndex + 2] += quantError[2] * weight * strength;
    }
  }
}

function cleanupBilateral(radius, strength, preserveEdges) {
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  const original = new Uint8ClampedArray(data);
  const spatialDenominator = 2 * radius * radius;
  const colourSigma = 12 + (100 - preserveEdges) * 0.8;
  const colourDenominator = 2 * colourSigma * colourSigma;
  const blend = strength / 100.0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (original[i + 3] < 128) continue;
      if (cleanupProtectionMask && cleanupProtectionMask[y * width + x]) continue;
      let sumR = 0, sumG = 0, sumB = 0, weightSum = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const j = (ny * width + nx) * 4;
          if (original[j + 3] < 128) continue;
          const spatialDistance = dx * dx + dy * dy;
          const colourDistance = Math.abs(original[i] - original[j]) + Math.abs(original[i + 1] - original[j + 1]) + Math.abs(original[i + 2] - original[j + 2]);
          const weight = Math.exp(-spatialDistance / spatialDenominator - colourDistance / colourDenominator);
          sumR += original[j] * weight;
          sumG += original[j + 1] * weight;
          sumB += original[j + 2] * weight;
          weightSum += weight;
        }
      }
      if (weightSum === 0) continue;
      data[i] = Math.round(original[i] + (sumR / weightSum - original[i]) * blend);
      data[i + 1] = Math.round(original[i + 1] + (sumG / weightSum - original[i + 1]) * blend);
      data[i + 2] = Math.round(original[i + 2] + (sumB / weightSum - original[i + 2]) * blend);
    }
  }
}

function cleanupGuided(radius, strength, preserveEdges) {
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  const original = new Uint8ClampedArray(data);
  const eps = 40 + (100 - preserveEdges) * 15;
  const blend = strength / 100.0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (original[i + 3] < 128) continue;
      if (cleanupProtectionMask && cleanupProtectionMask[y * width + x]) continue;
      let sumR = 0, sumG = 0, sumB = 0;
      let sumR2 = 0, sumG2 = 0, sumB2 = 0;
      let n = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const j = (ny * width + nx) * 4;
          if (original[j + 3] < 128) continue;
          const r = original[j], g = original[j + 1], b = original[j + 2];
          sumR += r; sumG += g; sumB += b;
          sumR2 += r * r; sumG2 += g * g; sumB2 += b * b;
          n++;
        }
      }
      if (!n) continue;
      const meanR = sumR / n, meanG = sumG / n, meanB = sumB / n;
      const varR = sumR2 / n - meanR * meanR;
      const varG = sumG2 / n - meanG * meanG;
      const varB = sumB2 / n - meanB * meanB;
      const ar = varR / (varR + eps);
      const ag = varG / (varG + eps);
      const ab = varB / (varB + eps);
      const outR = ar * original[i] + (1 - ar) * meanR;
      const outG = ag * original[i + 1] + (1 - ag) * meanG;
      const outB = ab * original[i + 2] + (1 - ab) * meanB;
      data[i] = Math.round(original[i] + (outR - original[i]) * blend);
      data[i + 1] = Math.round(original[i + 1] + (outG - original[i + 1]) * blend);
      data[i + 2] = Math.round(original[i + 2] + (outB - original[i + 2]) * blend);
    }
  }
}

function cleanupApply() {
  if (!optionValue_cleanup_enabled) return null;
  const denoise = cleanupClamp(optionValue_cleanup_denoise, 0, 100);
  const preserveEdges = cleanupClamp(optionValue_cleanup_edges, 0, 100);
  if (denoise > 0) {
    const radius = denoise > 65 ? 2 : 1;
    if (optionValue_cleanup_denoiseMethod === "bilateral") cleanupBilateral(radius, denoise, preserveEdges);
    else if (optionValue_cleanup_denoiseMethod === "guided") cleanupGuided(radius, denoise, preserveEdges);
    else cleanupDenoise(radius, denoise, preserveEdges);
  }
  if (optionValue_cleanup_colours > 0) {
    if (optionValue_cleanup_coloursPerceptual) cleanupSimplifyColoursPerceptual(optionValue_cleanup_colours);
    else cleanupSimplifyColours(optionValue_cleanup_colours);
  }
  if (optionValue_cleanup_despeckle > 0) cleanupDespeckle(optionValue_cleanup_despeckle);
  if (optionValue_cleanup_adaptiveDither && optionValue_dithering !== DitherMethods.None.uniqueId) {
    return cleanupBuildEdgeMask();
  }
  return null;
}


function cleanupPaletteIslands(size) {
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(128 * 128);
  let changed = false;

  for (let mapY = 0; mapY < optionValue_mapSize_y; mapY++) {
    for (let mapX = 0; mapX < optionValue_mapSize_x; mapX++) {
      const baseX = mapX * 128;
      const baseY = mapY * 128;
      for (let localY = 0; localY < 128; localY++) {
        for (let localX = 0; localX < 128; localX++) {
          const gx = baseX + localX;
          const gy = baseY + localY;
          const start = gy * width + gx;
          if (visited[start]) continue;
          const startOffset = start * 4;
          if (data[startOffset + 3] < 128) continue;
          const key = (data[startOffset] << 16) | (data[startOffset + 1] << 8) | data[startOffset + 2];
          let head = 0;
          let tail = 0;
          let hasEdits = false;
          const boundary = new Map();
          queue[tail++] = start;
          visited[start] = 1;
          while (head < tail) {
            const pixel = queue[head++];
            const px = pixel % width;
            const py = (pixel - px) / width;
            if (pixelHasEdit(pixel)) hasEdits = true;
            const lx = px - baseX;
            const ly = py - baseY;
            for (let dy = -1; dy <= 1; dy++) {
              const ny = ly + dy;
              if (ny < 0 || ny >= 128) continue;
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = lx + dx;
                if (nx < 0 || nx >= 128) continue;
                const neighbor = (baseY + ny) * width + baseX + nx;
                const neighborOffset = neighbor * 4;
                if (data[neighborOffset + 3] < 128) continue;
                const neighborKey =
                  (data[neighborOffset] << 16) | (data[neighborOffset + 1] << 8) | data[neighborOffset + 2];
                if (neighborKey === key) {
                  if (!visited[neighbor]) {
                    visited[neighbor] = 1;
                    queue[tail++] = neighbor;
                  }
                } else if (boundary.has(neighborKey)) {
                  boundary.set(neighborKey, boundary.get(neighborKey) + 1);
                } else {
                  boundary.set(neighborKey, 1);
                }
              }
            }
          }
          if (!hasEdits && tail <= size && boundary.size > 0) {
            let replacementKey = 0;
            let replacementCount = -1;
            let boundaryTotal = 0;
            for (const [candidate, count] of boundary.entries()) {
              boundaryTotal += count;
              if (count > replacementCount) {
                replacementKey = candidate;
                replacementCount = count;
              }
            }
            const rr = (replacementKey >> 16) & 255;
            const gg = (replacementKey >> 8) & 255;
            const bb = replacementKey & 255;
            const cr = (key >> 16) & 255;
            const cg = (key >> 8) & 255;
            const cb = key & 255;
            const colourDistance = Math.abs(cr - rr) + Math.abs(cg - gg) + Math.abs(cb - bb);
            // Only remove low-contrast palette noise. High-contrast dots and
            // line details are intentional, not quantisation speckles.
            const contrastLimit = 60 + (100 - optionValue_cleanup_edges) * 0.7;
            if (replacementCount >= boundaryTotal * 0.65 && colourDistance <= contrastLimit) {
              for (let i = 0; i < tail; i++) {
                const offset = queue[i] * 4;
                data[offset] = rr;
                data[offset + 1] = gg;
                data[offset + 2] = bb;
              }
              changed = true;
            }
          }
        }
      }
    }
  }
  return changed;
}

function cleanupSmartPaletteIslands(size) {
  const data = canvasImageData.data;
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(128 * 128);
  let changed = false;

  for (let mapY = 0; mapY < optionValue_mapSize_y; mapY++) {
    for (let mapX = 0; mapX < optionValue_mapSize_x; mapX++) {
      const baseX = mapX * 128;
      const baseY = mapY * 128;
      for (let localY = 0; localY < 128; localY++) {
        for (let localX = 0; localX < 128; localX++) {
          const gx = baseX + localX;
          const gy = baseY + localY;
          const start = gy * width + gx;
          if (visited[start]) continue;
          const startOffset = start * 4;
          if (data[startOffset + 3] < 128) continue;
          const key = (data[startOffset] << 16) | (data[startOffset + 1] << 8) | data[startOffset + 2];
          let head = 0;
          let tail = 0;
          let hasEdits = false;
          let minX = localX;
          let maxX = localX;
          let minY = localY;
          let maxY = localY;
          let luminanceSum = 0;
          const boundary = new Map();
          queue[tail++] = start;
          visited[start] = 1;
          while (head < tail) {
            const pixel = queue[head++];
            const px = pixel % width;
            const py = (pixel - px) / width;
            if (pixelHasEdit(pixel)) hasEdits = true;
            luminanceSum +=
              0.299 * data[pixel * 4] + 0.587 * data[pixel * 4 + 1] + 0.114 * data[pixel * 4 + 2];
            const lx = px - baseX;
            const ly = py - baseY;
            if (lx < minX) minX = lx;
            if (lx > maxX) maxX = lx;
            if (ly < minY) minY = ly;
            if (ly > maxY) maxY = ly;
            for (let dy = -1; dy <= 1; dy++) {
              const ny = ly + dy;
              if (ny < 0 || ny >= 128) continue;
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = lx + dx;
                if (nx < 0 || nx >= 128) continue;
                const neighbor = (baseY + ny) * width + baseX + nx;
                const neighborOffset = neighbor * 4;
                if (data[neighborOffset + 3] < 128) continue;
                const neighborKey =
                  (data[neighborOffset] << 16) | (data[neighborOffset + 1] << 8) | data[neighborOffset + 2];
                if (neighborKey === key) {
                  if (!visited[neighbor]) {
                    visited[neighbor] = 1;
                    queue[tail++] = neighbor;
                  }
                } else if (boundary.has(neighborKey)) {
                  boundary.set(neighborKey, boundary.get(neighborKey) + 1);
                } else {
                  boundary.set(neighborKey, 1);
                }
              }
            }
          }
          if (hasEdits || tail > size || boundary.size === 0) continue;

          // Shape: only compact blobs are palette noise; thin lines and
          // diagonals have a low bounding-box fill ratio.
          const boxWidth = maxX - minX + 1;
          const boxHeight = maxY - minY + 1;
          if (tail / (boxWidth * boxHeight) < 0.34) continue;

          let replacementKey = 0;
          let replacementCount = -1;
          let boundaryTotal = 0;
          for (const [candidate, count] of boundary.entries()) {
            boundaryTotal += count;
            if (count > replacementCount) {
              replacementKey = candidate;
              replacementCount = count;
            }
          }
          // Connectivity: the replacement must surround the island on most
          // sides rather than being a single adjacent pixel.
          if (replacementCount < boundaryTotal * 0.7) continue;

          const rr = (replacementKey >> 16) & 255;
          const gg = (replacementKey >> 8) & 255;
          const bb = replacementKey & 255;
          const cr = (key >> 16) & 255;
          const cg = (key >> 8) & 255;
          const cb = key & 255;
          const colourDistance = Math.abs(cr - rr) + Math.abs(cg - gg) + Math.abs(cb - bb);
          const contrastLimit = 60 + (100 - optionValue_cleanup_edges) * 0.7;
          if (colourDistance > contrastLimit) continue;

          const islandLuminance = luminanceSum / tail;
          const replacementLuminance = 0.299 * rr + 0.587 * gg + 0.114 * bb;
          // Protect specular highlights, eyes and other deliberate accents.
          if (Math.abs(islandLuminance - replacementLuminance) > 70) continue;
          if (tail <= 2 && islandLuminance > 200) continue;

          for (let i = 0; i < tail; i++) {
            const offset = queue[i] * 4;
            data[offset] = rr;
            data[offset + 1] = gg;
            data[offset + 2] = bb;
          }
          changed = true;
        }
      }
    }
  }
  return changed;
}

function recomputeMaterialCounts() {
  // The render pass only counts materials in schematic mode, so the recount
  // has to follow the same rule or the panel would disagree with the pass.
  if (optionValue_modeNBTOrMapdat !== MapModes.SCHEMATIC_NBT.uniqueId) return;
  for (const row of maps) {
    for (const map of row) {
      for (const colourSetId of Object.keys(map.materials)) map.materials[colourSetId] = 0;
    }
  }
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (canvasImageData.data[i + 3] === 0) {
        if (selectedBlocks[alphaColorIdx] > -1) {
          const map = maps[Math.floor(y / 128)][Math.floor(x / 128)];
          map.materials[alphaColorIdx] = (map.materials[alphaColorIdx] || 0) + 1;
        }
        continue;
      }
      const colour = exactRGBToColourSetIdAndTone([
        canvasImageData.data[i],
        canvasImageData.data[i + 1],
        canvasImageData.data[i + 2],
      ]);
      if (!colour) continue;
      const map = maps[Math.floor(y / 128)][Math.floor(x / 128)];
      map.materials[colour.colourSetId] = (map.materials[colour.colourSetId] || 0) + 1;
    }
  }
}

/**
 * Counts how many support blocks are needed underneath a single pixel.
 *
 * The render pass and recomputeSupportBlockCounts() both use this, so the
 * materials panel and the exported schematic agree on the staircase.
 */
function supportBlockCountForPixel(i, indexA, closestColourSetIdAndTone, whichMap_x, whichMap_y, individualMap_y) {
  if (canvasImageData.data[indexA] === 0) return 0;
  // mapdat can skip support blocks
  if (optionValue_modeNBTOrMapdat !== MapModes.SCHEMATIC_NBT.uniqueId) return 0;
  let count = 0;
  switch (optionValue_whereSupportBlocks) {
    case WhereSupportBlocksModes.NONE.uniqueId: {
      break;
    }
    case WhereSupportBlocksModes.IMPORTANT.uniqueId: {
      if (isSupportBlockMandatoryForColourSetIdAndTone(closestColourSetIdAndTone)) {
        count += 1;
      }
      break;
    }
    case WhereSupportBlocksModes.ALL_OPTIMIZED.uniqueId: {
      // for AllOptimized and AllDoubleOptimized we need to know the block south's y-position / does it need support to be able to determine
      // whether a block needs support underneath; hence we do add support blocks '1-cycle behind' in the for-loop
      switch (individualMap_y) {
        case 0: {
          // we now know about the first block in the column which allows us to determine noobline support blocks
          if (
            // first under-support block
            closestColourSetIdAndTone.tone === "dark" ||
            (closestColourSetIdAndTone.tone === "normal" && isSupportBlockMandatoryForColourSetIdAndTone(closestColourSetIdAndTone))
          ) {
            count += 1;
          }
          if (
            // second under-support block
            closestColourSetIdAndTone.tone === "dark" &&
            isSupportBlockMandatoryForColourSetIdAndTone(closestColourSetIdAndTone)
          ) {
            count += 1;
          }
          break;
        }
        case 1: {
          // first block in column; special since noobline to the North
          const coloursBlock0_index = i - 4 * 128 * optionValue_mapSize_x; //exactRGBToColourSetIdAndTone
          const coloursBlock0 = exactRGBChannelsToColourSetIdAndTone(
            canvasImageData.data[coloursBlock0_index],
            canvasImageData.data[coloursBlock0_index + 1],
            canvasImageData.data[coloursBlock0_index + 2]
          );
          if (
            // first under-support block
            coloursBlock0.tone === "light" ||
            closestColourSetIdAndTone.tone === "dark" ||
            (closestColourSetIdAndTone.tone === "normal" && isSupportBlockMandatoryForColourSetIdAndTone(closestColourSetIdAndTone)) ||
            isSupportBlockMandatoryForColourSetIdAndTone(coloursBlock0)
          ) {
            count += 1;
          }
          if (
            // second under-support block
            closestColourSetIdAndTone.tone === "dark" &&
            isSupportBlockMandatoryForColourSetIdAndTone(closestColourSetIdAndTone)
          ) {
            count += 1;
          }
          break;
        }
        case 127: {
          // falls through
          // special case 127 also accounts for final block in column since we are 1-cycle behind in out for-loop; no lookahead.
          // falls through to default case to also account for block 126 as expected too
          const penultimateColoursBlock_index = i - 4 * 128 * optionValue_mapSize_x;
          const penultimateColoursBlock = exactRGBChannelsToColourSetIdAndTone(
            canvasImageData.data[penultimateColoursBlock_index],
            canvasImageData.data[penultimateColoursBlock_index + 1],
            canvasImageData.data[penultimateColoursBlock_index + 2]
          );
          if (
            // first under-support block
            closestColourSetIdAndTone.tone === "light" ||
            isSupportBlockMandatoryForColourSetIdAndTone(closestColourSetIdAndTone) ||
            (closestColourSetIdAndTone.tone === "normal" && isSupportBlockMandatoryForColourSetIdAndTone(penultimateColoursBlock))
          ) {
            count += 1;
          }
          if (
            // second under-support block
            closestColourSetIdAndTone.tone === "light" &&
            isSupportBlockMandatoryForColourSetIdAndTone(penultimateColoursBlock)
          ) {
            count += 1;
          }
        }
        // eslint-disable-next-line no-fallthrough
        default: {
          // average block in column
          const coloursBlock_north_index = i - 4 * 128 * optionValue_mapSize_x * 2;
          const coloursBlock_north = exactRGBChannelsToColourSetIdAndTone(
            canvasImageData.data[coloursBlock_north_index],
            canvasImageData.data[coloursBlock_north_index + 1],
            canvasImageData.data[coloursBlock_north_index + 2]
          );
          const coloursBlock_index = i - 4 * 128 * optionValue_mapSize_x;
          const coloursBlock = exactRGBChannelsToColourSetIdAndTone(
            canvasImageData.data[coloursBlock_index],
            canvasImageData.data[coloursBlock_index + 1],
            canvasImageData.data[coloursBlock_index + 2]
          );
          const coloursBlock_south = closestColourSetIdAndTone;
          if (
            // first under-support block
            coloursBlock.tone === "light" ||
            coloursBlock_south.tone === "dark" ||
            (coloursBlock_south.tone === "normal" && isSupportBlockMandatoryForColourSetIdAndTone(coloursBlock_south)) ||
            isSupportBlockMandatoryForColourSetIdAndTone(coloursBlock) ||
            (coloursBlock.tone === "normal" && isSupportBlockMandatoryForColourSetIdAndTone(coloursBlock_north))
          ) {
            count += 1;
          }
          if (
            // second under-support block
            (coloursBlock_south.tone === "dark" && isSupportBlockMandatoryForColourSetIdAndTone(coloursBlock_south)) ||
            (coloursBlock.tone === "light" && isSupportBlockMandatoryForColourSetIdAndTone(coloursBlock_north))
          ) {
            count += 1;
          }
          break;
        }
      }
      break;
    }
    case WhereSupportBlocksModes.ALL_DOUBLE_OPTIMIZED.uniqueId: {
      switch (individualMap_y) {
        case 0: {
          // noobline
          count += 1;
          if (closestColourSetIdAndTone.tone === "dark") {
            count += 1;
          }
          break;
        }
        case 127: {
          // falls through
          count += 1;
          if (closestColourSetIdAndTone.tone === "light") {
            count += 1;
          }
        }
        // eslint-disable-next-line no-fallthrough
        default: {
          count += 1;
          const coloursBlock_north_index = i - 4 * 128 * optionValue_mapSize_x;
          const coloursBlock_north = exactRGBChannelsToColourSetIdAndTone(
            canvasImageData.data[coloursBlock_north_index],
            canvasImageData.data[coloursBlock_north_index + 1],
            canvasImageData.data[coloursBlock_north_index + 2]
          );
          if (coloursBlock_north.tone === "light" || closestColourSetIdAndTone.tone === "dark") {
            count += 1;
          }
          break;
        }
      }
      break;
    }
    default: {
      break;
    }
  }
  return count;
}

/**
 * Recomputes the support-block counts from the finished pixel data.
 *
 * The island cleanup recolours pixels after the render pass has already
 * counted the staircase, so the counts have to be redone. Colours are
 * resolved the same way the export resolves them, through the exact
 * colour cache, so the materials list matches the built schematic.
 */
function recomputeSupportBlockCounts() {
  const width = optionValue_mapSize_x * 128;
  const height = optionValue_mapSize_y * 128;
  const isSchematic = optionValue_modeNBTOrMapdat === MapModes.SCHEMATIC_NBT.uniqueId;
  for (const row of maps) {
    for (const map of row) {
      map.supportBlockCount = isSchematic ? 128 : 0; // 128 is the noobline count
    }
  }
  if (!isSchematic) return;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const indexA = i + 3;
      if (canvasImageData.data[indexA] === 0) continue;
      const colour = exactRGBToColourSetIdAndTone([
        canvasImageData.data[i],
        canvasImageData.data[i + 1],
        canvasImageData.data[i + 2],
      ]);
      if (!colour) continue;
      if (selectedBlocks[colour.colourSetId] === undefined || selectedBlocks[colour.colourSetId] === "-1") continue;
      const whichMap_x = Math.floor(x / 128);
      const whichMap_y = Math.floor(y / 128);
      const individualMap_y = y % 128;
      maps[whichMap_y][whichMap_x].supportBlockCount += supportBlockCountForPixel(
        i,
        indexA,
        colour,
        whichMap_x,
        whichMap_y,
        individualMap_y
      );
    }
  }
}

function getMapartImageDataAndMaterials() {
  /* Preprocessing comes first: the cleanup, the masks and the dithering all
     see the fitted picture. */
  paletteFitApply();
  if (hasMaskEdits) sourceImageData = new Uint8ClampedArray(canvasImageData.data);
  cleanupProtectionMask = null;
  if (hasPixelEdits) {
    const width = optionValue_mapSize_x * 128;
    const height = optionValue_mapSize_y * 128;
    const pixelCount = width * height;
    for (let index = 0; index < pixelEditIndices.length; index++) {
      const pixel = pixelEditIndices[index];
      if (pixelEditKinds[pixel] !== 2) continue; // protect
      if (!cleanupProtectionMask) cleanupProtectionMask = new Uint8Array(pixelCount);
      cleanupProtectionMask[pixel] = 1;
    }
  }
  const edgeMask = cleanupApply();
  const backgroundMask = backgroundBuildMask();
  /* Точность квантования считается здесь: картинка уже очищена, но ещё не
     перекрашена дизерингом. */
  countExactPalettePixels();

  for (let y = 0; y < optionValue_mapSize_y; y++) {
    let mapsRowToAdd = [];
    for (let x = 0; x < optionValue_mapSize_x; x++) {
      let mapEntryToAdd = { materials: {}, supportBlockCount: 0 };
      colourSetsToUse.forEach((colourSet) => {
        mapEntryToAdd.materials[colourSet.colourSetId] = 0;
      });
      mapsRowToAdd.push(mapEntryToAdd);
    }
    maps.push(mapsRowToAdd);
  }

  if (colourSetsToUse.length === 0) {
    return;
  }

  if (optionValue_modeNBTOrMapdat === MapModes.SCHEMATIC_NBT.uniqueId) {
    maps.forEach((row) =>
      row.forEach((map) => {
        map.supportBlockCount = 128; // initialise with noobline count
      })
    );
  }

  let ditherMatrix;
  let divisor;
  const chosenDitherMethod =
    DitherMethods[Object.keys(DitherMethods).find((ditherMethodKey) => DitherMethods[ditherMethodKey].uniqueId === optionValue_dithering)];
  if (!chosenDitherMethod) {
    throw new Error("Unknown dithering method: " + String(optionValue_dithering));
  }
  const chosenDitherAlgorithm = chosenDitherMethod.algorithm;
  if (chosenDitherAlgorithm !== "none") {
    ditherMatrix = chosenDitherMethod.ditherMatrix;
  }
  if (chosenDitherAlgorithm === "orderedLuma") {
    /* Узор для дизеринга по яркости — матрица Байера, названная в методе. */
    const matrixName = chosenDitherMethod.lumaMatrix || "Bayer44";
    ditherMatrix = DitherMethods[matrixName] ? DitherMethods[matrixName].ditherMatrix : null;
  }
  /* Поле синего шума не зависит от палитры и считается один раз на воркер,
     но обращение к нему идёт на каждом пикселе — поэтому поле достаётся
     здесь, а не в цикле. */
  const blueNoiseField = chosenDitherAlgorithm === "blueNoise" ? getBlueNoiseField(chosenDitherMethod.blueNoiseSize || 32) : null;
  if (chosenDitherAlgorithm === "errorDiffusion") {
    divisor = chosenDitherMethod.ditherDivisor;
    ditherMatrix = ditherMatrix.map((row) => row.map((weight) => weight / divisor));
  }
  const multimapWidth = optionValue_mapSize_x * 128;
  const pixelCount = canvasImageData.data.length / 4;
  const isSerpentine = chosenDitherMethod.uniqueId === DitherMethods.FloydSteinbergEdge.uniqueId;
  const serpentineEdgeMask = isSerpentine ? buildSerpentineEdgeMask() : null;
  const ditherStrength = Math.max(0, optionValue_dithering_strength) / 100.0;
  const ditherStrengthMultiplier = ditherStrength;
  /* Поворот узора: угол в радианах и его косинус/синус считаются один раз
     на рендер. */
  const rotationDegrees = optionValue_dithering_rotation || 0;
  const rotationRadians = (rotationDegrees * Math.PI) / 180;
  const rotationCos = Math.cos(rotationRadians);
  const rotationSin = Math.sin(rotationRadians);
  // (pattern size + 1) * strength, the factor of the ordered dithering
  const ditherPatternLimit = (ditherMatrix ? ditherMatrix[0].length * ditherMatrix.length + 1 : 1) * ditherStrength;
  const ditheringPropagationRed = optionValue_dithering_propagation_red / 100.0;
  const ditheringPropagationGreen = optionValue_dithering_propagation_green / 100.0;
  const ditheringPropagationBlue = optionValue_dithering_propagation_blue / 100.0;
  let lastProgressPercent = -1;
  for (let order = 0; order < pixelCount; order++) {
    const row = Math.floor(order / multimapWidth);
    const columnInRow = order - row * multimapWidth;
    const multimap_x = isSerpentine && row % 2 === 1 ? multimapWidth - 1 - columnInRow : columnInRow;
    const multimap_y = row;
    const serpentineDirection = isSerpentine && row % 2 === 1 ? -1 : 1;
    const pixelIndex = multimap_y * multimapWidth + multimap_x;
    const i = pixelIndex * 4;
    const indexR = i;
    const indexG = i + 1;
    const indexB = i + 2;
    const indexA = i + 3;

    const whichMap_x = Math.floor(multimap_x / 128);
    const whichMap_y = Math.floor(multimap_y / 128);
    const individualMap_y = multimap_y % 128;
    if (columnInRow === 0) {
      const progress = multimap_y / (128 * optionValue_mapSize_y);
      const progressPercent = Math.floor(progress * 100);
      if (progressPercent !== lastProgressPercent) {
        postMessage({
          head: "PROGRESS_REPORT",
          body: progress,
          requestId: currentRequestId,
        });
        lastProgressPercent = progressPercent;
      }
    }

    let closestColourSetIdAndTone;
    const editKind = hasPixelEdits ? pixelEditKinds[pixelIndex] : 0;
    const editedIsMask = editKind === 1;
    const editedRGB = editKind === 3 ? [pixelEditRGB[pixelIndex * 3], pixelEditRGB[pixelIndex * 3 + 1], pixelEditRGB[pixelIndex * 3 + 2]] : null;
    if (editedIsMask) {
      // A mask pins the pixel to the closest single tone of its original
      // source colour, so it stays clean without overriding the source hue.
      const originalAlpha = sourceImageData ? sourceImageData[indexA] : canvasImageData.data[indexA];
      if (
        optionValue_modeNBTOrMapdat === MapModes.MAPDAT.uniqueId &&
        optionValue_transparency &&
        originalAlpha < optionValue_transparencyTolerance
      ) {
        canvasImageData.data[indexR] = 0;
        canvasImageData.data[indexG] = 0;
        canvasImageData.data[indexB] = 0;
        canvasImageData.data[indexA] = 0;
      } else {
        let alpha = originalAlpha;
        if (alpha !== 0 || selectedBlocks[alphaColorIdx] < 0) {
          alpha = 255;
        }
        canvasImageData.data[indexA] = alpha;
        const originalPixel = sourceImageData
          ? [sourceImageData[indexR], sourceImageData[indexG], sourceImageData[indexB]]
          : [canvasImageData.data[indexR], canvasImageData.data[indexG], canvasImageData.data[indexB]];
        closestColourSetIdAndTone = findClosestColourSetIdAndToneAndRGBTo(originalPixel);
        const closestColour = colourSetIdAndToneToRGB(closestColourSetIdAndTone.colourSetId, closestColourSetIdAndTone.tone);
        canvasImageData.data[indexR] = closestColour[0];
        canvasImageData.data[indexG] = closestColour[1];
        canvasImageData.data[indexB] = closestColour[2];
      }
    } else if (editedRGB) {
      // Manual editor pixels bypass dithering so the chosen tone stays exactly
      // where it was painted. The source image and surrounding dithering are
      // left untouched.
      canvasImageData.data[indexA] = 255;
      closestColourSetIdAndTone = findClosestColourSetIdAndToneAndRGBTo(editedRGB);
      const closestColour = colourSetIdAndToneToRGB(closestColourSetIdAndTone.colourSetId, closestColourSetIdAndTone.tone);
      canvasImageData.data[indexR] = closestColour[0];
      canvasImageData.data[indexG] = closestColour[1];
      canvasImageData.data[indexB] = closestColour[2];
    } else if (
      optionValue_modeNBTOrMapdat === MapModes.MAPDAT.uniqueId &&
      optionValue_transparency &&
      canvasImageData.data[indexA] < optionValue_transparencyTolerance
    ) {
      // we specially reserve 0,0,0,0 for transparent in mapdats
      canvasImageData.data[indexR] = 0;
      canvasImageData.data[indexG] = 0;
      canvasImageData.data[indexB] = 0;
      canvasImageData.data[indexA] = 0;
    } else {
      if (canvasImageData.data[indexA] !== 0 || selectedBlocks[alphaColorIdx] < 0) {
        canvasImageData.data[indexA] = 255; // full opacity
      }
      const oldPixel = [canvasImageData.data[indexR], canvasImageData.data[indexG], canvasImageData.data[indexB]];
      if (backgroundMask && backgroundMask[i / 4]) {
        /* A cleaned block of the background: the colour chosen for it
           beforehand, whatever error the neighbours have passed on, and
           no error of its own. */
        closestColourSetIdAndTone = backgroundEntries[backgroundMask[i / 4] - 1];
        const closestColour = colourSetIdAndToneToRGB(closestColourSetIdAndTone.colourSetId, closestColourSetIdAndTone.tone);
        canvasImageData.data[indexR] = closestColour[0];
        canvasImageData.data[indexG] = closestColour[1];
        canvasImageData.data[indexB] = closestColour[2];
      } else if (edgeMask && edgeMask[i / 4] && chosenDitherMethod.uniqueId !== DitherMethods.None.uniqueId) {
        closestColourSetIdAndTone = findClosestColourSetIdAndToneAndRGBTo(oldPixel);
        const closestColour = colourSetIdAndToneToRGB(closestColourSetIdAndTone.colourSetId, closestColourSetIdAndTone.tone);
        canvasImageData.data[indexR] = closestColour[0];
        canvasImageData.data[indexG] = closestColour[1];
        canvasImageData.data[indexB] = closestColour[2];
      } else {
      // The dithering algorithm is chosen once per render from the `algorithm`
      // field of the selected method, so adding a method to ditherMethods.json
      // is enough: there is no per-method switch to keep in sync here.
      if (chosenDitherAlgorithm === "none") {
          closestColourSetIdAndTone = findClosestColourSetIdAndToneAndRGBTo(oldPixel);
          const closestColour = colourSetIdAndToneToRGB(closestColourSetIdAndTone.colourSetId, closestColourSetIdAndTone.tone);
          canvasImageData.data[indexR] = closestColour[0];
          canvasImageData.data[indexG] = closestColour[1];
          canvasImageData.data[indexB] = closestColour[2];
      } else if (chosenDitherAlgorithm === "ordered") {
          // The threshold matrix is indexed in raster order: the first index is
          // the row (y), the second the column (x). Indexing it the other way
          // round transposes the pattern and destroys the Bayer cross.
          const ditherThreshold =
            rotationDegrees === 0
              ? ditherMatrix[multimap_y % ditherMatrix.length][multimap_x % ditherMatrix[0].length]
              : rotatedPatternThreshold(ditherMatrix, multimap_x, multimap_y, rotationCos, rotationSin);
          if (optionValue_improvedPatternDithering) {
            closestColourSetIdAndTone = findBestPatternImproved(
              oldPixel,
              ditherThreshold,
              ditherStrength,
              ditherMatrix[0].length * ditherMatrix.length
            );
          } else {
            const newPixels = findClosest2ColourSetIdAndToneAndRGBTo(oldPixel);
            // newPixels = [shortestDistance1, shortestDistance2, newPixel1, newPixel2]
            //
            // How much of the second colour is mixed in is decided by where the
            // pixel sits between the two candidate colours, which is
            // distanceToClosest / (distanceToClosest + distanceToSecond): 0 at
            // the closest colour, 1 at the second closest and 0.5 exactly in
            // between. Comparing that ratio with the raw threshold (1..N)
            // spreads the pattern evenly over the whole tone range.
            //
            // The previous comparison divided by the distance to the second
            // colour alone. That ratio exceeds 1 for every pixel which is
            // closer to the first colour, so the pattern was invisible
            // everywhere except in the darkest tones.
            // The colour method returns squared distances, so the square root
            // is taken to get a distance that is proportional to the actual
            // distance between the colours. Without it the ratio bends towards
            // the closest colour and the pattern disappears in the dark tones.
            //
            // How much of the second colour is mixed in is decided by where the
            // pixel sits between the two candidate colours, which is
            // distanceToClosest / (distanceToClosest + distanceToSecond): 0 at
            // the closest colour, 1 at the second closest and 0.5 exactly in
            // between. Comparing that ratio with the raw threshold (1..N)
            // spreads the pattern evenly over the whole tone range.
            //
            // The previous comparison divided by the distance to the second
            // colour alone. That ratio exceeds 1 for every pixel which is
            // closer to the first colour, so the pattern was invisible
            // everywhere except in the darkest tones.
            //
            // The colour method returns squared distances, so the square root
            // is taken to get a distance that is proportional to the actual
            // distance between the colours. Without it the ratio bends towards
            // the closest colour and the pattern disappears in the dark tones.
            //
            // The square roots are avoided: the comparison
            //   d1 / (d1 + d2) * K > T
            // is the same as
            //   d1 * (K - T) > T * d2
            // and both sides are positive, so it can be squared:
            //   d1^2 * (K - T)^2 > T^2 * d2^2
            // The squared distances are exactly what the colour method
            // returned, so the whole comparison works without a square root
            // and without a division.
            const limit = ditherPatternLimit - ditherThreshold;
            if (ditherStrength > 0 && limit > 0 && newPixels[0] * limit * limit > ditherThreshold * ditherThreshold * newPixels[1]) {
              closestColourSetIdAndTone = newPixels[3];
            } else {
              closestColourSetIdAndTone = newPixels[2];
            }
          }
          const closestColour = colourSetIdAndToneToRGB(closestColourSetIdAndTone.colourSetId, closestColourSetIdAndTone.tone);
          canvasImageData.data[indexR] = closestColour[0];
          canvasImageData.data[indexG] = closestColour[1];
          canvasImageData.data[indexB] = closestColour[2];
      } else if (chosenDitherAlgorithm === "blueNoise" || chosenDitherAlgorithm === "orderedLuma") {
          /* Дизеринг по яркости: тон выбирается по месту пикселя в лестнице
             яркости палитры, а порог решает, брать ли более светлый тон.
             Оттенок потом подбирается среди тонов той же яркости — поэтому
             цветного шума не появляется. */
          let lumaThreshold;
          if (chosenDitherAlgorithm === "blueNoise") {
            /* Поле синего шума: пороги разложены по плоскости без
               регулярной сетки. */
            lumaThreshold = blueNoiseField[(multimap_y % blueNoiseFieldSize) * blueNoiseFieldSize + (multimap_x % blueNoiseFieldSize)];
          } else {
            /* Порог из матрицы Байера, приведённый к (0, 1). */
            if (!ditherMatrix) {
              closestColourSetIdAndTone = findClosestColourSetIdAndToneAndRGBTo(oldPixel);
            } else {
              const rows = ditherMatrix.length;
              const cols = ditherMatrix[0].length;
              const patternValue =
                rotationDegrees === 0
                  ? ditherMatrix[multimap_y % rows][multimap_x % cols]
                  : rotatedPatternThreshold(ditherMatrix, multimap_x, multimap_y, rotationCos, rotationSin);
              lumaThreshold = patternValue / (rows * cols + 1);
            }
          }
          if (closestColourSetIdAndTone) {
            const closestColour = colourSetIdAndToneToRGB(closestColourSetIdAndTone.colourSetId, closestColourSetIdAndTone.tone);
            canvasImageData.data[indexR] = closestColour[0];
            canvasImageData.data[indexG] = closestColour[1];
            canvasImageData.data[indexB] = closestColour[2];
          } else {
            const lumaTone = selectLumaDitheredTone(oldPixel, lumaThreshold, ditherStrength);
            closestColourSetIdAndTone = lumaTone || findClosestColourSetIdAndToneAndRGBTo(oldPixel);
            const closestColour = colourSetIdAndToneToRGB(closestColourSetIdAndTone.colourSetId, closestColourSetIdAndTone.tone);
            canvasImageData.data[indexR] = closestColour[0];
            canvasImageData.data[indexG] = closestColour[1];
            canvasImageData.data[indexB] = closestColour[2];
          }
      } else if (chosenDitherAlgorithm === "errorDiffusion") {
          closestColourSetIdAndTone = findClosestColourSetIdAndToneAndRGBTo(oldPixel);
          const closestColour = colourSetIdAndToneToRGB(closestColourSetIdAndTone.colourSetId, closestColourSetIdAndTone.tone);
          canvasImageData.data[indexR] = closestColour[0];
          canvasImageData.data[indexG] = closestColour[1];
          canvasImageData.data[indexB] = closestColour[2];

          const quant_error = [
            ((oldPixel[0] - closestColour[0]) * ditheringPropagationRed) * ditherStrengthMultiplier,
            ((oldPixel[1] - closestColour[1]) * ditheringPropagationGreen) * ditherStrengthMultiplier,
            ((oldPixel[2] - closestColour[2]) * ditheringPropagationBlue) * ditherStrengthMultiplier
          ];

          if (isSerpentine) {
            diffuseSerpentineError(
              multimap_x,
              multimap_y,
              serpentineDirection,
              quant_error,
              ditherMatrix,
              ditherStrengthMultiplier,
              serpentineEdgeMask
            );
          } else {
          try {
            // ditherMatrix [0][0...2] should always be zero, and can thus be skipped
            if (multimap_x + 1 < multimapWidth) {
              // Make sure to not carry over error from one side to the other
              const weight = ditherMatrix[0][3]; // 1 right
              canvasImageData.data[i + 4] += quant_error[0] * weight;
              canvasImageData.data[i + 5] += quant_error[1] * weight;
              canvasImageData.data[i + 6] += quant_error[2] * weight;
              if (multimap_x + 2 < multimapWidth) {
                const weight = ditherMatrix[0][4]; // 2 right
                canvasImageData.data[i + 8] += quant_error[0] * weight;
                canvasImageData.data[i + 9] += quant_error[1] * weight;
                canvasImageData.data[i + 10] += quant_error[2] * weight;
              }
            }

            // First row below
            if (multimap_x > 0) {
              // Order reversed, to allow nesting of 'if' blocks
              const weight = ditherMatrix[1][1]; // 1 down, 1 left
              canvasImageData.data[i + multimapWidth * 4 - 4] += quant_error[0] * weight;
              canvasImageData.data[i + multimapWidth * 4 - 3] += quant_error[1] * weight;
              canvasImageData.data[i + multimapWidth * 4 - 2] += quant_error[2] * weight;
              if (multimap_x > 1) {
                const weight = ditherMatrix[1][0]; // 1 down, 2 left
                canvasImageData.data[i + multimapWidth * 4 - 8] += quant_error[0] * weight;
                canvasImageData.data[i + multimapWidth * 4 - 7] += quant_error[1] * weight;
                canvasImageData.data[i + multimapWidth * 4 - 6] += quant_error[2] * weight;
              }
            }
            let weight = ditherMatrix[1][2]; // 1 down
            canvasImageData.data[i + multimapWidth * 4 + 0] += quant_error[0] * weight;
            canvasImageData.data[i + multimapWidth * 4 + 1] += quant_error[1] * weight;
            canvasImageData.data[i + multimapWidth * 4 + 2] += quant_error[2] * weight;
            if (multimap_x + 1 < multimapWidth) {
              const weight = ditherMatrix[1][3]; // 1 down, 1 right
              canvasImageData.data[i + multimapWidth * 4 + 4] += quant_error[0] * weight;
              canvasImageData.data[i + multimapWidth * 4 + 5] += quant_error[1] * weight;
              canvasImageData.data[i + multimapWidth * 4 + 6] += quant_error[2] * weight;
              if (multimap_x + 2 < multimapWidth) {
                const weight = ditherMatrix[1][4]; // 1 down, 2 right
                canvasImageData.data[i + multimapWidth * 4 + 8] += quant_error[0] * weight;
                canvasImageData.data[i + multimapWidth * 4 + 9] += quant_error[1] * weight;
                canvasImageData.data[i + multimapWidth * 4 + 10] += quant_error[2] * weight;
              }
            }

            // Second row below
            if (multimap_x > 0) {
              const weight = ditherMatrix[2][1]; // 2 down, 1 left
              canvasImageData.data[i + multimapWidth * 8 - 4] += quant_error[0] * weight;
              canvasImageData.data[i + multimapWidth * 8 - 3] += quant_error[1] * weight;
              canvasImageData.data[i + multimapWidth * 8 - 2] += quant_error[2] * weight;
              if (multimap_x > 1) {
                const weight = ditherMatrix[2][0]; // 2 down, 2 left
                canvasImageData.data[i + multimapWidth * 8 - 8] += quant_error[0] * weight;
                canvasImageData.data[i + multimapWidth * 8 - 7] += quant_error[1] * weight;
                canvasImageData.data[i + multimapWidth * 8 - 6] += quant_error[2] * weight;
              }
            }
            weight = ditherMatrix[2][2]; // 2 down
            canvasImageData.data[i + multimapWidth * 8 + 0] += quant_error[0] * weight;
            canvasImageData.data[i + multimapWidth * 8 + 1] += quant_error[1] * weight;
            canvasImageData.data[i + multimapWidth * 8 + 2] += quant_error[2] * weight;
            if (multimap_x + 1 < multimapWidth) {
              const weight = ditherMatrix[2][3]; // 2 down, 1 right
              canvasImageData.data[i + multimapWidth * 8 + 4] += quant_error[0] * weight;
              canvasImageData.data[i + multimapWidth * 8 + 5] += quant_error[1] * weight;
              canvasImageData.data[i + multimapWidth * 8 + 6] += quant_error[2] * weight;
              if (multimap_x + 2 < multimapWidth) {
                const weight = ditherMatrix[2][4]; // 2 down, 2 right
                canvasImageData.data[i + multimapWidth * 8 + 8] += quant_error[0] * weight;
                canvasImageData.data[i + multimapWidth * 8 + 9] += quant_error[1] * weight;
                canvasImageData.data[i + multimapWidth * 8 + 10] += quant_error[2] * weight;
              }
            }
          } catch (e) {
            console.log(e); // ???
          }
          }
      } else {
        // An unknown algorithm must fail loudly: silently doing nothing would
        // leave the preview showing stale pixels.
        throw new Error("Unsupported dithering algorithm: " + String(chosenDitherAlgorithm));
      }
      }

      if (canvasImageData.data[indexA] !== 0) {
        if (optionValue_modeNBTOrMapdat === MapModes.SCHEMATIC_NBT.uniqueId) {
          maps[whichMap_y][whichMap_x].supportBlockCount += supportBlockCountForPixel(
            i,
            indexA,
            closestColourSetIdAndTone,
            whichMap_x,
            whichMap_y,
            individualMap_y
          );
          maps[whichMap_y][whichMap_x].materials[closestColourSetIdAndTone.colourSetId] += 1;
        }
      }
      if (canvasImageData.data[indexA] === 0 && selectedBlocks[alphaColorIdx] > -1) {
        maps[whichMap_y][whichMap_x].materials[alphaColorIdx] += 1;
      }
    }
  }

  if (optionValue_cleanup_enabled && optionValue_cleanup_despeckle > 0 && optionValue_cleanup_paletteIslands) {
    const islandsChanged = optionValue_cleanup_islandsSmart
      ? cleanupSmartPaletteIslands(optionValue_cleanup_despeckle)
      : cleanupPaletteIslands(optionValue_cleanup_despeckle);
    if (islandsChanged) {
      recomputeMaterialCounts();
      recomputeSupportBlockCounts();
    }
  }
}

onmessage = (e) => {
  const head = e.data.head;
  const body = e.data.body || {};
  // the request id travels with the message, the body is only used by older
  // callers that put it there
  const requestId = e.data.requestId !== undefined ? e.data.requestId : body.requestId;

  if (head === "INIT") {
    // The palette and the mode tables are sent once and then stay in the
    // worker. They are 359 kB in total and were cloned into every single
    // render message before.
    coloursJSON = body.coloursJSON;
    MapModes = body.MapModes;
    WhereSupportBlocksModes = body.WhereSupportBlocksModes;
    ColourMethods = body.ColourMethods;
    DitherMethods = body.DitherMethods;
    // The exact colour cache belongs to the palette, so a new palette means a
    // new cache.
    exactColourCache.clear();
    setupExactColourCache();
    nearestToneCache.clear();
    postMessage({
      head: "INIT_DONE",
      body: {},
      requestId: requestId,
    });
    return;
  }

  if (head !== "PIXELS") {
    throw new Error("Unknown worker message header: " + String(head));
  }

  try {
    renderPixels(body, requestId);
  } catch (error) {
    postMessage({
      head: "ERROR",
      body: {
        message: error && error.message ? error.message : String(error),
      },
      requestId: requestId,
    });
  }
};

function renderPixels(body, requestId) {
  // Older callers send the palette with every render message. The studio sends
  // it once with an INIT message, but the fallback keeps the worker usable on
  // its own.
  if (body.coloursJSON && body.coloursJSON !== coloursJSON) {
    coloursJSON = body.coloursJSON;
    MapModes = body.MapModes || MapModes;
    WhereSupportBlocksModes = body.WhereSupportBlocksModes || WhereSupportBlocksModes;
    ColourMethods = body.ColourMethods || ColourMethods;
    DitherMethods = body.DitherMethods || DitherMethods;
    exactColourCache.clear();
    setupExactColourCache();
    nearestToneCache.clear();
  }
  currentRequestId = requestId;
  canvasImageData = body.canvasImageData;
  selectedBlocks = body.selectedBlocks;
  disabledTones = body.disabledTones;
  optionValue_modeNBTOrMapdat = body.optionValue_modeNBTOrMapdat;
  optionValue_mapSize_x = body.optionValue_mapSize_x;
  optionValue_mapSize_y = body.optionValue_mapSize_y;
  optionValue_staircasing = body.optionValue_staircasing;
  optionValue_whereSupportBlocks = body.optionValue_whereSupportBlocks;
  optionValue_transparency = body.optionValue_transparency;
  optionValue_transparencyTolerance = body.optionValue_transparencyTolerance;
  optionValue_betterColour = body.optionValue_betterColour;
  chosenColourMethod =
    ColourMethods[Object.keys(ColourMethods).find((colourMethodKey) => ColourMethods[colourMethodKey].uniqueId === optionValue_betterColour)];
  setupColourMetricKind();
  optionValue_dithering = body.optionValue_dithering;
  optionValue_dithering_propagation_red = body.optionValue_dithering_propagation_red;
  optionValue_dithering_propagation_green = body.optionValue_dithering_propagation_green;
  optionValue_dithering_propagation_blue = body.optionValue_dithering_propagation_blue;
  optionValue_dithering_strength = body.optionValue_dithering_strength === undefined ? 100 : body.optionValue_dithering_strength;
  optionValue_improvedPatternDithering = body.optionValue_improvedPatternDithering === true;
  optionValue_patternPairMode = body.optionValue_patternPairMode === "reflect" ? "reflect" : "nearest";
  optionValue_cleanup_enabled = !!body.optionValue_cleanup_enabled;
  optionValue_cleanup_denoise = body.optionValue_cleanup_denoise || 0;
  optionValue_cleanup_denoiseMethod = body.optionValue_cleanup_denoiseMethod || "median";
  optionValue_cleanup_edges = body.optionValue_cleanup_edges === undefined ? 60 : body.optionValue_cleanup_edges;
  optionValue_cleanup_despeckle = body.optionValue_cleanup_despeckle || 0;
  optionValue_cleanup_paletteIslands = body.optionValue_cleanup_paletteIslands !== false;
  optionValue_cleanup_colours = body.optionValue_cleanup_colours || 0;
  optionValue_cleanup_coloursPerceptual = !!body.optionValue_cleanup_coloursPerceptual;
  optionValue_cleanup_islandsSmart = !!body.optionValue_cleanup_islandsSmart;
  optionValue_cleanup_adaptiveDither = body.optionValue_cleanup_adaptiveDither !== false;
  optionValue_paletteStrategy = body.optionValue_paletteStrategy || "all";
  optionValue_maxTones = body.optionValue_maxTones || 0;
  optionValue_dithering_rotation = body.optionValue_dithering_rotation || 0;
  optionValue_paletteFit_enabled = body.optionValue_paletteFit_enabled === true;
  optionValue_paletteFit_strength =
    body.optionValue_paletteFit_strength === undefined ? 100 : body.optionValue_paletteFit_strength;
  optionValue_paletteFit_smooth = body.optionValue_paletteFit_smooth || 0;
  optionValue_paletteFit_detail = body.optionValue_paletteFit_detail || 0;
  optionValue_dithering_background = body.optionValue_dithering_background || 0;
  optionValue_paletteFit_solid = body.optionValue_paletteFit_solid || 0;

  pixelEdits = body.pixelEdits || {};
  sourceImageData = null;

  // Reset everything that belongs to a single render. The maps array belongs to
  // one render and must not grow from one render to the next.
  maps = [];
  colourSetsToUse = [];

  setupColourSetsToUse();
  applyStyleColourLimit();
  setupSupportMandatoryCache();

  // The colour caches only depend on the tones that can be picked. They are
  // kept when only the dithering settings changed and thrown away when the
  // palette changed, which is what makes dragging a slider fast.
  const signature = toneSetSignature();
  if (signature !== flatToneSignature) {
    flatToneSignature = signature;
    buildFlatToneList();
    /* Лестница яркости строится из того же списка тонов, поэтому она
       меняется вместе с ним. */
    buildLumaLadder();
    /* The hull of the palette fit belongs to the tone set as well. */
    paletteFitModel = null;
    paletteFitLut = null;
    colourCache.clear();
    colourCache2.clear();
    colourCache2Improved.clear();
    colourCache2Reflect.clear();
  }

  setupPixelEdits(pixelEdits, optionValue_mapSize_x * 128 * optionValue_mapSize_y * 128);
  getMapartImageDataAndMaterials();
  postMessage(
    {
      head: "PIXELS_MATERIALS_CURRENTSELECTEDBLOCKS",
      body: {
        pixels: canvasImageData,
        maps: maps,
        currentSelectedBlocks: selectedBlocks,
        accuracy: paletteAccuracy,
      },
      requestId: requestId,
    },
    // The pixel buffer is handed over instead of being copied. The worker does
    // not use it after this message.
    [canvasImageData.data.buffer]
  );
}

};
