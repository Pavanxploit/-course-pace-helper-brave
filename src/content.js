(() => {
  const SETTINGS_KEY = "coursePaceSettings";
  const PAGES_KEY = "coursePacePages";
  const MIN_RATE = 0.25;
  const MAX_RATE = 16;

  const defaults = {
    speed: 1.5,
    autoApply: true,
    enforceSpeed: true,
    showPanel: false,
    collapsed: false
  };

  let settings = { ...defaults };
  let panel = null;
  let mediaInterval = null;
  const watchedMedia = new WeakSet();
  let activeMedia = null;
  let progressSaveTimer = null;
  let panelUpdateTimer = null;
  let lastProgressSaveAt = 0;

  const clampRate = (value) => {
    const rate = Number.parseFloat(value);
    if (!Number.isFinite(rate)) {
      return defaults.speed;
    }
    return Math.min(MAX_RATE, Math.max(MIN_RATE, rate));
  };

  const pageKey = () => `${location.origin}${location.pathname}`;

  const getMediaElements = () => {
    return [...document.querySelectorAll("video, audio")].filter((media) => media instanceof HTMLMediaElement);
  };

  const mediaScore = (media) => {
    if (!media.isConnected) {
      return -1;
    }

    const rect = media.getBoundingClientRect();
    const visibleArea = Math.max(0, rect.width) * Math.max(0, rect.height);
    let score = 0;

    if (media === activeMedia) {
      score += 80;
    }
    if (!media.paused) {
      score += 120;
    }
    if (media.tagName.toLowerCase() === "video") {
      score += 30;
    }
    if (visibleArea > 0) {
      score += Math.min(60, visibleArea / 8000);
    }
    if (media.currentSrc || media.src) {
      score += 15;
    }
    if (Number.isFinite(media.duration) && media.duration > 0) {
      score += 10;
    }
    if (media.ended) {
      score -= 30;
    }

    return score;
  };

  const bestMedia = () => {
    const media = getMediaElements();
    if (!media.length) {
      activeMedia = null;
      return null;
    }

    activeMedia = media.reduce((best, item) => {
      return mediaScore(item) > mediaScore(best) ? item : best;
    }, media[0]);

    return activeMedia;
  };

  const mediaProgress = (media) => {
    const currentTime = Number.isFinite(media.currentTime) ? media.currentTime : 0;
    const duration = Number.isFinite(media.duration) ? media.duration : 0;
    const percent = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;
    const remaining = duration > 0 ? Math.max(0, duration - currentTime) : 0;
    let bufferedEnd = 0;

    try {
      if (media.buffered.length) {
        bufferedEnd = media.buffered.end(media.buffered.length - 1);
      }
    } catch {
      bufferedEnd = 0;
    }

    return {
      currentTime,
      duration,
      percent,
      remaining,
      bufferedEnd,
      ended: media.ended || (duration > 0 && percent >= 99.5),
      stalled: !media.paused && !media.ended && media.readyState < HTMLMediaElement.HAVE_FUTURE_DATA,
      readyState: media.readyState
    };
  };

  const mediaTime = () => {
    const media = bestMedia();
    if (!media) {
      return null;
    }

    const progress = mediaProgress(media);

    return {
      ...progress,
      paused: media.paused,
      rate: media.playbackRate || 1,
      requestedRate: settings.speed
    };
  };

  const formatTime = (seconds) => {
    const safeSeconds = Math.max(0, Math.floor(seconds || 0));
    const mins = Math.floor(safeSeconds / 60);
    const secs = `${safeSeconds % 60}`.padStart(2, "0");
    return `${mins}:${secs}`;
  };

  const schedulePanelUpdate = () => {
    if (panelUpdateTimer) {
      return;
    }

    panelUpdateTimer = window.setTimeout(() => {
      panelUpdateTimer = null;
      updatePanel();
    }, 300);
  };

  const applyRateToMedia = (media, speed) => {
    try {
      if (Math.abs((media.playbackRate || 1) - speed) > 0.01) {
        media.playbackRate = speed;
      }
      if (Math.abs((media.defaultPlaybackRate || 1) - speed) > 0.01) {
        media.defaultPlaybackRate = speed;
      }
      if ("preservesPitch" in media) {
        media.preservesPitch = speed <= 2;
      }
      return true;
    } catch {
      return false;
    }
  };

  const watchMedia = (media) => {
    if (watchedMedia.has(media)) {
      return;
    }

    watchedMedia.add(media);

    const applySoon = () => {
      activeMedia = media;
      if (settings.autoApply) {
        window.setTimeout(() => setRate(settings.speed, false), 50);
      }
      schedulePanelUpdate();
    };

    media.addEventListener("loadedmetadata", applySoon);
    media.addEventListener("canplay", applySoon);
    media.addEventListener("play", applySoon);
    media.addEventListener("timeupdate", () => {
      activeMedia = media;
      scheduleProgressSave();
      schedulePanelUpdate();
    });
    media.addEventListener("seeking", () => {
      activeMedia = media;
      schedulePanelUpdate();
    });
    media.addEventListener("waiting", schedulePanelUpdate);
    media.addEventListener("stalled", schedulePanelUpdate);
    media.addEventListener("ended", () => {
      activeMedia = media;
      saveProgress(true).catch(() => {});
      schedulePanelUpdate();
    });
    media.addEventListener("ratechange", () => {
      if (settings.autoApply && settings.enforceSpeed && Math.abs((media.playbackRate || 1) - settings.speed) > 0.01) {
        window.setTimeout(() => applyRateToMedia(media, settings.speed), 50);
      }
      schedulePanelUpdate();
    });
  };

  const syncMedia = () => {
    const mediaItems = getMediaElements();
    for (const media of mediaItems) {
      watchMedia(media);
      if (settings.autoApply && settings.enforceSpeed) {
        applyRateToMedia(media, settings.speed);
      }
    }
    updatePanel();
    return mediaItems;
  };

  const setRate = async (value, persist = true) => {
    const speed = clampRate(value);

    settings.speed = speed;

    for (const media of getMediaElements()) {
      watchMedia(media);
      applyRateToMedia(media, speed);
    }

    updatePanel();

    if (persist) {
      await chrome.storage.sync.set({
        [SETTINGS_KEY]: settings
      });
    }

    return speed;
  };

  const playPause = () => {
    const media = bestMedia();
    if (!media) {
      return false;
    }

    if (media.paused) {
      media.play().catch(() => {});
    } else {
      media.pause();
    }

    updatePanel();
    return true;
  };

  const seekBy = (seconds) => {
    const media = bestMedia();
    if (!media) {
      return false;
    }

    media.currentTime = Math.max(0, Math.min(media.duration || Infinity, media.currentTime + seconds));
    updatePanel();
    return true;
  };

  const requestPip = async () => {
    const media = bestMedia();
    if (!media || media.tagName.toLowerCase() !== "video" || !document.pictureInPictureEnabled) {
      return false;
    }

    try {
      if (document.pictureInPictureElement === media) {
        await document.exitPictureInPicture();
      } else {
        await media.requestPictureInPicture();
      }
      return true;
    } catch {
      return false;
    }
  };

  const getPages = async () => {
    const result = await chrome.storage.local.get(PAGES_KEY);
    return result[PAGES_KEY] || {};
  };

  const savePage = async (page) => {
    const pages = await getPages();
    pages[pageKey()] = {
      ...(pages[pageKey()] || {}),
      ...page,
      title: document.title,
      url: pageKey(),
      updatedAt: new Date().toISOString()
    };
    await chrome.storage.local.set({ [PAGES_KEY]: pages });
    return pages[pageKey()];
  };

  const saveProgress = async (force = false) => {
    const media = bestMedia();
    if (!media) {
      return null;
    }

    const progress = mediaProgress(media);
    if (!force && progress.duration <= 0) {
      return null;
    }

    const pageUpdate = {
      progress: {
        currentTime: progress.currentTime,
        duration: progress.duration,
        percent: progress.percent,
        rate: media.playbackRate || 1,
        updatedAt: new Date().toISOString()
      }
    };

    if (progress.ended) {
      pageUpdate.localCompleted = true;
      pageUpdate.localCompletedAt = new Date().toISOString();
    }

    return savePage(pageUpdate);
  };

  const scheduleProgressSave = () => {
    if (progressSaveTimer) {
      return;
    }

    const delay = Math.max(500, 5000 - (Date.now() - lastProgressSaveAt));

    progressSaveTimer = window.setTimeout(() => {
      progressSaveTimer = null;
      lastProgressSaveAt = Date.now();
      saveProgress(false).catch(() => {});
    }, delay);
  };

  const addBookmark = async () => {
    const media = mediaTime();
    const bookmark = {
      time: media?.currentTime || 0,
      label: media ? `At ${formatTime(media.currentTime)}` : "Reading note",
      createdAt: new Date().toISOString()
    };

    const pages = await getPages();
    const current = pages[pageKey()] || {};
    const bookmarks = [...(current.bookmarks || []), bookmark];
    await savePage({ bookmarks });
    return bookmark;
  };

  const loadSettings = async () => {
    const result = await chrome.storage.sync.get(SETTINGS_KEY);
    settings = {
      ...defaults,
      ...(result[SETTINGS_KEY] || {})
    };
    settings.speed = clampRate(settings.speed);
  };

  const updatePanel = () => {
    if (!panel) {
      return;
    }

    panel.dataset.collapsed = String(settings.collapsed);
    const media = mediaTime();
    const status = panel.querySelector("[data-cph-status]");
    const progress = panel.querySelector("[data-cph-progress] span");
    const localStatus = panel.querySelector("[data-cph-local-status]");
    const input = panel.querySelector("[data-cph-speed]");
    const slider = panel.querySelector("[data-cph-slider]");
    const playButton = panel.querySelector("[data-cph-play]");

    if (status) {
      status.textContent = media
        ? `${formatTime(media.currentTime)} / ${formatTime(media.duration)} · ${Number(media.rate || 1).toFixed(2)}x${media.stalled ? " · Buffering" : ""}`
        : "No media";
    }

    if (progress) {
      progress.style.width = `${media ? media.percent : 0}%`;
    }

    if (localStatus) {
      localStatus.textContent = media
        ? `${media.ended ? "Finished locally" : "Local progress"} · ${Math.round(media.percent)}%`
        : "Waiting for video";
      localStatus.classList.toggle("cph-complete", Boolean(media?.ended));
    }

    if (input) {
      input.value = settings.speed.toFixed(settings.speed % 1 === 0 ? 0 : 2);
    }

    if (slider) {
      slider.value = String(settings.speed);
    }

    if (playButton) {
      playButton.textContent = media && !media.paused ? "Pause" : "Play";
      playButton.title = media && !media.paused ? "Pause media" : "Play media";
    }
  };

  const createPanel = () => {
    if (panel || !settings.showPanel) {
      return;
    }

    panel = document.createElement("section");
    panel.className = "cph-panel";
    panel.dataset.collapsed = String(settings.collapsed);
    panel.innerHTML = `
      <div class="cph-header">
        <div>
          <div class="cph-title">Course Pace</div>
          <div class="cph-status" data-cph-status>No media</div>
          <div class="cph-progress" data-cph-progress><span></span></div>
          <div class="cph-small" data-cph-local-status>Waiting for video</div>
        </div>
        <button class="cph-icon-button" type="button" data-cph-collapse title="Collapse panel">-</button>
      </div>
      <div class="cph-body">
        <div class="cph-row">
          <input class="cph-speed-input" data-cph-speed type="number" min="${MIN_RATE}" max="${MAX_RATE}" step="0.05" aria-label="Playback speed">
          <input class="cph-slider" data-cph-slider type="range" min="${MIN_RATE}" max="${MAX_RATE}" step="0.05" aria-label="Playback speed slider">
        </div>
        <div class="cph-row">
          <button class="cph-button" type="button" data-cph-rate="1">1x</button>
          <button class="cph-button" type="button" data-cph-rate="2">2x</button>
          <button class="cph-button" type="button" data-cph-rate="4">4x</button>
          <button class="cph-button" type="button" data-cph-rate="8">8x</button>
          <button class="cph-button" type="button" data-cph-rate="16">16x</button>
        </div>
        <div class="cph-row">
          <button class="cph-button" type="button" data-cph-seek="-10" title="Back 10 seconds">-10s</button>
          <button class="cph-button" type="button" data-cph-play>Play</button>
          <button class="cph-button" type="button" data-cph-seek="10" title="Forward 10 seconds">+10s</button>
        </div>
        <div class="cph-row">
          <button class="cph-button" type="button" data-cph-pip title="Open Picture-in-Picture">PiP</button>
          <button class="cph-button" type="button" data-cph-bookmark title="Save local bookmark">Bookmark</button>
        </div>
        <div class="cph-row">
          <div class="cph-small">Bookmarks and notes are stored locally in this extension.</div>
        </div>
      </div>
    `;

    document.documentElement.appendChild(panel);

    panel.querySelector("[data-cph-collapse]").addEventListener("click", async () => {
      settings.collapsed = !settings.collapsed;
      await chrome.storage.sync.set({ [SETTINGS_KEY]: settings });
      updatePanel();
    });

    panel.querySelector("[data-cph-speed]").addEventListener("change", (event) => {
      setRate(event.target.value);
    });

    panel.querySelector("[data-cph-slider]").addEventListener("input", (event) => {
      setRate(event.target.value);
    });

    panel.querySelectorAll("[data-cph-rate]").forEach((button) => {
      button.addEventListener("click", () => setRate(button.dataset.cphRate));
    });

    panel.querySelector("[data-cph-play]").addEventListener("click", playPause);
    panel.querySelector("[data-cph-pip]").addEventListener("click", requestPip);
    panel.querySelector("[data-cph-bookmark]").addEventListener("click", addBookmark);

    panel.querySelectorAll("[data-cph-seek]").forEach((button) => {
      button.addEventListener("click", () => seekBy(Number.parseInt(button.dataset.cphSeek, 10)));
    });

    updatePanel();
  };

  const destroyPanel = () => {
    if (panel) {
      panel.remove();
      panel = null;
    }
  };

  const startMediaWatch = () => {
    if (mediaInterval) {
      return;
    }

    mediaInterval = window.setInterval(() => {
      syncMedia();
    }, 1500);
  };

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const reply = (promise) => {
      promise.then(sendResponse).catch((error) => {
        sendResponse({
          ok: false,
          error: error?.message || "Unknown error"
        });
      });
      return true;
    };

    if (message?.type === "CPH_GET_STATUS") {
      return reply((async () => {
        syncMedia();
        const pages = await getPages();
        return {
          ok: true,
          settings,
          media: mediaTime(),
          page: pages[pageKey()] || {},
          pageKey: pageKey(),
          title: document.title,
          url: location.href
        };
      })());
    }

    if (message?.type === "CPH_SET_SPEED") {
      return reply((async () => {
        const speed = await setRate(message.speed);
        return { ok: true, speed, media: mediaTime() };
      })());
    }

    if (message?.type === "CPH_SET_SETTINGS") {
      return reply((async () => {
        settings = {
          ...settings,
          ...message.settings,
          speed: clampRate(message.settings?.speed ?? settings.speed)
        };
        await chrome.storage.sync.set({ [SETTINGS_KEY]: settings });
        if (settings.showPanel) {
          createPanel();
        } else {
          destroyPanel();
        }
        if (settings.autoApply) {
          await setRate(settings.speed, false);
        }
        updatePanel();
        return { ok: true, settings };
      })());
    }

    if (message?.type === "CPH_PLAY_PAUSE") {
      playPause();
      sendResponse({ ok: true, media: mediaTime() });
      return false;
    }

    if (message?.type === "CPH_SEEK") {
      seekBy(Number(message.seconds) || 0);
      sendResponse({ ok: true, media: mediaTime() });
      return false;
    }

    if (message?.type === "CPH_PIP") {
      return reply((async () => {
        const ok = await requestPip();
        return { ok, media: mediaTime() };
      })());
    }

    if (message?.type === "CPH_BOOKMARK") {
      return reply((async () => {
        const bookmark = await addBookmark();
        return { ok: true, bookmark };
      })());
    }

    if (message?.type === "CPH_SAVE_PAGE") {
      return reply((async () => {
        const page = await savePage(message.page || {});
        return { ok: true, page };
      })());
    }

    return false;
  });

  const boot = async () => {
    await loadSettings();

    window.setTimeout(() => {
      if (settings.autoApply) {
        setRate(settings.speed, false);
      }
      syncMedia();
      createPanel();
    }, 1500);

    startMediaWatch();

    document.addEventListener("play", () => {
      if (settings.autoApply) {
        setRate(settings.speed, false);
      }
      schedulePanelUpdate();
    }, true);

    document.addEventListener("ratechange", () => {
      if (settings.autoApply && settings.enforceSpeed) {
        window.setTimeout(() => setRate(settings.speed, false), 100);
      }
      schedulePanelUpdate();
    }, true);

    document.addEventListener("visibilitychange", () => {
      if (settings.autoApply) {
        window.setTimeout(() => syncMedia(), 100);
      }
    });
  };

  boot().catch(() => {});
})();
