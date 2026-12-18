# Hướng dẫn Cài đặt, Triển khai & Khắc phục lỗi (Deployment & Troubleshooting)

Tài liệu kỹ thuật triển khai đầy đủ hệ thống **Premiere Studio Hybrid** cho môi trường Production (nhiều người dùng, nhiều máy tính Windows).

---

## 1. Triển khai Cloud Backend (Supabase + API Worker)

### Bước 1.1: Thiết lập Supabase (Database + Auth + Storage + Realtime)
1. Tạo một project mới trên [Supabase](https://supabase.com).
2. Vào **SQL Editor**, mở và chạy toàn bộ file `supabase/migrations/0001_initial_schema.sql`.
   - File này tạo đầy đủ 10 bảng (`profiles`, `ai_configs`, `devices`, `client_styles`, `projects`, `scene_design_sessions`, `scene_beats`, `scene_build_manifests`, `tasks`, `task_logs`), bật **Row-Level Security (RLS)** theo `auth.uid()`, bật **Supabase Realtime** cho `devices`, `tasks`, `scene_design_sessions`, `scene_beats` và tạo 3 Private Storage Buckets (`scene-previews`, `scripts`, `contact-sheets`).
3. Lấy các thông số trong **Project Settings → API**:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` (chỉ đặt trên API Worker, **tuyệt đối không** đưa lên trình duyệt Web hay Desktop Agent).

### Bước 1.2: Triển khai API & Realtime Hub (`apps/api-worker`)
Deploy lên **Fly.io**, **Railway**, **Render** hoặc VPS chạy Docker/Node 20+ (bắt buộc bật HTTPS/WSS):

- **Root / Workdir:** Monorepo root (`premiere-studio-hybrid`)
- **Build command:** `npm install --workspace=@psh/shared-types --workspace=@psh/api-worker`
- **Start command:** `npm --workspace=@psh/api-worker run start`
- **Biến môi trường bắt buộc:**
  - `PORT=8787` (hoặc port nền tảng cung cấp)
  - `JWT_SECRET` — chuỗi ngẫu nhiên tối thiểu 64 ký tự hex
  - `ENCRYPTION_KEY` — chuỗi 64 ký tự hex (32 bytes) để mã hóa AES-256-GCM cho API Key BYOK của người dùng
  - `GEMINI_API_KEY` — Gemini API key mặc định của hệ thống (tùy chọn nếu người dùng dùng BYOK)
  - `PSH_DATA_DIR` — thư mục volume bền vững (ví dụ `/data/psh`) hoặc kết nối `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`
- Kiểm tra sức khỏe dịch vụ: `GET https://<api-domain>/health` → trả về `{ "ok": true }`.

---

## 2. Triển khai Web Application (`apps/web` lên Vercel)

1. Import repo vào [Vercel](https://vercel.com), chọn Root Directory là `apps/web` (hoặc dùng `apps/web/vercel.json`).
2. Cấu hình biến môi trường trên Vercel:
   - `NEXT_PUBLIC_API_URL=https://<api-domain>`
   - (Tùy chọn nếu dùng Supabase client trực tiếp) `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
3. Build command: `npm run build` (Next.js 15 tự động tối ưu).
4. Sau khi deploy, người dùng truy cập URL cố định từ bất kỳ trình duyệt nào mà không cần cài phần mềm để quản lý dự án, AI và Scene Design.

---

## 3. Đóng gói & Phân phối Windows Desktop Agent (`.exe` / `.msi`)

Người dùng cuối **không cần** cài Node.js, Python hay bất kỳ công cụ lập trình nào.

### Bước 3.1: Build bộ cài đặt trên máy Windows build
```powershell
cd F:\AI\premiere-studio-hybrid
npm install
npm run build:agent:win
```
Sản phẩm đầu ra nằm tại `apps/desktop-agent/dist/`:
- `Premiere Studio Hybrid Agent Setup 1.0.0.exe` (NSIS Installer — cài đặt không cần quyền Admin, hỗ trợ gỡ cài đặt sạch, giữ nguyên dữ liệu người dùng khi cập nhật).
- `Premiere Studio Hybrid Agent 1.0.0.msi` (Windows MSI — phù hợp triển khai hàng loạt trong doanh nghiệp).

### Bước 3.2: Cơ chế cập nhật tự động (Auto-Update)
- `apps/desktop-agent/package.json` đã cấu hình sẵn `build.publish` dạng `generic` + `electron-updater`.
- Đổi `build.publish.url` sang CDN/GitHub Releases chứa `latest.yml` và file `.exe` mới.
- Khi nâng cấp phiên bản, cấu hình người dùng lưu trong `%APPDATA%\premiere-studio-hybrid-agent\agent-config.json` được giữ nguyên hoàn toàn.

---

## 4. Quy trình Kiểm thử trên 2 máy tính Windows độc lập (Phase 6 Checklist)

### Máy A (VD: Windows Desktop tại nhà)
1. Cài đặt `Premiere Studio Hybrid Agent Setup.exe`.
2. Mở trình duyệt Web → Đăng nhập tài khoản → Tab **Thiết bị (Multi-Device)** → nhấn **Tạo mã ghép nối 6 ký tự**.
3. Mở Desktop Agent từ System Tray → nhập URL Cloud API + Mã ghép nối → đặt tên `Máy Nhà (Desktop A)`.
4. Mở **Adobe Premiere Pro** với một dự án mẫu → kiểm tra trạng thái trên Web chuyển sang `online` và hiển thị đúng phiên bản Premiere.
5. Vào Tab **Scene Design** → chọn `Máy Nhà (Desktop A)` → nhấn **Đọc & Phân tích Sequence** → xem Preview thật → chọn Option cho tất cả các Beat → nhấn **`SAVE & START BUILD TIMELINE`**.

### Máy B (VD: Laptop cá nhân hoặc Desktop công ty)
1. Cài đặt cùng bộ cài `Premiere Studio Hybrid Agent Setup.exe`.
2. Đăng nhập Web trên Máy B bằng **cùng tài khoản** → xác nhận toàn bộ Dự án, Client Styles, cấu hình AI và Lịch sử tác vụ tự động đồng bộ từ Cloud.
3. Ghép nối Desktop Agent với tên `Máy Công Ty (Desktop B)`.
4. Xác nhận trên Web hiển thị đồng thời cả 2 máy (`Desktop A` và `Desktop B`).
5. Chuyển **Thiết bị thực thi** trên thanh header từ `Desktop A` sang `Desktop B` → chạy tác vụ trên Máy B → xác nhận tiến trình realtime cập nhật về Web.
6. Nhấn **Thu hồi (Revoke)** trên `Desktop B` → xác nhận `Desktop B` bị ngắt kết nối ngay lập tức và không thể nhận thêm lệnh.

---

## 5. Khắc phục sự cố thường gặp (Troubleshooting)

| Hiện tượng / Trạng thái | Nguyên nhân phổ biến | Cách xử lý |
|---|---|---|
| Trạng thái `premiere_not_found` | Chưa cài Premiere Pro hoặc cài ngoài `C:\Program Files\Adobe\` | Cài đặt Adobe Premiere Pro (khuyến nghị 2023–2026) hoặc mở Premiere Pro trước rồi nhấn **Kiểm tra Premiere** trong Desktop Agent. |
| Premiere đang mở nhưng báo `Premiere chưa phản hồi` | Connector UXP (`47124`) hoặc CEP (`47123`) chưa mở trong Premiere | Mở panel **Premiere Studio Hybrid Connector** (UXP cho 25.6+) hoặc **Premiere MCP Bridge** (CEP cho 2020–2026) trong menu `Window → Extensions`. |
| Lỗi `Không được tự động Build khi chưa chọn đủ Beat` | Còn ít nhất 1 Beat có `selectedOptionId = null` | Vào Tab **Scene Design**, kiểm tra các Beat đang gắn nhãn vàng **"Chưa chọn"** và chọn 1 Design Option cho từng Beat trước khi bấm **SAVE & START BUILD TIMELINE**. |
| Lỗi `Premiere đang bận xử lý tác vụ khác` | `SessionMutexLock` chặn 2 lệnh sửa Timeline song song | Đợi tác vụ hiện tại hoàn tất hoặc bấm **Hủy (Cancel)** ở Tab **Tác vụ & Tiến trình**. |
| Desktop Agent báo `Thiết bị đã bị thu hồi quyền` | Người dùng đã bấm **Thu hồi** thiết bị này trên Web | Tạo mã ghép nối 6 ký tự mới trên Web và ghép nối lại Desktop Agent. |
| Thiếu footage hoặc font khi chuyển sang Máy B | Video gốc và Font lưu cục bộ (không đẩy lên Cloud) | Chạy kiểm tra tài nguyên (`CHECK_ASSETS`) để xem danh sách đường dẫn media/font bị thiếu trên Máy B và relink trong Premiere Pro. |
| Không thể lưu file cục bộ (`PATH_FORBIDDEN`) | Thư mục đích nằm ngoài danh sách **Allowed Directories** | Mở Desktop Agent → thêm thư mục dự án vào mục **Thư mục cục bộ được phép truy cập**. |

### Thu thập Log chẩn đoán lỗi
- File log của Desktop Agent luôn được ghi xoay vòng tại:
  `%APPDATA%\premiere-studio-hybrid-agent\agent.log`
- Nhấn nút **Mở file Log chẩn đoán** ngay trong giao diện Desktop Agent để gửi cho đội kỹ thuật khi cần hỗ trợ.
