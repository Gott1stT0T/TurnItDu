/* TURNITDU 界面层(终末地风格重做)。
   重组引擎 reassemble.js 原样沿用(MIT,见 LICENSE);这里只管上传、拖放、弹窗、进度、下载和提示。 */
(() => {
  "use strict";

  const MAX_FILE_SIZE = 20 * 1024 * 1024;
  const TARGET_SRC = "assets/du.webp";
  const COUNT_KEY = "turnitdu-count";

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  const els = {
    fileInput: $("#fileInput"),
    dropZone: $("#dropZone"),
    formMessage: $("#formMessage"),
    dialog: $("#chamber"),
    closeDialog: $("#closeDialog"),
    cancelBtn: $("#cancelBtn"),
    skipBtn: $("#skipBtn"),
    skipNote: $("#skipNote"),
    processingView: $("#processingView"),
    resultView: $("#resultView"),
    stage: $("#reassemblyStage"),
    stageSource: $("#stageSource"),
    canvas: $("#reassemblyCanvas"),
    statPixels: $("#statPixels"),
    statColors: $("#statColors"),
    statGrid: $("#statGrid"),
    resultPixelCount: $("#resultPixelCount"),
    resultImage: $("#resultImage"),
    beforePreview: $("#beforePreview"),
    dialogStatus: $("#dialogStatus"),
    stageText: $("#stageText"),
    percentText: $("#percentText"),
    progressBar: $("#progressBar"),
    progressTrack: $("#progressTrack"),
    processLog: $("#processLog"),
    downloadBtn: $("#downloadBtn"),
    restartBtn: $("#restartBtn"),
    toast: $("#toast")
  };

  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const numberFormat = new Intl.NumberFormat("zh-CN");
  const downloadLabel = $(".btn-label", els.downloadBtn);

  let isOpen = false;
  let processing = false;
  let preparingResult = false;
  let currentUrl = null;
  let resultUrl = null;
  let resultBlob = null;
  let lastFocus = null;
  let toastTimer = 0;
  let dragDepth = 0;
  let loadToken = 0;
  let flowToken = 0;
  let lastStageIndex = -1;
  let engine = null;
  let targetPromise = null;

  init();

  function init() {
    setCount(readCount());
    bindStagger();
    bindNavSpy();
    targetPromise = loadImage(TARGET_SRC);
    targetPromise.catch(() => {});

    if (!window.PixelReassembly) {
      showFormError("重组引擎没有加载成功,请刷新页面再试。");
      return;
    }
    engine = new window.PixelReassembly.Engine(els.canvas);

    bindPicker();
    bindDragAndDrop();
    bindDialog();
    bindDownload();
  }

  /* ---------------- 选图 ---------------- */

  function bindPicker() {
    $$("[data-pick]").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!processing) openPicker();
      });
    });
    // 整张投放卡片都可以点;卡片里的按钮负责键盘操作
    els.dropZone.addEventListener("click", (event) => {
      if (event.target === els.fileInput || processing) return;
      openPicker();
    });
    els.fileInput.addEventListener("change", () => {
      const files = els.fileInput.files;
      if (files && files.length) acceptFiles(files);
      els.fileInput.value = "";
    });
    document.addEventListener("paste", onPaste);
  }

  function openPicker() {
    clearFormError();
    els.fileInput.value = "";
    els.fileInput.click();
  }

  function onPaste(event) {
    const items = event.clipboardData && event.clipboardData.items;
    if (!items) return;
    const imageFiles = [];
    for (const item of items) {
      if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file) imageFiles.push(file);
    }
    if (!imageFiles.length) return;
    event.preventDefault();
    if (processing) {
      showToast("重组正在进行中,稍等一下。");
      return;
    }
    acceptFiles(imageFiles);
  }

  function acceptFiles(fileList) {
    const files = Array.from(fileList || []);
    const imageFiles = files.filter(isImageFile);
    const nonImageCount = files.length - imageFiles.length;

    if (!imageFiles.length) {
      showFormError("这好像不是图片。请拖入 JPG、PNG、WEBP 或 GIF 文件。");
      return;
    }
    if (nonImageCount > 0) showToast(`已忽略 ${nonImageCount} 个非图片文件。`);
    if (imageFiles.length > 1) showToast(`收到 ${imageFiles.length} 张,一次只重组第一张。`);

    const file = imageFiles[0];
    if (file.size > MAX_FILE_SIZE) {
      showFormError("这张图超过 20 MB。换一张小一点的,或者先压缩一下。");
      return;
    }
    if (file.size === 0) {
      showFormError("这是一个空文件。换一张试试。");
      return;
    }
    processFile(file);
  }

  function isImageFile(file) {
    if (file.type && file.type.startsWith("image/")) return true;
    if (!file.type) return /\.(jpe?g|png|webp|gif|avif|bmp|svg|heic|heif)$/i.test(file.name || "");
    return false;
  }

  /* ---------------- 重组 ---------------- */

  async function processFile(file) {
    if (processing) {
      showToast("重组正在进行中,稍等一下。");
      return;
    }
    if (isOpen) closeDialog({ restoreFocus: false, silent: true, instant: true });

    clearFormError();
    const thisLoad = ++loadToken;
    setBusy(true);
    const objectUrl = URL.createObjectURL(file);

    let sourceImage;
    try {
      sourceImage = await loadImage(objectUrl);
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      setBusy(false);
      showFormError("这张图打不开。可能是格式不支持,换一张试试。");
      return;
    }
    if (thisLoad !== loadToken) { URL.revokeObjectURL(objectUrl); return; }

    let targetImage;
    try {
      targetImage = await targetPromise;
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      setBusy(false);
      showFormError("目标形状没有加载成功,请刷新页面再试。");
      return;
    }
    if (thisLoad !== loadToken) { URL.revokeObjectURL(objectUrl); return; }

    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentUrl = objectUrl;

    const displayName = file.name || "clipboard-image.png";
    els.beforePreview.src = objectUrl;
    els.beforePreview.alt = `重组前的原图:${displayName}`;
    els.stageSource.src = objectUrl;
    els.stageSource.alt = `你上传的原图:${displayName}`;

    prepareProcessingUI();
    openDialog();
    processing = true;
    const runId = ++flowToken;

    try {
      const stats = await engine.build(sourceImage, targetImage, {
        onStatus: (code, text) => {
          if (runId !== flowToken) return;
          setStageText(text);
          setProcessLog(stageLogFor(code));
        },
        onMapProgress: (progress) => {
          if (runId !== flowToken) return;
          updateProgress(progress * 36);
          if (progress > 0.1) setStageText("正在为颜色寻找目标坐标…");
        }
      });
      if (runId !== flowToken || !stats) return;

      updateStats(stats);
      els.stage.classList.add("is-ready");
      updateProgress(36);
      setStageText("像素已就位,开始搬运…");
      setProcessLog("CHANNEL 03 · REASSEMBLY RUNNING");

      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (runId !== flowToken) return;

      engine.play({
        duration: motionQuery.matches ? 1500 : 5200,
        onProgress: (progress) => {
          if (runId !== flowToken) return;
          updateProgress(36 + progress * 64);
          updateMorphStage(progress);
          if (progress > 0.9) els.stage.classList.add("is-settled");
        },
        onComplete: () => finishReassembly(runId)
      });
      setSkipEnabled(true);
    } catch (error) {
      if (runId !== flowToken) return;
      console.error(error);
      processing = false;
      closeDialog({ silent: true, restoreFocus: true });
      showFormError(error.message || "重组失败了,换一张图再试。");
    }
  }

  function prepareProcessingUI() {
    els.dialog.classList.remove("is-result");
    els.processingView.hidden = false;
    els.resultView.hidden = true;
    els.dialog.setAttribute("aria-labelledby", "chamberTitle");
    els.dialog.scrollTop = 0;
    els.stage.classList.remove("is-ready", "is-settled");
    setSkipEnabled(false);
    els.cancelBtn.textContent = "取消";
    els.statPixels.classList.remove("is-ticking");
    els.statPixels.textContent = "—";
    els.statColors.textContent = "—";
    els.statGrid.textContent = "—";
    updateProgress(0);
    setStageText("正在拆解源图像素…");
    setProcessLog("CHANNEL 01 · SOURCE DECODE");
    setDialogStatus("RUNNING", false);
    lastStageIndex = -1;
  }

  async function finishReassembly(runId) {
    if (runId !== flowToken || !processing || preparingResult) return;
    preparingResult = true;
    processing = false;
    setSkipEnabled(false);
    updateProgress(100);
    els.stage.classList.add("is-settled");
    setStageText("正在封装 1500 × 1500 PNG…");
    setProcessLog("CHANNEL 04 · ENCODING PNG");
    setDialogStatus("COMPLETE", true);

    try {
      const blob = await engine.exportPNG();
      if (runId !== flowToken) return;

      if (resultUrl) URL.revokeObjectURL(resultUrl);
      resultBlob = blob;
      resultUrl = URL.createObjectURL(blob);
      els.resultImage.src = resultUrl;

      const stats = engine.getStats();
      if (stats) els.resultPixelCount.textContent = `${numberFormat.format(stats.targetCells)} 枚`;

      els.processingView.hidden = true;
      els.resultView.hidden = false;
      els.dialog.classList.add("is-result");
      els.dialog.setAttribute("aria-labelledby", "resultTitle");
      els.dialog.scrollTop = 0;
      els.cancelBtn.textContent = "关闭";
      replayTri();

      setCount(readCount() + 1, true);
      requestAnimationFrame(() => {
        if (isOpen) els.downloadBtn.focus({ preventScroll: true });
      });
    } catch (error) {
      console.error(error);
      processing = true;
      setDialogStatus("PAUSED", false);
      setStageText("PNG 封装失败,请关闭后重试。");
      showToast("PNG 生成失败了,请再试一次。");
    } finally {
      preparingResult = false;
    }
  }

  function updateStats(stats) {
    tweenNumber(els.statPixels, stats.targetCells, (n) => numberFormat.format(n));
    tweenNumber(els.statColors, stats.paletteCount, (n) => numberFormat.format(n));
    tweenNumber(els.statGrid, stats.targetGrid, (n) => `${n}²`);
  }

  // 数字从 0 滚到目标值;减少动态效果时直接写最终值
  function tweenNumber(el, to, format) {
    if (motionQuery.matches || !Number.isFinite(to)) { el.textContent = format(to); return; }
    const t0 = performance.now();
    const dur = 900;
    const token = flowToken;
    el.classList.add("is-ticking");
    const step = (now) => {
      if (token !== flowToken) return;
      const t = Math.min(1, (now - t0) / dur);
      el.textContent = format(Math.round(to * (1 - Math.pow(1 - t, 3))));
      if (t < 1) requestAnimationFrame(step);
      else el.classList.remove("is-ticking");
    };
    requestAnimationFrame(step);
  }

  function updateProgress(percent) {
    const value = Math.max(0, Math.min(100, Math.round(percent)));
    els.percentText.textContent = `${value}%`;
    els.progressBar.style.transform = `scaleX(${value / 100})`;
    els.progressTrack.setAttribute("aria-valuenow", String(value));
  }

  const MORPH_STEPS = [
    [0.06, "正在拆解原图布局…", "CHANNEL 03 · REASSEMBLY RUNNING"],
    [0.36, "正在把颜色搬向目标坐标…", "CHANNEL 03 · PIXELS IN MOTION"],
    [0.7, "正在对齐每一块颜色…", "CHANNEL 03 · SPATIAL MATCH"],
    [0.92, "颜色不变,只改变位置…", "CHANNEL 03 · RGB LOCKED AT 0 Δ"],
    [Infinity, "正在收尾,准备揭晓…", "CHANNEL 03 · FINALIZING"]
  ];
  function updateMorphStage(progress) {
    const index = MORPH_STEPS.findIndex(([limit]) => progress < limit);
    if (index === lastStageIndex) return;
    lastStageIndex = index;
    setStageText(MORPH_STEPS[index][1]);
    setProcessLog(MORPH_STEPS[index][2]);
  }

  function stageLogFor(code) {
    return {
      decode: "CHANNEL 01 · SOURCE DECODE",
      sample: "CHANNEL 02 · PIXEL SAMPLING",
      index: "CHANNEL 02 · COLOR INDEX",
      match: "CHANNEL 02 · TARGET MATCHING",
      stage: "CHANNEL 03 · REASSEMBLY READY"
    }[code] || "CHANNEL 01 · LOCAL ONLY";
  }

  function setStageText(text) {
    if (els.stageText.textContent === text) return;
    els.stageText.textContent = text;
    els.stageText.classList.remove("is-swapping");
    void els.stageText.offsetWidth;
    els.stageText.classList.add("is-swapping");
  }
  function setProcessLog(text) { els.processLog.textContent = text; }

  function setSkipEnabled(enabled) {
    els.skipBtn.disabled = !enabled;
    els.skipNote.textContent = enabled ? "可以跳过动画,直接看结果" : "动画开始后可以跳过";
  }

  function setBusy(busy) {
    els.dropZone.classList.toggle("is-busy", busy);
    els.dropZone.setAttribute("aria-busy", String(busy));
  }

  /* ---------------- 弹窗(原生 dialog,先播退出动画再 close) ---------------- */

  function openDialog() {
    if (isOpen) return;
    isOpen = true;
    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    els.dialog.classList.remove("is-closing");
    els.dialog.showModal();
    document.body.classList.add("is-locked");
    replayTri();
    els.closeDialog.focus({ preventScroll: true });
  }

  function closeDialog(options = {}) {
    if (!isOpen) return;
    const { restoreFocus = true, silent = false, instant = false } = options;
    const wasProcessing = processing || preparingResult;

    flowToken += 1;
    loadToken += 1;
    processing = false;
    preparingResult = false;
    isOpen = false;
    if (engine) engine.cancel();
    setBusy(false);
    setSkipEnabled(false);
    document.body.classList.remove("is-locked");

    const finish = () => {
      els.dialog.classList.remove("is-closing");
      if (els.dialog.open) els.dialog.close();
      if (restoreFocus && lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
    };
    if (instant) {
      finish();
    } else {
      els.dialog.classList.add("is-closing");
      const running = els.dialog.getAnimations({ subtree: true }).map((a) => a.finished);
      Promise.allSettled(running).then(() => { if (!isOpen) finish(); });
    }

    if (resultUrl) {
      const old = resultUrl;
      resultUrl = null;
      setTimeout(() => URL.revokeObjectURL(old), 400);
    }
    resultBlob = null;
    if (currentUrl) {
      const old = currentUrl;
      currentUrl = null;
      setTimeout(() => URL.revokeObjectURL(old), 400);
    }
    if (!silent && wasProcessing) showToast("已取消重组。原图没有被上传。");
  }

  function setDialogStatus(text, complete) {
    $("span", els.dialogStatus).textContent = text;
    els.dialogStatus.classList.toggle("is-complete", Boolean(complete));
  }

  function replayTri() {
    const tri = $(".tri-a", els.dialog);
    tri.classList.remove("tri-grow");
    void tri.offsetWidth;
    tri.classList.add("tri-grow");
  }

  function bindDialog() {
    els.closeDialog.addEventListener("click", () => closeDialog());
    els.cancelBtn.addEventListener("click", () => closeDialog());
    els.skipBtn.addEventListener("click", () => {
      if (!processing || !engine) return;
      setSkipEnabled(false);
      engine.skip();
    });
    // Esc 也走同一条关闭流程
    els.dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeDialog();
    });
    // 点弹窗外的压暗层关闭
    els.dialog.addEventListener("click", (event) => {
      if (event.target !== els.dialog) return;
      const r = els.dialog.getBoundingClientRect();
      const inside = event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
      if (!inside) closeDialog();
    });
    els.restartBtn.addEventListener("click", () => {
      closeDialog({ restoreFocus: false, silent: true, instant: true });
      openPicker();
    });
  }

  /* ---------------- 拖放 ---------------- */

  function bindDragAndDrop() {
    const hasFiles = (event) => {
      const dt = event.dataTransfer;
      if (!dt) return false;
      if (dt.files && dt.files.length > 0) return true;
      return Array.from(dt.types || []).includes("Files");
    };
    const reset = () => {
      dragDepth = 0;
      document.body.classList.remove("is-dragging");
      els.dropZone.classList.remove("is-over");
    };
    window.addEventListener("dragenter", (event) => {
      if (!hasFiles(event) || isOpen) return;
      event.preventDefault();
      dragDepth += 1;
      document.body.classList.add("is-dragging");
      els.dropZone.classList.add("is-over");
    });
    window.addEventListener("dragover", (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = isOpen ? "none" : "copy";
    });
    window.addEventListener("dragleave", (event) => {
      if (!hasFiles(event)) {
        if (event.relatedTarget === null) reset();
        return;
      }
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) reset();
    });
    window.addEventListener("drop", (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      reset();
      if (isOpen) return;
      const files = event.dataTransfer && event.dataTransfer.files;
      if (files && files.length) acceptFiles(files);
    });
    window.addEventListener("dragend", reset);
  }

  /* ---------------- 下载 ---------------- */

  function bindDownload() {
    els.downloadBtn.addEventListener("click", downloadResult);
  }

  async function downloadResult() {
    if (!isOpen || els.resultView.hidden || !engine) return;
    els.downloadBtn.setAttribute("aria-busy", "true");
    downloadLabel.textContent = "正在准备 PNG…";
    try {
      const blob = resultBlob || (await engine.exportPNG());
      if (!blob) throw new Error("No PNG data.");
      resultBlob = blob;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = createDownloadName();
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      showToast(`已保存 ${link.download} · 1500 × 1500 · 0 色差`);
    } catch (error) {
      console.error(error);
      showToast("下载失败了,请再试一次。");
    } finally {
      els.downloadBtn.removeAttribute("aria-busy");
      downloadLabel.textContent = "下载 PNG";
    }
  }

  function createDownloadName() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `TURNITDU_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.png`;
  }

  /* ---------------- 页面细节 ---------------- */

  // 列表首次出现:每组前 8 项依次出现,只播一次
  function bindStagger() {
    const groups = $$(".stagger");
    groups.forEach((group) => {
      Array.from(group.children).forEach((child, i) => {
        if (i < 8) child.style.setProperty("--i", String(i));
      });
    });
    if (!("IntersectionObserver" in window) || motionQuery.matches) {
      groups.forEach((g) => g.classList.add("is-in"));
      return;
    }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-in");
        io.unobserve(entry.target);
      });
    }, { threshold: 0.15 });
    groups.forEach((g) => io.observe(g));
  }

  // 顶部导航:当前区块写 aria-current
  function bindNavSpy() {
    const links = $$(".main-nav a");
    const sections = links.map((a) => $(a.getAttribute("href"))).filter(Boolean);
    if (!("IntersectionObserver" in window) || !sections.length) return;
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const id = "#" + entry.target.id;
        links.forEach((a) => {
          if (a.getAttribute("href") === id) a.setAttribute("aria-current", "true");
          else a.removeAttribute("aria-current");
        });
      });
    }, { rootMargin: "-45% 0px -50% 0px" });
    sections.forEach((s) => io.observe(s));
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.decoding = "async";
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(`Could not load image: ${src}`));
      image.src = src;
    });
  }

  function readCount() {
    try {
      const value = Number(localStorage.getItem(COUNT_KEY) || 0);
      return Number.isFinite(value) && value > 0 ? value : 0;
    } catch (error) {
      return 0;
    }
  }

  function setCount(value, save = false) {
    if (save) {
      try { localStorage.setItem(COUNT_KEY, String(value)); } catch (error) { /* 隐私模式可能不让存 */ }
    }
    $$("[data-count]").forEach((el) => {
      el.textContent = String(value);
      if (!save) return;
      el.classList.remove("is-bumped");
      void el.offsetWidth;
      el.classList.add("is-bumped");
    });
  }

  function showFormError(message) {
    els.formMessage.textContent = message;
    els.formMessage.hidden = false;
    showToast(message);
  }

  function clearFormError() {
    els.formMessage.hidden = true;
    els.formMessage.textContent = "";
  }

  // 提示条:擦入,停留 --motion-toast-hold-est,再淡出右移
  function holdMs() {
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--motion-toast-hold-est").trim();
    const n = parseFloat(raw);
    if (!Number.isFinite(n)) return 2300;
    return raw.endsWith("ms") ? n : n * 1000;
  }
  function showToast(message) {
    clearTimeout(toastTimer);
    const t = els.toast;
    // 弹窗打开时页面其余部分在它下面,所以提示条跟着放进弹窗
    const host = isOpen ? els.dialog : document.body;
    if (t.parentNode !== host) host.appendChild(t);
    t.textContent = message;
    t.classList.remove("is-leaving", "is-visible");
    void t.offsetWidth;
    t.classList.add("is-visible");
    toastTimer = setTimeout(() => {
      t.classList.add("is-leaving");
      const running = t.getAnimations().map((a) => a.finished);
      Promise.allSettled(running).then(() => {
        if (t.classList.contains("is-leaving")) t.classList.remove("is-visible", "is-leaving");
      });
    }, holdMs());
  }

  window.addEventListener("pagehide", () => {
    if (currentUrl) URL.revokeObjectURL(currentUrl);
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    if (engine) engine.destroy();
  });
})();
