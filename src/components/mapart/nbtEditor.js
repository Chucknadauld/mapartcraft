import React, { useEffect, useRef, useState } from "react";

import MapModes from "./json/mapModes.json";
import SupportedVersions from "./json/supportedVersions.json";
import WhereSupportBlocksModes from "./json/whereSupportBlocksModes.json";
import WorkerBuilder from "./workers/worker-builder";
import NBTWorker from "./workers/nbt";
import { gzipBytes } from "./gzip";
import { rotateMapTiles, mapRotationKey } from "./mapRotation";
import { ALPHA_COLOUR_SET_ID, decodeMapartNBT, mapsForPixels, rotatePixels90, shufflePixels } from "./nbtEdit";

import "./nbtEditor.css";

const TONES = ["dark", "normal", "light"];
const UNDO_LIMIT = 30;
const STAIRCASES = MapModes.SCHEMATIC_NBT.staircaseModes;

/* Upload a map-art NBT, paint it with its own colours, rotate it, and
   download it again. The new NBT is staircased from scratch, so rotating
   keeps the shading right. */
export default function NbtEditor(props) {
  const { getLocaleString, coloursJSON, optionValue_version, optionValue_staircasing, onClose } = props;
  const t = (key, fallback) => getLocaleString(`NBT-EDITOR/${key}`, fallback);

  const [art, setArt] = useState(null); // { name, width, height, pixels, selectedBlocks }
  const [error, setError] = useState(null);
  const [tool, setTool] = useState(null); // null (look only) | "paint" | "turnMap"
  const [colour, setColour] = useState(null); // [r, g, b, a]
  const [exporting, setExporting] = useState(false);
  const [, setUndoCount] = useState(0);
  const canvasRef = useRef(null);
  const undoRef = useRef([]);
  const strokeRef = useRef(null);
  const workerRef = useRef(null);
  const inputRef = useRef(null);
  const [shuffle, setShuffle] = useState(0); // 0–100
  const shuffleBaseRef = useRef(null); // picture before the current shuffle

  useEffect(() => () => workerRef.current && workerRef.current.terminate(), []);

  useEffect(() => {
    if (!art || !canvasRef.current) return;
    canvasRef.current.getContext("2d").putImageData(new ImageData(art.pixels, art.width, art.height), 0, 0);
  }, [art]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const onFile = (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file) loadFile(file);
  };

  const onDrop = (e) => {
    e.preventDefault();
    if (e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]);
  };

  const loadFile = (file) => {
    file.arrayBuffer().then((buffer) => {
      try {
        const decoded = decodeMapartNBT(buffer, coloursJSON, optionValue_version.MCVersion);
        undoRef.current = [];
        setUndoCount(0);
        setError(null);
        setArt({ ...decoded, name: file.name.replace(/\.(nbt|litematic|schem|schematic)$/i, "") });
        const first = Object.keys(decoded.selectedBlocks).find((id) => id !== ALPHA_COLOUR_SET_ID);
        setColour(first ? [...coloursJSON[first].tonesRGB.normal, 255] : [0, 0, 0, 0]);
      } catch (err) {
        setError(err.message || String(err));
      }
    });
  };

  const pushUndo = () => {
    shuffleBaseRef.current = null;
    setShuffle(0);
    undoRef.current.push({ ...art, pixels: art.pixels.slice() });
    if (undoRef.current.length > UNDO_LIMIT) undoRef.current.shift();
    setUndoCount(undoRef.current.length);
  };

  const undo = () => {
    const previous = undoRef.current.pop();
    if (!previous) return;
    shuffleBaseRef.current = null;
    setShuffle(0);
    setUndoCount(undoRef.current.length);
    setArt(previous);
  };

  const pixelAt = (e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * art.width);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * art.height);
    return x >= 0 && y >= 0 && x < art.width && y < art.height ? [x, y] : null;
  };

  const paint = (x, y) => {
    const p = (y * art.width + x) * 4;
    art.pixels.set(colour, p);
    const ctx = canvasRef.current.getContext("2d");
    if (colour[3] === 0) ctx.clearRect(x, y, 1, 1);
    else {
      ctx.fillStyle = `rgb(${colour[0]},${colour[1]},${colour[2]})`;
      ctx.fillRect(x, y, 1, 1);
    }
  };

  // Fills the gap between two pointer events so fast strokes stay unbroken.
  const paintLine = ([x0, y0], [x1, y1]) => {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let s = 0; s <= steps; s++) paint(Math.round(x0 + ((x1 - x0) * s) / steps), Math.round(y0 + ((y1 - y0) * s) / steps));
  };

  const onPointerDown = (e) => {
    const at = pixelAt(e);
    if (!at) return;
    if (tool === "turnMap") {
      pushUndo();
      const pixels = art.pixels.slice();
      rotateMapTiles(pixels, art.width / 128, art.height / 128, { [mapRotationKey(Math.floor(at[0] / 128), Math.floor(at[1] / 128))]: 1 });
      setArt({ ...art, pixels });
      return;
    }
    if (e.altKey || e.button === 2) {
      const p = (at[1] * art.width + at[0]) * 4;
      setColour(Array.from(art.pixels.slice(p, p + 4)));
      return;
    }
    if (tool !== "paint") return;
    pushUndo();
    e.currentTarget.setPointerCapture(e.pointerId);
    strokeRef.current = at;
    paint(at[0], at[1]);
  };

  const onPointerMove = (e) => {
    if (!strokeRef.current) return;
    const at = pixelAt(e);
    if (!at) return;
    paintLine(strokeRef.current, at);
    strokeRef.current = at;
  };

  const onPointerUp = () => {
    strokeRef.current = null;
  };

  const onShuffle = (e) => {
    const value = Number(e.target.value);
    if (!shuffleBaseRef.current) {
      pushUndo();
      shuffleBaseRef.current = art.pixels.slice();
    }
    setShuffle(value);
    setArt({ ...art, pixels: shufflePixels(shuffleBaseRef.current, art.width, art.height, value / 100) });
  };

  const rotateAll = () => {
    pushUndo();
    setArt({ ...art, width: art.height, height: art.width, pixels: rotatePixels90(art.pixels, art.width, art.height) });
  };

  const download = () => {
    const { downloadBlobFile, optionValue_whereSupportBlocks, optionValue_supportBlock } = props;
    // Keep the file's own game version so the download loads in the game it came from.
    const version =
      Object.values(SupportedVersions)
        .filter((v) => art.dataVersion && v.NBTVersion <= art.dataVersion)
        .pop() || optionValue_version;
    const staircasing = [STAIRCASES.CLASSIC.uniqueId, STAIRCASES.VALLEY.uniqueId].includes(optionValue_staircasing)
      ? optionValue_staircasing
      : STAIRCASES.VALLEY.uniqueId;
    setExporting(true);
    if (workerRef.current) workerRef.current.terminate();
    const worker = new WorkerBuilder(NBTWorker);
    workerRef.current = worker;
    worker.onmessage = (e) => {
      if (e.data.head !== "NBT_ARRAY") return;
      worker.terminate();
      gzipBytes(e.data.body.NBT_Array).then((gzipped) => {
        downloadBlobFile(new Blob([gzipped], { type: "application/x-minecraft-level" }), `${art.name}_edited.nbt`);
        setExporting(false);
      });
    };
    worker.onerror = (e) => {
      setExporting(false);
      setError(e.message || "Export failed");
    };
    worker.postMessage({
      head: "CREATE_NBT_JOINED",
      body: {
        coloursJSON,
        MapModes,
        WhereSupportBlocksModes,
        optionValue_version: version,
        optionValue_staircasing: staircasing,
        optionValue_whereSupportBlocks,
        optionValue_supportBlock,
        pixelsData: art.pixels,
        maps: mapsForPixels(art.pixels, art.width, art.height, coloursJSON),
        currentSelectedBlocks: art.selectedBlocks,
      },
    });
  };

  const sameColour = (rgba) => colour && rgba.every((v, i) => v === colour[i]);
  const swatches = art
    ? Object.entries(art.selectedBlocks)
        .filter(([id]) => id !== ALPHA_COLOUR_SET_ID)
        .flatMap(([id, blockId]) =>
          TONES.filter((tone) => art.usedTones.includes(tone)).map((tone) => ({
            key: `${id}-${tone}`,
            rgba: [...coloursJSON[id].tonesRGB[tone], 255],
            label: `${coloursJSON[id].blocks[blockId].displayName} (${tone})`,
          }))
        )
    : [];

  return (
    <div className="nbtEditor" onDragOver={(e) => e.preventDefault()} onDrop={onDrop} role="dialog" aria-modal="true" aria-label={t("TITLE", "Edit NBT")}>
      <div className="nbtEditor_bar">
        <strong>{t("TITLE", "Edit NBT")}</strong>
        <button type="button" className="nbtEditor_button" onClick={() => inputRef.current.click()}>
          {t("UPLOAD", "Upload schematic")}
        </button>
        <input ref={inputRef} type="file" accept=".nbt,.litematic,.schem,.schematic" onChange={onFile} hidden />
        {art && (
          <React.Fragment>
            <button type="button" className="nbtEditor_button" aria-pressed={tool === "paint"} onClick={() => setTool(tool === "paint" ? null : "paint")}>
              {t("PAINT", "Paint")}
            </button>
            <button type="button" className="nbtEditor_button" aria-pressed={tool === "turnMap"} onClick={() => setTool(tool === "turnMap" ? null : "turnMap")}>
              {t("TURN-MAP", "Turn a map 90°")}
            </button>
            <button type="button" className="nbtEditor_button" onClick={rotateAll}>
              {t("ROTATE-ALL", "Rotate all 90°")}
            </button>
            <label className="nbtEditor_shuffle" title={t("SHUFFLE-TT", "Swaps a few pixels with a neighbour in the middle of the map art. The edges stay as they are.")}>
              {t("SHUFFLE", "Shuffle")}
              <input type="range" min="0" max="100" value={shuffle} onChange={onShuffle} />
              <span>{shuffle}%</span>
            </label>
            <button type="button" className="nbtEditor_button" onClick={undo} disabled={undoRef.current.length === 0}>
              {t("UNDO", "Undo")}
            </button>
            <button type="button" className="nbtEditor_button" onClick={download} disabled={exporting}>
              {exporting ? t("EXPORTING", "Exporting…") : t("DOWNLOAD", "Download .nbt")}
            </button>
            <span>
              {art.width}×{art.height} ({art.width / 128}×{art.height / 128} {t("MAPS", "maps")})
            </span>
          </React.Fragment>
        )}
        <button type="button" className="nbtEditor_button nbtEditor_close" onClick={onClose} aria-label={t("CLOSE", "Close")}>
          ✕
        </button>
      </div>
      {error && (
        <p className="nbtEditor_error" role="alert">
          {error}
        </p>
      )}
      {art ? (
        <React.Fragment>
          <div className="nbtEditor_swatches">
            <button
              type="button"
              className="nbtEditor_swatch nbtEditor_swatch_clear"
              aria-pressed={sameColour([0, 0, 0, 0])}
              title={t("ERASE", "Transparent")}
              aria-label={t("ERASE", "Transparent")}
              onClick={() => setColour([0, 0, 0, 0])}
            />
            {swatches.map((s) => (
              <button
                key={s.key}
                type="button"
                className="nbtEditor_swatch"
                aria-pressed={sameColour(s.rgba)}
                title={s.label}
                aria-label={s.label}
                style={{ background: `rgb(${s.rgba[0]},${s.rgba[1]},${s.rgba[2]})` }}
                onClick={() => setColour(s.rgba)}
              />
            ))}
            <span className="nbtEditor_hint">{t("HINT", "Alt-click or right-click picks a colour · Ctrl+Z undoes")}</span>
          </div>
          <div className="nbtEditor_stage">
            <div className="nbtEditor_frame" style={{ width: `min(94vw, calc((100vh - 170px) * ${art.width / art.height}))` }}>
              <canvas
                ref={canvasRef}
                width={art.width}
                height={art.height}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onContextMenu={(e) => e.preventDefault()}
                style={{ cursor: tool === "turnMap" ? "alias" : tool === "paint" ? "crosshair" : "default" }}
              />
              <div className="nbtEditor_grid" style={{ backgroundSize: `${12800 / art.width}% ${12800 / art.height}%` }} />
            </div>
          </div>
        </React.Fragment>
      ) : (
        <p className="nbtEditor_empty">{t("EMPTY", "Upload or drop a map-art .nbt, .litematic, .schem or .schematic here.")}</p>
      )}
    </div>
  );
}
