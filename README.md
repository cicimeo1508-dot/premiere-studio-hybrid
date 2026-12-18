# Premiere Studio Hybrid — Ứng dụng AI & Scene Design cho Adobe Premiere Pro

Ứng dụng dựng video AI + **Scene Design 2 giai đoạn** điều khiển trực tiếp **Adobe Premiere Pro** — hoạt động **không cần đăng nhập**, đóng gói gọn thành file cài đặt Windows (`.exe`) mang sang máy khác dùng ngay, đồng thời mở mã nguồn gọn sạch để bất kỳ ai cũng có thể dùng **Antigravity** phát triển thêm tính năng riêng.

---

## 1. Dành cho người dùng cuối (Cài & dùng ngay trên mọi máy Windows — không cần cài Node/Python)

1. Vào mục **Releases** bên phải của repo này và tải file **`Premiere Studio Desktop Agent Setup 1.0.0.exe`**.
2. Chạy file cài đặt và mở ứng dụng **Premiere Studio Desktop Agent** (tự khởi chạy ngầm kèm giao diện Studio tích hợp sẵn, **không cần đăng nhập**).
3. Nhấn nút **`🧩 Cài Plugin vào Premiere (1 click)`** ngay trên ứng dụng.
4. Mở **Adobe Premiere Pro** → vào menu `Window → Extensions → Premiere Studio Hybrid Connector`.
5. Nhấn nút **`🚀 Mở Giao diện Premiere Studio`** (hoặc mở link GitHub Pages của repo) để bắt đầu:
   - Đọc & phân tích Sequence đang mở trong Premiere.
   - Xem trước **Scene Design Preview 9:16** ngay trên ảnh thật của Sequence.
   - Chọn phương án thiết kế cho từng Beat → nhấn **`SAVE & START BUILD TIMELINE`** để tự động dựng vào Premiere Pro.
   - *(Tuỳ chọn)* Vào tab **AI Workflow** nhập Gemini API Key cá nhân (BYOK) để bật AI phân tích kịch bản/nhịp cắt thông minh.

---

## 2. Dành cho người muốn dùng Antigravity để phát triển thêm tính năng

1. Clone repo về máy:
   ```powershell
   git clone https://github.com/cicimeo1508-dot/premiere-studio-hybrid.git
   cd premiere-studio-hybrid
   npm install
   ```
2. Mở thư mục `premiere-studio-hybrid` bằng **Antigravity** — Antigravity sẽ tự đọc file [`AGENTS.md`](AGENTS.md) để nắm toàn bộ kiến trúc (Web Next.js 15, API Worker, Desktop Agent Electron, Premiere Bridge CEP/UXP) và thêm tính năng mới theo yêu cầu của bạn.
3. Kiểm thử & đóng gói lại file `.exe` mới để chia sẻ:
   ```powershell
   npm run test:e2e       # Chạy kiểm thử tự động đa thiết bị
   npm run build:web      # Xuất Web UI tĩnh
   npm run build:agent:win # Đóng gói lại file .exe & .msi vào apps/desktop-agent/dist/
   ```

---

## 3. Tính năng nổi bật

- **Không cần đăng nhập:** Mở app là vào thẳng không gian làm việc.
- **Scene Design 2 Giai đoạn an toàn tuyệt đối:**
  - *Giai đoạn 1 (Preview & Selection):* Chỉ đọc Sequence, chụp frame thật, xem trước chuyển động & chọn Option cho từng Beat (không tác động Timeline).
  - *Giai đoạn 2 (Save & Build Timeline):* Chỉ chạy sau khi chọn đủ 100% Beat và nhấn xác nhận, khóa manifest bất biến (`strictLock: true`).
- **Tích hợp sẵn 19 Ref Presets & 3 Style dựng chuẩn:** `Minimal Style V3.2`, `BS Vi Anh V2 Master`, `Skill-typho-#1`.
- **Premiere Bridge tách biệt:** Hỗ trợ Premiere Pro 2020–2026 (CEP + UXP Adapter) với khóa `SessionMutexLock` chống xung đột.
- **Mở rộng lên Cloud (Tuỳ chọn):** Hỗ trợ đồng bộ đa thiết bị qua Supabase PostgreSQL & Storage khi cấu hình `.env` (xem [docs/DEPLOYMENT_AND_TROUBLESHOOTING.md](docs/DEPLOYMENT_AND_TROUBLESHOOTING.md)).
