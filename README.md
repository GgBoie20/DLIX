# DLIX

<p align="center">
  <img src="public/assets/dlix-logo.svg" alt="DLIX Logo" width="96" height="96" />
</p>

<p align="center">
  <strong>Modern 3D Frosted Glass Streaming Hub for Movies, Series, Anime, Live TV, Sports & Music</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.8-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Vite-6-646CFF?style=for-the-badge&logo=vite&logoColor=white" alt="Vite" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white" alt="Tailwind CSS" />
  <img src="https://img.shields.io/badge/License-MIT-yellow?style=for-the-badge" alt="MIT License" />
</p>

---

**DLIX** is a modern **3D Frosted Glass** web streaming platform built with a unified **React + TypeScript** frontend and an ultra-fast **Node.js + Express TypeScript** streaming proxy backend handling provider resolution, DoH DNS bypass, HLS/DASH segment rewriting, ClearKey DRM, subtitle conversion, and CORS-free playback.

## ✨ Key Features

- **DLIX 3D Glass UI**: Frosted translucent glass panels, indigo & coral-rose ambient glows, BlurHash canvas placeholders, instant skeleton loading, desktop floating glass header + mobile bottom dock, and customizable themes (`DLIX 3D Glass`, `Cinema Crimson`, `Neon Rose`, `Electric Cyan`, `Amber Gold`, `Neon Emerald`).
- **Command Search (`Ctrl+K` / `/`)**: Instant debounced search palette and full multi-page search view with year-sorted latest recommendations and Movie/Series filtering.
- **Dual-Engine Video Player (`hls.js` + `shaka-player`)**:
  - **Auto (Highest First)** default quality with adaptive network scaling, plus **Fixed Manual Quality Locking** (`4K`, `1080p`, `720p`, `480p`, `360p`) and real decoded resolution diagnostics.
  - **Zero-rebuffer subtitle engine** with automatic `.srt` → `.vtt` conversion and **real-time Subtitle Sync Offset (`±0.5s`)**.
  - **Skip Intro / Skip Outro**, Picture-in-Picture, `0.75x–2x` speed control, double-click ±10s seek, hover timestamp scrub preview, and keyboard shortcuts (`?`).
- **Multi-Provider Streaming Integrations**:
  - **MovieBox**: Dual H5 MP4 (`mzfi.me`) + signed DASH HEVC (`X-MB-Token`) resolution, regional catalog routing, and multi-language subtitles.
  - **Castle**: Multi-host failover with DoH fallback, concurrent quality probing, and multi-season episode listing.
  - **PikaShow**: DoH (`manoda.co`) resolution with headerless CDN HLS proxy (including `.txt` disguised manifests).
  - **AniFam**: Concurrent Sub/Dub resolution with Skip Intro markers.
  - **MX Player**: Native Indian web shows and movies with season resolution.
  - **OTT Hubs**: Dedicated hubs for Netflix, Prime Video, JioHotstar, Disney+, Apple TV+, HBO Max, Crunchyroll, MX Player, PikaShow, Sony LIV, and ZEE5.
- **Live TV & Live Sports**:
  - `India Geo-Locked`, `DLIX TV (Global FAST)`, and `iptv-org` global packs with automatic edge cycling and **W3C ClearKey DRM** via `shaka-player`.
- **DLIX Music & Synced Lyrics**:
  - **YouTube Music**, **JioSaavn**, **Gaana**, and **Karaoke Mugen**, plus **LRCLIB** click-to-seek synced lyrics.

---

## 🚀 Getting Started

### Prerequisites
- **Node.js 20+**

### Local Development
```bash
npm install
npm run dev
```
- Frontend (Vite): `http://localhost:5173`
- Streaming Proxy API: `http://localhost:3001`

### Production Build & Run
```bash
npm run typecheck
npm run build
npm start
```

### Deploy via Docker
```bash
docker build -t dlix-web .
docker run -p 3001:3001 dlix-web
```

### Upload to GitHub
```bash
git remote add origin https://github.com/<your-username>/dlix-web.git
git branch -M main
git push -u origin main
```

---

## 📄 License

Licensed under the [MIT License](LICENSE).
