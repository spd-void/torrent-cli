# torrent-cli

A command-line BitTorrent downloader for `.torrent` files and magnet links. Downloads pieces concurrently from multiple peers, verifies their hashes, and saves all files to disk. Built on [WebTorrent](https://webtorrent.io/docs).

![Terminal dashboard during a live local transfer](docs/tui.png)

Dashboard captured during a real local transfer; colors follow your terminal theme.

## Install

Requires **Node.js 22 or newer** and npm.

```sh
git clone https://github.com/spd-void/torrent-cli.git
cd torrent-cli
npm ci
npm link
torrent-cli --help
```

Or run without installing a global command:

```sh
node bin/torrent-cli.js --output ./downloads ./example.torrent
```

## Download

```sh
torrent-cli example.torrent -o ./downloads
torrent-cli 'magnet:?xt=urn:btih:YOUR_INFO_HASH&tr=YOUR_TRACKER_URL' -o ./downloads
torrent-cli example.torrent --connections 150 --download-limit 10MiB --upload-limit 1MiB
torrent-cli example.torrent --seed
torrent-cli example.torrent --json > progress.jsonl
```

Quote magnet links to protect `&` from your shell. The magnet above is a placeholder; use a real link with a BitTorrent v1 hash.

Interactive terminals open a full-screen dashboard with overall progress, download/upload speeds, peer count, ETA, elapsed time, a rolling download-speed graph, and a live verified-piece map. The Files view shows each file’s size and progress; Activity keeps the latest 100 discovery, warning, and completion messages. The layout adapts to terminal resizing and handles wide Unicode filenames.

| Key | Action |
| --- | --- |
| `Tab` | Switch Files / Activity |
| `f` / `a` | Open Files / Activity |
| `↑` / `↓` or `k` / `j` | Scroll the current view |
| `Page Up` / `Page Down` | Scroll a page |
| `Home` / `End` | Jump to the first / last page |
| `?` / `Esc` | Show / hide help |
| `q` / `Ctrl+C` | Stop safely and preserve downloaded pieces |

The piece map follows the torrent’s piece order: `░` means missing, `▒` partially verified, and `█` fully verified. Each cell groups pieces; it is not a sequential download animation. The graph retains up to 60 speed samples, taken at most once per second.

Completion, interruption, and errors restore your terminal and leave a summary in shell scrollback. `--seed` keeps the dashboard open after completion. `NO_COLOR=1` disables colors; `--plain` selects plain progress lines. Redirected output and `TERM=dumb` use plain lines automatically, every five seconds. `--json` emits structured events every second, including during metadata discovery; `--quiet` prints only errors. Keyboard controls are available when stdin is a terminal.

Downloads exit after completion. `--seed` keeps the client running to share the completed files. BitTorrent also uploads available pieces while downloading. Press Ctrl+C to stop cleanly. To **resume**, run the same command with the same output directory: existing pieces are hash-checked, and missing or corrupt pieces are downloaded again. Keep the original `.torrent` or magnet link; no separate resume database is needed. Files with the same paths in the output directory are treated as torrent data and can be repaired/overwritten, so use a dedicated directory for each unrelated download.

## Options

| Option | Default | Purpose |
| --- | --- | --- |
| `-o, --output <directory>` | Current directory | Destination, created if needed |
| `-c, --connections <number>` | `100` | Maximum simultaneous peer connections |
| `--download-limit <rate>` | Unlimited | Bytes/s; accepts `B`, `KB`, `MB`, `GB`, `KiB`, `MiB`, `GiB`, optionally `/s` |
| `--upload-limit <rate>` | Unlimited | Upload bandwidth cap |
| `--port <number>` | `0` (automatic) | Incoming TCP port |
| `--peer <host:port>` | None | Direct peer; repeatable; IPv6 uses `[address]:port` |
| `--tracker <url>` | Torrent's trackers | Additional tracker; repeatable |
| `--no-discovery` | Off | Disable trackers, DHT, LAN discovery, PEX, web seeds, and NAT mapping; use direct peers |
| `--timeout <seconds>` | `300` | Maximum time without a verified piece, including waiting for metadata; `0` disables |
| `--seed` | Off | Continue seeding after completion |
| `--plain` | Off | Plain progress lines instead of the interactive dashboard |
| `--json` | Off | Newline-delimited JSON on stdout, including errors |
| `--quiet` | Off | Errors only, on stderr; incompatible with `--json` |
| `-h, --help` | | Show usage |
| `-v, --version` | | Show version |

Discovery uses DHT, trackers, local peers, and peer exchange where the torrent's privacy settings permit. Transfers use TCP, pipelined block requests and rarest-first piece selection across up to 100 peers by default. HTTP web seeds are supported. Actual speed depends on available seeders, their upload capacity, your network and disk; raising the connection cap does not guarantee better throughput. v2-only torrents are not supported. An unavailable swarm fails after the inactivity timeout; increase or disable it for very slow peers or large pieces.

Paths and existing symlinks beneath the output directory are checked before verification and downloading. Reserved filename characters, Windows device names, and trailing dots/spaces are rejected to keep storage paths unambiguous. Use a directory you control; do not concurrently modify its files or links while a download is running, or run multiple downloads into the same file paths.

## JSON events and exit codes

Every event has `event` and an ISO `timestamp`. Events are `start`, `metadata`, `progress`, `warning`, `complete`, `seeding`, `stopped`, and `error`. Progress includes `state`, `name`, `infoHash`, `progress` (0–1), `downloaded`, `received` (network bytes this run), `total`, `downloadSpeed`, `uploadSpeed`, `uploaded`, `peers`, `piecesComplete`, `piecesTotal`, `eta`, and `elapsed`. Byte rates are bytes/s; durations are seconds; unknown ETA is `null`. `downloaded` may include incomplete pieces; `piecesComplete` counts hash-verified pieces. Warnings (such as an unreachable tracker) are nonfatal while other discovery methods can continue.

| Code | Meaning |
| --- | --- |
| `0` | Completed successfully, help, or version |
| `1` | Download, storage, or timeout failure |
| `2` | Invalid arguments, unreadable torrent file, or invalid metadata input |
| `130` | Interrupted with Ctrl+C |
| `143` | Terminated with SIGTERM |

## Development

```sh
npm ci
npm run check
npm test
npm pack --dry-run
```

Tests create a local multi-file torrent and two real TCP seeders. They verify byte-for-byte file and magnet downloads, data transfer from both peers, empty files, offline resume, corruption repair, interruption/resume, seeding shutdown, metadata timeout, input validation, and unsafe paths. Dashboard tests also exercise an xterm emulator, Unicode layout across small and large terminals, keyboard navigation, and actual POSIX pseudo-terminal downloads, resizing, quitting, and failure cleanup. The POSIX terminal tests require Python 3. They do not require public trackers or internet access after dependency installation. CI runs on Linux, macOS, and Windows with Node 22 and 24; POSIX signal and pseudo-terminal tests are skipped on Windows; renderer and keyboard lifecycle tests run on every platform.

### Dependency audit

`npm audit` currently reports four high-severity entries from one upstream `ip` advisory, [GHSA-2p57-rm9w-gvfp](https://github.com/advisories/GHSA-2p57-rm9w-gvfp), through `webtorrent → torrent-discovery → bittorrent-tracker → ip`. The affected function is `ip.isPublic`; inspection of the installed tracker shows `ip` used only for `toString` in its UDP **server** parser, while this application uses the tracker **client**. No application code calls `isPublic`. There is no patched `ip` release in this dependency chain; npm's suggested downgrade replaces the modern torrent engine with an obsolete release, so it is not applied. Recheck the audit when updating dependencies.

## License

MIT
