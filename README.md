# Bus Jam

A cozy 3D bus traffic puzzle, built with TypeScript, Three.js/WebGL, Tailwind CSS, Vite, and pnpm. No login, backend, or external runtime assets.

## Play

[Play Bus Jam](https://buses.chrisawad.com/)

- Click or tap a bus. It drives **forward along its roof arrow**, including diagonal directions.
- A blocked bus bumps and returns to its spot. Supported phones give a short vibration at impact. The win screen counts bumps across the route, including bumps before an undo.
- A clear bus travels around the depot border to one of **five unlocked stops**.
- Two independently shuffled overflow lines alternate to refill every vacated space in the 24-person middle group.
- **Anyone in the middle group** can board a matching bus. Matching passengers board together, then both side lines refill the middle together.
- Hold anywhere on the board for half a second to show the waiting counts above the middle group. Each color stays in the same spot, even when its count drops to zero. Tap a number to highlight its color. Tap another number to switch or the wide number to clear the highlight. Every bus still drives with one tap. Tap empty space to hide the counts.
- Open the guide from Settings or press **M**. Use **←** or **→** to move between numbers, **Enter** or **Space** to choose, and **Escape** to close.
- A full bus leaves and releases its stop. **Every bus gone = you win.**
- When one stop remains, **Hint** previews boarding and refills before suggesting a bus. If every choice would immediately jam the stops, wait for traffic to clear or undo a dispatch.
- Send several clear buses in quick succession. Each reserves its own stop immediately. Buses choose the quickest available stop and either direction around the border; booked trajectories keep crossing and opposing traffic clear.
- With Sound enabled, a successful dispatch plays its tap sound. Trying to send another bus when all five stops are reserved plays two soft descending notes. If all stops fill without a match anywhere in the middle group, undo a dispatch or restart.
- The game stats sit at the top center. Share and Install sit at the lower left, with undo, restart, and hints at the lower right. New players start with sound on, 2× speed, and the “You win!” voice off. The gear menu lets you change these settings, open the match guide, read the rules, and use the keyboard bus list. Preferences persist on this device.

Layouts pack a screen-shaped rectangular yard with an irregular mix of horizontal, vertical, and diagonal buses. New buses are placed with a clear forward exit, so reversing insertion order guarantees a solution. Each new game and restart shuffles both feeders independently; reloading preserves their saved order. Passengers are mixed in batches of four buses from the exit solution, so clearing one batch before the next remains a winning strategy with the smaller middle group. Collision checks use the rotated bus bodies. All six colors are available, and passenger totals exactly match the bus capacities. Desktop and mobile share the same camera and a full-viewport canvas with minimal overlays. The depot restores the original cream-and-sage setting with brighter buses, short curved feeder queues (six rows each), flowers, and a shelter. Larger passengers stand in wider-spaced, compact queues, while compact buses and matching collision bodies fill a taller yard on phones and a wider yard on desktop. New routes fit the available screen; resizing preserves parked positions on an active route. Yellow buses use a bright, lightly toasted yellow; outlined white arrows remain legible on the brighter yellow and pink roofs. Red is warmer and pink is lighter so their passengers and buses are easier to distinguish. The keyboard bus list scrolls inside Settings while the scene remains visible.

Buses share one lane around the yard. Its inside edge leaves room for the longest bus to turn, and the stops have a separate apron. New routes use the space between the header and bottom controls to fit more parked buses. An active route keeps its existing buses and saved positions.

## Run locally

Requires Node.js 22.12+ (Node.js 24 recommended) and pnpm 11.25.

```sh
pnpm install
pnpm dev
```

Open the URL printed by Vite, usually http://localhost:5173. The dev server binds to all network interfaces. A second device must be on a reachable network and use the host's actual IP address.

```sh
pnpm check:tests
pnpm test
pnpm build
pnpm exec playwright install chromium
pnpm test:e2e
pnpm preview
```

The Pages workflow runs `pnpm verify:pages` against the final build with `PWA_BASE_URL` set to the deployment URL. It checks the manifest, the installed app identity, and the offline shell before upload.

## Game architecture

`src/game.ts` exposes the game rules. The modules in `src/engine/` generate seeded levels, validate saves, evaluate moves and coordinate trips. The renderer acknowledges completed trips and boarding groups through `RouteSession`. The HUD and dialogs live in `src/ui/`. When the depot settles, the frame loop sleeps until input, a view change or another animation wakes it.

The browser tests exercise actual canvas picking, collisions, undo, group boarding behind other colors, bulk refills from both sides, concurrent dispatches, full-level completion, save migration, camera alignment on desktop/mobile, and offline reload. They run against the production build. Set `PLAY_URL` to a local Docker URL to check that deployment directly.

Route generation and saved-route validation run in a reusable Web Worker. If workers are blocked, the same deterministic generator yields in short tasks using `scheduler.yield()` where supported and a timer fallback elsewhere. Startup and fresh routes paint loading feedback before setup; input is held until the board is ready. Undo reuses existing bus meshes instead of rebuilding them. A settled board stops drawing until movement or highlighting requires another frame. Lost graphics contexts offer a reload action and save the route when storage is available.

The responsiveness tests also exercise touch press feedback, finger jitter, cancelled gestures, immediate retry after a blocker leaves, worker failures, and repeated undo with CPU throttling. See [the performance review](docs/performance-review.md) for findings and measurement limits.

## Saved progress and offline play

You can undo up to 40 dispatches during play. New saves keep the most recent undo checkpoint across reloads and level switches. If an older saved jam has no checkpoint, restart that route. If another tab has saved a newer board, reload the older tab to continue from the latest save.

Bus Jam shows **Install Bus Jam** once each visit while installation is unconfirmed. Selecting **Not now** returns to play. The lower-left **Install** button reopens the same dialog. Reloading, opening another tab or returning from another page with Back starts a new visit. The dialog offers native installation when available, platform-specific instructions and the public game link. The Games Dashboard identifies its launches with `#from=games-dashboard` so Bus Jam can show in-app browser instructions. Confirmed installations hide the dialog and Install button.

Active routes, completed routes, best move counts, sound, speed, and the win voice preference are stored in this browser's localStorage under `bus-jam-v1` (schema version 7; earlier `bus-bloom-v1` saves are imported automatically). Saves are checked before loading; interrupted bus animations settle into their destination on reload. Upgrading from an earlier layout restarts the active route with randomized feeder lines and a smaller middle group while preserving completed routes, sound, and speed preferences. Private browsing, clearing site data, or changing origins can remove or separate progress. Storage failure does not block play.

Production builds generate a manifest and a versioned Workbox service worker. After the first complete online load, the game works offline, including its 3D renderer, fonts, icons, and later levels. Installation and service workers need HTTPS, or localhost. Available updates open a popup with Update now and Later. Popups pause gameplay. The game saves progress before reloading and allows a retry if saving fails. Deferred updates remain available in Settings. The app checks for updates on startup, browser focus, reconnect, and every five minutes while visible.

## GitHub Pages

The workflow in `.github/workflows/pages.yml` tests, builds, checks the production app in desktop/mobile Chromium, and deploys on pushes to `main`.

1. Push this project to a GitHub repository with a `main` branch.
2. In the repository's Settings → Pages, set Source to **GitHub Actions**.
3. Run **Deploy Bus Jam to GitHub Pages**, or push to `main`.

The workflow reads the Pages base path automatically, supporting both a repository subdirectory and a root user site. For other static hosting, upload `dist/`. Set `BASE_PATH` before building to target a specific subpath; the default is relative URLs.

GitHub Pages serves the installed game under its existing `/Bus-Game/` scope and supplies its public URL to the build. For other static hosts, set `PWA_BASE_URL` to the URL that serves the game so Chromium can recognize existing installations. This workspace does not use ChatGPT Sites. Plain HTTP LAN or Tailscale URLs support play. Use HTTPS for installation and offline support.

## Docker / Nginx

```sh
docker build -t bus-jam:local .
docker run --rm -p 8088:80 bus-jam:local
# or
docker compose up --build -d
```

Open http://localhost:8088. Set BUS_JAM_PORT to choose another Compose host port. The multistage image builds with Node/pnpm and serves the static output from Nginx. `/healthz` supplies a health check. Hashed assets use immutable caching; HTML, the manifest, and service-worker files revalidate. For a remote host, terminate HTTPS at your reverse proxy and pass its public URL as the `PWA_BASE_URL` build argument.

## Repository skill

Google's Modern Web Guidance is tracked through the CLI-generated `skills-lock.json`; installed skill files are local and ignored by Git. Follow `AGENTS.md`, or restore from this repository's root with:

```sh
npx --yes skills@latest install --agent codex
```

Upstream: https://github.com/GoogleChrome/modern-web-guidance.
