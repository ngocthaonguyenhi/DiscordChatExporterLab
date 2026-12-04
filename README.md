# Message Exporter for Discord

An open-source (MPL-2.0), local-only Chrome/Edge/Brave extension that exports messages **and attachments** (images, videos, audio, files) from a Discord channel or DM to **HTML**, **JSON**, **CSV**, **TXT**, and **Offline ZIP Bundles**.

- **100% local & zero telemetry**: no build step, no external dependencies, no accounts, no analytics, no paywall.
- **Minimal permissions**: only `storage` (remember your preferences) plus `discord.com` and Discord's media CDNs (`cdn.discordapp.com`, `media.discordapp.net`) to archive attachments directly on your machine.
- **Memory-only token handling**: your session token stays in isolated memory and is never written to the DOM or sent anywhere other than `discord.com`.
- **Independent project**: original clean-room codebase and visual identity (graphite + teal/sky palette). Not affiliated with or endorsed by Discord Inc.

> [!WARNING]
> Exporting uses your own Discord session to call Discord's API. Automating a user account may violate
> [Discord's Terms of Service](https://discord.com/terms) and could get your account limited or banned.
> Use it at your own risk and only on conversations you are allowed to archive.

## Features

- **Quick Popup**: auto-detects the open server/channel or DM (with icon & name), format tiles (`HTML`, `JSON`, `CSV`, `TXT`), segmented time-range presets (`All`, `24h`, `7 days`, `30 days`, `Custom`), message limit, attachment archiver filters (**Images**, **Videos**, **Audio**, **Files**, **Embeds & Stickers**), and auto-download toggle.
- **Live Export Dashboard**:
  - **Pause / Resume** and **Stop** (save partial export at any point).
  - Live progress bar, elapsed timer, and real-time counters (**Messages**, **Attachments + total size**, **Participants**, **Messages/sec**).
  - **Attachment & Offline Archiver (`.zip`)**: built-in pure-JS PKZIP/ZIP64 archiver downloads images, videos, audio, and files concurrently into **`Attachments (.zip)`** or a self-contained **`Offline Bundle (.zip)`** where HTML/JSON/CSV/TXT automatically reference local `attachments/...` paths so media works offline forever even after Discord CDN links expire.
  - Instant snapshot downloads in any format + **Attachment links (`.txt`)** export, even while fetching is still running or paused.
  - Built-in **Live Preview** pane and **Dark / Light** theme switcher.
- **Standalone HTML Archive**:
  - Zero JavaScript (`Content-Security-Policy: default-src 'none'`) for safe offline viewing.
  - Sticky glassmorphic top bar with **Jump to date** menu, `↑ Top` / `↓ End` shortcuts, and a pure-CSS **Dark / Light** theme toggle.
  - Hero summary card with server/channel icon, topic, date span, stat chips, and collapsible **Participants** breakdown.
  - Rich rendering for replies, markdown, code blocks, mentions, custom/jumbo emojis, spoilers, polls, forwarded messages, embeds, attachments, stickers, reactions, and print-ready styles.

## Install (developer mode)

1. Download or clone this repository.
2. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select this repository folder.
5. Reload any open Discord tabs.

Requires Chromium 111 or newer.

## Packaging & Testing

Only Python 3.8+ is needed to validate and package (no Node.js or third-party packages required):

```sh
python3 scripts/package.py --check   # validate manifest, HTML refs, ES module imports & PNG sizes
python3 scripts/package.py           # validate + build dist/discord-message-exporter-<version>.zip
python3 scripts/make_icons.py        # regenerate icons/ (pure Python stdlib, 4x4 supersampled)
```

To run the 73-case test suite (markdown, XSS/CSP escaping, HTML/JSON/CSV/TXT formatters):

```sh
node tests/run.mjs                   # with Node 18+ (also updates tests/output/sample.*)
# Or without Node.js: serve the repo (`python3 -m http.server`) and open /tests/browser.html
```

> [!NOTE]
> Chrome only installs `.crx` files that come from the Web Store. To install locally,
> use **Load unpacked** on the folder (or on the unzipped `dist/*.zip`).

## Output formats

| Format | Contents |
| ------ | -------- |
| HTML   | Self-contained, zero-JS archive page with hero summary, date jumper, CSS theme switch, replies, media, embeds, polls, and reactions. |
| JSON   | Normalized messages plus channel, server, role, and range metadata (`local_path` included inside Offline Bundles). |
| CSV    | One row per message (UTF-8 with BOM, hardened against spreadsheet formula injection). |
| TXT    | Clean `<Name>: <Message> - (<Extras>) [<Time>]` transcript (plus optional attachment URL list `.txt`). |
| ZIP    | **`Attachments (.zip)`** (downloaded images, videos, audio, files + `_index.tsv`) or **`Offline Bundle (.zip)`** (selected chat formats rewritten to local `attachments/...` paths + media files). |

Discord CDN URLs expire after ~24 hours; use **Offline Bundle (`.zip`)** or enable **Archive attachments** in the popup whenever you want permanent offline copies of images, videos, audio, and files.

## Architecture

```
discord.com page
  └─ src/inject.js   (MAIN world)  observes the Authorization header of Discord's own requests
        │ window.postMessage
  └─ src/content.js  (isolated)    keeps the token in memory, answers only this extension
        │ chrome.tabs.sendMessage
popup/      choose formats, time range presets & attachment filters → opens export/export.html
export/     rate-limit-aware fetcher with pause/resume, live stats, ZIP archiver & preview
src/lib/    api.js, normalize.js, markdown.js, html.js, formatters.js, attachments.js, zip.js, util.js
src/ui/     theme.css (shared graphite + teal/sky design system), dom.js
icons/      extension icons (generated by scripts/make_icons.py)
scripts/    package.py (validate + zip), make_icons.py — not shipped in the package
```

## License & Disclaimer

Released under the [Mozilla Public License 2.0 (MPL-2.0)](LICENSE).
This project is an independent open-source tool and is **not affiliated with, associated with, authorized by, or endorsed by Discord Inc.**

---

## Tiếng Việt

Tiện ích mã nguồn mở (MPL-2.0) chạy hoàn toàn cục bộ trên trình duyệt để xuất tin nhắn **và tệp đính kèm** (ảnh, video, âm thanh, tài liệu) từ kênh hoặc DM trên Discord sang **HTML**, **JSON**, **CSV**, **TXT** và **gói lưu trữ ngoại tuyến `.zip`**. Thiết kế giao diện và mã nguồn độc lập hoàn toàn (bảng màu Graphite + Teal/Sky), không liên kết hay trực thuộc Discord Inc.

- **Lưu trữ Attachment đầy đủ (Ảnh, Video, Audio, File)**: bộ nén ZIP/ZIP64 thuần JS tải song song các tệp đính kèm về máy thành **`Attachments (.zip)`** hoặc **`Offline Bundle (.zip)`** (tự động đổi đường dẫn trong HTML/JSON/CSV/TXT sang thư mục cục bộ `attachments/...` để mở xem ảnh, phát video/âm thanh ngoại tuyến vĩnh viễn ngay cả khi link CDN của Discord hết hạn).
- **Giao diện Popup**: tự nhận diện tên & biểu tượng server/kênh ở tab hiện tại, chọn định dạng, mốc thời gian (`All`, `24h`, `7 days`, `30 days`, `Custom`), lọc loại tệp đính kèm (`Images`, `Videos`, `Audio`, `Files`, `Embeds & Stickers`), giới hạn số tin nhắn và tự động tải khi hoàn tất.
- **Trang Export trực quan**: hỗ trợ **Pause / Resume**, **Stop** (dừng và giữ phần đã tải), thanh tiến trình cho cả tin nhắn lẫn tệp đính kèm, bộ đếm thời gian thực (tin nhắn, tệp + tổng dung lượng, người tham gia, tốc độ tải), chuyển đổi giao diện **Dark / Light** và khung **Live Preview**.
- **File HTML xuất ra**: độc lập 100%, không dùng JavaScript (`CSP default-src 'none'`), có thanh điều hướng nhảy theo ngày (`Jump to date`), nút đổi giao diện Sáng/Tối thuần CSS, thẻ tổng quan kênh + danh sách người tham gia, hỗ trợ đầy đủ reply, embed, poll, spoiler, emoji, reaction và in ấn.

**Cài đặt:** mở `chrome://extensions` → bật *Developer mode* → *Load unpacked* → chọn thư mục dự án → tải lại tab Discord (`F5`).

**Đóng gói:** chạy `python3 scripts/package.py` để kiểm tra toàn bộ liên kết/module và tạo file `dist/discord-message-exporter-<version>.zip`.

**Lưu ý:** việc dùng phiên đăng nhập cá nhân để gọi API có thể vi phạm Điều khoản Dịch vụ của Discord. Hãy tự cân nhắc rủi ro và chỉ sao lưu các cuộc trò chuyện bạn được phép truy cập.
