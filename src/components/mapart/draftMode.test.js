import MapPreview from "./mapPreview";
import { PERSISTED_OPTION_KEYS } from "./optionSchema";
import { SOURCE_PROPS, DISPLAY_PROPS } from "./renderProps";
import ColourMethods from "./json/colourMethods.json";
import DitherMethods from "./json/ditherMethods.json";

jest.mock("./workers/worker-builder", () => ({
  __esModule: true,
  default: class WorkerBuilderStub {
    postMessage() {}
    terminate() {}
    addEventListener() {}
    removeEventListener() {}
  },
}));

const slowProps = {
  optionValue_betterColour: ColourMethods.Ciede2000_Lab50.uniqueId,
  optionValue_dithering: 1,
  optionValue_cleanup_enabled: true,
  optionValue_paletteFit_enabled: true,
  optionValue_staircasing: 2,
};
const image = { data: new Uint8ClampedArray(4), width: 1, height: 1 };
const body = (props) => MapPreview.prototype.buildRenderBody.call({}, props, image);

test("draft mode swaps the slow passes for cheap ones and keeps the rest", () => {
  const draft = body({ ...slowProps, optionValue_draftMode: true });
  expect(draft.optionValue_betterColour).toBe(ColourMethods.Euclidian.uniqueId);
  expect(draft.optionValue_dithering).toBe(DitherMethods.None.uniqueId);
  expect(draft.optionValue_cleanup_enabled).toBe(false);
  expect(draft.optionValue_paletteFit_enabled).toBe(false);
  expect(draft.optionValue_staircasing).toBe(2);
});

test("with draft mode off the chosen settings go through untouched", () => {
  expect(body({ ...slowProps, optionValue_draftMode: false })).toMatchObject(slowProps);
});

test("draft mode is saved with the session and re-renders the map", () => {
  expect(PERSISTED_OPTION_KEYS).toContain("optionValue_draftMode");
  expect(SOURCE_PROPS).toContain("optionValue_draftMode");
  expect(DISPLAY_PROPS).toContain("optionValue_draftMode");
});
