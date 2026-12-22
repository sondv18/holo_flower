# Đóng góp cho HOLO Flower

1. Cài Node.js ≥ 26 và pnpm 10 (hoặc dùng bản portable trong `.tools/node`, đã gitignore).
2. `pnpm install`, `pnpm test`, `pnpm typecheck`, `pnpm lint` phải xanh trước khi gửi PR.
3. Chạy thử: `pnpm --filter @flower/server dev` (đặt `FL_DATA_DIR` tới thư mục dữ liệu thử, ví dụ `.devdata`) và `pnpm --filter @flower/web dev`. Lần đầu mở trình duyệt sẽ vào màn hình cài đặt để tạo tài khoản chủ cửa hàng thử nghiệm — không dùng mật khẩu thật.
4. Quy ước: tiền là số nguyên đồng, số lượng là `*_milli`; mọi thay đổi tồn đi qua `postMovement`; lệnh ghi phải ở trong `tx()` và ghi audit. Thay đổi schema = thêm file migration mới, không sửa file cũ.
5. Mọi file mã mới mang dòng `SPDX-License-Identifier: GPL-3.0-or-later`. Khi gửi đóng góp bạn đồng ý phát hành theo GPL-3.0-or-later.
6. Thêm thư viện mới: chỉ chấp nhận giấy phép tương thích GPL-3.0 (`pnpm licenses`).
