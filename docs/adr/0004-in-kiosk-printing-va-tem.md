# ADR-0004: In hóa đơn qua Edge --kiosk-printing, in tem qua trình duyệt mặc định

- Trạng thái: Đã chấp nhận
- Bối cảnh: Thu ngân cần in hóa đơn không hỏi hộp thoại. Trình duyệt chỉ in im lặng ra máy in mặc định.
- Quyết định: Launcher mở Edge `--app ... --kiosk-printing` (tắt được trong Cài đặt). Hóa đơn in bằng iframe ẩn. Tem mã vạch (thường dùng máy in khác) được server dựng HTML và mở bằng trình duyệt mặc định để chọn máy in.
- Hệ quả: Máy in hóa đơn phải là máy in mặc định của Windows. Không hỗ trợ ESC/POS thô, mở két tiền tự động ở bản này.
