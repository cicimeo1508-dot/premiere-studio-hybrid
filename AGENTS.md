# AGENTS.md — Hướng dẫn cho Antigravity & AI Coding Agents

Tài liệu này giúp **Antigravity** (hoặc bất kỳ AI coding agent nào) hiểu ngay cấu trúc dự án **Premiere Studio Hybrid** để bạn hoặc đồng đội có thể mở repo này và yêu cầu AI phát triển thêm tính năng mới theo nhu cầu riêng mà không phá vỡ luồng đang chạy.

---

## 1. Tổng quan Kiến trúc (Standalone Zero-Login + Optional Cloud)

Ứng dụng chạy theo 2 chế độ linh hoạt:
1. **Standalone Desktop App (Mặc định — Không cần đăng nhập):** Người dùng cài 1 file `Premiere Studio Desktop Agent Setup.exe` trên Windows. App Electron tự khởi chạy server cục bộ (`127.0.0.1:8787`) nhúng sẵn API + WebSocket + giao diện Web Studio + trình cài Plugin Premiere Pro 1-click.
2. **Hybrid Cloud Mode (Tuỳ chọn):** Nếu cấu hình `SUPABASE_URL` & `SUPABASE_SERVICE_ROLE_KEY` trong `.env`, backend tự động đồng bộ PostgreSQL + Storage giữa nhiều máy tính.

### Cấu trúc thư mục
- `packages/shared-types/` — Schema Zod, danh sách 19 mẫu Scene Design (`src/presets.js`), 3 Client Styles mặc định (`Minimal Style V3.2`, `BS Vi Anh V2`, `Skill-typho-#1`) và Safety Policy (`src/policy.js`).
- `packages/premiere-bridge/` — Bộ điều khiển Adobe Premiere Pro tách biệt hoàn toàn:
  - `src/detector.js`: Dò phiên bản Premiere Pro đã cài & đang chạy.
  - `src/installer.js`: Cài 1-click CEP Connector vào `%APPDATA%\Adobe\CEP\extensions\` + bật registry `PlayerDebugMode`.
  - `src/adapters/uxp-adapter.js`: Adapter Adobe UXP chính thức (Premiere 25.6+/2026+).
  - `src/adapters/cep-adapter.js`: Adapter CEP ExtendScript (Premiere 2020–2026) + `SessionMutexLock`.
  - `connectors/cep-plugin/` & `connectors/uxp-plugin/`: Mã nguồn extension chạy bên trong Premiere Pro.
- `apps/api-worker/` — HTTP + WebSocket Server + AI Orchestrator (`@google/genai`) + Local/Supabase Store (`src/store.js`, `src/supabase-sync.js`).
- `apps/web/` — Giao diện Studio Next.js 15 (xuất tĩnh `output: "export"` để chạy cả bên trong file `.exe` lẫn trên GitHub Pages).
  - `src/app/page.tsx`: Giao diện 5 tab (Scene Design 2 giai đoạn, Đa thiết bị, Dự án & Style, AI Workflow, Tác vụ).
  - `src/components/ScenePreviewStage.tsx`: Sân khấu xem trước 9:16 đè lên ảnh chụp Sequence thật.
- `apps/desktop-agent/` — Ứng dụng Electron Windows (System Tray, tự chạy embedded API + Web UI, auto-pair không cần đăng nhập, đóng gói `.exe` & `.msi`).

---

## 2. Nguyên tắc Bắt buộc khi Mở rộng Tính năng (Do NOT Break)

1. **Bảo toàn Quy trình Scene Design 2 Giai đoạn:**
   - **Giai đoạn 1 (`preview`):** Chỉ đọc Sequence, chụp ảnh preview và cho người dùng chọn Design Option. **Tuyệt đối không** sửa Timeline Premiere ở giai đoạn này.
   - **Giai đoạn 2 (`building`):** Chỉ chạy khi người dùng chọn đủ 100% Beat và nhấn nút xác nhận **`SAVE & START BUILD TIMELINE`**, khóa manifest bất biến (`strictLock: true`).
2. **Không hardcode đường dẫn máy cá nhân** (như `C:\Users\<tên>\...`, `F:\...`) và **không commit file `.env` hay API key** lên Git.
3. **Mọi thao tác sửa Premiere Timeline phải đi qua `SessionMutexLock`** trong `packages/premiere-bridge` để tránh xung đột.

---

## 3. Cách nhờ Antigravity thêm tính năng mới nhanh nhất

| Muốn thêm gì? | Sửa file nào? |
|---|---|
| Thêm mẫu **Scene Design Preset** mới (motion / layout) | `packages/shared-types/src/presets.js` + render preview tại `apps/web/src/components/ScenePreviewStage.tsx` |
| Thêm **lệnh điều khiển Premiere Pro** mới (VD: chèn MOGRT, cắt silence, gắn hiệu ứng Lumetri) | Thêm hàm trong `packages/premiere-bridge/src/adapters/cep-adapter.js` (và `uxp-adapter.js`) + gọi từ `packages/premiere-bridge/src/index.js` |
| Thêm **loại Task** mới giữa Web và Desktop | Thêm vào `TASK_TYPES` trong `packages/shared-types/src/index.js` → xử lý trong `apps/desktop-agent/src/worker.js` |
| Thêm **Tab hoặc Công cụ AI** mới trên giao diện | `apps/web/src/app/page.tsx` + endpoint mới trong `apps/api-worker/src/server.js` & `src/ai-orchestrator.js` |

---

## 4. Lệnh phát triển, kiểm thử & đóng gói lại `.exe`

```powershell
# Cài thư viện toàn monorepo
npm install

# Chạy môi trường dev (3 terminal)
npm run dev:api
npm run dev:web
npm run dev:agent

# Kiểm thử tự động toàn hệ thống
npm run test:e2e

# Build lại Web tĩnh + đóng gói lại file cài đặt Windows (.exe & .msi)
npm run build:web
npm run build:agent:win
```
