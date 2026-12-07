/* TURNITDU 页面动效层 [选]:滚动出现、等高线地形图、像素显影、十字准星读色、数字滚动、导航滑块。
   全部是设计选择,不是游戏事实。开启"减少动态效果"时一律直接显示最终状态。 */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  const root = document.documentElement;

  const loadImage = (src) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);

  /* ---------- 像素显影:从粗格子一步步变清楚 ---------- */
  function pixelResolve(canvas, img, { steps, stepMs, onDone }) {
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    const tmp = document.createElement("canvas");
    const t = tmp.getContext("2d");
    const drawFinal = () => {
      ctx.clearRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(img, 0, 0, w, h);
      if (onDone) onDone();
    };
    const drawStep = (s) => {
      tmp.width = s;
      tmp.height = Math.max(1, Math.round((s * h) / w));
      t.clearRect(0, 0, tmp.width, tmp.height);
      t.drawImage(img, 0, 0, tmp.width, tmp.height);
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(tmp, 0, 0, w, h);
    };
    if (reduce) { drawFinal(); return; }
    let i = 0;
    drawStep(steps[0]);
    const tick = () => {
      i += 1;
      if (i >= steps.length) { drawFinal(); return; }
      drawStep(steps[i]);
      setTimeout(tick, stepMs);
    };
    setTimeout(tick, stepMs);
  }

  /* ---------- 首屏样图:显影 + 十字准星读色 ---------- */
  const stage = $("#specimenStage");
  const pxCanvas = $("#specimenPx");
  let pixelData = null;
  if (stage && pxCanvas && pxCanvas.getContext) {
    loadImage($("#specimenImg").currentSrc || $("#specimenImg").src).then((img) => {
      setTimeout(() => {
        pixelResolve(pxCanvas, img, {
          steps: [5, 8, 13, 21, 34, 55, 89, 144],
          stepMs: 105,
          onDone: () => {
            try { pixelData = pxCanvas.getContext("2d").getImageData(0, 0, pxCanvas.width, pxCanvas.height); } catch (e) { pixelData = null; }
          }
        });
      }, reduce ? 0 : 420);
    }).catch(() => stage.classList.add("no-px"));
    bindCrosshair();
  } else if (stage) {
    stage.classList.add("no-px");
  }

  function bindCrosshair() {
    if (!finePointer) return;
    const pos = $(".xh-pos", stage);
    const hex = $(".xh-hex", stage);
    const read = $(".xh-read", stage);
    const IW = pxCanvas.width, IH = pxCanvas.height;
    let raf = 0, last = null;
    stage.addEventListener("pointerenter", () => stage.classList.add("is-aiming"));
    stage.addEventListener("pointerleave", () => stage.classList.remove("is-aiming"));
    stage.addEventListener("pointermove", (e) => { last = e; if (!raf) raf = requestAnimationFrame(update); });
    function update() {
      raf = 0;
      if (!last) return;
      const r = stage.getBoundingClientRect();
      const x = last.clientX - r.left, y = last.clientY - r.top;
      stage.style.setProperty("--x", x + "px");
      stage.style.setProperty("--y", y + "px");
      const flipX = x > r.width - 190, flipY = y > r.height - 40;
      read.style.setProperty("--rx", (flipX ? x - 14 - read.offsetWidth : x + 14) + "px");
      read.style.setProperty("--ry", (flipY ? y - 14 - read.offsetHeight : y + 14) + "px");
      // object-fit: contain + 底部对齐时,把鼠标位置换算成图片坐标
      const scale = Math.min(r.width / IW, r.height / IH);
      const ox = (r.width - IW * scale) / 2, oy = r.height - IH * scale;
      const ix = Math.floor((x - ox) / scale), iy = Math.floor((y - oy) / scale);
      const gx = Math.max(0, Math.min(249, Math.floor((ix / IW) * 250)));
      const gy = Math.max(0, Math.min(249, Math.floor((iy / IH) * 250)));
      pos.textContent = `X ${String(gx).padStart(3, "0")} · Y ${String(gy).padStart(3, "0")}`;
      if (pixelData && ix >= 0 && iy >= 0 && ix < IW && iy < IH) {
        const k = (iy * IW + ix) * 4;
        const a = pixelData.data[k + 3];
        if (a < 20) {
          hex.textContent = "空格";
          read.style.setProperty("--hex", "transparent");
        } else {
          const h = "#" + [0, 1, 2].map((j) => pixelData.data[k + j].toString(16).padStart(2, "0")).join("").toUpperCase();
          hex.textContent = h;
          read.style.setProperty("--hex", h);
        }
      } else {
        hex.textContent = "—";
        read.style.setProperty("--hex", "transparent");
      }
    }
  }

  /* ---------- 等高线地形图:生成、描线、随鼠标分层视差 ---------- */
  const topo = $(".topo");
  const topoSvg = $(".topo-svg");
  if (topoSvg) {
    const NS = "http://www.w3.org/2000/svg";
    const N = 16;
    const peak = { x: 330, y: 232 };
    const base = { x: 300, y: 372 };
    const ph = [0.7, 2.1, 4.4];
    for (let i = 0; i < N; i++) {
      const f = i / (N - 1);
      const cx = peak.x + (base.x - peak.x) * f;
      const cy = peak.y + (base.y - peak.y) * f;
      const r0 = 14 + i * 19;
      let d = "";
      const P = 140;
      for (let p = 0; p <= P; p++) {
        const th = (p / P) * Math.PI * 2;
        const r = r0 * (1 + 0.07 * Math.sin(2 * th + ph[0]) + 0.05 * Math.sin(3 * th + ph[1] + f * 0.6) + 0.022 * Math.sin(5 * th + ph[2] - f));
        const x = cx + r * Math.cos(th);
        const y = cy + r * Math.sin(th) * 0.92;
        d += (p ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
      }
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", d + "Z");
      path.setAttribute("pathLength", "1");
      if (i === 0) path.classList.add("peak");
      else if (i % 4 === 0) path.classList.add("major");
      path.style.setProperty("--i", String(i));
      path.style.setProperty("--k", ((N - i) / N * 16).toFixed(2));
      topoSvg.appendChild(path);
      if (i % 4 === 0 && i > 0) {
        const label = document.createElementNS(NS, "text");
        const th = -0.62;
        const r = r0 * (1 + 0.07 * Math.sin(2 * th + ph[0]) + 0.05 * Math.sin(3 * th + ph[1] + f * 0.6) + 0.022 * Math.sin(5 * th + ph[2] - f));
        label.setAttribute("x", (cx + r * Math.cos(th) + 6).toFixed(1));
        label.setAttribute("y", (cy + r * Math.sin(th) * 0.92 - 4).toFixed(1));
        label.textContent = "+" + String(i * 25).padStart(3, "0");
        label.style.setProperty("--i", String(i));
        topoSvg.appendChild(label);
      }
    }
    const cross = document.createElementNS(NS, "path");
    cross.setAttribute("d", `M${peak.x - 7} ${peak.y}H${peak.x + 7}M${peak.x} ${peak.y - 7}V${peak.y + 7}`);
    cross.setAttribute("pathLength", "1");
    cross.classList.add("peak");
    cross.style.setProperty("--i", "0");
    cross.style.setProperty("--k", "16");
    topoSvg.appendChild(cross);
    if (!reduce) topo.classList.add("is-drawing");

    if (finePointer && !reduce) {
      const hero = $(".hero");
      let raf = 0, mx = 0, my = 0;
      hero.addEventListener("pointermove", (e) => {
        const r = hero.getBoundingClientRect();
        mx = ((e.clientX - r.left) / r.width - 0.5) * 2;
        my = ((e.clientY - r.top) / r.height - 0.5) * 2;
        if (!raf) raf = requestAnimationFrame(() => {
          raf = 0;
          topoSvg.style.setProperty("--px", mx.toFixed(3));
          topoSvg.style.setProperty("--py", my.toFixed(3));
        });
      });
      hero.addEventListener("pointerleave", () => {
        topoSvg.style.setProperty("--px", "0");
        topoSvg.style.setProperty("--py", "0");
      });
    }
  }

  /* ---------- 滚动:阅读进度、大字标横移 ---------- */
  let sraf = 0;
  const onScroll = () => {
    if (sraf) return;
    sraf = requestAnimationFrame(() => {
      sraf = 0;
      const max = root.scrollHeight - innerHeight;
      root.style.setProperty("--scroll", max > 0 ? (scrollY / max).toFixed(4) : "0");
      root.style.setProperty("--scroll-px", String(Math.round(scrollY)));
    });
  };
  if (!reduce) {
    addEventListener("scroll", onScroll, { passive: true });
    onScroll();
  }

  /* ---------- 导航:深底块滑到当前项 ---------- */
  const nav = $(".main-nav");
  if (nav) {
    const links = $$("a", nav);
    const sync = () => {
      const i = links.findIndex((a) => a.getAttribute("aria-current") === "true");
      nav.style.setProperty("--nav-i", String(Math.max(0, i)));
    };
    sync();
    new MutationObserver(sync).observe(nav, { attributes: true, subtree: true, attributeFilter: ["aria-current"] });
  }

  /* ---------- 流程区的小动画 ---------- */
  // 01:从目标脸部取 70 个颜色,拼成颜色网格
  const grid = $("#decodeGrid");
  const facePromise = loadImage("assets/du-face.png");
  if (grid) {
    facePromise.then((img) => {
      const c = document.createElement("canvas");
      c.width = 10; c.height = 7;
      const g = c.getContext("2d");
      g.drawImage(img, 0, img.height * 0.15, img.width, img.height * 0.7, 0, 0, 10, 7);
      const data = g.getImageData(0, 0, 10, 7).data;
      const frag = document.createDocumentFragment();
      for (let i = 0; i < 70; i++) {
        const cell = document.createElement("i");
        const a = data[i * 4 + 3];
        cell.style.setProperty("--c", a < 40 ? "#c9c7cb" : `rgb(${data[i * 4]},${data[i * 4 + 1]},${data[i * 4 + 2]})`);
        cell.style.setProperty("--r", Math.random().toFixed(3));
        frag.appendChild(cell);
      }
      grid.appendChild(frag);
    }).catch(() => {});
  }
  // 02:颜色柱依次长出;扫描线宽度
  $$(".bars i").forEach((b, i) => b.style.setProperty("--b", String(i)));
  const sizeVars = () => {
    const bars = $(".bars");
    if (bars) $(".vis-index").style.setProperty("--scan-w", Math.max(0, bars.clientWidth - 2) + "px");
    const rail = $(".pipe-rail");
    if (rail) rail.style.setProperty("--rail-w", rail.clientWidth + "px");
  };
  sizeVars();
  addEventListener("resize", sizeVars);
  // 03:目标脸从粗格子显影
  const outPx = $("#outPx");
  const startOut = () => {
    if (!outPx) return;
    facePromise.then((img) => {
      const ctx = outPx.getContext("2d");
      ctx.imageSmoothingEnabled = false;
      setTimeout(() => pixelResolve(outPx, img, { steps: [3, 5, 8, 13, 21, 34, 55, 89], stepMs: 150 }), reduce ? 0 : 900);
    }).catch(() => {});
  };

  /* ---------- 数字滚动 ---------- */
  function countUp(el, delay) {
    const to = Number(el.dataset.countup);
    if (!Number.isFinite(to) || reduce) return;
    el.textContent = "0";
    const dur = 1200;
    setTimeout(() => {
      const t0 = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - t0) / dur);
        el.textContent = String(Math.round(to * easeOut(t)));
        if (t < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }, delay);
  }

  /* ---------- 问答:收起也有动画;逐行出现的序号 ---------- */
  $$(".faq-row").forEach((row, i) => {
    row.style.setProperty("--i", String(Math.min(i, 7)));
    const summary = $("summary", row);
    summary.addEventListener("click", (e) => {
      if (!row.open || reduce) return;
      e.preventDefault();
      if (row.classList.contains("is-closing")) return;
      row.classList.add("is-closing");
      const a = $(".faq-a", row);
      const running = a.getAnimations().map((x) => x.finished);
      Promise.allSettled(running).then(() => {
        row.open = false;
        row.classList.remove("is-closing");
      });
    });
  });

  /* ---------- 滚动出现 ---------- */
  const onReveal = (el) => {
    el.classList.add("is-in");
    if (el.classList.contains("pipeline")) {
      sizeVars();
      startOut();
      $$("[data-countup]", el).forEach((n, i) => countUp(n, 700 + i * 120));
    }
  };
  const reveals = $$("[data-reveal]");
  if (reduce || !("IntersectionObserver" in window)) {
    reveals.forEach(onReveal);
  } else {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        onReveal(entry.target);
        io.unobserve(entry.target);
      });
    }, { threshold: 0.18, rootMargin: "0px 0px -6% 0px" });
    reveals.forEach((el) => io.observe(el));
  }
})();
