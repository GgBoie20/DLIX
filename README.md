# AnyFilm Web

<p align="center">
  <img src="public/assets/logo.png" alt="AnyFilm Logo" width="96" height="96" />
</p>

<p align="center">
  <strong>Modern Glassmorphic Web Streaming Hub for Movies, Series, Anime, Live TV, Sports & Music</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.8-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Vite-6-646CFF?style=for-the-badge&logo=vite&logoColor=white" alt="Vite" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white" alt="Tailwind CSS" />
  <img src="https://img.shields.io/badge/License-MIT-yellow?style=for-the-badge" alt="MIT License" />
</p>

---

**AnyFilm Web** reimagines the original AnyFilm Android client for modern browsers with a responsive **Liquid Obsidian Glass** UI, unified **React + TypeScript** frontend, and an ultra-fast **Node.js TypeScript streaming proxy backend** that handles provider signing, HLS/DASH segment rewriting, ClearKey DRM, subtitle conversion, and CORS-free playback.

## ✨ Highlights & Upgrades Over the Original App

- **Modern Glassmorphic Interface**: Frosted translucent cards, ambient `averageHue` backdrop glows, BlurHash canvas placeholders, instant skeleton loading (no artificial 7-second splash delay), desktop floating header + mobile bottom glass dock, and live accent theme switching (`Cinema Crimson`, `Neon Rose`, `Electric Cyan`, `Amber Gold`, `Neon Emerald`).
- **Command Search (`Ctrl+K` / `/`)**: Instant debounced search palette and full multi-page search view with Movie/Series filtering.
- **High-Speed Dual-Engine Video Player (`hls.js` + `shaka-player`)**:
  - Real Adaptive Bitrate (ABR) quality switching & multi-audio tracks.
  - **Zero-rebuffer subtitle engine** with automatic `.srt` → `.vtt` conversion and **real-time Subtitle Sync Offset (`±0.5s`)** without reloading or rewinding video.
  - **Skip Intro / Skip Outro**, Picture-in-Picture, `0.75x–2x` speed control, double-click ±10s seek, hover timestamp scrub preview, and keyboard shortcuts (`?`).
- **Unlocked & Fixed Multi-Provider Engine**:
  - **MovieBox**: Parallelized search & 4-tier subtitle lookup (instead of 30–60 sequential blocking calls), fixed `US` timezone/IP mapping, infinite 401 guard on `visitor-login`, and real resolution detection without duplicate fake entries.
  - **Castle**: Bounded in-memory preview `.m3u8` segment expansion (`MAX_SEGMENTS = 10000`) with zero-padded segment preservation, concurrent `1080p`/`480p` probing, and fixed multi-season display (`Seasons 2+`).
  - **AniFam**: Concurrent episode/source resolution with Sub/Dub switching and Skip Intro markers.
  - **MX Player**: Unlocked as an active provider with cold-start TV detail season resolution and fixed `"null"` URL/title handling.
  - **PikaShow**: Fixed multi-server `/v/` → `/e/` replacement and exact season/episode matching.
  - **OTT Hubs**: Dedicated platform hubs for Netflix, Prime Video, JioHotstar, Disney+, Apple TV+, HBO Max (fixed `with_companies`), Crunchyroll, MX Player, PikaShow, Sony LIV, and ZEE5.
- **Live TV & Live Sports**:
  - `India Geo-Locked` (JioTV+, Sony LIV, FanCode live match filter, Cricket Live, SunXT, DishTV, Waves, LG TV), `AnyFilm TV`, and `iptv-org` global packs.
  - Automatic worker edge fallback cycling + **W3C ClearKey DRM** via `shaka-player` + server-side `.m3u8`/`.mpd` token proxy.
- **Music Hub & Synced Lyrics**:
  - Parallelized feeds for **YouTube Music** (with InnerTube client-matched `User-Agent` audio proxying), **JioSaavn** (DES-ECB), **Gaana** (AES-CBC with fixed artist parsing), and **Karaoke Mugen**, plus **LRCLIB** click-to-seek synced lyrics.

---

## 🚀 Getting Started

### Prerequisites
- **Node.js 20+** (tested on Node 24)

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
docker build -t anyfilm-web .
docker run -p 3001:3001 anyfilm-web
```

### Upload to GitHub
```bash
git remote add origin https://github.com/<your-username>/anyfilm-web.git
git branch -M main
git push -u origin main
```

---

## 📄 License

Licensed under the [MIT License](LICENSE). Original AnyFilm concept and Android project by **solo12345689**.
