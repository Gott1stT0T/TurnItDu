(() => {
  "use strict";

  const MAX_FILE_SIZE = 20 * 1024 * 1024;
  const TARGET_SRC = "assets/du.webp";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const els = {
    fileInput: $("#fileInput"),
    dropZone: $("#dropZone"),
    formMessage: $("#formMessage"),
    assimilator: $("#assimilator"),
    panel: $(".assimilator-panel"),
    closeDialog: $("#closeDialog"),
    cancelBtn: $("#cancelBtn"),
    skipBtn: $("#skipBtn"),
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
    localCount: $("#localCount"),
    toast: $("#toast"),
    confetti: $("#confetti"),
    header: $(".site-header"),
    main: $("main"),
    footer: $(".site-footer")
  };

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const downloadDefaultHtml = els.downloadBtn.innerHTML;
  const numberFormat = new Intl.NumberFormat("zh-CN");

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
    els.localCount.textContent = String(readCount());
    targetPromise = loadImage(TARGET_SRC);
    targetPromise.catch(() => {});

    if (!window.PixelReassembly) {
      showFormError("重组引擎没有加载成功，请刷新页面再试。");
      return;
    }

    engine = new window.PixelReassembly.Engine(els.canvas);

    bindPicker();
    bindDragAndDrop();
    bindDialog();
    bindKeyboard();
    bindDownload();
  }

  /* -------------------------------------------------------
     Picking a file
     ------------------------------------------------------- */

  function bindPicker() {
    $$("[data-pick]").forEach((button) => {
      button.addEventListener("click", () => {
        if (processing) return;
        openPicker();
      });
    });

    els.dropZone.addEventListener("click", (event) => {
      if (event.target === els.fileInput) return;
      if (processing) return;
      openPicker();
    });

    els.dropZone.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (!processing) openPicker();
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
    if (processing) {
      showToast("重组正在进行中，稍等一下。");
      return;
    }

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

    if (nonImageCount > 0) {
      showToast(`已忽略 ${nonImageCount} 个非图片文件。`);
    }

    if (imageFiles.length > 1) {
      showToast(`收到 ${imageFiles.length} 张，一次只重组第一张。`);
    }

    const file = imageFiles[0];
    if (file.size > MAX_FILE_SIZE) {
      showFormError("这张图超过 20 MB。换一张小一点的，或者先压缩一下。");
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
    if (!file.type) {
      return /\.(jpe?g|png|webp|gif|avif|bmp|svg|heic|heif)$/i.test(file.name || "");
    }
    return false;
  }

  /* -------------------------------------------------------
     Reassemble
     ------------------------------------------------------- */

  async function processFile(file) {
    if (processing) {
      showToast("重组正在进行中，稍等一下。");
      return;
    }

    if (isOpen) closeDialog({ restoreFocus: false, silent: true });

    clearFormError();
    const thisLoad = ++loadToken;
    els.dropZone.classList.add("is-busy");
    const objectUrl = URL.createObjectURL(file);

    let sourceImage;
    try {
      sourceImage = await loadImage(objectUrl);
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      els.dropZone.classList.remove("is-busy");
      showFormError("这张图我打不开。可能是格式不支持，换一张试试。");
      return;
    }

    if (thisLoad !== loadToken) {
      URL.revokeObjectURL(objectUrl);
      return;
    }

    let targetImage;
    try {
      targetImage = await targetPromise;
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      els.dropZone.classList.remove("is-busy");
      showFormError("目标形状没有加载成功，请刷新页面再试。");
      return;
    }

    if (thisLoad !== loadToken) {
      URL.revokeObjectURL(objectUrl);
      return;
    }

    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentUrl = objectUrl;

    const displayName = file.name || "clipboard-image.png";
    els.beforePreview.src = objectUrl;
    els.beforePreview.alt = `重组前的原图：${displayName}`;
    els.stageSource.src = objectUrl;
    els.stageSource.alt = `你上传的原图：${displayName}`;

    openDialog();
    prepareProcessingUI();
    processing = true;
    const runId = ++flowToken;
    els.dropZone.classList.add("is-busy");

    try {
      const stats = await engine.build(sourceImage, targetImage, {
        onStatus: (code, text) => {
          if (runId !== flowToken) return;
          setStageText(text);
          setProcessLog(stageLogFor(code));
        },
        onMapProgress: (progress) => {
          if (runId !== flowToken) return;
          updateProgress(progress * 0.36);
          if (progress > 0.1) setStageText("正在为颜色寻找目标坐标…");
        }
      });

      if (runId !== flowToken || !stats) return;

      updateStats(stats);
      els.stage.classList.add("is-ready");
      updateProgress(36);
      setStageText("像素已就位，开始搬运…");
      setProcessLog("CHANNEL 03 · REASSEMBLY RUNNING");

      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (runId !== flowToken) return;

      engine.play({
        duration: reducedMotion ? 1500 : 5200,
        onProgress: (progress) => {
          if (runId !== flowToken) return;
          updateProgress(36 + progress * 64);
          updateMorphStage(progress);
          if (progress > 0.9) els.stage.classList.add("is-settled");
        },
        onComplete: () => finishReassembly(runId)
      });
      els.skipBtn.disabled = false;
    } catch (error) {
      if (runId !== flowToken) return;
      console.error(error);
      processing = false;
      closeDialog({ silent: true, restoreFocus: true });
      showFormError(error.message || "重组失败了，换一张图再试。");
    }
  }

  function prepareProcessingUI() {
    els.processingView.hidden = false;
    els.resultView.hidden = true;
    els.panel.setAttribute("aria-labelledby", "dialogTitle");
    els.panel.scrollTop = 0;
    els.stage.classList.remove("is-ready", "is-settled");
    els.skipBtn.disabled = true;
    els.statPixels.textContent = "—";
    els.statColors.textContent = "—";
    els.statGrid.textContent = "—";
    els.percentText.textContent = "0%";
    els.progressBar.style.width = "0%";
    els.progressTrack.setAttribute("aria-valuenow", "0");
    setStageText("正在拆解源图像素…");
    setProcessLog("CHANNEL 01 · SOURCE DECODE");
    setDialogStatus("Running", false);
    lastStageIndex = -1;
  }

  async function finishReassembly(runId) {
    if (runId !== flowToken || !processing || preparingResult) return;

    preparingResult = true;
    processing = false;
    els.skipBtn.disabled = true;
    updateProgress(100);
    els.stage.classList.add("is-settled");
    setStageText("正在封装 1500 × 1500 PNG…");
    setProcessLog("CHANNEL 04 · ENCODING PNG");
    setDialogStatus("Complete", true);

    try {
      const blob = await engine.exportPNG();
      if (runId !== flowToken) return;

      if (resultUrl) URL.revokeObjectURL(resultUrl);
      resultBlob = blob;
      resultUrl = URL.createObjectURL(blob);
      els.resultImage.src = resultUrl;

      const stats = engine.getStats();
      if (stats) {
        els.resultPixelCount.textContent = `${numberFormat.format(stats.targetCells)} 枚`;
      }

      els.processingView.hidden = true;
      els.resultView.hidden = false;
      els.panel.setAttribute("aria-labelledby", "resultTitle");
      els.panel.scrollTop = 0;

      incrementCount();
      launchConfetti();

      window.requestAnimationFrame(() => {
        if (!isOpen) return;
        els.downloadBtn.focus({ preventScroll: true });
      });
    } catch (error) {
      console.error(error);
      processing = true;
      setDialogStatus("Paused", false);
      setStageText("PNG 封装失败，请关闭后重试。");
      showToast("PNG 生成失败了，请再试一次。");
    } finally {
      preparingResult = false;
    }
  }

  function updateStats(stats) {
    els.statPixels.textContent = numberFormat.format(stats.targetCells);
    els.statColors.textContent = numberFormat.format(stats.paletteCount);
    els.statGrid.textContent = `${stats.targetGrid} × ${stats.targetGrid}`;
  }

  function updateProgress(percent) {
    const value = Math.max(0, Math.min(100, Math.round(percent)));
    els.percentText.textContent = `${value}%`;
    els.progressBar.style.width = `${value}%`;
    els.progressTrack.setAttribute("aria-valuenow", String(value));
  }

  function updateMorphStage(progress) {
    if (progress < 0.06) {
      setStageText("正在拆解原图布局…");
      setProcessLog("CHANNEL 03 · REASSEMBLY RUNNING");
      return;
    }

    if (progress < 0.36) {
      if (lastStageIndex !== 1) {
        lastStageIndex = 1;
        setStageText("正在把颜色搬向目标坐标…");
        setProcessLog("CHANNEL 03 · PIXELS IN MOTION");
      }
      return;
    }

    if (progress < 0.7) {
      if (lastStageIndex !== 2) {
        lastStageIndex = 2;
        setStageText("正在对齐每一块颜色…");
        setProcessLog("CHANNEL 03 · SPATIAL MATCH");
      }
      return;
    }

    if (progress < 0.92) {
      if (lastStageIndex !== 3) {
        lastStageIndex = 3;
        setStageText("颜色不变，只改变位置…");
        setProcessLog("CHANNEL 03 · RGB LOCKED AT 0 Δ");
      }
      return;
    }

    if (lastStageIndex !== 4) {
      lastStageIndex = 4;
      setStageText("正在收尾，准备揭晓…");
      setProcessLog("CHANNEL 03 · FINALIZING");
    }
  }

  function stageLogFor(code) {
    switch (code) {
      case "decode":
        return "CHANNEL 01 · SOURCE DECODE";
      case "sample":
        return "CHANNEL 02 · PIXEL SAMPLING";
      case "index":
        return "CHANNEL 02 · COLOR INDEX";
      case "match":
        return "CHANNEL 02 · TARGET MATCHING";
      case "stage":
        return "CHANNEL 03 · REASSEMBLY READY";
      default:
        return "CHANNEL 01 · LOCAL ONLY";
    }
  }

  function setStageText(text) {
    if (els.stageText.textContent !== text) els.stageText.textContent = text;
  }

  function setProcessLog(text) {
    els.processLog.textContent = text;
  }

  /* -------------------------------------------------------
     Dialog
     ------------------------------------------------------- */

  function openDialog() {
    if (isOpen) return;

    isOpen = true;
    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    els.assimilator.inert = false;
    els.assimilator.setAttribute("aria-hidden", "false");
    document.body.classList.add("is-locked");
    setPageInert(true);

    window.requestAnimationFrame(() => {
      els.assimilator.classList.add("is-open");
      els.closeDialog.focus({ preventScroll: true });
    });
  }

  function closeDialog(options = {}) {
    if (!isOpen) return;

    const { restoreFocus = true, silent = false } = options;
    const wasProcessing = processing || preparingResult;

    flowToken += 1;
    loadToken += 1;
    processing = false;
    preparingResult = false;
    isOpen = false;
    if (engine) engine.cancel();

    els.assimilator.classList.remove("is-open");
    els.assimilator.setAttribute("aria-hidden", "true");
    els.assimilator.inert = true;
    document.body.classList.remove("is-locked");
    setPageInert(false);
    els.dropZone.classList.remove("is-busy");
    els.skipBtn.disabled = true;
    clearConfetti();

    if (resultUrl) {
      const oldResultUrl = resultUrl;
      resultUrl = null;
      window.setTimeout(() => URL.revokeObjectURL(oldResultUrl), 400);
    }
    resultBlob = null;

    if (currentUrl) {
      const oldUrl = currentUrl;
      currentUrl = null;
      window.setTimeout(() => URL.revokeObjectURL(oldUrl), 400);
    }

    if (restoreFocus && lastFocus && lastFocus.isConnected) {
      lastFocus.focus({ preventScroll: true });
    }

    if (!silent && wasProcessing) {
      showToast("已取消重组。原图没有被上传。");
    }
  }

  function setPageInert(inert) {
    [els.header, els.main, els.footer, $("#dragVeil")].forEach((element) => {
      if (element) element.inert = inert;
    });
  }

  function setDialogStatus(text, complete) {
    const dot = document.createElement("i");
    dot.setAttribute("aria-hidden", "true");
    els.dialogStatus.replaceChildren(dot, document.createTextNode(` ${text}`));
    els.dialogStatus.classList.toggle("is-complete", Boolean(complete));
  }

  function bindDialog() {
    els.closeDialog.addEventListener("click", () => closeDialog());
    els.cancelBtn.addEventListener("click", () => closeDialog());

    els.skipBtn.addEventListener("click", () => {
      if (!processing || !engine) return;
      els.skipBtn.disabled = true;
      engine.skip();
    });

    els.assimilator.addEventListener("click", (event) => {
      if (event.target.closest("[data-close-dialog]")) closeDialog();
    });

    els.restartBtn.addEventListener("click", () => {
      closeDialog({ restoreFocus: false, silent: true });
      els.fileInput.value = "";
      els.fileInput.click();
    });
  }

  function bindKeyboard() {
    document.addEventListener("keydown", (event) => {
      if (!isOpen) return;

      if (event.key === "Escape") {
        event.preventDefault();
        closeDialog();
        return;
      }

      if (event.key !== "Tab") return;

      const focusable = $$(
        'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        els.panel
      ).filter((element) => element.offsetParent !== null);

      if (!focusable.length) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || !els.panel.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !els.panel.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  /* -------------------------------------------------------
     Drag and drop
     ------------------------------------------------------- */

  function bindDragAndDrop() {
    const hasFiles = (event) => {
      const dataTransfer = event.dataTransfer;
      if (!dataTransfer) return false;
      if (dataTransfer.files && dataTransfer.files.length > 0) return true;
      return Array.from(dataTransfer.types || []).includes("Files");
    };

    window.addEventListener("dragenter", (event) => {
      if (!hasFiles(event) || isOpen) return;
      event.preventDefault();
      dragDepth += 1;
      document.body.classList.add("is-dragging");
    });

    window.addEventListener("dragover", (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    });

    window.addEventListener("dragleave", (event) => {
      if (!hasFiles(event)) {
        if (event.relatedTarget === null) {
          dragDepth = 0;
          document.body.classList.remove("is-dragging");
          els.dropZone.classList.remove("is-over");
        }
        return;
      }
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        document.body.classList.remove("is-dragging");
        els.dropZone.classList.remove("is-over");
      }
    });

    window.addEventListener("drop", (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth = 0;
      document.body.classList.remove("is-dragging");
      els.dropZone.classList.remove("is-over");
      if (isOpen) return;
      const files = event.dataTransfer && event.dataTransfer.files;
      if (files && files.length) acceptFiles(files);
    });

    window.addEventListener("dragend", () => {
      dragDepth = 0;
      document.body.classList.remove("is-dragging");
      els.dropZone.classList.remove("is-over");
    });

    els.dropZone.addEventListener("dragover", () => {
      if (!isOpen) els.dropZone.classList.add("is-over");
    });

    els.dropZone.addEventListener("dragleave", () => {
      els.dropZone.classList.remove("is-over");
    });
  }

  /* -------------------------------------------------------
     Download
     ------------------------------------------------------- */

  function bindDownload() {
    els.downloadBtn.addEventListener("click", downloadResult);
  }

  async function downloadResult() {
    if (!isOpen || els.resultView.hidden || !engine) return;

    els.downloadBtn.setAttribute("aria-busy", "true");
    els.downloadBtn.disabled = true;
    els.downloadBtn.textContent = "正在准备 PNG…";

    try {
      const blob = resultBlob || (await engine.exportPNG());
      if (!blob) throw new Error("No PNG data.");
      resultBlob = blob;

      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = createDownloadName();
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);

      showToast(`已保存 ${link.download} · 1500 × 1500 · 0 色差`);
    } catch (error) {
      console.error(error);
      showToast("下载失败了，请再试一次。");
    } finally {
      els.downloadBtn.disabled = false;
      els.downloadBtn.removeAttribute("aria-busy");
      els.downloadBtn.innerHTML = downloadDefaultHtml;
      if (isOpen && !els.resultView.hidden) {
        els.downloadBtn.focus({ preventScroll: true });
      }
    }
  }

  function createDownloadName() {
    const now = new Date();
    const pad = (number) => String(number).padStart(2, "0");
    return `TURNITDU_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
      now.getHours()
    )}${pad(now.getMinutes())}.png`;
  }

  /* -------------------------------------------------------
     Small helpers
     ------------------------------------------------------- */

  function loadImage(source) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.decoding = "async";
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(`Could not load image: ${source}`));
      image.src = source;
    });
  }

  function readCount() {
    try {
      const value = Number(window.localStorage.getItem("turnitdu-count") || 0);
      return Number.isFinite(value) && value > 0 ? value : 0;
    } catch (error) {
      return 0;
    }
  }

  function incrementCount() {
    const next = readCount() + 1;
    try {
      window.localStorage.setItem("turnitdu-count", String(next));
    } catch (error) {
      /* Private mode can refuse storage. The bit is still funny in memory. */
    }
    els.localCount.textContent = String(next);
    if (typeof els.localCount.animate === "function" && !reducedMotion) {
      els.localCount.animate(
        [
          { transform: "scale(1)", color: "var(--ink)" },
          { transform: "scale(1.38)", color: "var(--orange-deep)" },
          { transform: "scale(1)", color: "var(--ink)" }
        ],
        { duration: 520, easing: "cubic-bezier(.2,.8,.2,1)" }
      );
    }
  }

  function showFormError(message) {
    els.formMessage.textContent = message;
    els.formMessage.hidden = false;
    els.formMessage.classList.remove("is-shaking");
    void els.formMessage.offsetWidth;
    els.formMessage.classList.add("is-shaking");
    showToast(message);
  }

  function clearFormError() {
    els.formMessage.hidden = true;
    els.formMessage.textContent = "";
    els.formMessage.classList.remove("is-shaking");
  }

  function showToast(message) {
    window.clearTimeout(toastTimer);
    els.toast.textContent = message;
    els.toast.classList.add("is-visible");
    toastTimer = window.setTimeout(() => {
      els.toast.classList.remove("is-visible");
    }, 3000);
  }

  function launchConfetti() {
    if (reducedMotion) return;

    const colors = ["#ff5c28", "#17140f", "#faf6ec", "#d9ff77", "#e84613"];
    const fragment = document.createDocumentFragment();
    els.confetti.replaceChildren();

    for (let i = 0; i < 34; i += 1) {
      const piece = document.createElement("i");
      piece.className = "confetti-piece";
      piece.style.setProperty("--x", String(2 + Math.random() * 96));
      piece.style.setProperty("--w", `${5 + Math.random() * 8}px`);
      piece.style.setProperty("--h", `${8 + Math.random() * 12}px`);
      piece.style.setProperty("--c", colors[Math.floor(Math.random() * colors.length)]);
      piece.style.setProperty("--duration", `${1.9 + Math.random() * 1.6}s`);
      piece.style.setProperty("--delay", `${Math.random() * 0.35}s`);
      piece.style.setProperty("--drift", `${-90 + Math.random() * 180}px`);
      piece.style.setProperty("--spin", `${240 + Math.random() * 900}deg`);
      fragment.appendChild(piece);
    }

    els.confetti.appendChild(fragment);
    window.setTimeout(clearConfetti, 4200);
  }

  function clearConfetti() {
    els.confetti.replaceChildren();
  }

  window.addEventListener("pagehide", () => {
    if (currentUrl) URL.revokeObjectURL(currentUrl);
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    if (engine) engine.destroy();
  });
})();
