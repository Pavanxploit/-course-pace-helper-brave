# Course Pace Helper for Brave

A local Brave/Chromium extension for Coursera study pages. It gives you a floating playback panel, saved speed preference, Picture-in-Picture, quick seek controls, and local notes/bookmarks.

This project intentionally does **not** auto-complete courses, submit quiz answers, skip required assessments, or mark Coursera items as finished. It is built for faster review and better study flow while keeping completion honest.

## Features

- Playback speed controls from `0.25x` to `16x`.
- Auto-apply your chosen speed when a Coursera video loads, and retry if the player resets it.
- Optional floating page panel with play/pause, seek, Picture-in-Picture, and bookmarks.
- Popup controls from the Brave toolbar.
- Live progress, remaining time, buffering status, and a local green completion badge when the active video reaches the end.
- Per-page local notes and timestamp bookmarks.
- Coursera-only host permissions.
- High-speed playback reduces extra UI updates and disables pitch correction above `2x` to lower lag.

## Install in Brave

1. Open Brave and go to `brave://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder:

   `C:\Users\jeeva\Documents\New project\course-pace-helper-brave`

5. Open or reload a Coursera page.
6. Click the **Course Pace Helper** toolbar icon.

The floating page panel is off by default so Coursera can load with minimal interference. Turn on **Show floating panel** from the extension popup if you want page controls.

## Using Picture-in-Picture

Open a Coursera video and click **PiP** in the floating panel or extension popup. Brave will show the video in a small always-on-top player so you can keep the lecture visible while using another tab.

## Notes

- Some embedded video players may reject very high playback rates. The extension retries your chosen speed when new media appears.
- The popup shows the actual detected playback speed. If you request `16x` but it shows a lower value, the video player or browser is capping that video.
- The local green completion badge is only the extension's saved status. Coursera decides its own course completion checkmarks.
- Background tabs can still be throttled by Brave or Coursera. This extension does not spoof page visibility or fake course activity.
- Notes and bookmarks stay in local extension storage on your machine.
