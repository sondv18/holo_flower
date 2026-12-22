# ADR-0006: Chế độ máy chủ (VPS) cùng một mã nguồn với bản một máy

- Trạng thái: Đã chấp nhận (v2.0.0)
- Bối cảnh: Một số cửa hàng muốn chủ và nhân viên vào phần mềm qua Internet bằng trình duyệt (kể cả điện thoại 4G). Phạm vi vẫn là **một cửa hàng, một quầy thu ngân, một ca mở tại một thời điểm**.
- Quyết định:
  - Cùng một server Node + SQLite, bật bằng `FL_MODE=server`. Không đổi cơ sở dữ liệu (SQLite đủ cho một cửa hàng).
  - Đóng gói Docker image (GHCR) + Caddy làm HTTPS. Không hỗ trợ hosting PHP/cPanel.
  - Không có đường hầm (tunnel) từ máy tại quầy ra Internet: khó dùng với người không chuyên.
  - Bảo mật khi mở ra Internet: danh sách tên miền được phép (chống DNS rebinding), cookie Secure + HSTS, mã khởi tạo lần đầu, khóa tạm đăng nhập sai theo tài khoản+IP và theo IP, nhật ký đăng nhập kèm IP, tắt API launcher và các chức năng thao tác trên máy chạy server.
  - Sao lưu ngoài cố định bằng biến môi trường (UI không đổi được đường dẫn trên máy chủ).
  - Giao diện điện thoại (thanh trên, menu trượt, thanh điều hướng dưới, bảng thành thẻ) + PWA "Thêm vào màn hình chính". Dùng chung cho cả hai chế độ.
- Hệ quả: Bản trên máy chủ cần Internet tại quầy; in hóa đơn qua hộp thoại Chrome trừ khi dùng `--kiosk-printing`. Bản 1.x (`release/1.x`) tiếp tục được sửa lỗi; nâng cấp 1.x lên 2.x giữ nguyên dữ liệu.
