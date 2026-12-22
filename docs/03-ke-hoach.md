# 03 · Kế hoạch xây dựng — HOLO Flower

Nguyên tắc:
- **Dựng từ khuôn HOLO POS** (`D:/ai_code/pos_local`, chỉ đọc) qua bản HOLO Pharmacy (lõi lô, chỉ đọc),
  giữ đăng nhập, phân quyền + PIN, i18n, giao diện sáng / tối, hướng dẫn từng bước, kiểm tra bản mới,
  sao lưu, launcher Windows, bộ cài, Docker, CI. Khuôn gốc: `D:/ai_code/content_holoai/docs/KHUON-DU-AN.md`.
- **Mỗi giai đoạn kết thúc bằng một bản dùng được.** Test đặt tên theo mã BR trong `02-dac-ta.md`.
- Giấy phép & miễn trừ bắt buộc: `MIEN-TRU-TRACH-NHIEM.md`, `DIEU-KHOAN-BO-SUNG.md`, `SECURITY.md`,
  ô đồng ý ở màn Thiết lập lần đầu.

## Tên

| | Giá trị |
|---|---|
| Tên hiển thị | HOLO Flower |
| Tên kỹ thuật (exe, thư mục dữ liệu, registry, mutex) | `FlowerHoloAI` |
| Repo dự kiến | `sondv18/holo_flower` (thư mục máy `D:/ai_code/holo_flower`) — **chưa tạo** |
| Thư mục dữ liệu Windows | `%LOCALAPPDATA%\FlowerHoloAI\data`, file `flower.db` |
| Tiền tố biến môi trường | `FL_` (`FL_DATA_DIR`, `FL_WEB_DIR`, `FL_PORT`, `FL_MODE`, `FL_ALLOW_LAN`, `FL_PUBLIC_HOSTS`, `FL_SETUP_TOKEN`) |
| Cookie phiên | `flsid` |
| Khóa localStorage | `fl.` (`fl.lang`, `fl.theme`, `fl.accent`, `fl.menu`, `fl.nav`, `fl.pos.active`…) |
| Gói | `@flower/shared`, `@flower/web`, `@flower/server` |
| Cổng mặc định | 48300 |
| Ảnh Docker | `ghcr.io/sondv18/holo_flower` |

> Đã phát hành thì **không đổi tên kỹ thuật**.

## Giai đoạn 0 — Dựng khung ✅
- Sao chép (bỏ node_modules, release, .git, dữ liệu) → đổi tên theo bảng trên, bỏ phần riêng nhà thuốc
  (đơn thuốc, thuốc kiểm soát, hoạt chất…).
- Vai trò Chủ / Quản lý / Thu ngân / **Thợ cắm hoa** / **Nhân viên giao hàng**; đơn vị mặc định Cành, Bó,
  Bông, Giỏ, Bình, Hộp, Lẵng, Kệ, Chậu, Tờ, Cuộn…
- **Xong khi:** typecheck, lint, test, build qua.

## Giai đoạn 1 — Đơn đặt, giao theo giờ, hao hụt → bản 0.1.0 ✅ (chưa đóng gói / phát hành)
| Màn hình | Ghi chú |
|---|---|
| Đơn đặt hoa | lịch giao theo giờ (sắp đến giờ / quá giờ), nhận đơn, chi tiết đơn với các bước cắm → ảnh → giao, thu / hoàn tiền, nguyên liệu, lịch sử |
| Hoa & hàng hóa | loại mặt hàng, màu, xuất xứ, số ngày tươi; mẫu hoa có công thức nguyên liệu |
| Giá mùa vụ | khoảng ngày, % tăng chung, giá riêng từng mặt hàng |
| Nhập hàng | số lô + hạn tươi tự sinh theo ngày nhập |
| Bán tại quầy | lô FEFO xem trước, nhãn sắp héo, giá mùa vụ, chặn hoa quá hạn tươi |
| Lô hoa | lọc sắp héo / quá hạn tươi / cách ly, gia hạn tươi, truy vết (gồm đơn đặt), xuất Excel |
| Trả NCC & hủy hoa | hủy theo nhóm lý do hao hụt, in A4 |
| Báo cáo tiệm hoa | doanh thu theo dịp, lãi từng đơn, hao hụt |
| Tổng quan / Cài đặt | cảnh báo lô; số ngày tươi mặc định, báo sắp héo, cọc tối thiểu, phút giao trễ |

Dữ liệu mẫu: hoa tươi nhiều lô (Hồng đỏ Cành + Bó 20, lô cũ sắp héo), phụ kiện, 3 mẫu hoa có công thức,
nhà vườn mẫu, mùa giá Valentine, 2 đơn đặt ngày mai (một giao tận nơi, một khách đến lấy).

## Giai đoạn 2 — Hoàn thiện tiệm hoa (đề xuất)
- In phiếu cắm cho thợ (mẫu, nguyên liệu, lời chúc) và phiếu giao (người nhận, địa chỉ, thu hộ); in thiệp.
- Nhắc đơn sắp đến giờ trên màn hình (âm báo), bảng lịch giao theo ngày / tuần dạng lịch.
- Đơn đặt định kỳ (hoa văn phòng hằng tuần), khách hàng thân thiết theo dịp (nhắc sinh nhật năm sau).
- Nhập Excel mặt hàng / mẫu hoa / phiếu nhập; công nợ nhà vườn.
- Phí giao theo khu vực, nhiều chi nhánh, chuyển kho theo lô.

## Giai đoạn 3 — Kết nối ngoài (**cần xác minh trước**)
- Gửi ảnh duyệt / thông báo giao qua Zalo OA, SMS; đơn vị vận chuyển; thanh toán online; hóa đơn điện tử.
