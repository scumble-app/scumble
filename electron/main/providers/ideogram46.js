// Ideogram 4.6's size rules, shared by every host that sends a new image at an exact size (item 86): Comfy Router's
// `size` "WxH", Comfy Cloud's IdeogramTextToImageApi `model.width` / `model.height` (size "custom"), fal's
// `image_size {width, height}`, Replicate's and Ideogram's own `size`. From Ideogram's published Generate reference
// (developer.ideogram.ai, read 2026-12-10): multiples of 32, at least 256 a side, no side above 8192, at most
// 4096 x 4096 pixels, a ratio up to 6:1; `very_low` renders at most 2048 x 2048.
"use strict";

const { fitPixels } = require("./util");

const SIZE = { step: 32, max: 8192, minPixels: 256 * 256, maxPixels: 16777216, maxRatio: 6 };
const VERY_LOW = 2048 * 2048;
const SIDE_MIN = 256;

/**
 * The exact size for an asked w x h at `quality`: on the 32 px grid, at most 16.7 MP (2048 x 2048 on very_low), 6:1;
 * a side under 256 (only a very steep shape at the area floor) goes up to 256 with the long one held to the ratio.
 * `maxSide` lowers the 8192 a side for a host that takes less (fal: 4096).
 */
function size(width, height, quality, maxSide = SIZE.max) {
    const max = Math.min(SIZE.max, +maxSide > 0 ? +maxSide : SIZE.max);
    let [w, h] = fitPixels(+width, +height, { ...SIZE, max, maxPixels: quality === "very_low" ? VERY_LOW : SIZE.maxPixels });
    if (Math.min(w, h) < SIDE_MIN) {
        const k = SIDE_MIN / Math.min(w, h), step = SIZE.step;
        const long = (v) => Math.min(SIDE_MIN * SIZE.maxRatio, max, Math.ceil(v * k / step) * step);
        [w, h] = w < h ? [SIDE_MIN, long(h)] : [long(w), SIDE_MIN];
    }
    return [w, h];
}

module.exports = { SIZE, VERY_LOW, SIDE_MIN, size };
