const SETTINGS_KEY = "coursePaceSettings";
const MIN_RATE = 0.25;
const MAX_RATE = 16;

const elements = {
  pageStatus: document.querySelector("#pageStatus"),
  speedInput: document.querySelector("#speedInput"),
  speedRange: document.querySelector("#speedRange"),
  autoApply: document.querySelector("#autoApply"),
  showPanel: document.querySelector("#showPanel"),
  playButton: document.querySelector("#playButton"),
  backButton: document.querySelector("#backButton"),
  forwardButton: document.querySelector("#forwardButton"),
  pipButton: document.querySelector("#pipButton"),
  completeBadge: document.querySelector("#completeBadge"),
  progressText: document.querySelector("#progressText"),
  progressFill: document.querySelector("#progressFill"),
  timingText: document.querySelector("#timingText"),
  bookmarkButton: document.querySelector("#bookmarkButton"),
  notes: document.querySelector("#notes"),
  bookmarkList: document.querySelector("#bookmarkList"),
  // NEW: Quiz elements
  quizScanBtn: document.querySelector("#quizScanBtn"),
  quizAnswerBtn: document.querySelector("#quizAnswerBtn"),
  quizSettingsBtn: document.querySelector("#quizSettingsBtn"),
  quizStatusBadge: document.querySelector("#quizStatusBadge"),
  quizCountText: document.querySelector("#quizCountText"),
  quizResults: document.querySelector("#quizResults")
};

let activeTab = null;
let status = null;
let saveTimer = null;
let speedTimer = null;
let notesDirty = false;
let refreshInFlight = false;

const clampRate = (value) => {
  const rate = Number.parseFloat(value);
  if (!Number.isFinite(rate)) {
    return 1.5;
  }
  return Math.min(MAX_RATE, Math.max(MIN_RATE, rate));
};

const formatTime = (seconds) => {
  const safeSeconds = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(safeSeconds / 3600);
  const mins = Math.floor((safeSeconds % 3600) / 60);
  const secs = `${safeSeconds % 60}`.padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${`${mins}`.padStart(2, "0")}:${secs}`;
  }
  return `${mins}:${secs}`;
};

const setDisabled = (disabled) => {
  document.querySelectorAll("button, input, textarea").forEach((control) => {
    control.disabled = disabled;
  });
};

const sendToTab = (message) => {
  if (!activeTab?.id) {
    return Promise.reject(new Error("No active tab"));
  }

  return chrome.tabs.sendMessage(activeTab.id, message);
};

const updateBookmarkList = (bookmarks = []) => {
  elements.bookmarkList.innerHTML = "";

  if (!bookmarks.length) {
    return;
  }

  for (const bookmark of bookmarks.slice().reverse().slice(0, 6)) {
    const item = document.createElement("div");
    item.className = "bookmark";
    item.textContent = `${bookmark.label || "Bookmark"} - ${formatTime(bookmark.time)}`;
    elements.bookmarkList.appendChild(item);
  }
};

// ===========================
// NEW: Quiz AI Functions
// ===========================

const renderQuizSummary = (quizStatus) => {
  if (!quizStatus || !quizStatus.ok) {
    elements.quizStatusBadge.textContent = "Offline";
    elements.quizStatusBadge.className = "badge";
    elements.quizCountText.textContent = "No quiz detected on this page.";
    elements.quizResults.style.display = "none";
    return;
  }

  const { questionCount = 0, answeredCount = 0, hasApiKey, provider, model } = quizStatus;

  if (questionCount === 0) {
    elements.quizStatusBadge.textContent = "Idle";
    elements.quizStatusBadge.className = "badge";
    elements.quizCountText.textContent = "No quiz detected on this page.";
    elements.quizResults.style.display = "none";
    return;
  }

  elements.quizStatusBadge.textContent = `${answeredCount}/${questionCount}`;
  elements.quizStatusBadge.className = "badge";
  if (answeredCount === questionCount && questionCount > 0) {
    elements.quizStatusBadge.classList.add("complete");
  }

  elements.quizCountText.textContent = `${questionCount} question(s) detected on this page.`;
};

const renderQuizResults = (questions) => {
  if (!questions || questions.length === 0) {
    elements.quizResults.style.display = "none";
    return;
  }

  elements.quizResults.style.display = "block";
  elements.quizResults.innerHTML = "";

  questions.forEach((q, i) => {
    const card = document.createElement("div");
    card.className = "quiz-result-card";

    const confidenceColor = q.confidence >= 0.8 ? "#16a34a" : q.confidence >= 0.6 ? "#ca8a04" : "#dc2626";

    card.innerHTML = `
      <div class="quiz-result-q">Q${i + 1}: ${escapeHtml(q.text.substring(0, 120))}${q.text.length > 120 ? "..." : ""}</div>
      ${q.answered ? `
        <div class="quiz-result-a">
          <span class="quiz-result-answer">${escapeHtml(q.answer || "")}</span>
          <span class="quiz-result-conf" style="color:${confidenceColor}">${(q.confidence * 100).toFixed(0)}%</span>
        </div>
      ` : `
        <div class="quiz-result-a quiz-result-pending">Awaiting answer...</div>
      `}
    `;
    elements.quizResults.appendChild(card);
  });
};

const escapeHtml = (str) => {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
};

const render = () => {
  if (!status?.ok) {
    return;
  }

  const settings = status.settings;
  const media = status.media;
  const speed = clampRate(settings.speed);
  const savedProgress = status.page?.progress || {};
  const percent = media ? media.percent : (savedProgress.percent || 0);
  const completed = Boolean(media?.ended || status.page?.localCompleted);
  const buffering = Boolean(media?.stalled);

  if (document.activeElement !== elements.speedInput && document.activeElement !== elements.speedRange) {
    elements.speedInput.value = speed.toFixed(speed % 1 === 0 ? 0 : 2);
    elements.speedRange.value = String(speed);
  }
  elements.autoApply.checked = Boolean(settings.autoApply);
  elements.showPanel.checked = Boolean(settings.showPanel);
  if (document.activeElement !== elements.notes && !notesDirty) {
    elements.notes.value = status.page?.notes || "";
  }
  elements.playButton.textContent = media && !media.paused ? "Pause" : "Play";
  elements.pageStatus.textContent = media
    ? `Actual ${Number(media.rate || 1).toFixed(2)}x${Math.abs((media.rate || 1) - speed) > 0.05 ? ` · requested ${speed}x` : ""}`
    : "Ready on this Coursera page";
  elements.completeBadge.textContent = completed ? "Local complete" : buffering ? "Buffering" : media && !media.paused ? "Watching" : "Paused";
  elements.completeBadge.classList.toggle("complete", completed);
  elements.completeBadge.classList.toggle("buffering", buffering);
  elements.progressText.textContent = `${Math.round(percent)}%`;
  elements.progressFill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
  elements.timingText.textContent = media
    ? `${formatTime(media.currentTime)} / ${formatTime(media.duration)} · remaining ${formatTime(media.remaining)}`
    : savedProgress.duration
      ? `Last saved ${formatTime(savedProgress.currentTime)} / ${formatTime(savedProgress.duration)}`
      : "Open a video to track progress.";
  updateBookmarkList(status.page?.bookmarks || []);
};

const refresh = async () => {
  if (refreshInFlight) {
    return;
  }

  refreshInFlight = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tab;

    if (!tab?.url || !/^https:\/\/([a-z0-9-]+\.)?coursera\.org\//i.test(tab.url)) {
      elements.pageStatus.textContent = "Open a Coursera page to use this extension.";
      setDisabled(true);
      return;
    }

    status = await sendToTab({ type: "CPH_GET_STATUS" });
    setDisabled(false);
    render();
    // Also refresh quiz status
    refreshQuiz();
  } catch {
    elements.pageStatus.textContent = "Reload this Coursera tab, then open the extension again.";
    setDisabled(true);
  } finally {
    refreshInFlight = false;
  }
};

const refreshQuiz = async () => {
  try {
    const quizStatus = await sendToTab({ type: "CPH_QUIZ_STATUS" });
    renderQuizSummary(quizStatus);
  } catch {
    // Content script may not have quiz-ai.js loaded yet
    elements.quizStatusBadge.textContent = "N/A";
    elements.quizCountText.textContent = "Quiz module not available.";
  }
};

const setSpeed = async (value) => {
  const speed = clampRate(value);
  elements.speedInput.value = speed.toFixed(speed % 1 === 0 ? 0 : 2);
  elements.speedRange.value = String(speed);
  status = await sendToTab({ type: "CPH_SET_SPEED", speed });
  await refresh();
};

const scheduleSpeed = (value) => {
  const speed = clampRate(value);
  elements.speedInput.value = speed.toFixed(speed % 1 === 0 ? 0 : 2);
  elements.speedRange.value = String(speed);
  window.clearTimeout(speedTimer);
  speedTimer = window.setTimeout(() => setSpeed(speed), 160);
};

const updateSettings = async (patch) => {
  const current = status?.settings || {};
  status = await sendToTab({
    type: "CPH_SET_SETTINGS",
    settings: {
      ...current,
      ...patch
    }
  });
  await chrome.storage.sync.set({
    [SETTINGS_KEY]: status.settings
  });
  await refresh();
};

document.querySelectorAll("[data-rate]").forEach((button) => {
  button.addEventListener("click", () => setSpeed(button.dataset.rate));
});

elements.speedInput.addEventListener("change", () => setSpeed(elements.speedInput.value));
elements.speedRange.addEventListener("input", () => scheduleSpeed(elements.speedRange.value));
elements.speedRange.addEventListener("change", () => setSpeed(elements.speedRange.value));

elements.autoApply.addEventListener("change", () => updateSettings({
  autoApply: elements.autoApply.checked
}));

elements.showPanel.addEventListener("change", () => updateSettings({
  showPanel: elements.showPanel.checked
}));

elements.playButton.addEventListener("click", async () => {
  await sendToTab({ type: "CPH_PLAY_PAUSE" });
  await refresh();
});

elements.backButton.addEventListener("click", async () => {
  await sendToTab({ type: "CPH_SEEK", seconds: -10 });
  await refresh();
});

elements.forwardButton.addEventListener("click", async () => {
  await sendToTab({ type: "CPH_SEEK", seconds: 10 });
  await refresh();
});

elements.pipButton.addEventListener("click", async () => {
  await sendToTab({ type: "CPH_PIP" });
  await refresh();
});

elements.bookmarkButton.addEventListener("click", async () => {
  await sendToTab({ type: "CPH_BOOKMARK" });
  await refresh();
});

elements.notes.addEventListener("input", () => {
  notesDirty = true;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(async () => {
    await sendToTab({
      type: "CPH_SAVE_PAGE",
      page: {
        notes: elements.notes.value
      }
    });
    notesDirty = false;
    await refresh();
  }, 350);
});

// ===========================
// NEW: Quiz event listeners
// ===========================

elements.quizScanBtn.addEventListener("click", async () => {
  elements.quizStatusBadge.textContent = "Scanning...";
  try {
    const result = await sendToTab({ type: "CPH_QUIZ_SCAN" });
    if (result?.ok) {
      elements.quizStatusBadge.textContent = `${result.count} found`;
      elements.quizCountText.textContent = `${result.count} question(s) detected.`;
      if (result.questions && result.questions.length > 0) {
        renderQuizResults(result.questions.map(q => ({ ...q, answered: false })));
      }
    }
  } catch (e) {
    elements.quizStatusBadge.textContent = "Error";
    elements.quizCountText.textContent = `Quiz scan failed: reload the page and try again.`;
  }
});

elements.quizAnswerBtn.addEventListener("click", async () => {
  elements.quizStatusBadge.textContent = "Working...";
  elements.quizAnswerBtn.disabled = true;
  try {
    const result = await sendToTab({ type: "CPH_QUIZ_ANSWER" });
    if (result?.ok && result.questions) {
      renderQuizResults(result.questions);
      elements.quizStatusBadge.textContent = `${result.answered}/${result.total}`;
      elements.quizStatusBadge.className = "badge";
      if (result.answered === result.total && result.total > 0) {
        elements.quizStatusBadge.classList.add("complete");
      }
      elements.quizCountText.textContent = `${result.answered}/${result.total} questions answered.`;
    }
  } catch (e) {
    elements.quizStatusBadge.textContent = "Failed";
    elements.quizCountText.textContent = `AI answer failed. Check your API key in Configure.`;
  } finally {
    elements.quizAnswerBtn.disabled = false;
  }
});

elements.quizSettingsBtn.addEventListener("click", async () => {
  // Open the settings modal in the content script
  try {
    await sendToTab({ type: "CPH_QUIZ_SETTINGS" });
  } catch {
    // If the content script modal fails, we could open a simple chrome.windows modal
    // but for now, just instruct the user
    alert("Click the Quiz AI panel on the page (bottom-left) and open settings there.");
  }
});

refresh();
window.setInterval(refresh, 1500);
