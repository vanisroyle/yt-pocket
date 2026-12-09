# YT Pocket

A lightweight installable progressive web app for iPhone that plays YouTube without a YouTube account and keeps playlists locally on the phone.

Inspired by [ytm-rs](https://github.com/grapedjuice/ytm-rs), it uses YouTube's anonymous InnerTube client data rather than a logged-in Google account. Playback uses the visionOS client's HLS stream and a small same-origin proxy that rewrites HLS playlists, which lets the app offer ad-free playback without bundling API keys or account credentials.

## Features

- No YouTube login or Google API key.
- Audio-only, low-data video, and adaptive video modes.
- Installable PWA shell with offline app files.
- Playlists stored locally on the device with touch-friendly management, reordering, shuffle, repeat-by-list behavior, and queueing.
- Local watch history, persisted search context, and resume-last-playback support.
- JSON export/import for playlist backup.
- Dependency-free Node server and dependency-free frontend; the client is plain HTML/CSS/JS.

## Run

```sh
npm start
```

Open `http://localhost:8080`. For iPhone installation, host it on HTTPS, open it in Safari, then use Share → Add to Home Screen. HTTPS is required for service-worker installation.

## Production notes

- The Node server is stateless. All playlists and history are in the browser's local storage; uninstalling the PWA or clearing website data deletes them unless exported.
- The service worker caches only the application shell. It does not download or store videos/audio for offline playback.
- The playback proxy only allows `googlevideo.com` and `youtube.com` media URLs.
- Public YouTube internals can change. If playback stops working, update the client profile in `server.mjs` using current yt-dlp/ytm-rs behavior.
- Respect YouTube's terms, creators, and applicable law. This project is an interface experiment, not a license to redistribute content.
