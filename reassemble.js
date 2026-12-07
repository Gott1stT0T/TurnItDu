/* =========================================================
   TURNITDU — pixel reassembly engine
   Every output pixel is copied from the user's image.
   No tint, no filter, no interpolation.
   ========================================================= */

(() => {
  "use strict";

  const TARGET_GRID = 250;
  const EXPORT_SIZE = 1500;
  const BIN_BITS = 4;
  const BIN_LEVELS = 1 << BIN_BITS;
  const BIN_COUNT = 1 << (BIN_BITS * 3);
  const K_BINS = 12;
  const SPATIAL_WEIGHT = 260;
  const MAP_CHUNK = 3600;
  const WATERMARK_X = 0.8;
  const WATERMARK_Y = 0.9;

  const nextFrame = () =>
    new Promise((resolve) => {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(resolve);
      else setTimeout(resolve, 0);
    });

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function hash32(value) {
    let x = value | 0;
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d);
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b);
    x ^= x >>> 16;
    return x >>> 0;
  }

  function colorDistanceSq(r1, g1, b1, r2, g2, b2) {
    const dr = r1 - r2;
    const dg = g1 - g2;
    const db = b1 - b2;
    return dr * dr * 0.9 + dg * dg * 1.2 + db * db * 0.7;
  }

  function sampleTarget(targetImage) {
    const canvas = document.createElement("canvas");
    canvas.width = TARGET_GRID;
    canvas.height = TARGET_GRID;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.clearRect(0, 0, TARGET_GRID, TARGET_GRID);
    context.drawImage(targetImage, 0, 0, TARGET_GRID, TARGET_GRID);

    const pixels = context.getImageData(0, 0, TARGET_GRID, TARGET_GRID).data;
    const active = [];

    for (let y = 0; y < TARGET_GRID; y += 1) {
      for (let x = 0; x < TARGET_GRID; x += 1) {
        const offset = (y * TARGET_GRID + x) * 4;
        const alpha = pixels[offset + 3];

        if (alpha < 48) continue;
        if (x > TARGET_GRID * WATERMARK_X && y > TARGET_GRID * WATERMARK_Y) continue;

        active.push({
          x,
          y,
          px: (x + 0.5) / TARGET_GRID,
          py: (y + 0.5) / TARGET_GRID,
          r: pixels[offset],
          g: pixels[offset + 1],
          b: pixels[offset + 2]
        });
      }
    }

    return active;
  }

  function sampleSource(sourceImage, sideLength) {
    const canvas = document.createElement("canvas");
    canvas.width = sideLength;
    canvas.height = sideLength;
    const context = canvas.getContext("2d", { willReadFrequently: true });

    const width = sourceImage.naturalWidth || sourceImage.width;
    const height = sourceImage.naturalHeight || sourceImage.height;
    const side = Math.min(width, height);
    const sx = (width - side) / 2;
    const sy = (height - side) / 2;

    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, sideLength, sideLength);
    context.drawImage(sourceImage, sx, sy, side, side, 0, 0, sideLength, sideLength);

    const pixels = context.getImageData(0, 0, sideLength, sideLength).data;
    const total = sideLength * sideLength;
    const colors = new Uint8Array(total * 4);
    const positions = new Float32Array(total * 2);
    const opaque = new Uint8Array(total);
    let opaqueCount = 0;

    for (let y = 0; y < sideLength; y += 1) {
      for (let x = 0; x < sideLength; x += 1) {
        const index = y * sideLength + x;
        const offset = index * 4;
        const alpha = pixels[offset + 3];

        positions[index * 2] = (x + 0.5) / sideLength;
        positions[index * 2 + 1] = (y + 0.5) / sideLength;

        if (alpha >= 16) {
          colors[offset] = pixels[offset];
          colors[offset + 1] = pixels[offset + 1];
          colors[offset + 2] = pixels[offset + 2];
          colors[offset + 3] = 255;
          opaque[index] = 1;
          opaqueCount += 1;
        }
      }
    }

    return { sideLength, colors, positions, opaque, opaqueCount };
  }

  function buildSourceBins(source) {
    const { sideLength, colors, opaque, opaqueCount } = source;
    const total = sideLength * sideLength;
    const counts = new Uint32Array(BIN_COUNT);
    const sums = new Float64Array(BIN_COUNT * 3);

    for (let i = 0; i < total; i += 1) {
      if (!opaque[i]) continue;
      const offset = i * 4;
      const key =
        ((colors[offset] >> (8 - BIN_BITS)) << (BIN_BITS * 2)) |
        ((colors[offset + 1] >> (8 - BIN_BITS)) << BIN_BITS) |
        (colors[offset + 2] >> (8 - BIN_BITS));
      counts[key] += 1;
      sums[key * 3] += colors[offset];
      sums[key * 3 + 1] += colors[offset + 1];
      sums[key * 3 + 2] += colors[offset + 2];
    }

    const starts = new Uint32Array(BIN_COUNT + 1);
    let running = 0;
    for (let i = 0; i < BIN_COUNT; i += 1) {
      starts[i] = running;
      running += counts[i];
    }
    starts[BIN_COUNT] = running;

    const items = new Uint32Array(opaqueCount);
    const cursors = new Uint32Array(BIN_COUNT);
    for (let i = 0; i < total; i += 1) {
      if (!opaque[i]) continue;
      const offset = i * 4;
      const key =
        ((colors[offset] >> (8 - BIN_BITS)) << (BIN_BITS * 2)) |
        ((colors[offset + 1] >> (8 - BIN_BITS)) << BIN_BITS) |
        (colors[offset + 2] >> (8 - BIN_BITS));
      items[starts[key] + cursors[key]] = i;
      cursors[key] += 1;
    }

    const centers = new Float32Array(BIN_COUNT * 3);
    const occupied = [];
    for (let i = 0; i < BIN_COUNT; i += 1) {
      if (!counts[i]) continue;
      occupied.push(i);
      centers[i * 3] = sums[i * 3] / counts[i];
      centers[i * 3 + 1] = sums[i * 3 + 1] / counts[i];
      centers[i * 3 + 2] = sums[i * 3 + 2] / counts[i];
    }

    return { counts, starts, items, centers, occupied };
  }

  function makeNearestBinFinder(bins) {
    const cache = new Map();
    const { centers, occupied } = bins;

    return (r, g, b) => {
      const key =
        ((r >> (8 - BIN_BITS)) << (BIN_BITS * 2)) |
        ((g >> (8 - BIN_BITS)) << BIN_BITS) |
        (b >> (8 - BIN_BITS));

      let cached = cache.get(key);
      if (cached) return cached;

      const nearest = [];
      for (let n = 0; n < occupied.length; n += 1) {
        const bin = occupied[n];
        const distance = colorDistanceSq(
          r,
          g,
          b,
          centers[bin * 3],
          centers[bin * 3 + 1],
          centers[bin * 3 + 2]
        );

        if (nearest.length < K_BINS) {
          nearest.push({ bin, distance });
          nearest.sort((a, b2) => a.distance - b2.distance);
        } else if (distance < nearest[nearest.length - 1].distance) {
          nearest[nearest.length - 1] = { bin, distance };
          nearest.sort((a, b2) => a.distance - b2.distance);
        }
      }

      cached = {
        bins: Int32Array.from(nearest.map((entry) => entry.bin)),
        difficulty: nearest.length ? nearest[0].distance : 0
      };
      cache.set(key, cached);
      return cached;
    };
  }

  class ReassemblyEngine {
    constructor(canvas) {
      this.canvas = canvas;
      this.stage = null;
      this.stats = null;
      this.exportBlob = null;
      this.exportCanvas = null;
      this._token = 0;
      this._raf = 0;
      this._progress = 0;
      this._source = null;
      this._target = null;
      this._particles = null;
      this._targetGridSource = null;
      this._targetImage = null;
      this._onComplete = null;
    }

    cancel() {
      this._token += 1;
      this.stop();
    }

    async build(sourceImage, targetImage, hooks = {}) {
      const token = ++this._token;
      const onStatus = hooks.onStatus || (() => {});
      const onMapProgress = hooks.onMapProgress || (() => {});

      onStatus("decode", "正在读取源图像的颜色…");
      this._targetImage = targetImage;
      this._source = null;
      this._target = null;
      this.exportBlob = null;
      this.exportCanvas = null;

      await nextFrame();
      if (token !== this._token) return null;

      const targetCells = sampleTarget(targetImage);
      if (!targetCells.length) {
        throw new Error("目标图的透明区域太大了，暂时无法重组。");
      }

      onStatus("sample", "正在拆解源图像素…");
      await nextFrame();
      if (token !== this._token) return null;

      const sourceSide = clamp(Math.ceil(Math.sqrt(targetCells.length * 1.045)), 96, 206);
      const source = sampleSource(sourceImage, sourceSide);
      if (!source.opaqueCount) {
        throw new Error("这张图几乎是透明的，没有可以搬运的颜色。");
      }

      onStatus("index", "正在建立颜色索引…");
      await nextFrame();
      if (token !== this._token) return null;

      const bins = buildSourceBins(source);
      const findBins = makeNearestBinFinder(bins);
      const cellCount = targetCells.length;
      const candidateBins = new Int32Array(cellCount * K_BINS);
      const difficulty = new Float32Array(cellCount);

      for (let i = 0; i < cellCount; i += 1) {
        const cell = targetCells[i];
        const nearest = findBins(cell.r, cell.g, cell.b);
        difficulty[i] = nearest.difficulty;
        for (let k = 0; k < K_BINS; k += 1) {
          candidateBins[i * K_BINS + k] = nearest.bins[k] >= 0 ? nearest.bins[k] : -1;
        }
        if (i % 4096 === 0) {
          onMapProgress((i / cellCount) * 0.16);
          await nextFrame();
          if (token !== this._token) return null;
        }
      }

      onStatus("match", "正在为每个像素寻找目标位置…");
      await nextFrame();
      if (token !== this._token) return null;

      const order = new Uint32Array(cellCount);
      for (let i = 0; i < cellCount; i += 1) order[i] = i;
      order.sort((a, b) => {
        const diff = difficulty[b] - difficulty[a];
        if (diff !== 0) return diff;
        return hash32(a + 17) - hash32(b + 17);
      });

      const used = new Uint8Array(source.sideLength * source.sideLength);
      const assignment = new Int32Array(cellCount);
      assignment.fill(-1);
      const binCursor = new Uint32Array(BIN_COUNT);
      const { starts, items, counts } = bins;
      const sourceColors = source.colors;
      const sourcePositions = source.positions;

      // A swap-remove list of every still-unused opaque source pixel. It makes
      // the rare end-game fallback both fast and guaranteed to stay unique.
      const unusedList = new Uint32Array(source.opaqueCount);
      const unusedPos = new Int32Array(used.length);
      unusedPos.fill(-1);
      let unusedCount = 0;
      for (let i = 0; i < used.length; i += 1) {
        if (!source.opaque[i]) continue;
        unusedPos[i] = unusedCount;
        unusedList[unusedCount] = i;
        unusedCount += 1;
      }

      let duplicates = 0;

      for (let rank = 0; rank < cellCount; rank += 1) {
        const targetIndex = order[rank];
        const cell = targetCells[targetIndex];
        let bestCost = Infinity;
        let bestSource = -1;

        for (let k = 0; k < K_BINS; k += 1) {
          const bin = candidateBins[targetIndex * K_BINS + k];
          if (bin < 0) continue;
          const count = counts[bin];
          if (!count) continue;

          const start = starts[bin];
          const cursor = binCursor[bin] % count;

          for (let n = 0; n < count; n += 1) {
            const sourceIndex = items[start + ((cursor + n) % count)];
            if (!source.opaque[sourceIndex] || used[sourceIndex]) continue;

            const offset = sourceIndex * 4;
            const dr = sourceColors[offset] - cell.r;
            const dg = sourceColors[offset + 1] - cell.g;
            const db = sourceColors[offset + 2] - cell.b;
            const colorCost = dr * dr * 0.9 + dg * dg * 1.2 + db * db * 0.7;

            const sx = sourcePositions[sourceIndex * 2];
            const sy = sourcePositions[sourceIndex * 2 + 1];
            const dx = sx - cell.px;
            const dy = sy - cell.py;
            const spatialCost = (dx * dx + dy * dy) * SPATIAL_WEIGHT;
            const cost = colorCost + spatialCost;

            if (cost < bestCost) {
              bestCost = cost;
              bestSource = sourceIndex;
            }
          }

          binCursor[bin] = (cursor + 1) % count;
        }

        if (bestSource < 0 && unusedCount > 0) {
          // The nearest colour buckets were exhausted. Search the remaining
          // unused pixels globally. This keeps the mapping one-to-one.
          let fallbackCost = Infinity;
          for (let n = 0; n < unusedCount; n += 1) {
            const sourceIndex = unusedList[n];
            const offset = sourceIndex * 4;
            const dr = sourceColors[offset] - cell.r;
            const dg = sourceColors[offset + 1] - cell.g;
            const db = sourceColors[offset + 2] - cell.b;
            const cost = dr * dr * 0.9 + dg * dg * 1.2 + db * db * 0.7;
            if (cost < fallbackCost) {
              fallbackCost = cost;
              bestSource = sourceIndex;
            }
          }
        }

        if (bestSource < 0) {
          // Only happens when there are more target cells than opaque source
          // pixels. Reuse the closest source pixel instead of inventing colour.
          duplicates += 1;
          let fallbackCost = Infinity;
          for (let k = 0; k < K_BINS; k += 1) {
            const bin = candidateBins[targetIndex * K_BINS + k];
            if (bin < 0) continue;
            const start = starts[bin];
            const count = counts[bin];
            for (let n = 0; n < count; n += 1) {
              const sourceIndex = items[start + n];
              if (!source.opaque[sourceIndex]) continue;
              const offset = sourceIndex * 4;
              const dr = sourceColors[offset] - cell.r;
              const dg = sourceColors[offset + 1] - cell.g;
              const db = sourceColors[offset + 2] - cell.b;
              const cost = dr * dr * 0.9 + dg * dg * 1.2 + db * db * 0.7;
              if (cost < fallbackCost) {
                fallbackCost = cost;
                bestSource = sourceIndex;
              }
            }
          }
        }

        if (bestSource < 0) {
          throw new Error("没有足够的源图像素来完成这次重组。");
        }

        assignment[targetIndex] = bestSource;

        if (!used[bestSource]) {
          used[bestSource] = 1;
          const position = unusedPos[bestSource];
          if (position >= 0) {
            unusedCount -= 1;
            const last = unusedList[unusedCount];
            unusedList[position] = last;
            unusedPos[last] = position;
            unusedPos[bestSource] = -1;
          }
        }

        if (rank % 512 === 0) {
          onMapProgress(0.16 + (rank / cellCount) * 0.84);
        }

        if (rank > 0 && rank % MAP_CHUNK === 0) {
          await nextFrame();
          if (token !== this._token) return null;
        }
      }

      onMapProgress(1);

      const uses = new Uint16Array(used.length);
      for (let i = 0; i < cellCount; i += 1) uses[assignment[i]] += 1;
      duplicates = 0;
      for (let i = 0; i < uses.length; i += 1) {
        if (uses[i] > 1) duplicates += uses[i] - 1;
      }

      const palette = new Set();
      for (let i = 0; i < cellCount; i += 1) {
        const sourceIndex = assignment[i];
        const offset = sourceIndex * 4;
        palette.add(
          (sourceColors[offset] << 16) | (sourceColors[offset + 1] << 8) | sourceColors[offset + 2]
        );
      }

      // Build a square lookup from target grid cell -> source sample.
      const targetGridSource = new Int32Array(TARGET_GRID * TARGET_GRID);
      targetGridSource.fill(-1);
      for (let i = 0; i < cellCount; i += 1) {
        const cell = targetCells[i];
        targetGridSource[cell.y * TARGET_GRID + cell.x] = assignment[i];
      }

      this._source = source;
      this._target = {
        cells: targetCells,
        gridSource: targetGridSource,
        grid: TARGET_GRID
      };
      this._stats = {
        targetCells: cellCount,
        sourcePixels: source.sideLength * source.sideLength,
        sourceSide: source.sideLength,
        paletteCount: palette.size,
        duplicates,
        colorShift: 0,
        targetGrid: TARGET_GRID,
        exportSize: EXPORT_SIZE
      };

      const particles = this._makeParticles(assignment, targetCells, source);
      this._particles = particles;

      onStatus("stage", "像素已就位，开始重组。");
      await nextFrame();
      if (token !== this._token) return null;

      this._createStage(particles);

      return this._stats;
    }

    _makeParticles(assignment, targetCells, source) {
      const sourceCount = source.sideLength * source.sideLength;
      const uses = new Uint16Array(sourceCount);
      for (let i = 0; i < assignment.length; i += 1) uses[assignment[i]] += 1;

      let extra = 0;
      for (let i = 0; i < sourceCount; i += 1) {
        if (uses[i] > 1) extra += uses[i] - 1;
      }

      const total = sourceCount + extra;
      const src = new Float32Array(total * 2);
      const dst = new Float32Array(total * 2);
      const colors = new Uint8Array(total * 4);
      const delay = new Float32Array(total);
      const curve = new Float32Array(total);
      const active = new Uint8Array(total);
      const primaryTarget = new Int32Array(sourceCount);
      primaryTarget.fill(-1);

      for (let targetIndex = 0; targetIndex < assignment.length; targetIndex += 1) {
        const sourceIndex = assignment[targetIndex];
        if (primaryTarget[sourceIndex] < 0) {
          primaryTarget[sourceIndex] = targetIndex;
        }
      }

      let write = 0;
      for (let sourceIndex = 0; sourceIndex < sourceCount; sourceIndex += 1) {
        this._writeParticle(
          write,
          sourceIndex,
          primaryTarget[sourceIndex],
          source,
          targetCells,
          src,
          dst,
          colors,
          delay,
          curve,
          active,
          uses[sourceIndex] > 0
        );
        write += 1;
      }

      for (let targetIndex = 0; targetIndex < assignment.length; targetIndex += 1) {
        const sourceIndex = assignment[targetIndex];
        if (primaryTarget[sourceIndex] === targetIndex) continue;
        this._writeParticle(
          write,
          sourceIndex,
          targetIndex,
          source,
          targetCells,
          src,
          dst,
          colors,
          delay,
          curve,
          active,
          true
        );
        write += 1;
      }

      return {
        count: total,
        src,
        dst,
        colors,
        delay,
        curve,
        active,
        sourceSide: source.sideLength,
        targetGrid: TARGET_GRID
      };
    }

    _writeParticle(
      index,
      sourceIndex,
      targetIndex,
      source,
      targetCells,
      src,
      dst,
      colors,
      delay,
      curve,
      active,
      isActive
    ) {
      const sourceX = source.positions[sourceIndex * 2];
      const sourceY = source.positions[sourceIndex * 2 + 1];
      src[index * 2] = sourceX;
      src[index * 2 + 1] = sourceY;

      const offset = sourceIndex * 4;
      colors[index * 4] = source.colors[offset];
      colors[index * 4 + 1] = source.colors[offset + 1];
      colors[index * 4 + 2] = source.colors[offset + 2];
      colors[index * 4 + 3] = source.colors[offset + 3];

      const random = (hash32(index + 1) % 1000) / 1000;

      if (!isActive || targetIndex < 0) {
        dst[index * 2] = sourceX;
        dst[index * 2 + 1] = sourceY;
        delay[index] = 0;
        curve[index] = 0;
        active[index] = 0;
        return;
      }

      const cell = targetCells[targetIndex];
      dst[index * 2] = cell.px;
      dst[index * 2 + 1] = cell.py;
      delay[index] = clamp(0.035 + cell.py * 0.3 + random * 0.09, 0.03, 0.46);
      curve[index] = (random - 0.5) * 0.09;
      active[index] = 1;
    }

    _createStage(particles) {
      if (this.stage) this.stage.destroy();
      this.stage = createStage(this.canvas, particles);
    }

    play({ duration = 5200, onProgress = () => {}, onComplete = null } = {}) {
      this.stop();
      this._onComplete = onComplete;
      if (!this.stage) {
        if (onComplete) onComplete();
        return;
      }

      const started = performance.now();
      const token = this._token;
      this._progress = 0;
      this.stage.setProgress(0);

      const tick = (now) => {
        if (token !== this._token) return;
        const t = clamp((now - started) / duration, 0, 1);
        this._progress = t;
        this.stage.setProgress(t);
        onProgress(t);

        if (t < 1) {
          this._raf = requestAnimationFrame(tick);
        } else {
          this._raf = 0;
          if (onComplete) onComplete();
        }
      };

      this._raf = requestAnimationFrame(tick);
    }

    skip() {
      this.stop();
      this._progress = 1;
      if (this.stage) this.stage.setProgress(1);
      const callback = this._onComplete;
      this._onComplete = null;
      if (callback) callback();
    }

    stop() {
      if (this._raf) {
        cancelAnimationFrame(this._raf);
        this._raf = 0;
      }
    }

    async exportPNG() {
      if (this.exportBlob) return this.exportBlob;
      if (!this._target || !this._source) throw new Error("还没有可导出的重组结果。");

      const size = EXPORT_SIZE;
      const grid = TARGET_GRID;
      const cellSize = size / grid;

      const maskCanvas = document.createElement("canvas");
      maskCanvas.width = size;
      maskCanvas.height = size;
      const maskContext = maskCanvas.getContext("2d", { willReadFrequently: true });
      maskContext.imageSmoothingEnabled = true;
      maskContext.imageSmoothingQuality = "high";
      maskContext.clearRect(0, 0, size, size);
      maskContext.drawImage(this._targetImage, 0, 0, size, size);
      const maskPixels = maskContext.getImageData(0, 0, size, size).data;

      const outCanvas = document.createElement("canvas");
      outCanvas.width = size;
      outCanvas.height = size;
      const context = outCanvas.getContext("2d");
      const image = context.createImageData(size, size);
      const out = image.data;

      const gridSource = this._target.gridSource;
      const colors = this._source.colors;

      for (let y = 0; y < size; y += 1) {
        const gy = Math.min(grid - 1, Math.floor(y / cellSize));
        for (let x = 0; x < size; x += 1) {
          const gx = Math.min(grid - 1, Math.floor(x / cellSize));
          const sourceIndex = gridSource[gy * grid + gx];
          if (sourceIndex < 0) continue;

          const dstOffset = (y * size + x) * 4;
          const alpha = maskPixels[dstOffset + 3];
          if (alpha < 8) continue;

          const srcOffset = sourceIndex * 4;
          out[dstOffset] = colors[srcOffset];
          out[dstOffset + 1] = colors[srcOffset + 1];
          out[dstOffset + 2] = colors[srcOffset + 2];
          // Binary alpha keeps every stored RGB value bit-for-bit identical
          // to the source sample. No premultiplication fringes.
          out[dstOffset + 3] = 255;
        }
      }

      context.putImageData(image, 0, 0);
      this.exportCanvas = outCanvas;
      this.exportBlob = await new Promise((resolve, reject) => {
        outCanvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error("无法生成 PNG。"));
        }, "image/png");
      });
      return this.exportBlob;
    }

    async getPreviewURL() {
      const blob = await this.exportPNG();
      return URL.createObjectURL(blob);
    }

    getStats() {
      return this._stats;
    }

    destroy() {
      this.cancel();
      if (this.stage) {
        this.stage.destroy();
        this.stage = null;
      }
      this.exportBlob = null;
      this.exportCanvas = null;
      this._particles = null;
      this._target = null;
      this._source = null;
    }
  }

  /* -------------------------------------------------------
     WebGL renderer
     ------------------------------------------------------- */

  const VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec2 a_src;
layout(location = 2) in vec2 a_dst;
layout(location = 3) in vec4 a_color;
layout(location = 4) in float a_delay;
layout(location = 5) in float a_curve;
layout(location = 6) in float a_active;

uniform float u_progress;
uniform float u_srcCell;
uniform float u_dstCell;

out vec4 v_color;

void main() {
  float t = clamp((u_progress - a_delay) / max(0.0001, 1.0 - a_delay), 0.0, 1.0);
  float e = t * t * (3.0 - 2.0 * t);

  vec2 src = vec2(a_src.x, 1.0 - a_src.y);
  vec2 dst = vec2(a_dst.x, 1.0 - a_dst.y);
  vec2 pos = mix(src, dst, e);

  vec2 direction = dst - src;
  pos += vec2(-direction.y, direction.x) * sin(e * 3.14159265) * a_curve;

  vec2 centered = pos - 0.5;
  float swirl = sin(e * 3.14159265) * 0.035;
  pos = mat2(cos(swirl), -sin(swirl), sin(swirl), cos(swirl)) * centered + 0.5;

  float inactiveFade = 1.0 - smoothstep(0.0, 0.3, u_progress);
  float visible = mix(inactiveFade, 1.0, a_active);
  float cell = mix(u_srcCell, u_dstCell, e) * mix(0.78, 1.0, smoothstep(0.72, 1.0, e));

  vec2 clip = (pos - 0.5) * 2.0 + a_corner * cell * 2.0;
  gl_Position = vec4(clip, 0.0, 1.0);
  v_color = vec4(a_color.rgb, a_color.a * visible);
}
`;

  const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 outColor;
void main() {
  outColor = vec4(v_color.rgb, v_color.a);
}
`;

  function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Shader compile error: ${log}`);
    }
    return shader;
  }

  function createWebGLStage(canvas, particles) {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance"
    });
    if (!gl) throw new Error("WebGL2 unavailable");

    const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Program link error: ${gl.getProgramInfoLog(program)}`);
    }
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    gl.useProgram(program);

    const cornerBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5]),
      gl.STATIC_DRAW
    );
    const cornerLocation = 0;
    gl.enableVertexAttribArray(cornerLocation);
    gl.vertexAttribPointer(cornerLocation, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(cornerLocation, 0);

    const makeBuffer = (data, location, size, type, normalized = false) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, type, normalized, 0, 0);
      gl.vertexAttribDivisor(location, 1);
      return buffer;
    };

    const buffers = [
      makeBuffer(particles.src, 1, 2, gl.FLOAT),
      makeBuffer(particles.dst, 2, 2, gl.FLOAT),
      makeBuffer(particles.colors, 3, 4, gl.UNSIGNED_BYTE, true),
      makeBuffer(particles.delay, 4, 1, gl.FLOAT),
      makeBuffer(particles.curve, 5, 1, gl.FLOAT),
      makeBuffer(new Float32Array(particles.active), 6, 1, gl.FLOAT)
    ];

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);

    const uniforms = {
      progress: gl.getUniformLocation(program, "u_progress"),
      srcCell: gl.getUniformLocation(program, "u_srcCell"),
      dstCell: gl.getUniformLocation(program, "u_dstCell")
    };

    gl.uniform1f(uniforms.srcCell, 1 / particles.sourceSide);
    gl.uniform1f(uniforms.dstCell, 1 / particles.targetGrid);

    let progress = 0;
    let destroyed = false;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round((rect.width || 560) * ratio));
      const height = Math.max(1, Math.round((rect.height || 560) * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
      }
    };

    const draw = () => {
      if (destroyed) return;
      resize();
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(uniforms.progress, progress);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, particles.count);
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    draw();

    return {
      setProgress(value) {
        progress = clamp(value, 0, 1);
        draw();
      },
      draw,
      resize,
      destroy() {
        destroyed = true;
        observer.disconnect();
        buffers.forEach((buffer) => gl.deleteBuffer(buffer));
        gl.deleteBuffer(cornerBuffer);
        gl.deleteProgram(program);
      }
    };
  }

  /* -------------------------------------------------------
     Canvas2D fallback
     ------------------------------------------------------- */

  function createCanvas2DStage(canvas, particles) {
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) throw new Error("Canvas 2D unavailable");

    const colorStrings = new Array(particles.count);
    for (let i = 0; i < particles.count; i += 1) {
      colorStrings[i] = `rgb(${particles.colors[i * 4]},${particles.colors[i * 4 + 1]},${
        particles.colors[i * 4 + 2]
      })`;
    }

    let progress = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round((rect.width || 560) * ratio));
      const height = Math.max(1, Math.round((rect.height || 560) * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
    };

    const draw = () => {
      resize();
      const width = canvas.width;
      const height = canvas.height;
      context.clearRect(0, 0, width, height);
      context.globalAlpha = 1;

      for (let i = 0; i < particles.count; i += 1) {
        const active = particles.active[i];
        const delay = particles.delay[i];
        const t = clamp((progress - delay) / Math.max(0.0001, 1 - delay), 0, 1);
        const e = t * t * (3 - 2 * t);
        const visible = active ? 1 : 1 - clamp(progress / 0.3, 0, 1);
        if (visible <= 0 || particles.colors[i * 4 + 3] === 0) continue;

        let x = particles.src[i * 2] + (particles.dst[i * 2] - particles.src[i * 2]) * e;
        let y =
          particles.src[i * 2 + 1] + (particles.dst[i * 2 + 1] - particles.src[i * 2 + 1]) * e;
        const dx = particles.dst[i * 2] - particles.src[i * 2];
        const dy = particles.dst[i * 2 + 1] - particles.src[i * 2 + 1];
        const arc = Math.sin(e * Math.PI) * particles.curve[i];
        x += -dy * arc;
        y += dx * arc;

        const cell =
          ((1 / particles.sourceSide) * (1 - e) + (1 / particles.targetGrid) * e) *
          (0.78 + 0.22 * clamp((e - 0.72) / 0.28, 0, 1));

        context.globalAlpha = visible;
        context.fillStyle = colorStrings[i];
        context.fillRect(
          Math.floor((x - cell / 2) * width),
          Math.floor((y - cell / 2) * height),
          Math.max(1, Math.ceil(cell * width)),
          Math.max(1, Math.ceil(cell * height))
        );
      }
      context.globalAlpha = 1;
    };

    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();

    return {
      setProgress(value) {
        progress = clamp(value, 0, 1);
        draw();
      },
      draw,
      resize,
      destroy() {
        observer.disconnect();
      }
    };
  }

  function createStage(canvas, particles) {
    try {
      return createWebGLStage(canvas, particles);
    } catch (error) {
      console.warn("WebGL unavailable, using Canvas2D fallback.", error);
      return createCanvas2DStage(canvas, particles);
    }
  }

  window.PixelReassembly = {
    Engine: ReassemblyEngine,
    constants: { TARGET_GRID, EXPORT_SIZE }
  };
})();
