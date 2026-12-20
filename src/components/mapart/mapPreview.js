import React, { Component, createRef } from "react";

import Tooltip from "../tooltip";
import WorkerBuilder from './workers/worker-builder';
import MapCanvasWorker from "./workers/mapCanvas";
import ResampleWorker from "./workers/resample";

import BackgroundColourModes from "./json/backgroundColourModes.json";
import ColourMethods from "./json/colourMethods.json";
import CropModes from "./json/cropModes.json";
import DitherMethods from "./json/ditherMethods.json";
import MapModes from "./json/mapModes.json";
import WhereSupportBlocksModes from "./json/whereSupportBlocksModes.json";

import IMG_GridOverlay from "../../images/gridOverlay.png";

import { detectPixelScale } from "./pixelPerfect";
import { drawCompareBefore, drawCompareCheckpoint, drawDownscaled } from "./compareView";
import {
  CHECKPOINT_LIMITS,
  addCheckpoint,
  checkpointBytes,
  clampViewScale,
  fitViewScale,
  formatViewScale,
  stepViewScale,
  wheelViewScale,
} from "./mapView";
import PaletteAccuracy from "./paletteAccuracy";
import { attachWheel, wheelValue } from "./wheelValue";
import { DISPLAY_PROPS, SOURCE_PROPS } from "./renderProps";
import { rotateMapTiles } from "./mapRotation";
import { peekKey, peekNeedsSource } from "./peek";

import "./mapPreview.css";

/* Finished peeks that are kept, so that holding the same eye again shows
   its picture at once. A peek of an 11x11 map is about 8 MB. */
const PEEK_CACHE_ENTRIES = 4;

const EDITOR_TOOLS = [
  ["paint", "PIXEL-EDITOR/TOOL-BRUSH", "Brush", "B"],
  ["erase", "PIXEL-EDITOR/TOOL-ERASER", "Eraser", "E"],
  ["pick", "PIXEL-EDITOR/TOOL-PICK", "Eyedropper", "I"],
  ["mask", "PIXEL-EDITOR/TOOL-MASK", "Mask", "M"],
  ["protect", "PIXEL-EDITOR/TOOL-PROTECT", "Protect", "P"],
  ["fill", "PIXEL-EDITOR/TOOL-FILL", "Fill", "F"],
  ["line", "PIXEL-EDITOR/TOOL-LINE", "Line", "L"],
  ["rect", "PIXEL-EDITOR/TOOL-RECT", "Rectangle", "U"],
  ["ellipse", "PIXEL-EDITOR/TOOL-ELLIPSE", "Ellipse", "O"],
  ["wand", "PIXEL-EDITOR/TOOL-WAND", "Magic wand", "W"],
  ["lasso", "PIXEL-EDITOR/TOOL-LASSO", "Lasso", "S"],
  ["select", "PIXEL-EDITOR/TOOL-SELECT", "Select", "R"],
  ["move", "PIXEL-EDITOR/TOOL-MOVE", "Move", "V"],
];

const EDITOR_TOOL_KEYS = {
  b: "paint",
  e: "erase",
  i: "pick",
  m: "mask",
  p: "protect",
  f: "fill",
  l: "line",
  u: "rect",
  o: "ellipse",
  w: "wand",
  s: "lasso",
  r: "select",
  v: "move",
};

const EDITOR_SHAPE_TOOLS = ["line", "rect", "ellipse"];

// Sliders. Dragging one of them changes the value many times per second, and
// every change used to start a full render of the map. These are throttled
// instead, so that the preview follows the slider without the interface
// stuttering.
const SLOW_PROPS = [
  "optionValue_dithering_strength",
  "optionValue_dithering_propagation_red",
  "optionValue_dithering_propagation_green",
  "optionValue_dithering_propagation_blue",
  "optionValue_cleanup_denoise",
  "optionValue_cleanup_edges",
  "optionValue_cleanup_despeckle",
  "optionValue_transparencyTolerance",
  "optionValue_cropImage_zoom",
  "optionValue_cropImage_percent_x",
  "optionValue_cropImage_percent_y",
  "preProcessingValue_brightness",
  "preProcessingValue_contrast",
  "preProcessingValue_saturation",
  "preProcessingValue_gamma",
  "optionValue_paletteFit_strength",
  "optionValue_paletteFit_solid",
  "optionValue_paletteFit_smooth",
  "optionValue_paletteFit_detail",
  "optionValue_dithering_background",
];

// Everything that is not a slider has to be answered immediately.
const FAST_PROPS = Array.from(new Set([...SOURCE_PROPS, ...DISPLAY_PROPS])).filter((prop) => !SLOW_PROPS.includes(prop));

// How long a slider may be dragged before the preview is recalculated.
const RENDER_THROTTLE_MS = 120;

const EDITOR_BRUSH_SIZES = [1, 2, 3, 5];

class MapPreview extends Component {
  state = {
    workerProgress: 0,
    detectedPixelScale: 1,
    editorEnabled: false,
    editorTool: "paint",
    editorColour: null,
    editorColours: [],
    editorHistoryDepth: 0,
    editorRedoDepth: 0,
    editorBrushSize: 1,
    editorShapeFilled: false,
    editorWandTolerance: 0,
    editorSelection: null,
    editorClipboardInfo: null,
    editorStatus: "",
    /* Whether the Before/after button is on: the picture chosen in
       compareTarget is shown over the map instead of the current result. */
    compareBefore: false,
    /* An eye next to a setting is held: { label, progress, ready, failed }. */
    peek: null,
    /* "original" (the picture before conversion) or the id of a checkpoint. */
    compareTarget: "original",
    /* Remembered pictures of the map, oldest first. */
    checkpoints: [],
    viewStatus: "",
    /* The map is zoomed so that the whole of it is visible. Any manual zoom
       turns this off. */
    viewFit: true,
    fitScale: 1,
    viewportMaxHeight: null,
    fullscreen: false,
  };

  mapCanvasWorker = new WorkerBuilder(MapCanvasWorker);
  // The Lanczos resize of a large photo takes a few hundred milliseconds and
  // is done in a worker, so the interface does not freeze while it runs.
  resampleWorker = new WorkerBuilder(ResampleWorker);

  constructor(props) {
    super(props);
    this.canvasRef_source = createRef(); // hidden source canvas that at all times contains the uploaded image
    this.canvasRef_display = createRef(); // display canvas that displays to the user, may be pixels, may be image
    this.canvasRef_editor = createRef(); // transient overlay for immediate brush feedback
    this.canvasRef_selection = createRef(); // rectangular selection outline
    this.canvasRef_compare = createRef(); // "before" picture shown over the map while comparing
    this.canvasRef_proxy = createRef(); // averaged copy of the map for a zoomed-out view
    this.proxyKey = "";
    this.sectionRef = createRef(); // the whole preview; this is what goes full screen
    this.viewportRef = createRef(); // scrolling box around the map
    this.checkpointCounter = 0;
    this.comparePressedAt = null;
    this.comparePressedWhileOn = false;
    this.pan = null;
    this.suppressCanvasClick = false;
    this.viewBeforeFullscreen = null;
    this.coordsRef = createRef();
    this.fileInputRef = createRef();
    this.editorUndo = [];
    this.editorRedo = [];
    this.editorMap = { ...(props.pixelEdits || {}) };
    this.strokeMap = null;
    this.strokeStartMap = null;
    this.strokeLast = null;
    this.strokeChanged = false;
    this.strokeTool = "paint";
    this.strokePointerId = null;
    this.selectionStartPoint = null;
    this.selectionPointerId = null;
    this.shapeStartPoint = null;
    this.shapePointerId = null;
    this.shapeStartMap = null;
    this.shapeMap = null;
    this.shapeChanged = false;
    this.shapeLastPoint = null;
    this.shapeShift = false;
    this.lassoPoints = null;
    this.lassoPointerId = null;
    this.moveStartPoint = null;
    this.movePointerId = null;
    this.moveStartSelection = null;
    this.moveStartMap = null;
    this.moveContent = null;
    this.moveDelta = { x: 0, y: 0 };
    this.editorClipboard = null;
    // The preview worker lives as long as this component. It used to be
    // thrown away and rebuilt for every change of a setting, which meant a new
    // thread, a new copy of the palette and an empty colour cache every time.
    this.renderPending = false;
    this.renderInFlight = false;
    this.renderRequestId = 0;
    this.renderStartedAt = 0;
    this.sourceDirty = false;
    this.displayDirty = false;
    this.refreshTimer = null;
    this.workerInitColoursJSON = null;
    this.resampleRequestId = 0;
    /* One waiting resize per channel: "main" is the map, "peek" the picture
       of an eye that is held (see startPeek). */
    this.pendingResamples = { main: null, peek: null };
    /* Peek: an eye next to a setting is held. See startPeek. */
    this.peekWorker = null;
    this.peekWorkerColoursJSON = null;
    this.peekJob = null;
    this.peekWanted = null;
    this.peekCache = new Map();
    this.peekRequestId = 0;
    this.mapCanvasWorker.onmessage = this.handleWorkerMessage;
    this.resampleWorker.onmessage = this.handleResampleMessage;
  }

  t(key, fallback) {
    const { getLocaleString } = this.props;
    const value = getLocaleString ? getLocaleString(key) : null;
    return value || fallback;
  }

  shouldCanvasUpdate_source(prevProps, newProps, prevState, newState) {
    // ugly but useful method to determine whether map canvas contents should be redrawn on component update
    return (
      newProps.uploadedImage !== null &&
      prevState.workerProgress === newState.workerProgress &&
      SOURCE_PROPS.some((prop) => prevProps[prop] !== newProps[prop])
    );
  }

  shouldCanvasUpdate_display(prevProps, newProps, prevState, newState) {
    // ugly but useful method to determine whether map canvas contents should be redrawn on component update
    return (
      newProps.uploadedImage !== null &&
      prevState.workerProgress === newState.workerProgress &&
      DISPLAY_PROPS.some((prop) => prevProps[prop] !== newProps[prop])
    );
  }

  // Whether only sliders changed. Those are throttled, everything else has to
  // be answered straight away.
  onlySlowPropsChanged(prevProps) {
    return !FAST_PROPS.some((prop) => prevProps[prop] !== this.props[prop]);
  }

  componentDidMount() {
    window.addEventListener("keydown", this.handleEditorKeyDown, true);
    window.addEventListener("keydown", this.handleViewKeyDown);
    window.addEventListener("resize", this.measureFit);
    document.addEventListener("fullscreenchange", this.handleFullscreenChange);
    document.addEventListener("webkitfullscreenchange", this.handleFullscreenChange);
    const canvas = this.canvasRef_display.current;
    if (canvas) {
      canvas.addEventListener("pointermove", this.handleEditorCoordinateMove);
      canvas.addEventListener("pointerleave", this.handleEditorCoordinateLeave);
    }
    /* The wheel listener is attached by hand: React subscribes to wheel as
       a passive event, and preventDefault would not stop the browser from
       zooming the whole page. */
    const viewport = this.viewportRef.current;
    if (viewport) viewport.addEventListener("wheel", this.handleViewWheel, { passive: false });
    if (typeof ResizeObserver !== "undefined" && this.sectionRef.current) {
      this.resizeObserver = new ResizeObserver(this.measureFit);
      this.resizeObserver.observe(this.sectionRef.current);
    }
    this.measureFit();
  }

  componentDidUpdate(prevProps, prevState) {
    if (
      prevProps.uploadedImage !== this.props.uploadedImage ||
      prevProps.optionValue_mapSize_x !== this.props.optionValue_mapSize_x ||
      prevProps.optionValue_mapSize_y !== this.props.optionValue_mapSize_y
    ) {
      this.resetEditorHistory();
      /* Новый размер — новая попытка: сообщение об ошибке можно показать снова. */
      this.canvasTooLargeReported = false;
      this.measureFit();
    }
    if (prevProps.uploadedImage !== this.props.uploadedImage && (this.state.checkpoints.length || this.state.compareBefore)) {
      /* Checkpoints of another picture have nothing to be compared with. */
      this.setState({ checkpoints: [], compareTarget: "original", compareBefore: false, viewStatus: "" });
    }
    if (prevState.editorEnabled !== this.state.editorEnabled || prevState.fullscreen !== this.state.fullscreen) {
      this.measureFit();
    }
    /* The zoomed-out copy is redrawn when its size or what it shows changes. */
    const proxy = this.canvasRef_proxy.current;
    const proxyKey = proxy
      ? `${proxy.width}x${proxy.height}|${this.state.compareBefore}|${this.state.compareTarget}|${this.isOverlayShown() && !this.state.compareBefore}`
      : "";
    if (proxyKey !== this.proxyKey) {
      this.proxyKey = proxyKey;
      this.drawViewProxy();
    }
    if (prevProps.pixelEdits !== this.props.pixelEdits) {
      this.editorMap = { ...(this.props.pixelEdits || {}) };
      this.drawEditorSelection();
    }
    if (prevState.editorEnabled !== this.state.editorEnabled) {
      this.drawEditorSelection();
    }
    const sourceChanged = this.shouldCanvasUpdate_source(prevProps, this.props, prevState, this.state);
    const displayChanged = this.shouldCanvasUpdate_display(prevProps, this.props, prevState, this.state);
    if (!sourceChanged && !displayChanged) return;
    if (sourceChanged) this.sourceDirty = true;
    if (displayChanged) this.displayDirty = true;
    this.scheduleRefresh(this.onlySlowPropsChanged(prevProps));
  }

  // A slider changes the value many times per second. Every change used to
  // start a full render of the map, which made the interface stutter. Slider
  // changes are throttled, everything else is rendered straight away.
  scheduleRefresh(slowOnly) {
    if (!slowOnly) {
      if (this.refreshTimer) {
        window.clearTimeout(this.refreshTimer);
        this.refreshTimer = null;
      }
      this.refreshCanvases();
      return;
    }
    if (this.refreshTimer) return; // a render is already scheduled
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      this.refreshCanvases();
    }, RENDER_THROTTLE_MS);
  }

  refreshCanvases() {
    if (this.sourceDirty) {
      this.sourceDirty = false;
      this.updateCanvas_source(); // draw uploaded image on source canvas
      return; // the dithered map is calculated once the source canvas is ready
    }
    if (this.displayDirty) {
      this.displayDirty = false;
      this.updateCanvas_display(); // draw pixelart of image on display canvas
    }
  }

  handleEditorKeyDown = (event) => {
    if (!this.state.editorEnabled || this.props.editorHotkeysEnabled === false) return;
    const target = event.target;
    if (target) {
      const tag = (target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable) return;
    }

    const key = (event.key || "").toLowerCase();
    // Use the physical letter key when a non-Latin layout is active, so
    // shortcuts keep working with Russian/other keyboard layouts.
    const shortcutKey = event.code && event.code.startsWith("Key") ? event.code.slice(3).toLowerCase() : key;
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier) {
      if (shortcutKey === "z") {
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) this.redoEditor();
        else this.undoEditor();
      } else if (shortcutKey === "y") {
        event.preventDefault();
        event.stopPropagation();
        this.redoEditor();
      } else if (shortcutKey === "c" && this.state.editorSelection) {
        event.preventDefault();
        event.stopPropagation();
        this.copyEditorSelection();
      } else if (shortcutKey === "v" && this.state.editorSelection && this.editorClipboard) {
        event.preventDefault();
        event.stopPropagation();
        this.pasteEditorSelection();
      }
      return;
    }
    if (event.altKey || event.repeat) return;

    if (key === "escape") {
      if (this.state.editorSelection) {
        event.preventDefault();
        this.clearEditorSelection();
      }
      return;
    }
    if ((key === "delete" || key === "backspace") && this.state.editorSelection) {
      event.preventDefault();
      event.stopPropagation();
      this.eraseEditorSelection();
      return;
    }
    const tool = EDITOR_TOOL_KEYS[shortcutKey];
    if (tool) {
      event.preventDefault();
      event.stopPropagation();
      this.setEditorTool(tool);
    }
  };

  handleEditorCoordinateMove = (event) => {
    if (!this.coordsRef.current) return;
    const point = this.getCanvasPixel(event);
    this.coordsRef.current.textContent = point ? `X: ${point.x} Y: ${point.y}` : "X: – Y: –";
  };

  handleEditorCoordinateLeave = () => {
    if (this.coordsRef.current) this.coordsRef.current.textContent = "X: – Y: –";
  };

  /* ---------------------------------------------------------------------
     Zoom of the map. Only the map changes size; the rest of the page does
     not, unlike with the zoom of the browser.
     --------------------------------------------------------------------- */
  getViewScale = () => {
    if (this.state.viewFit) return this.state.fitScale;
    return clampViewScale(this.props.optionValue_previewScale || 1);
  };

  /* Zoomed out, several blocks of the map share one pixel of the screen.
     Then a separate, properly averaged copy of the map is shown: see
     drawDownscaled. It is not needed while every block gets at least one
     pixel of the screen. */
  needsViewProxy = (viewScale) => !!this.props.uploadedImage && viewScale * (window.devicePixelRatio || 1) < 1;

  drawViewProxy = () => {
    const proxy = this.canvasRef_proxy.current;
    if (!proxy) return false;
    const compare = this.isOverlayShown() ? this.canvasRef_compare.current : null;
    const source = compare || this.canvasRef_display.current;
    return drawDownscaled(proxy.getContext("2d"), source, proxy.width, proxy.height, (width, height) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas;
    });
  };

  /* Works out the scale at which the whole map is visible. In the normal
     layout that is the space between the top of the map and the export bar
     at the bottom of the window; in full screen it is the whole map area. */
  measureFit = () => {
    const viewport = this.viewportRef.current;
    if (!viewport) return;
    const mapWidth = 128 * (this.props.optionValue_mapSize_x || 1);
    const mapHeight = 128 * (this.props.optionValue_mapSize_y || 1);
    let availableWidth = viewport.clientWidth;
    let availableHeight = viewport.clientHeight;
    let viewportMaxHeight = null;
    if (!this.state.fullscreen) {
      const windowHeight = window.innerHeight || 600;
      const exportBar = document.querySelector(".exportBar");
      const exportBarHeight =
        exportBar && window.getComputedStyle(exportBar).position === "sticky" ? exportBar.offsetHeight : 0;
      /* Room between the top of the map and the export bar, less the two
         lines under the map (resolution and progress). */
      const pageTop = viewport.getBoundingClientRect().top + (window.scrollY || 0);
      const belowTop = windowHeight - pageTop - exportBarHeight - 64;
      /* If the preview starts far down the page (a phone, one column),
         there is too little room below it and the window height is used:
         scrolled to the top of the window the map is visible as a whole. */
      availableHeight = belowTop >= 240 ? belowTop : Math.max(160, windowHeight - exportBarHeight - 16);
      /* The map area itself is never taller than that, so a zoomed-in map
         scrolls inside it and the page stays where it is. */
      viewportMaxHeight = availableHeight;
      const parent = viewport.parentElement;
      availableWidth = parent ? parent.clientWidth - 8 : availableWidth;
    }
    const fitScale = fitViewScale(mapWidth, mapHeight, availableWidth - 2, availableHeight - 2);
    if (fitScale !== this.state.fitScale || viewportMaxHeight !== this.state.viewportMaxHeight) {
      this.setState({ fitScale, viewportMaxHeight });
    }
  };

  /* Sets a scale by hand. The point of the map under `anchor` (the pointer;
     the middle of the visible area when not given) stays where it was. */
  setViewScale = (scale, anchor) => {
    const { onOptionChange_previewScale } = this.props;
    if (!onOptionChange_previewScale) return;
    const next = clampViewScale(scale);
    const viewport = this.viewportRef.current;
    const canvas = this.canvasRef_display.current;
    let kept = null;
    if (viewport && canvas) {
      const rect = canvas.getBoundingClientRect();
      const box = viewport.getBoundingClientRect();
      const x = anchor ? anchor.x : box.left + viewport.clientWidth / 2;
      const y = anchor ? anchor.y : box.top + viewport.clientHeight / 2;
      if (rect.width && rect.height) kept = { x, y, shareX: (x - rect.left) / rect.width, shareY: (y - rect.top) / rect.height };
    }
    onOptionChange_previewScale(next);
    this.setState({ viewFit: false }, () => {
      if (!kept) return;
      const rect = canvas.getBoundingClientRect();
      viewport.scrollLeft += rect.left + kept.shareX * rect.width - kept.x;
      viewport.scrollTop += rect.top + kept.shareY * rect.height - kept.y;
    });
  };

  handleViewWheel = (event) => {
    if (!(event.ctrlKey || event.metaKey)) return; // a plain wheel scrolls
    event.preventDefault();
    const current = this.getViewScale();
    const next = wheelViewScale(current, event.deltaY);
    if (next !== current) this.setViewScale(next, { x: event.clientX, y: event.clientY });
  };

  /* With the pixel editor off the map can be dragged with the mouse when
     it does not fit into its area. A click without a drag still opens the
     file dialog. */
  onViewPointerDown = (event) => {
    if (this.state.editorEnabled || event.button !== 0 || event.pointerType !== "mouse") return;
    const viewport = this.viewportRef.current;
    if (!viewport) return;
    if (viewport.scrollWidth <= viewport.clientWidth && viewport.scrollHeight <= viewport.clientHeight) return;
    this.pan = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: viewport.scrollLeft,
      top: viewport.scrollTop,
      moved: false,
    };
  };

  onViewPointerMove = (event) => {
    const pan = this.pan;
    const viewport = this.viewportRef.current;
    if (!pan || !viewport || pan.pointerId !== event.pointerId) return;
    const dx = event.clientX - pan.x;
    const dy = event.clientY - pan.y;
    if (!pan.moved) {
      if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      pan.moved = true;
      if (viewport.setPointerCapture) {
        try {
          viewport.setPointerCapture(event.pointerId);
        } catch (error) {
          /* the pointer is already gone */
        }
      }
    }
    viewport.scrollLeft = pan.left - dx;
    viewport.scrollTop = pan.top - dy;
  };

  onViewPointerEnd = (event) => {
    const pan = this.pan;
    if (!pan || pan.pointerId !== event.pointerId) return;
    this.pan = null;
    if (!pan.moved) return;
    /* The click that follows the drag must not open the file dialog. */
    this.suppressCanvasClick = true;
    window.setTimeout(() => {
      this.suppressCanvasClick = false;
    }, 0);
  };

  /* ---------------------------------------------------------------------
     Full screen: the preview takes the whole screen. If the browser does
     not allow real full screen, the preview still covers the whole window.
     --------------------------------------------------------------------- */
  getFullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement || null;

  enterFullscreen = () => {
    const section = this.sectionRef.current;
    if (!section || this.state.fullscreen) return;
    this.viewBeforeFullscreen = { viewFit: this.state.viewFit };
    const request = section.requestFullscreen || section.webkitRequestFullscreen;
    if (request) {
      try {
        const result = request.call(section);
        if (result && result.catch) result.catch(() => {});
      } catch (error) {
        /* not allowed: the preview fills the window instead */
      }
    }
    this.setState({ fullscreen: true, viewFit: true }, this.measureFit);
  };

  exitFullscreen = () => {
    if (!this.state.fullscreen) return;
    if (this.getFullscreenElement() === this.sectionRef.current) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) {
        try {
          const result = exit.call(document);
          if (result && result.catch) result.catch(() => {});
        } catch (error) {
          /* already left */
        }
      }
    }
    this.wasNativeFullscreen = false;
    const before = this.viewBeforeFullscreen || { viewFit: true };
    this.viewBeforeFullscreen = null;
    this.setState({ fullscreen: false, viewFit: before.viewFit }, this.measureFit);
  };

  toggleFullscreen = () => {
    if (this.state.fullscreen) this.exitFullscreen();
    else this.enterFullscreen();
  };

  handleFullscreenChange = () => {
    const isOurs = this.getFullscreenElement() === this.sectionRef.current;
    if (isOurs) {
      this.wasNativeFullscreen = true;
    } else if (this.wasNativeFullscreen && this.state.fullscreen) {
      /* Left with Esc or with the button of the browser. */
      this.exitFullscreen();
      return;
    }
    this.measureFit();
  };

  handleViewKeyDown = (event) => {
    if (event.key !== "Escape" || !this.state.fullscreen) return;
    /* Real full screen is closed by the browser itself. */
    if (this.getFullscreenElement() === this.sectionRef.current) return;
    this.exitFullscreen();
  };

  setEditorSelection = (editorSelection) => {
    this.setState({ editorSelection }, this.drawEditorSelection);
  };

  clearEditorSelection = () => {
    if (!this.state.editorSelection) return;
    this.setState({ editorSelection: null, editorStatus: "" }, this.drawEditorSelection);
  };

  drawEditorSelection = () => {
    const canvas = this.canvasRef_selection.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "rgba(96, 165, 250, 0.45)";
    for (const [index, value] of Object.entries(this.editorMap || {})) {
      if (value !== "protect") continue;
      const pixel = parseInt(index, 10);
      if (!Number.isInteger(pixel) || pixel < 0 || pixel >= canvas.width * canvas.height) continue;
      const x = pixel % canvas.width;
      const y = (pixel - x) / canvas.width;
      context.fillRect(x, y, 1, 1);
    }
    const selection = this.state.editorSelection;
    if (!selection) return;
    context.fillStyle = "rgba(123, 174, 127, 0.18)";
    if (selection.mask) {
      for (let row = 0; row < selection.height; row++) {
        for (let col = 0; col < selection.width; col++) {
          if (selection.mask[row * selection.width + col]) {
            context.fillRect(selection.x + col, selection.y + row, 1, 1);
          }
        }
      }
    } else {
      context.fillRect(selection.x, selection.y, selection.width, selection.height);
    }
    context.save();
    context.lineWidth = 1;
    context.strokeStyle = "rgba(0, 0, 0, 0.9)";
    context.strokeRect(selection.x + 0.5, selection.y + 0.5, Math.max(1, selection.width - 1), Math.max(1, selection.height - 1));
    context.setLineDash([2, 2]);
    context.strokeStyle = "#fff";
    context.strokeRect(selection.x + 0.5, selection.y + 0.5, Math.max(1, selection.width - 1), Math.max(1, selection.height - 1));
    context.restore();
  };

  getNormalizedSelection = (from, to) => {
    const canvas = this.canvasRef_display.current;
    if (!canvas) return null;
    const x0 = Math.max(0, Math.min(from.x, to.x));
    const y0 = Math.max(0, Math.min(from.y, to.y));
    const x1 = Math.min(canvas.width - 1, Math.max(from.x, to.x));
    const y1 = Math.min(canvas.height - 1, Math.max(from.y, to.y));
    return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  };

  selectMagicWand = (point) => {
    const canvas = this.canvasRef_display.current;
    if (!canvas) return;
    const width = canvas.width;
    const height = canvas.height;
    const data = canvas.getContext("2d").getImageData(0, 0, width, height).data;
    const startIndex = point.y * width + point.x;
    const startOffset = startIndex * 4;
    const target = [data[startOffset], data[startOffset + 1], data[startOffset + 2], data[startOffset + 3]];
    const tolerance = Math.max(0, this.state.editorWandTolerance || 0);
    const seen = new Uint8Array(width * height);
    const stack = [startIndex];
    const region = [];
    let minX = width, minY = height, maxX = 0, maxY = 0;
    while (stack.length) {
      const index = stack.pop();
      if (seen[index]) continue;
      seen[index] = 1;
      const offset = index * 4;
      if (
        Math.abs(data[offset] - target[0]) > tolerance ||
        Math.abs(data[offset + 1] - target[1]) > tolerance ||
        Math.abs(data[offset + 2] - target[2]) > tolerance ||
        Math.abs(data[offset + 3] - target[3]) > tolerance
      ) {
        continue;
      }
      const x = index % width;
      const y = (index - x) / width;
      region.push({ x, y });
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      if (x > 0) stack.push(index - 1);
      if (x + 1 < width) stack.push(index + 1);
      if (y > 0) stack.push(index - width);
      if (y + 1 < height) stack.push(index + width);
    }
    if (!region.length) return;
    const selectionWidth = maxX - minX + 1;
    const selectionHeight = maxY - minY + 1;
    const mask = new Uint8Array(selectionWidth * selectionHeight);
    for (const { x, y } of region) mask[(y - minY) * selectionWidth + (x - minX)] = 1;
    this.setEditorSelection({
      x: minX,
      y: minY,
      width: selectionWidth,
      height: selectionHeight,
      mask,
    });
  };

  drawLassoPreview = () => {
    const canvas = this.canvasRef_selection.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!this.lassoPoints || this.lassoPoints.length < 2) return;
    context.save();
    context.lineWidth = 1;
    context.strokeStyle = "rgba(0, 0, 0, 0.9)";
    context.beginPath();
    context.moveTo(this.lassoPoints[0].x + 0.5, this.lassoPoints[0].y + 0.5);
    for (let i = 1; i < this.lassoPoints.length; i++) {
      context.lineTo(this.lassoPoints[i].x + 0.5, this.lassoPoints[i].y + 0.5);
    }
    context.stroke();
    context.setLineDash([2, 2]);
    context.strokeStyle = "#fff";
    context.beginPath();
    context.moveTo(this.lassoPoints[0].x + 0.5, this.lassoPoints[0].y + 0.5);
    for (let i = 1; i < this.lassoPoints.length; i++) {
      context.lineTo(this.lassoPoints[i].x + 0.5, this.lassoPoints[i].y + 0.5);
    }
    context.stroke();
    context.restore();
  };

  lassoContains = (x, y) => {
    let inside = false;
    const points = this.lassoPoints;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const xi = points[i].x + 0.5, yi = points[i].y + 0.5;
      const xj = points[j].x + 0.5, yj = points[j].y + 0.5;
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };

  finishLasso = (event) => {
    if (this.lassoPointerId !== null && event && event.currentTarget.releasePointerCapture) {
      try {
        event.currentTarget.releasePointerCapture(this.lassoPointerId);
      } catch (error) {
        // Ignore an already-released pointer.
      }
    }
    const points = this.lassoPoints || [];
    let selection = null;
    if (points.length >= 3) {
      const minX = Math.max(0, Math.min(...points.map((p) => p.x)));
      const maxX = Math.min(this.canvasRef_display.current.width - 1, Math.max(...points.map((p) => p.x)));
      const minY = Math.max(0, Math.min(...points.map((p) => p.y)));
      const maxY = Math.min(this.canvasRef_display.current.height - 1, Math.max(...points.map((p) => p.y)));
      const width = maxX - minX + 1;
      const height = maxY - minY + 1;
      if (width > 0 && height > 0) {
        const mask = new Uint8Array(width * height);
        let hasPixels = false;
        for (let y = minY; y <= maxY; y++) {
          for (let x = minX; x <= maxX; x++) {
            if (this.lassoContains(x + 0.5, y + 0.5)) {
              mask[(y - minY) * width + (x - minX)] = 1;
              hasPixels = true;
            }
          }
        }
        if (hasPixels) selection = { x: minX, y: minY, width, height, mask };
      }
    }
    this.lassoPoints = null;
    this.lassoPointerId = null;
    this.setEditorSelection(selection);
  };

  copyEditorSelection = () => {
    const selection = this.state.editorSelection;
    const canvas = this.canvasRef_display.current;
    if (!selection || !canvas) return false;
    const data = canvas.getContext("2d").getImageData(selection.x, selection.y, selection.width, selection.height).data;
    const colours = new Array(selection.width * selection.height).fill(null);
    for (let i = 0; i < colours.length; i++) {
      if (selection.mask && !selection.mask[i]) continue;
      const offset = i * 4;
      if (data[offset + 3] < 128) continue;
      colours[i] = `#${data[offset].toString(16).padStart(2, "0")}${data[offset + 1].toString(16).padStart(2, "0")}${data[offset + 2]
        .toString(16)
        .padStart(2, "0")}`;
    }
    this.editorClipboard = {
      width: selection.width,
      height: selection.height,
      colours,
      mask: selection.mask ? selection.mask.slice() : null,
    };
    this.setState({
      editorClipboardInfo: { width: selection.width, height: selection.height },
      editorStatus: `${this.t("PIXEL-EDITOR/STATUS-COPIED", "Copied")} ${selection.width}×${selection.height}`,
    });
    return true;
  };

  pasteEditorSelection = () => {
    const clipboard = this.editorClipboard;
    const selection = this.state.editorSelection;
    const canvas = this.canvasRef_display.current;
    if (!clipboard || !selection || !canvas) return false;

    const nextMap = { ...this.editorMap };
    const maxWidth = Math.min(clipboard.width, canvas.width - selection.x);
    const maxHeight = Math.min(clipboard.height, canvas.height - selection.y);
    let changed = false;
    let pastedMask = null;
    if (clipboard.mask) pastedMask = new Uint8Array(maxWidth * maxHeight);
    for (let row = 0; row < maxHeight; row++) {
      for (let col = 0; col < maxWidth; col++) {
        const clipboardIndex = row * clipboard.width + col;
        if (clipboard.mask && !clipboard.mask[clipboardIndex]) continue;
        const index = (selection.y + row) * canvas.width + selection.x + col;
        const colour = clipboard.colours[clipboardIndex];
        if (pastedMask) pastedMask[row * maxWidth + col] = 1;
        if (colour) {
          if (nextMap[index] !== colour) {
            nextMap[index] = colour;
            changed = true;
          }
        } else if (nextMap[index] !== undefined) {
          delete nextMap[index];
          changed = true;
        }
      }
    }
    if (!changed) {
      this.setState({ editorStatus: this.t("PIXEL-EDITOR/STATUS-PASTE-NOCHANGE", "Paste made no changes") });
      return true;
    }
    this.commitEditorMap(nextMap, `${this.t("PIXEL-EDITOR/STATUS-PASTED", "Pasted")} ${maxWidth}×${maxHeight}`);
    this.setState(
      {
        editorSelection: {
          x: selection.x,
          y: selection.y,
          width: maxWidth,
          height: maxHeight,
          mask: pastedMask,
        },
      },
      this.drawEditorSelection
    );
    return true;
  };

  fillEditorSelection = () => {
    const selection = this.state.editorSelection;
    const colour = this.state.editorColour || this.state.editorColours[0];
    const canvas = this.canvasRef_display.current;
    if (!selection || !colour || !canvas) return;
    const nextMap = { ...this.editorMap };
    let changed = false;
    for (let row = 0; row < selection.height; row++) {
      for (let col = 0; col < selection.width; col++) {
        if (selection.mask && !selection.mask[row * selection.width + col]) continue;
        const sx = selection.x + col, sy = selection.y + row;
        if (sx < 0 || sy < 0 || sx >= canvas.width || sy >= canvas.height) continue;
        const index = sy * canvas.width + sx;
        if (nextMap[index] !== colour) {
          nextMap[index] = colour;
          changed = true;
        }
      }
    }
    if (changed) this.commitEditorMap(nextMap, `${this.t("PIXEL-EDITOR/STATUS-FILLED", "Filled")} ${selection.width}×${selection.height}`);
    else this.setState({ editorStatus: this.t("PIXEL-EDITOR/STATUS-SAME", "Colour already matches") });
  };

  eraseEditorSelection = () => {
    const selection = this.state.editorSelection;
    const canvas = this.canvasRef_display.current;
    if (!selection || !canvas) return;
    const nextMap = { ...this.editorMap };
    let changed = false;
    for (let row = 0; row < selection.height; row++) {
      for (let col = 0; col < selection.width; col++) {
        if (selection.mask && !selection.mask[row * selection.width + col]) continue;
        const sx = selection.x + col, sy = selection.y + row;
        if (sx < 0 || sy < 0 || sx >= canvas.width || sy >= canvas.height) continue;
        const index = sy * canvas.width + sx;
        if (nextMap[index] !== undefined) {
          delete nextMap[index];
          changed = true;
        }
      }
    }
    if (changed) this.commitEditorMap(nextMap, `${this.t("PIXEL-EDITOR/STATUS-CLEARED", "Cleared")} ${selection.width}×${selection.height}`);
    else this.setState({ editorStatus: this.t("PIXEL-EDITOR/STATUS-NO-EDITS", "No edits in selection") });
  };

  getSelectionContent = () => {
    const selection = this.state.editorSelection;
    const canvas = this.canvasRef_display.current;
    if (!selection || !canvas) return null;
    const data = canvas.getContext("2d").getImageData(selection.x, selection.y, selection.width, selection.height).data;
    const colours = new Array(selection.width * selection.height).fill(null);
    for (let i = 0; i < colours.length; i++) {
      if (selection.mask && !selection.mask[i]) continue;
      const offset = i * 4;
      if (data[offset + 3] < 128) continue;
      colours[i] = `#${data[offset].toString(16).padStart(2, "0")}${data[offset + 1].toString(16).padStart(2, "0")}${data[offset + 2]
        .toString(16)
        .padStart(2, "0")}`;
    }
    return {
      selection,
      colours,
      mask: selection.mask ? selection.mask.slice() : null,
      width: selection.width,
      height: selection.height,
    };
  };

  getSelectionBackgroundColour = (selection) => {
    const canvas = this.canvasRef_display.current;
    if (!selection || !canvas) return null;
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    const counts = new Map();
    const add = (x, y) => {
      if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
      const offset = (y * canvas.width + x) * 4;
      if (data[offset + 3] < 128) return;
      const colour = `#${data[offset].toString(16).padStart(2, "0")}${data[offset + 1].toString(16).padStart(2, "0")}${data[offset + 2]
        .toString(16)
        .padStart(2, "0")}`;
      counts.set(colour, (counts.get(colour) || 0) + 1);
    };
    const x0 = selection.x, y0 = selection.y;
    const x1 = selection.x + selection.width - 1, y1 = selection.y + selection.height - 1;
    for (let x = x0 - 1; x <= x1 + 1; x++) { add(x, y0 - 1); add(x, y1 + 1); }
    for (let y = y0; y <= y1; y++) { add(x0 - 1, y); add(x1 + 1, y); }
    let best = null, bestCount = -1;
    for (const [colour, count] of counts.entries()) {
      if (count > bestCount) { best = colour; bestCount = count; }
    }
    return best;
  };

  clearSelectionSource = (nextMap, selection, canvas, background) => {
    for (let row = 0; row < selection.height; row++) {
      for (let col = 0; col < selection.width; col++) {
        if (selection.mask && !selection.mask[row * selection.width + col]) continue;
        const index = (selection.y + row) * canvas.width + selection.x + col;
        if (background) nextMap[index] = background;
        else if (nextMap[index] !== undefined) delete nextMap[index];
      }
    }
  };

  transformEditorSelection = (kind) => {
    const content = this.getSelectionContent();
    if (!content) return;
    const canvas = this.canvasRef_display.current;
    const { selection, colours, mask, width, height } = content;
    const nextMap = { ...this.editorMap };
    // Replace the vacated area with the dominant colour just outside the
    // fragment, so a moved/transformed piece does not leave the source image
    // visible underneath it.
    const background = this.getSelectionBackgroundColour(selection);
    this.clearSelectionSource(nextMap, selection, canvas, background);

    let newWidth = width;
    let newHeight = height;
    if (kind === "rotate") {
      newWidth = height;
      newHeight = width;
    }
    const anchorX = Math.max(0, Math.min(canvas.width - Math.max(1, newWidth), selection.x + Math.floor((width - newWidth) / 2)));
    const anchorY = Math.max(0, Math.min(canvas.height - Math.max(1, newHeight), selection.y + Math.floor((height - newHeight) / 2)));
    const newMask = mask ? new Uint8Array(newWidth * newHeight) : null;

    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const sourceIndex = row * width + col;
        if (mask && !mask[sourceIndex]) continue;
        let destCol = col;
        let destRow = row;
        if (kind === "flip-h") destCol = width - 1 - col;
        else if (kind === "flip-v") destRow = height - 1 - row;
        else if (kind === "rotate") {
          destCol = height - 1 - row;
          destRow = col;
        }
        const destX = anchorX + destCol;
        const destY = anchorY + destRow;
        if (destX < 0 || destY < 0 || destX >= canvas.width || destY >= canvas.height) continue;
        if (newMask) newMask[destRow * newWidth + destCol] = 1;
        const destIndex = destY * canvas.width + destX;
        const colour = colours[sourceIndex];
        if (colour) nextMap[destIndex] = colour;
        else delete nextMap[destIndex];
      }
    }

    this.commitEditorMap(
      nextMap,
      this.t(
        kind === "rotate" ? "PIXEL-EDITOR/STATUS-ROTATED" : "PIXEL-EDITOR/STATUS-FLIPPED",
        kind === "rotate" ? "Selection rotated" : "Selection flipped"
      )
    );
    this.setState(
      {
        editorSelection: { x: anchorX, y: anchorY, width: newWidth, height: newHeight, mask: newMask },
      },
      this.drawEditorSelection
    );
  };

  beginMoveSelection = (point, event) => {
    const selection = this.state.editorSelection;
    if (!selection) return;
    const content = this.getSelectionContent();
    if (!content) return;
    this.moveStartPoint = { x: point.x, y: point.y };
    this.movePointerId = event.pointerId;
    this.moveStartSelection = {
      ...selection,
      mask: selection.mask ? selection.mask.slice() : null,
    };
    this.moveStartMap = { ...this.editorMap };
    this.moveContent = content;
    this.moveDelta = { x: 0, y: 0 };
    if (event.currentTarget.setPointerCapture) event.currentTarget.setPointerCapture(event.pointerId);
  };

  updateMoveSelection = (point) => {
    if (!this.moveStartPoint || !this.moveStartSelection) return;
    const canvas = this.canvasRef_display.current;
    const maxX = Math.max(0, canvas.width - this.moveStartSelection.width);
    const maxY = Math.max(0, canvas.height - this.moveStartSelection.height);
    const x = Math.max(0, Math.min(maxX, this.moveStartSelection.x + point.x - this.moveStartPoint.x));
    const y = Math.max(0, Math.min(maxY, this.moveStartSelection.y + point.y - this.moveStartPoint.y));
    this.moveDelta = { x: x - this.moveStartSelection.x, y: y - this.moveStartSelection.y };
    this.setEditorSelection({
      ...this.moveStartSelection,
      x,
      y,
      mask: this.moveStartSelection.mask ? this.moveStartSelection.mask.slice() : null,
    });
  };

  finishMoveSelection = (event) => {
    if (this.movePointerId !== null && event && event.currentTarget.releasePointerCapture) {
      try {
        event.currentTarget.releasePointerCapture(this.movePointerId);
      } catch (error) {
        // Ignore an already-released pointer.
      }
    }
    const dx = this.moveDelta.x;
    const dy = this.moveDelta.y;
    if ((dx !== 0 || dy !== 0) && this.moveContent && this.moveStartSelection && this.moveStartMap) {
      const canvas = this.canvasRef_display.current;
      const { width, height, colours, mask } = this.moveContent;
      const nextMap = { ...this.moveStartMap };
      const background = this.getSelectionBackgroundColour(this.moveStartSelection);
      this.clearSelectionSource(nextMap, this.moveStartSelection, canvas, background);
      const destX = this.moveStartSelection.x + dx;
      const destY = this.moveStartSelection.y + dy;
      for (let row = 0; row < height; row++) {
        for (let col = 0; col < width; col++) {
          const sourceIndex = row * width + col;
          if (mask && !mask[sourceIndex]) continue;
          const x = destX + col;
          const y = destY + row;
          if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) continue;
          const destIndex = y * canvas.width + x;
          const colour = colours[sourceIndex];
          if (colour) nextMap[destIndex] = colour;
          else delete nextMap[destIndex];
        }
      }
      this.commitEditorMap(nextMap, this.t("PIXEL-EDITOR/STATUS-MOVED", "Selection moved"));
      this.setState({
        editorSelection: {
          ...this.moveStartSelection,
          x: destX,
          y: destY,
          mask: this.moveStartSelection.mask ? this.moveStartSelection.mask.slice() : null,
        },
      }, this.drawEditorSelection);
    }
    this.moveStartPoint = null;
    this.movePointerId = null;
    this.moveStartSelection = null;
    this.moveStartMap = null;
    this.moveContent = null;
    this.moveDelta = { x: 0, y: 0 };
  };

  fillEditorAtPoint = (point) => {
    const colour = this.state.editorColour || this.state.editorColours[0];
    const canvas = this.canvasRef_display.current;
    if (!colour || !canvas) return;
    const width = canvas.width;
    const height = canvas.height;
    const context = canvas.getContext("2d");
    const imageData = context.getImageData(0, 0, width, height);
    const data = imageData.data;
    const startIndex = point.y * width + point.x;
    const startOffset = startIndex * 4;
    const target = [data[startOffset], data[startOffset + 1], data[startOffset + 2], data[startOffset + 3]];
    const seen = new Uint8Array(width * height);
    const stack = [startIndex];
    const nextMap = { ...this.editorMap };
    let changed = false;
    while (stack.length) {
      const index = stack.pop();
      if (seen[index]) continue;
      seen[index] = 1;
      const offset = index * 4;
      if (
        data[offset] !== target[0] ||
        data[offset + 1] !== target[1] ||
        data[offset + 2] !== target[2] ||
        data[offset + 3] !== target[3]
      ) {
        continue;
      }
      if (nextMap[index] !== colour) {
        nextMap[index] = colour;
        changed = true;
      }
      const x = index % width;
      const y = (index - x) / width;
      if (x > 0) stack.push(index - 1);
      if (x + 1 < width) stack.push(index + 1);
      if (y > 0) stack.push(index - width);
      if (y + 1 < height) stack.push(index + width);
    }
    if (changed) this.commitEditorMap(nextMap, this.t("PIXEL-EDITOR/STATUS-FILL-APPLIED", "Fill applied"));
    else this.setState({ editorStatus: this.t("PIXEL-EDITOR/STATUS-FILL-NOCHANGE", "Fill made no changes") });
  };

  commitEditorMap = (nextMap, editorStatus) => {
    this.editorUndo.push({ ...this.editorMap });
    if (this.editorUndo.length > 40) this.editorUndo.shift();
    this.editorRedo = [];
    this.editorMap = { ...nextMap };
    this.clearEditorOverlay();
    if (this.props.onPixelEditsChange) this.props.onPixelEditsChange({ ...nextMap });
    this.setState(
      {
        editorHistoryDepth: this.editorUndo.length,
        editorRedoDepth: 0,
        editorStatus,
      },
      this.drawEditorSelection
    );
  };

  closestSmoothColourTo(colourHex, props = this.props) {
    const { coloursJSON, selectedBlocks, disabledTones, optionValue_modeNBTOrMapdat, optionValue_staircasing } = props;
    const rgbGroups_input = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(colourHex);
    const colourRGB_input = [parseInt(rgbGroups_input[1], 16), parseInt(rgbGroups_input[2], 16), parseInt(rgbGroups_input[3], 16)];
    const mapMode = Object.values(MapModes).find((mode) => mode.uniqueId === optionValue_modeNBTOrMapdat);
    const staircaseMode = mapMode && Object.values(mapMode.staircaseModes).find((mode) => mode.uniqueId === optionValue_staircasing);
    const toneKeys = staircaseMode ? staircaseMode.toneKeys : [];
    let smallestDistance = 9999999;
    let colourRGB_return = null;
    for (const [colourSetId, colourSet] of Object.entries(coloursJSON)) {
      if (selectedBlocks[colourSetId] === "-1") continue;
      for (const toneKey of toneKeys) {
        if (disabledTones[colourSetId]?.has(toneKey)) continue;
        const colourRGB_colourSet = colourSet.tonesRGB[toneKey];
        const colourDistance =
          Math.pow(colourRGB_input[0] - colourRGB_colourSet[0], 2) +
          Math.pow(colourRGB_input[1] - colourRGB_colourSet[1], 2) +
          Math.pow(colourRGB_input[2] - colourRGB_colourSet[2], 2);
        if (colourDistance < smallestDistance) {
          smallestDistance = colourDistance;
          colourRGB_return = colourRGB_colourSet;
        }
      }
    }
    if (colourRGB_return === null) return colourHex.startsWith("#") ? colourHex : `#${colourHex}`;
    return `#${colourRGB_return.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  }

  getSourceRect(sourceWidth, sourceHeight, mapSizeX, mapSizeY, cropImage, zoom, percentX, percentY) {
    if (cropImage === CropModes.OFF.uniqueId) {
      return { x: 0, y: 0, width: sourceWidth, height: sourceHeight };
    }
    if (cropImage !== CropModes.CENTER.uniqueId && cropImage !== CropModes.MANUAL.uniqueId) {
      throw new Error("Unknown optionValue_cropImage");
    }
    let samplingWidth;
    let samplingHeight;
    let samplingOffsetX;
    let samplingOffsetY;
    if (sourceWidth * mapSizeY > sourceHeight * mapSizeX) {
      // image w/h greater than canvas w/h
      samplingWidth = Math.floor((10 * sourceHeight * mapSizeX) / (mapSizeY * zoom));
      // the 10 is because the input is from 10 to 50 in steps of 1; scale down by 10
      samplingHeight = Math.floor((10 * sourceHeight) / zoom);
    } else {
      // image w/h leq canvas w/h
      samplingWidth = Math.floor((10 * sourceWidth) / zoom);
      samplingHeight = Math.floor((10 * sourceWidth * mapSizeY) / (mapSizeX * zoom));
    }
    samplingWidth = Math.max(1, samplingWidth);
    samplingHeight = Math.max(1, samplingHeight);
    samplingOffsetX = Math.floor((percentX * (sourceWidth - samplingWidth)) / 100);
    samplingOffsetY = Math.floor((percentY * (sourceHeight - samplingHeight)) / 100);
    return {
      x: Math.max(0, samplingOffsetX),
      y: Math.max(0, samplingOffsetY),
      width: Math.min(samplingWidth, sourceWidth),
      height: Math.min(samplingHeight, sourceHeight),
    };
  }

  drawLanczosIntoSource(ctx_source, drawSource, cropRect, backgroundColour, filterValue, channel, done) {
    const targetWidth = ctx_source.canvas.width;
    const targetHeight = ctx_source.canvas.height;
    // A cheap high-quality pass down to at most 2x the target keeps Lanczos
    // affordable on large photos while still suppressing moire.
    const prescale = Math.min(1, (targetWidth * 2) / cropRect.width, (targetHeight * 2) / cropRect.height);
    const workWidth = Math.max(1, Math.round(cropRect.width * prescale));
    const workHeight = Math.max(1, Math.round(cropRect.height * prescale));
    const workCanvas = document.createElement("canvas");
    workCanvas.width = workWidth;
    workCanvas.height = workHeight;
    const workContext = workCanvas.getContext("2d", { willReadFrequently: true });
    if (backgroundColour) {
      workContext.fillStyle = backgroundColour;
      workContext.fillRect(0, 0, workWidth, workHeight);
    }
    workContext.imageSmoothingEnabled = true;
    workContext.imageSmoothingQuality = "high";
    workContext.filter = filterValue;
    workContext.drawImage(
      drawSource,
      cropRect.x,
      cropRect.y,
      cropRect.width,
      cropRect.height,
      0,
      0,
      workWidth,
      workHeight
    );
    workContext.filter = "none";
    let workImageData;
    try {
      workImageData = workContext.getImageData(0, 0, workWidth, workHeight);
    } catch (error) {
      // Tainted canvases cannot be read back; keep the processed crop and let
      // the browser finish the scale instead of breaking the preview.
      ctx_source.imageSmoothingEnabled = true;
      ctx_source.imageSmoothingQuality = "high";
      ctx_source.drawImage(workCanvas, 0, 0, targetWidth, targetHeight);
      return false;
    }

    // The resize itself runs in a worker, a large photo takes a few hundred
    // milliseconds and the interface must not freeze while it does.
    this.resampleRequestId += 1;
    const requestId = this.resampleRequestId;
    this.pendingResamples[channel] = { requestId, ctx_source, targetWidth, targetHeight, done };
    this.resampleWorker.postMessage(
      {
        head: "RESAMPLE",
        body: {
          imageData: {
            data: workImageData.data,
            width: workImageData.width,
            height: workImageData.height,
          },
          targetWidth: targetWidth,
          targetHeight: targetHeight,
          requestId: requestId,
        },
        requestId: requestId,
      },
      [workImageData.data.buffer]
    );
    return true;
  }

  handleResampleMessage = (e) => {
    const data = e.data;
    /* Results of an older resize of the same channel are not waited for. */
    const channel = Object.keys(this.pendingResamples).find(
      (name) => this.pendingResamples[name] && this.pendingResamples[name].requestId === data.requestId
    );
    if (!channel) return;
    const pending = this.pendingResamples[channel];
    this.pendingResamples[channel] = null;
    if (data.head === "ERROR") {
      console.error("The image resize worker failed:", data.body && data.body.message);
      pending.done();
      return;
    }
    if (data.head !== "RESAMPLED") return;
    const ctx_source = pending.ctx_source;
    if (!ctx_source || ctx_source.canvas.width !== pending.targetWidth) return; // the canvas changed in the meantime
    ctx_source.putImageData(new ImageData(data.body.data, data.body.width, data.body.height), 0, 0);
    pending.done();
  };

  applyPreprocessTone(ctx_source, gamma, autoLevels) {
    const width = ctx_source.canvas.width;
    const height = ctx_source.canvas.height;
    let imageData;
    try {
      imageData = ctx_source.getImageData(0, 0, width, height);
    } catch (error) {
      return;
    }
    const data = imageData.data;
    const levelLuts = [null, null, null];
    if (autoLevels) {
      const histograms = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
      let opaqueCount = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) continue;
        histograms[0][data[i]]++;
        histograms[1][data[i + 1]]++;
        histograms[2][data[i + 2]]++;
        opaqueCount++;
      }
      if (opaqueCount > 0) {
        const lowTarget = opaqueCount * 0.005;
        const highTarget = opaqueCount * 0.995;
        for (let channel = 0; channel < 3; channel++) {
          const histogram = histograms[channel];
          let cumulative = 0;
          let low = 0;
          let high = 255;
          for (let value = 0; value < 256; value++) {
            cumulative += histogram[value];
            if (cumulative >= lowTarget) {
              low = value;
              break;
            }
          }
          cumulative = 0;
          for (let value = 255; value >= 0; value--) {
            cumulative += histogram[value];
            if (cumulative >= opaqueCount - highTarget) {
              high = value;
              break;
            }
          }
          if (high - low < 4) continue;
          const lut = new Uint8ClampedArray(256);
          const scale = 255 / (high - low);
          for (let value = 0; value < 256; value++) {
            lut[value] = Math.max(0, Math.min(255, Math.round((value - low) * scale)));
          }
          levelLuts[channel] = lut;
        }
      }
    }

    let gammaLut = null;
    if (gamma !== 100) {
      const exponent = 100 / Math.max(50, Math.min(200, gamma));
      gammaLut = new Uint8ClampedArray(256);
      for (let value = 0; value < 256; value++) {
        gammaLut[value] = Math.round(255 * Math.pow(value / 255, exponent));
      }
    }
    if (!levelLuts[0] && !levelLuts[1] && !levelLuts[2] && !gammaLut) return;

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      for (let channel = 0; channel < 3; channel++) {
        let value = data[i + channel];
        if (levelLuts[channel]) value = levelLuts[channel][value];
        if (gammaLut) value = gammaLut[value];
        data[i + channel] = value;
      }
    }
    ctx_source.putImageData(imageData, 0, 0);
  }

  updateCanvas_source() {
    if (!this.props.uploadedImage) return;
    const ctx_source = this.canvasRef_source.current.getContext("2d");
    this.drawSourceCanvas(ctx_source, this.props, "main", () => this.onSourceCanvasReady());
  }

  /* Draws the uploaded picture, scaled, cropped and preprocessed with the
     settings in `props`, into `ctx_source`, then calls `done`. The map uses
     it with its own props; a peek (startPeek) with the props of the peek on
     a canvas of its own. Only the map reports the detected pixel scale. */
  drawSourceCanvas(ctx_source, props, channel, done) {
    const {
      selectedBlocks,
      optionValue_preprocessingEnabled,
      preProcessingValue_brightness,
      preProcessingValue_contrast,
      preProcessingValue_saturation,
      preProcessingValue_backgroundColourSelect,
      preProcessingValue_backgroundColour,
      uploadedImage,
      optionValue_resizeMethod,
      optionValue_pixelPerfect,
      optionValue_autoDetectPixelScale,
      optionValue_mapSize_x,
      optionValue_mapSize_y,
      optionValue_cropImage,
      optionValue_cropImage_zoom,
      optionValue_cropImage_percent_x,
      optionValue_cropImage_percent_y,
      onPixelScaleDetected,
    } = props;
    const isMain = channel === "main";

    const chosenResize = ["pixel", "smooth", "lanczos"].includes(optionValue_resizeMethod)
      ? optionValue_resizeMethod
      : optionValue_pixelPerfect
        ? "pixel"
        : "smooth";
    // Draft mode: the browser's own resize instead of the Lanczos worker.
    const resizeMethod = props.optionValue_draftMode && chosenResize === "lanczos" ? "smooth" : chosenResize;
    const detectedScale =
      resizeMethod === "pixel" && optionValue_autoDetectPixelScale ? detectPixelScale(uploadedImage) : 1;
    if (isMain) {
      if (this.state.detectedPixelScale !== detectedScale) {
        this.setState({ detectedPixelScale: detectedScale });
        if (onPixelScaleDetected) onPixelScaleDetected(detectedScale);
      } else if (onPixelScaleDetected) {
        onPixelScaleDetected(detectedScale);
      }
    }

    let drawSource = uploadedImage;
    let sourceWidth = uploadedImage.width;
    let sourceHeight = uploadedImage.height;
    if (resizeMethod === "pixel" && detectedScale > 1) {
      // Collapse the source's repeated pixel blocks to native art pixels first,
      // then let the canvas scale those native pixels to the map resolution.
      const nativeCanvas = document.createElement("canvas");
      nativeCanvas.width = Math.max(1, Math.round(uploadedImage.width / detectedScale));
      nativeCanvas.height = Math.max(1, Math.round(uploadedImage.height / detectedScale));
      const nativeContext = nativeCanvas.getContext("2d");
      nativeContext.imageSmoothingEnabled = false;
      nativeContext.drawImage(uploadedImage, 0, 0, nativeCanvas.width, nativeCanvas.height);
      drawSource = nativeCanvas;
      sourceWidth = nativeCanvas.width;
      sourceHeight = nativeCanvas.height;
    }

    let backgroundColour = null;
    if (
      optionValue_preprocessingEnabled &&
      preProcessingValue_backgroundColourSelect !== BackgroundColourModes.OFF.uniqueId &&
      /^#?[a-f\d]{6}$/i.test(preProcessingValue_backgroundColour)
    ) {
      if (
        preProcessingValue_backgroundColourSelect === BackgroundColourModes.SMOOTH.uniqueId &&
        !Object.values(selectedBlocks).every((selectedBlockId) => selectedBlockId === "-1")
      ) {
        backgroundColour = this.closestSmoothColourTo(preProcessingValue_backgroundColour, props);
      } else {
        backgroundColour = preProcessingValue_backgroundColour;
      }
    }
    const filterValue = optionValue_preprocessingEnabled
      ? `brightness(${preProcessingValue_brightness}%) contrast(${preProcessingValue_contrast}%) saturate(${preProcessingValue_saturation}%)`
      : "none";
    const cropRect = this.getSourceRect(
      sourceWidth,
      sourceHeight,
      optionValue_mapSize_x,
      optionValue_mapSize_y,
      optionValue_cropImage,
      optionValue_cropImage_zoom,
      optionValue_cropImage_percent_x,
      optionValue_cropImage_percent_y
    );
    const finish = () => this.finishSourceCanvas(ctx_source, props, done);

    ctx_source.clearRect(0, 0, ctx_source.canvas.width, ctx_source.canvas.height);
    if (resizeMethod === "lanczos") {
      ctx_source.filter = "none";
      const resampling = this.drawLanczosIntoSource(ctx_source, drawSource, cropRect, backgroundColour, filterValue, channel, finish);
      if (resampling) {
        // The resize runs in a worker, the rest waits for its result.
        return;
      }
      finish();
      return;
    }
    ctx_source.imageSmoothingEnabled = resizeMethod !== "pixel";
    ctx_source.imageSmoothingQuality = resizeMethod === "pixel" ? "low" : "high";
    if (backgroundColour) {
      ctx_source.filter = "none"; // this needs to be present to stop filters affecting background colour
      ctx_source.fillStyle = backgroundColour;
      ctx_source.fillRect(0, 0, ctx_source.canvas.width, ctx_source.canvas.height);
    }
    ctx_source.filter = filterValue;
    ctx_source.drawImage(
      drawSource,
      cropRect.x,
      cropRect.y,
      cropRect.width,
      cropRect.height,
      0,
      0,
      ctx_source.canvas.width,
      ctx_source.canvas.height
    );
    ctx_source.filter = "none";

    finish();
  }

  // The gamma and the auto levels are applied to the finished source image.
  finishSourceCanvas(ctx_source, props, done) {
    const {
      optionValue_preprocessingEnabled,
      preProcessingValue_gamma,
      preProcessingValue_autoLevels,
      optionValue_mapRotations,
      optionValue_mapSize_x,
      optionValue_mapSize_y,
    } = props;
    if (optionValue_preprocessingEnabled && (preProcessingValue_gamma !== 100 || preProcessingValue_autoLevels)) {
      this.applyPreprocessTone(ctx_source, preProcessingValue_gamma, preProcessingValue_autoLevels);
    }
    /* Turned maps are turned in the source itself, so the dithered map,
       the compare view and every export follow without knowing about it. */
    if (optionValue_mapRotations && Object.keys(optionValue_mapRotations).length > 0) {
      const { width, height } = ctx_source.canvas;
      if (width === 128 * optionValue_mapSize_x && height === 128 * optionValue_mapSize_y) {
        let imageData = null;
        try {
          imageData = ctx_source.getImageData(0, 0, width, height);
        } catch (error) {
          imageData = null; // out of memory: the map is rendered unturned
        }
        if (imageData && rotateMapTiles(imageData.data, optionValue_mapSize_x, optionValue_mapSize_y, optionValue_mapRotations)) {
          ctx_source.putImageData(imageData, 0, 0);
        }
      }
    }
    done();
  }

  // The source canvas is ready, the dithered map can be calculated now.
  onSourceCanvasReady() {
    if (!this.displayDirty) return;
    this.displayDirty = false;
    this.updateCanvas_display();
  }

  // Asks for a new preview. The worker is long living, so several changes
  // that arrive in quick succession are merged into one render.
  updateCanvas_display() {
    this.renderPending = true;
    this.flushRender();
  }

  /* Размер холста совпадает с запрошенным размером карты? Если браузер
     отказался выделять память, холст остаётся прежнего размера. */
  isCanvasSizeUsable() {
    const { optionValue_mapSize_x, optionValue_mapSize_y } = this.props;
    const canvas = this.canvasRef_source.current;
    if (!canvas) return false;
    return canvas.width === 128 * optionValue_mapSize_x && canvas.height === 128 * optionValue_mapSize_y;
  }

  /* Сообщение о том, что браузер не вытянул такой размер карты. */
  reportCanvasTooLarge() {
    if (this.canvasTooLargeReported) return;
    this.canvasTooLargeReported = true;
    window.alert(
      this.t(
        "MAP-PREVIEW/MAP-TOO-LARGE",
        "This browser could not allocate a canvas for this map size. Try a smaller map."
      )
    );
  }

  // Sends the current settings to the worker. Does nothing while a render is
  // running; the render that is already running is then thrown away and this
  // one is started as soon as it is done.
  /* The settings of one render, as the worker expects them. The map sends
     its own props; a peek (startPeek) the props with its patch over them. */
  buildRenderBody(props, canvasImageData) {
    const {
      selectedBlocks,
      disabledTones,
      optionValue_modeNBTOrMapdat,
      optionValue_mapSize_x,
      optionValue_mapSize_y,
      optionValue_staircasing,
      optionValue_whereSupportBlocks,
      optionValue_transparency,
      optionValue_transparencyTolerance,
      optionValue_betterColour,
      optionValue_dithering,
      optionValue_dithering_propagation_red,
      optionValue_dithering_propagation_green,
      optionValue_dithering_propagation_blue,
      optionValue_dithering_strength,
      optionValue_improvedPatternDithering,
      optionValue_patternPairMode,
      optionValue_cleanup_enabled,
      optionValue_cleanup_denoise,
      optionValue_cleanup_denoiseMethod,
      optionValue_cleanup_edges,
      optionValue_cleanup_despeckle,
      optionValue_cleanup_paletteIslands,
      optionValue_cleanup_colours,
      optionValue_cleanup_coloursPerceptual,
      optionValue_cleanup_islandsSmart,
      optionValue_cleanup_adaptiveDither,
      optionValue_style,
      optionValue_paletteStrategy,
      optionValue_maxTones,
      optionValue_dithering_rotation,
      optionValue_paletteFit_enabled,
      optionValue_paletteFit_strength,
      optionValue_paletteFit_solid,
      optionValue_paletteFit_smooth,
      optionValue_paletteFit_detail,
      optionValue_dithering_background,
      pixelEdits,
    } = props;
    return {
      canvasImageData: {
        data: canvasImageData.data,
        width: canvasImageData.width,
        height: canvasImageData.height,
      },
      selectedBlocks: selectedBlocks,
      disabledTones: disabledTones,
      optionValue_modeNBTOrMapdat: optionValue_modeNBTOrMapdat,
      optionValue_mapSize_x: optionValue_mapSize_x,
      optionValue_mapSize_y: optionValue_mapSize_y,
      optionValue_staircasing: optionValue_staircasing,
      optionValue_whereSupportBlocks: optionValue_whereSupportBlocks,
      optionValue_transparency: optionValue_transparency,
      optionValue_transparencyTolerance: optionValue_transparencyTolerance,
      optionValue_betterColour: optionValue_betterColour,
      optionValue_dithering: optionValue_dithering,
      optionValue_dithering_propagation_red: optionValue_dithering_propagation_red,
      optionValue_dithering_propagation_green: optionValue_dithering_propagation_green,
      optionValue_dithering_propagation_blue: optionValue_dithering_propagation_blue,
      optionValue_dithering_strength: optionValue_dithering_strength,
      optionValue_improvedPatternDithering: optionValue_improvedPatternDithering,
      optionValue_patternPairMode: optionValue_patternPairMode,
      optionValue_cleanup_enabled: optionValue_cleanup_enabled,
      optionValue_cleanup_denoise: optionValue_cleanup_denoise,
      optionValue_cleanup_denoiseMethod: optionValue_cleanup_denoiseMethod,
      optionValue_cleanup_edges: optionValue_cleanup_edges,
      optionValue_cleanup_despeckle: optionValue_cleanup_despeckle,
      optionValue_cleanup_paletteIslands: optionValue_cleanup_paletteIslands,
      optionValue_cleanup_colours: optionValue_cleanup_colours,
      optionValue_cleanup_coloursPerceptual: optionValue_cleanup_coloursPerceptual,
      optionValue_cleanup_islandsSmart: optionValue_cleanup_islandsSmart,
      optionValue_cleanup_adaptiveDither: optionValue_cleanup_adaptiveDither,
      optionValue_style: optionValue_style,
      optionValue_paletteStrategy: optionValue_paletteStrategy,
      optionValue_maxTones: optionValue_maxTones,
      optionValue_dithering_rotation: optionValue_dithering_rotation,
      optionValue_paletteFit_enabled: optionValue_paletteFit_enabled,
      optionValue_paletteFit_strength: optionValue_paletteFit_strength,
      optionValue_paletteFit_solid: optionValue_paletteFit_solid,
      optionValue_paletteFit_smooth: optionValue_paletteFit_smooth,
      optionValue_paletteFit_detail: optionValue_paletteFit_detail,
      optionValue_dithering_background: optionValue_dithering_background,
      pixelEdits: pixelEdits || {},
      // Draft mode keeps the map's blocks and size valid but skips the slow passes.
      ...(props.optionValue_draftMode && {
        optionValue_betterColour: ColourMethods.Euclidian.uniqueId,
        optionValue_dithering: DitherMethods.None.uniqueId,
        optionValue_cleanup_enabled: false,
        optionValue_paletteFit_enabled: false,
      }),
    };
  }

  flushRender() {
    if (!this.renderPending) return;
    if (this.renderInFlight) return;
    const { canvasRef_source } = this;
    const { coloursJSON, onMapPreviewWorker_begin } = this.props;

    this.renderPending = false;
    this.renderInFlight = true;
    /* The map changes: pictures of a peek made from the old map are wrong. */
    this.resetPeek();
    this.renderRequestId += 1;
    const requestId = this.renderRequestId;
    this.renderStartedAt = performance.now();

    /* Браузер не всегда соглашается выделить холст нужного размера: если
       предел превышен, холст молча остаётся прежнего размера, и карта
       отрисовалась бы неверно. Проверяем размер до рендера. */
    if (!this.isCanvasSizeUsable()) {
      this.renderInFlight = false;
      this.reportCanvasTooLarge();
      return;
    }

    const ctx_source = canvasRef_source.current.getContext("2d");
    let canvasImageData;
    try {
      canvasImageData = ctx_source.getImageData(0, 0, ctx_source.canvas.width, ctx_source.canvas.height);
    } catch (error) {
      /* Не хватило памяти на копию пикселей. */
      this.renderInFlight = false;
      this.reportCanvasTooLarge();
      return;
    }

    // The palette and the mode tables are sent once and stay in the worker.
    // They are 359 kB and were cloned into every render message before.
    if (this.workerInitColoursJSON !== coloursJSON) {
      this.workerInitColoursJSON = coloursJSON;
      this.mapCanvasWorker.postMessage({
        head: "INIT",
        body: {
          coloursJSON: coloursJSON,
          MapModes: MapModes,
          WhereSupportBlocksModes: WhereSupportBlocksModes,
          ColourMethods: ColourMethods,
          DitherMethods: DitherMethods,
        },
        requestId: requestId,
      });
    }

    if (onMapPreviewWorker_begin) onMapPreviewWorker_begin();
    this.mapCanvasWorker.postMessage(
      {
        head: "PIXELS",
        body: this.buildRenderBody(this.props, canvasImageData),
        requestId: requestId,
      },
      // The pixels are handed over instead of being copied. The buffer is not
      // used on this side any more.
      [canvasImageData.data.buffer]
    );
  }

  handleWorkerMessage = (e) => {
    const data = e.data;
    const { onGetMapMaterials } = this.props;
    const canvasRef_display = this.canvasRef_display;
    if (data.head === "PROGRESS_REPORT") {
      if (data.requestId !== this.renderRequestId) return; // an old render
      this.setState({ workerProgress: data.body });
      return;
    }
    if (data.head === "INIT_DONE") return;
    if (data.head === "ERROR") {
      this.renderInFlight = false;
      console.error("The map preview worker failed:", data.body && data.body.message);
      this.setState({ workerProgress: 1 });
      if (this.renderPending) this.flushRender();
      return;
    }
    if (data.head !== "PIXELS_MATERIALS_CURRENTSELECTEDBLOCKS") return;
    if (data.requestId !== this.renderRequestId) return; // an old render

    this.renderInFlight = false;
    if (this.renderPending) {
      // A newer render is already wanted, this result is out of date and is
      // thrown away instead of being drawn.
      this.flushRender();
      return;
    }

    const t1 = performance.now();
    console.log(`Calculated map preview data in ${(t1 - this.renderStartedAt).toString()}ms`);
    const pixels = data.body.pixels;
    const imageData =
      typeof ImageData !== "undefined" && pixels instanceof ImageData
        ? pixels
        : new ImageData(pixels.data, pixels.width, pixels.height);
    const ctx_display = canvasRef_display.current.getContext("2d");
    ctx_display.imageSmoothingEnabled = false;
    ctx_display.putImageData(imageData, 0, 0);
    /* The pixels of the last render are remembered: checkpoints are made
       from them. */
    this.lastRenderedImageData = imageData;
    /* A new result is what the user wants to see: the comparison turns
       itself off instead of hiding it. */
    if (this.state.compareBefore) this.setState({ compareBefore: false });
    this.drawViewProxy();
    this.clearEditorOverlay();
    if (this.state.editorEnabled) this.refreshEditorColours(pixels.data);
    this.setState({ workerProgress: 1 });
    if (onGetMapMaterials) {
      onGetMapMaterials({
        pixelsData: pixels.data,
        pixelsWidth: canvasRef_display.current.width,
        pixelsHeight: canvasRef_display.current.height,
        maps: data.body.maps,
        currentSelectedBlocks: data.body.currentSelectedBlocks,
        accuracy: data.body.accuracy || null,
      });
    }
  };

  /* ---------------------------------------------------------------------
     Before/after and checkpoints.

     The Before/after button shows another picture over the map: either the
     original (the picture after scaling and preprocessing, before it is
     converted to blocks — it already lies in the hidden source canvas) or
     a checkpoint, a picture of the map remembered earlier.

     The picture is drawn on a canvas of its own that lies over the map.
     The canvas of the map itself always keeps the current result, so the
     pixel editor and the export never read the wrong pixels.
     --------------------------------------------------------------------- */
  getCheckpoint = (id) => this.state.checkpoints.find((checkpoint) => checkpoint.id === id) || null;

  getCheckpointLabel = (checkpoint) =>
    `${this.t("MAP-PREVIEW/CHECKPOINT", "Checkpoint")} ${checkpoint.number} · ${checkpoint.time}`;

  getCompareTargetLabel = () => {
    const checkpoint = this.getCheckpoint(this.state.compareTarget);
    return checkpoint ? this.getCheckpointLabel(checkpoint) : this.t("MAP-PREVIEW/COMPARE-ORIGINAL", "Original image");
  };

  drawCompareOverlay = () => {
    const overlay = this.canvasRef_compare.current;
    if (!overlay || !this.isOverlayShown()) return false;
    const context = overlay.getContext("2d");
    /* A held eye wins over Before/after. */
    const peekImage = this.state.peek && this.state.peek.ready ? this.peekShownImage : null;
    const checkpoint = peekImage ? { imageData: peekImage } : this.getCheckpoint(this.state.compareTarget);
    const drawn = checkpoint
      ? drawCompareCheckpoint(context, checkpoint.imageData, overlay.width, overlay.height, (width, height) => {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          return canvas;
        })
      : drawCompareBefore(context, this.canvasRef_source.current, overlay.width, overlay.height);
    /* The zoomed-out copy is made from this picture. */
    this.drawViewProxy();
    return drawn;
  };

  setCompare = (compareBefore) => {
    if (compareBefore === this.state.compareBefore) return;
    if (compareBefore && !this.props.uploadedImage) return;
    this.setState({ compareBefore, viewStatus: "" }, this.drawCompareOverlay);
  };

  /* A click switches the comparison on or off. Pressing and holding shows
     the other picture only while the button is held. */
  onComparePointerDown = (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    this.comparePressedAt = Date.now();
    this.comparePressedWhileOn = this.state.compareBefore;
    if (!this.comparePressedWhileOn) this.setCompare(true);
  };

  onComparePointerEnd = () => {
    if (this.comparePressedAt === null) return;
    const held = Date.now() - this.comparePressedAt;
    this.comparePressedAt = null;
    if (this.comparePressedWhileOn || held > 350) this.setCompare(false);
  };

  onCompareClick = (event) => {
    /* Space or Enter: the pointer handlers above did not run. */
    if (event.detail === 0) this.setCompare(!this.state.compareBefore);
  };

  onCompareTargetChange = (event) => {
    this.setState({ compareTarget: event.target.value, compareBefore: !!this.props.uploadedImage, viewStatus: "" }, this.drawCompareOverlay);
  };

  addCheckpoint = () => {
    const rendered = this.lastRenderedImageData;
    if (!rendered) return;
    const bytes = checkpointBytes(rendered.width, rendered.height);
    if (bytes > CHECKPOINT_LIMITS.maxBytes) {
      this.setState({ viewStatus: this.t("MAP-PREVIEW/CHECKPOINT-TOO-LARGE", "This map is too large to keep a checkpoint.") });
      return;
    }
    const number = this.checkpointCounter + 1;
    this.checkpointCounter = number;
    const now = new Date();
    const entry = {
      id: `checkpoint-${number}`,
      number,
      time: `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`,
      bytes,
      imageData: new ImageData(new Uint8ClampedArray(rendered.data), rendered.width, rendered.height),
      /* The settings, blocks and pixel edits that made this picture:
         "Restore" puts them back. */
      state: this.props.getCheckpointState ? this.props.getCheckpointState() : null,
    };
    const { list, dropped } = addCheckpoint(this.state.checkpoints, entry);
    const saved = this.t("MAP-PREVIEW/CHECKPOINT-SAVED", "Checkpoint {n} saved.").replace("{n}", String(number));
    this.setState({
      checkpoints: list,
      compareTarget: entry.id,
      compareBefore: false,
      viewStatus: dropped.length ? `${saved} ${this.t("MAP-PREVIEW/CHECKPOINT-DROPPED", "The oldest one was removed to save memory.")}` : saved,
    });
  };

  /* Goes back to the chosen checkpoint: its settings, blocks and pixel
     edits are put back and the map is made again from them. */
  restoreCheckpoint = () => {
    const checkpoint = this.getCheckpoint(this.state.compareTarget);
    if (!checkpoint || !checkpoint.state || !this.props.onRestoreCheckpoint) return;
    this.props.onRestoreCheckpoint(checkpoint.state);
    this.setState({
      compareBefore: false,
      viewStatus: this.t("MAP-PREVIEW/CHECKPOINT-RESTORED", "Settings of checkpoint {n} restored.").replace("{n}", String(checkpoint.number)),
    });
  };

  removeCheckpoint = () => {
    const { compareTarget, checkpoints } = this.state;
    if (compareTarget === "original") return;
    const list = checkpoints.filter((checkpoint) => checkpoint.id !== compareTarget);
    this.setState({
      checkpoints: list,
      compareTarget: list.length ? list[list.length - 1].id : "original",
      compareBefore: false,
      viewStatus: "",
    });
  };

  /* ---------------------------------------------------------------------
     Peek: an eye next to a setting is held.

     The controller works out which settings the eye covers and their
     default values (peek.js, peekPatch) and calls startPeek with them. The
     map is then rendered once more with those values, by a worker of its
     own, and shown on the compare canvas while the eye is held. The map
     itself, its materials and the export are never touched.

     A render that is not finished when the eye is let go keeps going: its
     picture is kept, and holding the same eye again shows it at once.
     Holding another eye stops it. Any new render of the map makes the kept
     pictures out of date, so they are dropped (resetPeek).
     --------------------------------------------------------------------- */
  isOverlayShown = (state = this.state) => state.compareBefore || !!(state.peek && state.peek.ready);

  startPeek = (patch, label) => {
    if (!this.props.uploadedImage || !patch || Object.keys(patch).length === 0) return;
    const key = peekKey(patch);
    this.peekWanted = { key, label };
    const cached = this.peekCache.get(key);
    if (cached) {
      this.showPeek(cached);
      return;
    }
    this.setState({ peek: { label, progress: 0, ready: false, failed: false } });
    if (this.peekJob && this.peekJob.key === key) return; // already being rendered
    this.runPeek(key, patch);
  };

  endPeek = () => {
    this.peekWanted = null;
    this.peekShownImage = null;
    if (!this.state.peek) return;
    /* Before/after may still be on: its picture comes back. */
    this.setState({ peek: null }, () => (this.state.compareBefore ? this.drawCompareOverlay() : this.drawViewProxy()));
  };

  showPeek(imageData) {
    if (!this.peekWanted) return;
    this.peekShownImage = imageData;
    this.setState({ peek: { label: this.peekWanted.label, progress: 1, ready: true, failed: false } }, this.drawCompareOverlay);
  }

  getPeekWorker() {
    if (!this.peekWorker) {
      this.peekWorker = new WorkerBuilder(MapCanvasWorker);
      this.peekWorker.onmessage = this.handlePeekWorkerMessage;
      this.peekWorkerColoursJSON = null;
    }
    return this.peekWorker;
  }

  /* Stops the peek render that is running, if any. A busy worker cannot be
     interrupted, so it is thrown away; the next peek makes a new one. */
  stopPeekJob() {
    if (this.peekJob && this.peekWorker) {
      this.peekWorker.terminate();
      this.peekWorker = null;
    }
    this.peekJob = null;
    this.pendingResamples.peek = null;
  }

  /* The map is rendered again: every kept peek is out of date. */
  resetPeek() {
    this.stopPeekJob();
    this.peekCache.clear();
    if (this.state.peek) this.endPeek();
  }

  runPeek(key, patch) {
    this.stopPeekJob();
    this.peekRequestId += 1;
    const requestId = this.peekRequestId;
    this.peekJob = { key, requestId };
    const props = { ...this.props, ...patch };
    const sourceCanvas = this.canvasRef_source.current;
    if (!sourceCanvas) return;

    const fail = (error) => {
      console.error("The peek render failed:", error);
      this.peekJob = null;
      if (this.peekWanted && this.peekWanted.key === key) {
        this.setState({ peek: { label: this.peekWanted.label, progress: 0, ready: false, failed: true } });
      }
    };
    const send = (context) => {
      if (!this.peekJob || this.peekJob.requestId !== requestId) return; // replaced in the meantime
      let imageData;
      try {
        imageData = context.getImageData(0, 0, context.canvas.width, context.canvas.height);
      } catch (error) {
        fail(error);
        return;
      }
      const worker = this.getPeekWorker();
      if (this.peekWorkerColoursJSON !== props.coloursJSON) {
        this.peekWorkerColoursJSON = props.coloursJSON;
        worker.postMessage({
          head: "INIT",
          body: {
            coloursJSON: props.coloursJSON,
            MapModes: MapModes,
            WhereSupportBlocksModes: WhereSupportBlocksModes,
            ColourMethods: ColourMethods,
            DitherMethods: DitherMethods,
          },
          requestId: requestId,
        });
      }
      worker.postMessage({ head: "PIXELS", body: this.buildRenderBody(props, imageData), requestId: requestId }, [imageData.data.buffer]);
    };

    /* Settings such as scaling, crop or brightness change the picture before
       it is converted: the peek prepares a copy of its own. So does a peek
       while the map's own copy is still being resized. */
    if (peekNeedsSource(patch) || this.pendingResamples.main) {
      const canvas = document.createElement("canvas");
      canvas.width = sourceCanvas.width;
      canvas.height = sourceCanvas.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      try {
        this.drawSourceCanvas(context, props, "peek", () => send(context));
      } catch (error) {
        fail(error);
      }
      return;
    }
    send(sourceCanvas.getContext("2d"));
  }

  handlePeekWorkerMessage = (e) => {
    const data = e.data;
    const job = this.peekJob;
    if (!job || data.requestId !== job.requestId) return;
    const wanted = this.peekWanted && this.peekWanted.key === job.key;
    if (data.head === "PROGRESS_REPORT") {
      if (wanted && this.state.peek && !this.state.peek.ready) {
        this.setState({ peek: { ...this.state.peek, progress: data.body } });
      }
      return;
    }
    if (data.head === "ERROR") {
      this.stopPeekJob();
      if (wanted) this.setState({ peek: { ...this.state.peek, ready: false, failed: true } });
      console.error("The peek worker failed:", data.body && data.body.message);
      return;
    }
    if (data.head !== "PIXELS_MATERIALS_CURRENTSELECTEDBLOCKS") return;
    this.peekJob = null;
    const pixels = data.body.pixels;
    const imageData =
      typeof ImageData !== "undefined" && pixels instanceof ImageData ? pixels : new ImageData(pixels.data, pixels.width, pixels.height);
    this.peekCache.set(job.key, imageData);
    while (this.peekCache.size > PEEK_CACHE_ENTRIES) this.peekCache.delete(this.peekCache.keys().next().value);
    if (wanted) this.showPeek(imageData);
  };

  getPeekStatus() {
    const { peek } = this.state;
    if (!peek) return null;
    if (peek.failed) return this.t("PEEK/FAILED", "Could not show the map without {name}.").replace("{name}", peek.label);
    if (peek.ready) return this.t("PEEK/SHOWING", "Showing the map without: {name}").replace("{name}", peek.label);
    return this.t("PEEK/RENDERING", "Making the map without {name}… {percent}%")
      .replace("{name}", peek.label)
      .replace("{percent}", String(Math.round((peek.progress || 0) * 100)));
  }

  resetEditorHistory = () => {
    this.editorUndo = [];
    this.editorRedo = [];
    this.editorMap = { ...(this.props.pixelEdits || {}) };
    this.strokeMap = null;
    this.strokeStartMap = null;
    this.strokeLast = null;
    this.strokeChanged = false;
    this.selectionStartPoint = null;
    this.selectionPointerId = null;
    this.shapeStartPoint = null;
    this.shapePointerId = null;
    this.shapeStartMap = null;
    this.shapeMap = null;
    this.shapeChanged = false;
    this.shapeLastPoint = null;
    this.shapeShift = false;
    this.moveStartPoint = null;
    this.movePointerId = null;
    this.moveStartSelection = null;
    this.moveStartMap = null;
    this.moveContent = null;
    this.moveDelta = { x: 0, y: 0 };
    this.lassoPoints = null;
    this.lassoPointerId = null;
    const hadSelection = this.state.editorSelection !== null;
    if (this.state.editorHistoryDepth !== 0 || this.state.editorRedoDepth !== 0 || hadSelection) {
      this.setState(
        {
          editorHistoryDepth: 0,
          editorRedoDepth: 0,
          editorSelection: null,
          editorStatus: "",
        },
        this.drawEditorSelection
      );
    } else {
      this.drawEditorSelection();
    }
  };

  clearEditorOverlay = () => {
    const canvas = this.canvasRef_editor.current;
    if (!canvas) return;
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
  };

  refreshEditorColours = (pixelsData = null) => {
    const canvas = this.canvasRef_display.current;
    if (!canvas) return;
    let pixels = pixelsData;
    if (!pixels) {
      try {
        pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      } catch (error) {
        return;
      }
    }
    const unique = new Set();
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 128) continue;
      unique.add((pixels[i] << 16) + (pixels[i + 1] << 8) + pixels[i + 2]);
      if (unique.size > 2048) break;
    }
    const colours = Array.from(unique, (colour) => `#${colour.toString(16).padStart(6, "0")}`).sort();
    if (colours.join(",") === this.state.editorColours.join(",")) return;
    const current = this.state.editorColour;
    this.setState({
      editorColours: colours,
      editorColour: current && colours.includes(current) ? current : colours[0] || null,
    });
  };

  onToggleEditor = () => {
    const editorEnabled = !this.state.editorEnabled;
    this.clearEditorOverlay();
    if (editorEnabled) this.refreshEditorColours();
    this.setState({ editorEnabled, editorStatus: "" }, this.drawEditorSelection);
  };

  setEditorTool = (editorTool) => {
    this.setState({ editorTool, editorStatus: "" });
  };

  getCanvasPixel = (event) => {
    const canvas = this.canvasRef_display.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = Math.floor(((event.clientX - rect.left) / rect.width) * canvas.width);
    const y = Math.floor(((event.clientY - rect.top) / rect.height) * canvas.height);
    if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return null;
    return { x, y, index: y * canvas.width + x };
  };

  getDisplayColour = (x, y) => {
    const canvas = this.canvasRef_display.current;
    if (!canvas) return null;
    const data = canvas.getContext("2d").getImageData(x, y, 1, 1).data;
    if (data[3] < 128) return null;
    return `#${data[0].toString(16).padStart(2, "0")}${data[1].toString(16).padStart(2, "0")}${data[2].toString(16).padStart(2, "0")}`;
  };

  drawEditorPreviewPixel = (x, y, colour) => {
    const canvas = this.canvasRef_editor.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    context.clearRect(x, y, 1, 1);
    if (colour === "mask") {
      context.fillStyle = "rgba(255, 255, 255, 0.45)";
      context.fillRect(x, y, 1, 1);
      return;
    }
    if (colour === "protect") {
      context.fillStyle = "rgba(96, 165, 250, 0.55)";
      context.fillRect(x, y, 1, 1);
      return;
    }
    if (colour) {
      context.fillStyle = colour;
      context.fillRect(x, y, 1, 1);
      return;
    }
    // For the eraser, show the source pixel immediately. The real dithered
    // result replaces this approximation as soon as the preview worker finishes.
    const source = this.canvasRef_source.current;
    if (!source) return;
    const pixel = source.getContext("2d").getImageData(x, y, 1, 1).data;
    if (pixel[3] === 0) return;
    context.fillStyle = `rgba(${pixel[0]}, ${pixel[1]}, ${pixel[2]}, ${pixel[3] / 255})`;
    context.fillRect(x, y, 1, 1);
  };

  applyStrokePoint = (x, y) => {
    if (!this.strokeMap) return;
    const canvas = this.canvasRef_display.current;
    if (!canvas) return;
    const width = canvas.width;
    const height = canvas.height;
    const size = Math.max(1, this.state.editorBrushSize || 1);
    const offset = Math.floor((size - 1) / 2);
    const colour =
      this.strokeTool === "mask" || this.strokeTool === "protect"
        ? this.strokeTool
        : this.state.editorColour || this.state.editorColours[0];
    if (this.strokeTool !== "erase" && !colour) return;
    for (let dy = 0; dy < size; dy++) {
      const ny = y - offset + dy;
      if (ny < 0 || ny >= height) continue;
      for (let dx = 0; dx < size; dx++) {
        const nx = x - offset + dx;
        if (nx < 0 || nx >= width) continue;
        const index = ny * width + nx;
        const exist = this.strokeMap[index];
        if (this.strokeTool === "erase") {
          if (!exist) continue;
          delete this.strokeMap[index];
          this.strokeChanged = true;
          this.drawEditorPreviewPixel(nx, ny, null);
        } else if (exist !== colour) {
          this.strokeMap[index] = colour;
          this.strokeChanged = true;
          this.drawEditorPreviewPixel(nx, ny, colour);
        }
      }
    }
  };

  paintStrokeTo = (x, y) => {
    if (!this.strokeLast) {
      this.applyStrokePoint(x, y);
      this.strokeLast = { x, y };
      return;
    }
    const from = this.strokeLast;
    const steps = Math.max(Math.abs(x - from.x), Math.abs(y - from.y));
    for (let step = 1; step <= steps; step++) {
      this.applyStrokePoint(
        Math.round(from.x + ((x - from.x) * step) / steps),
        Math.round(from.y + ((y - from.y) * step) / steps)
      );
    }
    if (steps === 0) this.applyStrokePoint(x, y);
    this.strokeLast = { x, y };
  };

  getShapeIndices = (start, end, tool, filled) => {
    const canvas = this.canvasRef_display.current;
    if (!canvas) return new Set();
    const width = canvas.width;
    const height = canvas.height;
    const indices = new Set();
    const add = (x, y) => {
      if (x >= 0 && y >= 0 && x < width && y < height) indices.add(y * width + x);
    };
    if (tool === "line") {
      let x0 = start.x, y0 = start.y;
      const x1 = end.x, y1 = end.y;
      const dx = Math.abs(x1 - x0);
      const sx = x0 < x1 ? 1 : -1;
      const dy = -Math.abs(y1 - y0);
      const sy = y0 < y1 ? 1 : -1;
      let error = dx + dy;
      while (true) {
        add(x0, y0);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * error;
        if (e2 >= dy) { error += dy; x0 += sx; }
        if (e2 <= dx) { error += dx; y0 += sy; }
      }
    } else if (tool === "rect") {
      const x0 = Math.min(start.x, end.x), x1 = Math.max(start.x, end.x);
      const y0 = Math.min(start.y, end.y), y1 = Math.max(start.y, end.y);
      if (filled) {
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) add(x, y);
      } else {
        for (let x = x0; x <= x1; x++) { add(x, y0); add(x, y1); }
        for (let y = y0; y <= y1; y++) { add(x0, y); add(x1, y); }
      }
    } else if (tool === "ellipse") {
      const x0 = Math.min(start.x, end.x), x1 = Math.max(start.x, end.x);
      const y0 = Math.min(start.y, end.y), y1 = Math.max(start.y, end.y);
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      const rx = Math.max(0.5, (x1 - x0) / 2);
      const ry = Math.max(0.5, (y1 - y0) / 2);
      for (let y = y0; y <= y1; y++) {
        const dy = (y - cy) / ry;
        if (Math.abs(dy) > 1) continue;
        const dx = rx * Math.sqrt(Math.max(0, 1 - dy * dy));
        const xa = Math.round(cx - dx);
        const xb = Math.round(cx + dx);
        if (filled) {
          for (let x = xa; x <= xb; x++) add(x, y);
        } else {
          add(xa, y);
          add(xb, y);
        }
      }
    }
    return indices;
  };

  drawShapePreview = (indices, colour) => {
    this.clearEditorOverlay();
    if (!colour) return;
    const canvas = this.canvasRef_display.current;
    if (!canvas) return;
    const width = canvas.width;
    for (const index of indices) {
      const x = index % width;
      const y = (index - x) / width;
      this.drawEditorPreviewPixel(x, y, colour);
    }
  };

  constrainShapeEnd = (start, end, tool, shiftKey) => {
    if (!shiftKey) return end;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    if (tool === "line") {
      if (Math.abs(dx) >= Math.abs(dy) * 2) return { x: end.x, y: start.y };
      if (Math.abs(dy) >= Math.abs(dx) * 2) return { x: start.x, y: end.y };
      const length = Math.max(Math.abs(dx), Math.abs(dy));
      return {
        x: start.x + (dx < 0 ? -length : length),
        y: start.y + (dy < 0 ? -length : length),
      };
    }
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    const sx = dx < 0 ? -1 : 1;
    const sy = dy < 0 ? -1 : 1;
    return { x: start.x + sx * size, y: start.y + sy * size };
  };

  expandShapeIndices = (indices, size) => {
    if (size <= 1) return indices;
    const canvas = this.canvasRef_display.current;
    if (!canvas) return indices;
    const offset = Math.floor((size - 1) / 2);
    const expanded = new Set();
    for (const index of indices) {
      const x = index % canvas.width;
      const y = (index - x) / canvas.width;
      for (let dy = 0; dy < size; dy++) {
        const ny = y - offset + dy;
        if (ny < 0 || ny >= canvas.height) continue;
        for (let dx = 0; dx < size; dx++) {
          const nx = x - offset + dx;
          if (nx < 0 || nx >= canvas.width) continue;
          expanded.add(ny * canvas.width + nx);
        }
      }
    }
    return expanded;
  };

  updateShapePreview = (point, shiftKey = false) => {
    if (!this.shapeStartPoint || !this.shapeStartMap) return;
    const colour = this.state.editorColour || this.state.editorColours[0];
    if (!colour) return;
    const end = this.constrainShapeEnd(this.shapeStartPoint, point, this.state.editorTool, shiftKey);
    this.shapeLastPoint = end;
    this.shapeShift = shiftKey;
    let indices = this.getShapeIndices(this.shapeStartPoint, end, this.state.editorTool, this.state.editorShapeFilled);
    if (this.state.editorBrushSize > 1 && (this.state.editorTool === "line" || !this.state.editorShapeFilled)) {
      indices = this.expandShapeIndices(indices, this.state.editorBrushSize);
    }
    const nextMap = { ...this.shapeStartMap };
    for (const index of indices) nextMap[index] = colour;
    this.shapeMap = nextMap;
    this.shapeChanged = indices.size > 0;
    this.drawShapePreview(indices, colour);
  };

  finishShape = (event) => {
    if (this.shapePointerId !== null && event && event.currentTarget.releasePointerCapture) {
      try {
        event.currentTarget.releasePointerCapture(this.shapePointerId);
      } catch (error) {
        // The pointer may already have been released by the browser.
      }
    }
    if (this.shapeChanged && this.shapeMap) {
      this.commitEditorMap(this.shapeMap, this.t("PIXEL-EDITOR/STATUS-SHAPE", "Shape applied"));
    } else {
      this.clearEditorOverlay();
    }
    this.shapeStartPoint = null;
    this.shapePointerId = null;
    this.shapeStartMap = null;
    this.shapeMap = null;
    this.shapeChanged = false;
  };

  onEditorPointerDown = (event) => {
    if (!this.state.editorEnabled) return;
    /* Edits are made on the current map, not on the picture it is compared with. */
    if (this.state.compareBefore) this.setCompare(false);
    const point = this.getCanvasPixel(event);
    if (!point) return;

    if (event.button === 1 || (event.button === 0 && this.state.editorTool === "pick")) {
      event.preventDefault();
      const colour = this.getDisplayColour(point.x, point.y);
      if (colour) this.setState({ editorColour: colour, editorTool: "paint", editorStatus: "" });
      return;
    }
    if (event.button !== 0 && event.button !== 2) return;

    if (this.state.editorTool === "wand") {
      if (event.button !== 0) return;
      event.preventDefault();
      this.selectMagicWand(point);
      return;
    }

    if (this.state.editorTool === "lasso") {
      if (event.button !== 0) return;
      event.preventDefault();
      this.lassoPoints = [{ x: point.x, y: point.y }];
      this.lassoPointerId = event.pointerId;
      this.setState({ editorSelection: null, editorStatus: "" }, this.drawLassoPreview);
      if (event.currentTarget.setPointerCapture) event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }

    if (this.state.editorTool === "move") {
      if (event.button !== 0) return;
      event.preventDefault();
      this.beginMoveSelection(point, event);
      return;
    }

    if (this.state.editorTool === "select") {
      event.preventDefault();
      if (event.button === 2) {
        this.clearEditorSelection();
        return;
      }
      this.selectionStartPoint = { x: point.x, y: point.y };
      this.selectionPointerId = event.pointerId;
      this.setEditorSelection({ x: point.x, y: point.y, width: 1, height: 1 });
      if (event.currentTarget.setPointerCapture) event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }

    if (this.state.editorTool === "fill") {
      if (event.button !== 0) return;
      event.preventDefault();
      this.fillEditorAtPoint(point);
      return;
    }

    if (EDITOR_SHAPE_TOOLS.includes(this.state.editorTool)) {
      if (event.button !== 0) return;
      if (!this.state.editorColour && !this.state.editorColours[0]) return;
      event.preventDefault();
      this.shapeStartPoint = { x: point.x, y: point.y };
      this.shapePointerId = event.pointerId;
      this.shapeStartMap = { ...this.editorMap };
      this.shapeMap = { ...this.editorMap };
      this.shapeChanged = false;
      if (event.currentTarget.setPointerCapture) event.currentTarget.setPointerCapture(event.pointerId);
      this.updateShapePreview(point, event.shiftKey);
      return;
    }

    event.preventDefault();
    this.strokeTool =
      event.button === 2
        ? "erase"
        : this.state.editorTool === "erase"
          ? "erase"
          : this.state.editorTool === "mask" || this.state.editorTool === "protect"
            ? this.state.editorTool
            : "paint";
    if (this.strokeTool === "paint" && !this.state.editorColour && !this.state.editorColours[0]) return;
    this.strokeStartMap = { ...this.editorMap };
    this.strokeMap = { ...this.editorMap };
    this.strokeLast = null;
    this.strokeChanged = false;
    this.strokePointerId = event.pointerId;
    if (event.currentTarget.setPointerCapture) event.currentTarget.setPointerCapture(event.pointerId);
    this.paintStrokeTo(point.x, point.y);
  };

  onEditorPointerMove = (event) => {
    if (this.moveStartPoint && event.pointerId === this.movePointerId) {
      const point = this.getCanvasPixel(event);
      if (!point) return;
      event.preventDefault();
      this.updateMoveSelection(point);
      return;
    }
    if (this.lassoPoints && event.pointerId === this.lassoPointerId) {
      const point = this.getCanvasPixel(event);
      if (!point) return;
      const last = this.lassoPoints[this.lassoPoints.length - 1];
      if (!last || last.x !== point.x || last.y !== point.y) {
        this.lassoPoints.push(point);
        event.preventDefault();
        this.drawLassoPreview();
      }
      return;
    }
    if (this.shapeStartPoint && event.pointerId === this.shapePointerId) {
      const point = this.getCanvasPixel(event);
      if (!point) return;
      event.preventDefault();
      this.updateShapePreview(point, event.shiftKey);
      return;
    }
    if (this.selectionStartPoint && event.pointerId === this.selectionPointerId) {
      const point = this.getCanvasPixel(event);
      if (!point) return;
      event.preventDefault();
      this.setEditorSelection(this.getNormalizedSelection(this.selectionStartPoint, point));
      return;
    }
    if (!this.strokeMap || event.pointerId !== this.strokePointerId) return;
    const point = this.getCanvasPixel(event);
    if (!point) return;
    event.preventDefault();
    this.paintStrokeTo(point.x, point.y);
  };

  finishEditorStroke = (event) => {
    if (this.moveStartPoint) {
      this.finishMoveSelection(event);
      return;
    }
    if (this.lassoPoints) {
      this.finishLasso(event);
      return;
    }
    if (this.shapeStartPoint) {
      this.finishShape(event);
      return;
    }
    if (this.selectionStartPoint) {
      if (event && event.currentTarget.releasePointerCapture) {
        try {
          event.currentTarget.releasePointerCapture(this.selectionPointerId);
        } catch (error) {
          // The pointer may already have been released by the browser.
        }
      }
      this.selectionStartPoint = null;
      this.selectionPointerId = null;
      return;
    }
    if (!this.strokeMap) return;
    if (event && event.currentTarget.releasePointerCapture) {
      try {
        event.currentTarget.releasePointerCapture(this.strokePointerId);
      } catch (error) {
        // The pointer may already have been released by the browser.
      }
    }
    const hadChanges = this.strokeChanged;
    if (hadChanges) {
      this.editorUndo.push(this.strokeStartMap);
      if (this.editorUndo.length > 40) this.editorUndo.shift();
      this.editorRedo = [];
      this.editorMap = { ...this.strokeMap };
      if (this.props.onPixelEditsChange) this.props.onPixelEditsChange({ ...this.strokeMap });
    } else {
      this.clearEditorOverlay();
    }
    this.strokeMap = null;
    this.strokeStartMap = null;
    this.strokeLast = null;
    this.strokeChanged = false;
    this.setState({
      editorHistoryDepth: this.editorUndo.length,
      editorRedoDepth: 0,
    });
  };

  onEditorPointerCancel = () => {
    if (this.moveStartPoint) {
      const selection = this.moveStartSelection;
      this.moveStartPoint = null;
      this.movePointerId = null;
      this.moveStartSelection = null;
      this.moveStartMap = null;
      this.moveContent = null;
      this.moveDelta = { x: 0, y: 0 };
      this.setEditorSelection(selection);
      return;
    }
    if (this.lassoPoints) {
      this.lassoPoints = null;
      this.lassoPointerId = null;
      this.drawEditorSelection();
      return;
    }
    if (this.shapeStartPoint) {
      this.shapeStartPoint = null;
      this.shapePointerId = null;
      this.shapeStartMap = null;
      this.shapeMap = null;
      this.shapeChanged = false;
      this.clearEditorOverlay();
      return;
    }
    if (this.selectionStartPoint) {
      this.selectionStartPoint = null;
      this.selectionPointerId = null;
      this.clearEditorSelection();
      return;
    }
    if (!this.strokeMap) return;
    // Cancel the in-flight stroke and restore the pre-stroke preview.
    this.strokeMap = null;
    this.strokeStartMap = null;
    this.strokeLast = null;
    this.strokeChanged = false;
    this.clearEditorOverlay();
    this.updateCanvas_display();
  };

  undoEditor = () => {
    if (!this.editorUndo.length) return;
    const current = { ...this.editorMap };
    const previous = this.editorUndo.pop();
    this.editorRedo.push(current);
    this.editorMap = { ...previous };
    this.clearEditorOverlay();
    if (this.props.onPixelEditsChange) this.props.onPixelEditsChange({ ...previous });
    this.setState({
      editorHistoryDepth: this.editorUndo.length,
      editorRedoDepth: this.editorRedo.length,
    });
  };

  redoEditor = () => {
    if (!this.editorRedo.length) return;
    const current = { ...this.editorMap };
    const next = this.editorRedo.pop();
    this.editorUndo.push(current);
    this.editorMap = { ...next };
    this.clearEditorOverlay();
    if (this.props.onPixelEditsChange) this.props.onPixelEditsChange({ ...next });
    this.setState({
      editorHistoryDepth: this.editorUndo.length,
      editorRedoDepth: this.editorRedo.length,
    });
  };

  clearEditorEdits = () => {
    if (!Object.keys(this.editorMap).length) return;
    /* Сброс всех правок — заметное действие, спрашиваем подтверждение. */
    if (!window.confirm(this.props.getLocaleString("PIXEL-EDITOR/RESET-CONFIRM"))) return;
    this.editorUndo.push({ ...this.editorMap });
    if (this.editorUndo.length > 40) this.editorUndo.shift();
    this.editorRedo = [];
    this.editorMap = {};
    this.clearEditorOverlay();
    if (this.props.onPixelEditsChange) this.props.onPixelEditsChange({});
    this.setState(
      {
        editorHistoryDepth: this.editorUndo.length,
        editorRedoDepth: 0,
      },
      this.drawEditorSelection
    );
  };

  increasePreviewScale = () => {
    this.setViewScale(stepViewScale(this.getViewScale(), 1));
  };

  decreasePreviewScale = () => {
    this.setViewScale(stepViewScale(this.getViewScale(), -1));
  };

  setPreviewScaleOne = () => {
    this.setViewScale(1);
  };

  /* Shows the whole map and keeps it that way when the window or the size
     of the map changes. */
  fitPreviewScale = () => {
    const viewport = this.viewportRef.current;
    this.setState({ viewFit: true }, () => {
      this.measureFit();
      if (viewport) {
        viewport.scrollLeft = 0;
        viewport.scrollTop = 0;
      }
    });
  };

  /* Колесо мыши над ползунком допуска меняет значение. Ползунок появляется
     только при включённом редакторе, поэтому слушатель вешается через
     callback-реф: он зовётся и с элементом, и без него. */
  toleranceRef = (node) => {
    if (this.detachToleranceWheel) {
      this.detachToleranceWheel();
      this.detachToleranceWheel = null;
    }
    if (!node) return;
    this.detachToleranceWheel = attachWheel(node, (event) => {
      const next = wheelValue(event, this.state.editorWandTolerance, 0, 100, 5);
      if (next === null) return;
      this.setState({ editorWandTolerance: next });
    });
  };

  componentWillUnmount() {
    if (this.peekWorker) this.peekWorker.terminate();
    window.removeEventListener("keydown", this.handleEditorKeyDown, true);
    window.removeEventListener("keydown", this.handleViewKeyDown);
    window.removeEventListener("resize", this.measureFit);
    document.removeEventListener("fullscreenchange", this.handleFullscreenChange);
    document.removeEventListener("webkitfullscreenchange", this.handleFullscreenChange);
    if (this.resizeObserver) this.resizeObserver.disconnect();
    const viewport = this.viewportRef.current;
    if (viewport) viewport.removeEventListener("wheel", this.handleViewWheel);
    if (this.refreshTimer) {
      window.clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    const canvas = this.canvasRef_display.current;
    if (canvas) {
      canvas.removeEventListener("pointermove", this.handleEditorCoordinateMove);
      canvas.removeEventListener("pointerleave", this.handleEditorCoordinateLeave);
    }
    this.mapCanvasWorker.terminate();
    this.resampleWorker.terminate();
  }

  render() {
    const {
      getLocaleString,
      optionValue_mapSize_x, // map size in maps
      optionValue_mapSize_y,
      optionValue_cropImage,
      optionValue_showGridOverlay,
      optionValue_showPixelGrid,
      optionValue_resizeMethod,
      onFileDialogEvent,
      uploadedImage,
      pixelEdits,
      quantisationAccuracy,
    } = this.props;
    const {
      workerProgress,
      detectedPixelScale,
      editorEnabled,
      editorTool,
      editorColour,
      editorColours,
      editorHistoryDepth,
      editorRedoDepth,
      editorSelection,
      editorClipboardInfo,
      editorStatus,
      compareBefore,
      compareTarget,
      checkpoints,
      viewStatus,
      viewFit,
      viewportMaxHeight,
      fullscreen,
    } = this.state;
    let editedPixelCount = 0;
    let maskedPixelCount = 0;
    let protectedPixelCount = 0;
    if (editorEnabled) {
      for (const value of Object.values(pixelEdits || {})) {
        editedPixelCount += 1;
        if (value === "mask") maskedPixelCount += 1;
        if (value === "protect") protectedPixelCount += 1;
      }
    }
    const viewScale = this.getViewScale();
    const canvasWidth = Math.max(1, Math.round(viewScale * 128 * optionValue_mapSize_x));
    /* Smaller than 1:1 the map is smoothed, the way it blends when looked
       at from a distance; at 1:1 and above every block stays sharp. */
    const smoothClass = viewScale < 1 ? " mapCanvasSmooth" : "";
    const showProxy = this.needsViewProxy(viewScale);
    const overlayShown = this.isOverlayShown();
    const selectedCheckpoint = this.getCheckpoint(this.state.compareTarget);
    const peekStatus = this.getPeekStatus();
    const devicePixelRatio = window.devicePixelRatio || 1;
    const proxyWidth = Math.max(1, Math.round(canvasWidth * devicePixelRatio));
    const proxyHeight = Math.max(1, Math.round((canvasWidth * devicePixelRatio * optionValue_mapSize_y) / optionValue_mapSize_x));
    return (
      <div className={`section mapPreviewDiv${fullscreen ? " mapPreviewFullscreen" : ""}`} ref={this.sectionRef}>
        <h2>{getLocaleString("MAP-PREVIEW/TITLE")}</h2>
        <input type="file" className="imgUpload" ref={this.fileInputRef} onChange={onFileDialogEvent} />
        <div className={`pixelEditor${editorEnabled ? "" : " pixelEditorClosed"}`}>
          <div className="pixelEditorRow">
            <button
              type="button"
              className={`pixelEditorToggle${editorEnabled ? " active" : ""}`}
              onClick={this.onToggleEditor}
              disabled={!uploadedImage}
              title={this.t("PIXEL-EDITOR/TITLE-TT", "Per-pixel edits included in PNG and .litematic")}
            >
              {this.t("PIXEL-EDITOR/TITLE", "Pixel editor")}
            </button>
            {editorEnabled ? (
              <React.Fragment>
                <span className="pixelEditorTools">
                  {EDITOR_TOOLS.map(([tool, labelKey, labelFallback, hotkey]) => {
                    const label = this.t(labelKey, labelFallback);
                    return (
                      <button
                        key={tool}
                        type="button"
                        className={editorTool === tool ? "active" : ""}
                        onClick={() => this.setEditorTool(tool)}
                        title={`${label} (${hotkey})`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </span>
                <label className="pixelEditorInlineControl">
                  <span>{this.t("PIXEL-EDITOR/BRUSH-SIZE", "Size")}</span>
                  <select
                    value={this.state.editorBrushSize}
                    onChange={(event) => this.setState({ editorBrushSize: parseInt(event.target.value) })}
                  >
                    {EDITOR_BRUSH_SIZES.map((size) => (
                      <option key={size} value={size}>{size}×{size}</option>
                    ))}
                  </select>
                </label>
                <label
                  className="pixelEditorInlineControl pixelEditorTolerance"
                  style={{ visibility: editorTool === "wand" ? "visible" : "hidden" }}
                >
                  <span>{this.t("PIXEL-EDITOR/TOLERANCE", "Tolerance")}</span>
                  <input
                    ref={this.toleranceRef}
                    type="range"
                    min="0"
                    max="100"
                    step="5"
                    value={this.state.editorWandTolerance}
                    onChange={(event) => this.setState({ editorWandTolerance: parseInt(event.target.value) })}
                    disabled={editorTool !== "wand"}
                  />
                  <b>{this.state.editorWandTolerance}</b>
                </label>
                <span className="pixelEditorCoords" ref={this.coordsRef}>X: – Y: –</span>
                <span className="pixelEditorCount">
                  {editedPixelCount
                    ? `${editedPixelCount} px${maskedPixelCount ? ` · ${this.t("PIXEL-EDITOR/COUNT-MASK", "mask:")} ${maskedPixelCount}` : ""}${
                        protectedPixelCount
                          ? ` · ${this.t("PIXEL-EDITOR/COUNT-PROTECT", "protect:")} ${protectedPixelCount}`
                          : ""
                      }`
                    : this.t("PIXEL-EDITOR/COUNT-EMPTY", "no edits")}
                </span>
              </React.Fragment>
            ) : (
              <span className="pixelEditorHint">{this.t("PIXEL-EDITOR/TOGGLE-HINT", "Per-pixel edits included in PNG and .litematic")}</span>
            )}
          </div>
          {editorEnabled ? (
            <React.Fragment>
              <div className="pixelEditorPalette">
                {editorColour ? (
                  <span
                    className="pixelEditorSwatch pixelEditorSwatchCurrent"
                    style={{ backgroundColor: editorColour }}
                    title={`${this.t("PIXEL-EDITOR/CURRENT-COLOUR", "Current colour")} ${editorColour}`}
                  />
                ) : null}
                {editorColours.map((colour) => (
                  <button
                    key={colour}
                    type="button"
                    className={`pixelEditorSwatch${editorColour === colour ? " active" : ""}`}
                    style={{ backgroundColor: colour }}
                    title={colour}
                    aria-label={`${this.t("PIXEL-EDITOR/COLOUR-ARIA", "Colour")} ${colour}`}
                    onClick={() => this.setState({ editorColour: colour, editorTool: "paint", editorStatus: "" })}
                  />
                ))}
                {!editorColours.length ? <span className="pixelEditorHint">{this.t("PIXEL-EDITOR/WAIT-PREVIEW", "Wait for the preview first.")}</span> : null}
              </div>
              <div className="pixelEditorRow pixelEditorActions">
                <button type="button" onClick={this.undoEditor} disabled={!editorHistoryDepth}>
                  {this.t("PIXEL-EDITOR/UNDO", "Undo")}
                </button>
                <button type="button" onClick={this.redoEditor} disabled={!editorRedoDepth}>
                  {this.t("PIXEL-EDITOR/REDO", "Redo")}
                </button>
                <label
                  className="studioCheck pixelEditorShapeFill"
                  style={{ visibility: EDITOR_SHAPE_TOOLS.includes(editorTool) ? "visible" : "hidden" }}
                >
                  <input
                    type="checkbox"
                    checked={this.state.editorShapeFilled}
                    onChange={() => this.setState({ editorShapeFilled: !this.state.editorShapeFilled })}
                    disabled={!EDITOR_SHAPE_TOOLS.includes(editorTool)}
                  />
                  <span>{this.t("PIXEL-EDITOR/FILL-SHAPE", "Fill shape")}</span>
                </label>
                <button type="button" onClick={this.clearEditorEdits} disabled={!editedPixelCount}>
                  {this.t("PIXEL-EDITOR/RESET", "Reset edits")}
                </button>
                <span className="pixelEditorHint">{this.t("PIXEL-EDITOR/HINT", "LMB selected tool, RMB erase. Shift constrains shapes.")}</span>
              </div>
              <div className="pixelEditorRow">
                <span className="pixelEditorHint">
                  {this.t("PIXEL-EDITOR/HOTKEYS", "Hotkeys: B/E/I/M/F/L/U/O/R, Ctrl+Z, Ctrl+Shift+Z, Ctrl+C, Ctrl+V, Delete.")}
                </span>
              </div>
            </React.Fragment>
          ) : null}
        </div>
        {/* View bar: zoom of the map, full screen, before/after and checkpoints. */}
        <div className="pixelEditor mapViewBar">
          <div className="pixelEditorRow">
            <span className="pixelEditorZoom" title={this.t("MAP-PREVIEW/ZOOM-TT", "Ctrl/⌘ + mouse wheel over the map also zooms")}>
              <button
                type="button"
                onClick={this.decreasePreviewScale}
                title={getLocaleString("MAP-PREVIEW/SCALE-MINUS-TT")}
                aria-label={getLocaleString("MAP-PREVIEW/SCALE-MINUS-TT")}
              >
                −
              </button>
              <span className="mapViewScale">{formatViewScale(viewScale)}</span>
              <button
                type="button"
                onClick={this.increasePreviewScale}
                title={getLocaleString("MAP-PREVIEW/SCALE-PLUS-TT")}
                aria-label={getLocaleString("MAP-PREVIEW/SCALE-PLUS-TT")}
              >
                +
              </button>
              <button
                type="button"
                className={viewFit ? "active" : ""}
                onClick={this.fitPreviewScale}
                title={this.t("MAP-PREVIEW/FIT-TT", "Zoom so the whole map is visible")}
              >
                {this.t("MAP-PREVIEW/FIT", "Fit")}
              </button>
              <button type="button" onClick={this.setPreviewScaleOne} title={getLocaleString("MAP-PREVIEW/SCALE-1TO1-TT")}>
                1:1
              </button>
              <button
                type="button"
                className={`mapViewFullscreenButton${fullscreen ? " active" : ""}`}
                onClick={this.toggleFullscreen}
                title={this.t("MAP-PREVIEW/FULLSCREEN-TT", "Show the map on the whole screen. Esc leaves.")}
              >
                {fullscreen ? this.t("MAP-PREVIEW/FULLSCREEN-EXIT", "Exit full screen") : this.t("MAP-PREVIEW/FULLSCREEN", "Full screen")}
              </button>
            </span>
            <span className="mapViewCompare">
              <button
                type="button"
                className={`pixelEditorToggle compareBeforeButton${compareBefore ? " active" : ""}`}
                onPointerDown={this.onComparePointerDown}
                onPointerUp={this.onComparePointerEnd}
                onPointerLeave={this.onComparePointerEnd}
                onPointerCancel={this.onComparePointerEnd}
                onClick={this.onCompareClick}
                disabled={!uploadedImage}
                aria-pressed={compareBefore}
                title={this.t("MAP-PREVIEW/COMPARE-TT", "Click to switch between the map as it is now and the picture chosen on the right. Hold to peek.")}
              >
                {this.t("MAP-PREVIEW/COMPARE", "Before/after")}
              </button>
              <select
                value={compareTarget}
                onChange={this.onCompareTargetChange}
                disabled={!uploadedImage}
                title={this.t("MAP-PREVIEW/COMPARE-TARGET-TT", "What the Before/after button shows")}
                aria-label={this.t("MAP-PREVIEW/COMPARE-TARGET-TT", "What the Before/after button shows")}
              >
                <option value="original">{this.t("MAP-PREVIEW/COMPARE-ORIGINAL", "Original image")}</option>
                {checkpoints.map((checkpoint) => (
                  <option key={checkpoint.id} value={checkpoint.id}>
                    {this.getCheckpointLabel(checkpoint)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={this.addCheckpoint}
                disabled={!uploadedImage}
                title={this.t("MAP-PREVIEW/CHECKPOINT-ADD-TT", "Remember how the map looks now and the settings that made it, to compare with it or go back to it later")}
              >
                {this.t("MAP-PREVIEW/CHECKPOINT-ADD", "+ Checkpoint")}
              </button>
              {/* Going back to a checkpoint and deleting it only make sense
                  when one is chosen in the list: the buttons appear then,
                  and say which checkpoint they act on. */}
              {selectedCheckpoint ? (
                <React.Fragment>
                  <button
                    type="button"
                    className="checkpointGoBack"
                    onClick={this.restoreCheckpoint}
                    title={this.t("MAP-PREVIEW/CHECKPOINT-RESTORE-TT", "Put the settings, blocks and pixel edits back to what they were when this checkpoint was made")}
                  >
                    {this.t("MAP-PREVIEW/CHECKPOINT-RESTORE", "↩ Go back to checkpoint {n}").replace("{n}", String(selectedCheckpoint.number))}
                  </button>
                  <button
                    type="button"
                    onClick={this.removeCheckpoint}
                    title={this.t("MAP-PREVIEW/CHECKPOINT-DELETE-TT", "Delete the chosen checkpoint")}
                    aria-label={this.t("MAP-PREVIEW/CHECKPOINT-DELETE-TT", "Delete the chosen checkpoint")}
                  >
                    ✕
                  </button>
                </React.Fragment>
              ) : null}
            </span>
            <span className="mapViewStatus" role="status">
              {peekStatus ||
                (compareBefore
                  ? this.t("MAP-PREVIEW/COMPARE-SHOWING", "Showing: {name}").replace("{name}", this.getCompareTargetLabel())
                  : viewStatus)}
            </span>
          </div>
        </div>
        <div
          className={`mapViewport${overlayShown ? " mapViewportComparing" : ""}`}
          ref={this.viewportRef}
          style={fullscreen || !viewportMaxHeight ? undefined : { maxHeight: `${viewportMaxHeight}px` }}
          onPointerDown={this.onViewPointerDown}
          onPointerMove={this.onViewPointerMove}
          onPointerUp={this.onViewPointerEnd}
          onPointerCancel={this.onViewPointerEnd}
        >
        <div className="mapCanvasWrap">
          <span
            className="gridOverlay"
            style={{
              backgroundImage: `url(${IMG_GridOverlay})`,
              display: optionValue_showGridOverlay ? "block" : "none",
              /* Размеры в процентах: оверлей остаётся на месте при любом
                 масштабе канваса (в т.ч. когда он сжат по ширине окна). */
              backgroundSize: `${(100 / optionValue_mapSize_x).toFixed(4)}% ${(100 / optionValue_mapSize_y).toFixed(4)}%`,
            }}
          />
          {optionValue_showPixelGrid ? (
            <span
              className="pixelGridOverlay"
              style={{
                /* Одна клетка сетки — один блок карты. */
                backgroundSize: `${(100 / (128 * optionValue_mapSize_x)).toFixed(5)}% ${(100 / (128 * optionValue_mapSize_y)).toFixed(5)}%`,
              }}
            />
          ) : null}
          <canvas
            className={`mapCanvas${editorEnabled ? " mapCanvasEditing" : ""}${smoothClass}${overlayShown || showProxy ? " mapCanvasCovered" : ""}`}
            width={128 * optionValue_mapSize_x}
            height={128 * optionValue_mapSize_y}
            ref={this.canvasRef_display}
            style={{
              width: `${canvasWidth.toString()}px`,
              touchAction: editorEnabled ? "none" : undefined,
              cursor: editorEnabled
                ? editorTool === "pick" || editorTool === "select"
                  ? "crosshair"
                  : editorTool === "move"
                    ? "move"
                    : "cell"
                : fullscreen
                  ? "default"
                  : "pointer",
            }}
            onClick={() => {
              /* Not after dragging the map, and not in full screen: a file
                 dialog would throw the browser out of it. */
              if (!editorEnabled && !fullscreen && !this.suppressCanvasClick) this.fileInputRef.current.click();
            }}
            onPointerDown={this.onEditorPointerDown}
            onPointerMove={this.onEditorPointerMove}
            onPointerUp={this.finishEditorStroke}
            onPointerCancel={this.onEditorPointerCancel}
            onContextMenu={(event) => {
              if (editorEnabled) event.preventDefault();
            }}
          />
          {/* The picture the map is compared with. It exists only while the
              comparison is on: every extra canvas of a large map costs a
              lot of memory. */}
          {overlayShown ? (
            <canvas
              className={`compareOverlay${smoothClass}${showProxy ? " mapCanvasCovered" : ""}`}
              width={128 * optionValue_mapSize_x}
              height={128 * optionValue_mapSize_y}
              ref={this.canvasRef_compare}
            />
          ) : null}
          {/* Zoomed out: an averaged copy of whatever is shown above. */}
          {showProxy ? <canvas className="mapViewProxy" width={proxyWidth} height={proxyHeight} ref={this.canvasRef_proxy} /> : null}
          {/* Оверлеи редактора создаются только когда редактор включён:
              на большой карте каждый лишний холст — это сотни мегабайт. */}
          {editorEnabled ? (
            <React.Fragment>
              <canvas
                className="pixelEditorOverlay"
                width={128 * optionValue_mapSize_x}
                height={128 * optionValue_mapSize_y}
                ref={this.canvasRef_editor}
              />
              <canvas
                className="pixelEditorSelectionOverlay"
                width={128 * optionValue_mapSize_x}
                height={128 * optionValue_mapSize_y}
                ref={this.canvasRef_selection}
              />
            </React.Fragment>
          ) : null}
          <canvas className="displayNone" width={128 * optionValue_mapSize_x} height={128 * optionValue_mapSize_y} ref={this.canvasRef_source}></canvas>
        </div>
        </div>
        {editorEnabled && editorSelection ? (
          <div className="pixelEditorSelectionBar" role="toolbar" aria-label={this.t("PIXEL-EDITOR/ACTIONS-ARIA", "Selection actions")}>
            <span className="pixelEditorSelectionLabel">
              {this.t("PIXEL-EDITOR/SELECTION", "Selection")} {editorSelection.width}×{editorSelection.height}
            </span>
            <button type="button" onClick={this.copyEditorSelection}>
              {this.t("PIXEL-EDITOR/COPY", "Copy")}
            </button>
            <button type="button" onClick={this.pasteEditorSelection} disabled={!editorClipboardInfo}>
              {this.t("PIXEL-EDITOR/PASTE", "Paste")}
            </button>
            <button type="button" onClick={this.fillEditorSelection} disabled={!editorColour}>
              {this.t("PIXEL-EDITOR/FILL", "Fill selection")}
            </button>
            <button type="button" onClick={this.eraseEditorSelection}>
              {this.t("PIXEL-EDITOR/ERASE", "Erase")}
            </button>
            <button type="button" onClick={() => this.transformEditorSelection("flip-h")} title={this.t("PIXEL-EDITOR/FLIP-H", "Flip horizontally")}>↔</button>
            <button type="button" onClick={() => this.transformEditorSelection("flip-v")} title={this.t("PIXEL-EDITOR/FLIP-V", "Flip vertically")}>↕</button>
            <button type="button" onClick={() => this.transformEditorSelection("rotate")} title={this.t("PIXEL-EDITOR/ROTATE", "Rotate 90°")}>⟳</button>
            <button type="button" onClick={this.clearEditorSelection}>
              {this.t("PIXEL-EDITOR/DESELECT", "Deselect")}
            </button>
            <span className="pixelEditorStatus">{editorStatus}</span>
          </div>
        ) : null}
        <div className="mapResolutionAndZoom">
          <div>
            <Tooltip tooltipText={getLocaleString("MAP-PREVIEW/BEST-RESOLUTION-TT")}>
              <small>{`${(128 * optionValue_mapSize_x).toString()}x${(128 * optionValue_mapSize_y).toString()}`}</small>
            </Tooltip>{" "}
            <small className="pixelModeHint">
              {optionValue_resizeMethod === "pixel"
                ? detectedPixelScale > 1
                  ? getLocaleString("MAP-PREVIEW/SCALE-PIXEL-N").replace("{n}", String(detectedPixelScale))
                  : getLocaleString("MAP-PREVIEW/SCALE-PIXEL-1TO1")
                : optionValue_resizeMethod === "lanczos"
                  ? "Lanczos"
                  : getLocaleString("MAP-PREVIEW/SCALE-SMOOTH")}
            </small>
            <Tooltip tooltipText={getLocaleString("MAP-PREVIEW/ASPECT-RATIO-MISMATCH-TT")}>
              <small
                className="mapResWarning"
                style={{
                  display:
                    uploadedImage === null || uploadedImage.height * optionValue_mapSize_x === uploadedImage.width * optionValue_mapSize_y ? "none" : "inline",
                  color: optionValue_cropImage === CropModes.OFF.uniqueId ? "red" : "orange",
                }}
              >
                {uploadedImage === null ? null : `${uploadedImage.width.toString()}x${uploadedImage.height.toString()}`}
              </small>
            </Tooltip>
            {/* Точность квантования: сколько пикселей попали в палитру
                точно. Подробности — в подсказке, чтобы строка оставалась
                короткой. */}
            <PaletteAccuracy accuracy={quantisationAccuracy} getLocaleString={getLocaleString} />
          </div>
        </div>
        <div
          className="progress"
          style={
            [0, 1].includes(workerProgress)
              ? {
                  display: "unset",
                  visibility: "hidden",
                }
              : { display: "block" }
          }
        >
          <span className="progressText">{`${Math.floor(workerProgress * 100)}%`}</span>
          <div
            className="progressDiv"
            style={{
              width: `${Math.floor(workerProgress * 100)}%`,
            }}
          />
        </div>
      </div>
    );
  }
}

export default MapPreview;
