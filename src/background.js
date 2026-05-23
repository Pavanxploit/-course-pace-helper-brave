const COURSE_HOST_PATTERN = /^https:\/\/([a-z0-9-]+\.)?coursera\.org\//i;

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete" || !tab.url) {
    return;
  }

  if (COURSE_HOST_PATTERN.test(tab.url)) {
    chrome.action.setBadgeText({ tabId, text: "CP" });
    chrome.action.setBadgeBackgroundColor({ tabId, color: "#2563eb" });
  } else {
    chrome.action.setBadgeText({ tabId, text: "" });
  }
});
