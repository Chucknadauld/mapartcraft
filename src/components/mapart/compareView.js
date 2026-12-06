/* ==========================================================================
   compareView.js — сравнение «было/стало» (этап 4, пункт 4.2)
   ==========================================================================
   Фильтры очистки (шумоподавление, края, островки) применяются мгновенно,
   и сравнивать не с чем: результат сразу становится новой картинкой.

   Здесь две картинки:
     «до» — то, что было до очистки: та же картинка после масштабирования
            и предобработки, но до фильтров. Она уже лежит в скрытом
            холсте источника, поэтому показывается мгновенно — второй
            рендер не нужен;
     «после» — пиксели последнего рендера.

   Функции вынесены отдельно от компонента, чтобы их можно было
   проверить без браузера.
   ========================================================================== */

/**
 * Показывает картинку до очистки.
 *
 * @param {CanvasRenderingContext2D} context контекст видимого холста
 * @param {HTMLCanvasElement} source        холст-источник (до очистки)
 * @param {number} width  ширина видимого холста
 * @param {number} height высота видимого холста
 * @returns {boolean} получилось ли нарисовать
 */
export function drawCompareBefore(context, source, width, height) {
  if (!context || !source) return false;
  context.imageSmoothingEnabled = false;
  context.clearRect(0, 0, width, height);
  context.drawImage(source, 0, 0, width, height);
  return true;
}

/**
 * Возвращает картинку после очистки.
 *
 * @param {CanvasRenderingContext2D} context контекст видимого холста
 * @param {ImageData} imageData пиксели последнего рендера
 * @returns {boolean} получилось ли нарисовать
 */
export function drawCompareAfter(context, imageData) {
  if (!context || !imageData) return false;
  context.putImageData(imageData, 0, 0);
  return true;
}

/**
 * Draws a checkpoint: a picture of the map remembered earlier.
 *
 * A checkpoint made for the same map size is copied pixel for pixel. If the
 * size of the map has changed since, the checkpoint is stretched over the
 * new size, so it can still be compared by eye.
 *
 * @param {CanvasRenderingContext2D} context context of the comparison canvas
 * @param {ImageData} imageData pixels of the checkpoint
 * @param {number} width  width of the comparison canvas
 * @param {number} height height of the comparison canvas
 * @param {function(number, number): HTMLCanvasElement} createCanvas makes a
 *        temporary canvas; only needed when the sizes differ
 * @returns {boolean} whether something was drawn
 */
export function drawCompareCheckpoint(context, imageData, width, height, createCanvas) {
  if (!context || !imageData) return false;
  if (imageData.width === width && imageData.height === height) {
    context.putImageData(imageData, 0, 0);
    return true;
  }
  if (!createCanvas) return false;
  const temporary = createCanvas(imageData.width, imageData.height);
  temporary.getContext("2d").putImageData(imageData, 0, 0);
  context.imageSmoothingEnabled = false;
  context.clearRect(0, 0, width, height);
  context.drawImage(temporary, 0, 0, width, height);
  return true;
}

/* Above this many pixels the halving below would need too much memory for
   its temporary canvases, and the picture is shrunk in one step instead. */
const DOWNSCALE_HALVING_MAX_PIXELS = 64 * 1024 * 1024;

/**
 * Draws a shrunk copy of the map for a zoomed-out view.
 *
 * A browser shrinks a canvas by sampling a few pixels and skipping the
 * rest. On a dithered map that leaves grain that is not there when the map
 * is looked at from a distance. Here the picture is halved step by step —
 * each halving is an exact average of 2x2 pixels — until it is close to the
 * wanted size, so every block of the map takes part in the result.
 *
 * @param {CanvasRenderingContext2D} context context of the small canvas
 * @param {HTMLCanvasElement} source the map at full size
 * @param {number} width  width of the small canvas
 * @param {number} height height of the small canvas
 * @param {function(number, number): HTMLCanvasElement} createCanvas makes a
 *        temporary canvas
 * @returns {boolean} whether something was drawn
 */
export function drawDownscaled(context, source, width, height, createCanvas) {
  if (!context || !source || !source.width || !source.height || !(width > 0) || !(height > 0)) return false;
  let current = source;
  let currentWidth = source.width;
  let currentHeight = source.height;
  const halving = createCanvas && currentWidth * currentHeight <= DOWNSCALE_HALVING_MAX_PIXELS;
  while (halving && currentWidth >= width * 2 && currentHeight >= height * 2 && currentWidth > 1 && currentHeight > 1) {
    const nextWidth = Math.ceil(currentWidth / 2);
    const nextHeight = Math.ceil(currentHeight / 2);
    const half = createCanvas(nextWidth, nextHeight);
    const halfContext = half.getContext("2d");
    halfContext.imageSmoothingEnabled = true;
    halfContext.drawImage(current, 0, 0, currentWidth, currentHeight, 0, 0, nextWidth, nextHeight);
    current = half;
    currentWidth = nextWidth;
    currentHeight = nextHeight;
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.clearRect(0, 0, width, height);
  context.drawImage(current, 0, 0, currentWidth, currentHeight, 0, 0, width, height);
  return true;
}
