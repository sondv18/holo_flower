# HOLO Flower

Phần mềm quản lý tiệm hoa: **đơn đặt mẫu giao theo giờ**, hoa tươi theo **lô và hạn tươi**, **hao hụt**, giá mùa vụ, bán tại quầy, kho, công nợ. Dùng theo một trong hai cách:

- **Cài trên một máy Windows** tại quầy: không cần Internet, dữ liệu nằm trên máy của bạn.
- **Cài lên máy chủ (VPS)**: chủ, thợ cắm và người giao vào bằng trình duyệt (cả điện thoại) từ bất cứ đâu.

Phần mềm tự do, giấy phép **GPL-3.0-or-later**, dùng miễn phí, phi thương mại. Số ngày tươi, cảnh báo sắp héo, giờ giao và tiền cọc chỉ là công cụ hỗ trợ quản lý; cửa hàng tự kiểm hoa và tự chịu trách nhiệm với khách.

## Tính năng chính

- **Đơn đặt hoa**: nhận đơn theo dịp (sinh nhật, khai trương, chia buồn, Valentine…), chọn mẫu (tự lấy giá và công thức nguyên liệu), tông màu, lời chúc trên thiệp, giao tận nơi hoặc khách đến lấy; giờ giao lưu chuẩn UTC, hiển thị theo giờ máy.
- **Cọc và thanh toán**: chốt đơn cần cọc tối thiểu (mặc định 30 %, thiếu thì quản lý duyệt PIN); thu thêm, thu khi giao, hoàn tiền có lý do; tiền gắn vào ca để đối soát cuối ca.
- **Cắm hoa và duyệt ảnh**: phân thợ cắm; cắm xong tự trừ nguyên liệu theo lô hết tươi trước (FEFO) và ghi giá vốn đơn; ảnh thành phẩm cho khách duyệt, khách yêu cầu sửa thì quay lại cắm; quy tắc thay hoa khi thiếu (không thay / hỏi khách / cho phép).
- **Giao theo giờ**: lịch giao xếp theo giờ, đánh dấu sắp đến giờ và quá giờ; phân người giao, giao không thành công, xác nhận tên người nhận; tính giao trễ theo số phút cho phép.
- **Hoa tươi theo lô**: số lô và hạn tươi tự sinh theo ngày nhập + số ngày tươi của hoa; bán và cắm xuất lô hết tươi trước; **chặn bán hoa quá hạn tươi**; cảnh báo sắp héo; gia hạn tươi tối đa 7 ngày có duyệt; cách ly / ngừng bán lô; truy vết lô.
- **Hao hụt**: hủy hoa có nhóm lý do (héo, dập gãy, sâu bệnh, tồn không bán được); báo cáo hao hụt có tỷ lệ hủy trên lượng nhập.
- **Giá mùa vụ**: Valentine, 8/3, 20/10, Tết… trong khoảng ngày, giá riêng từng mặt hàng hoặc tăng theo %, tự áp ở quầy.
- **Báo cáo tiệm hoa**: doanh thu theo dịp, lãi từng đơn sau chi phí hoa, hao hụt; xuất Excel.
- Giữ từ khuôn HOLO POS: nhiều đơn tạm, quét mã vạch, đơn vị quy đổi (Bó = 20 Cành), phím tắt; tiền mặt / chuyển khoản VietQR / thẻ / ghi nợ; ca làm việc; phân quyền Chủ / Quản lý / Thu ngân / Thợ cắm hoa / Nhân viên giao hàng, duyệt PIN; công nợ khách; in hóa đơn nhiệt, tem mã vạch; sao lưu tự động; kiểm tra bản mới; hướng dẫn từng bước trên màn hình; giao diện sáng / tối; Tiếng Việt / English.

## Cài đặt (người dùng)

Tải tại [trang Releases](https://github.com/sondv18/holo_flower/releases): `FlowerHoloAI-<phiên bản>-Setup.exe` (cài cho người dùng hiện tại, không cần quyền Administrator) hoặc bản `portable.zip` (giải nén và chạy `FlowerHoloAI.exe`). Yêu cầu Windows 10/11 64-bit có Microsoft Edge. Xem [hướng dẫn nhanh](docs/user-guide/HUONG-DAN-NHANH.txt).

## Cài lên máy chủ (VPS)

Một lệnh trên VPS Ubuntu/Debian (Docker + HTTPS tự động):

```bash
curl -fsSL https://raw.githubusercontent.com/sondv18/holo_flower/main/deploy/install.sh -o install.sh
sudo bash install.sh
```

Chi tiết: [Cài HOLO Flower lên máy chủ](docs/user-guide/cai-dat-may-chu-vps.md). Image: `ghcr.io/sondv18/holo_flower`.

## Phát triển

Mã nguồn: https://github.com/sondv18/holo_flower

Yêu cầu: Node.js ≥ 26 (dùng `node:sqlite`), pnpm 10, Windows để build launcher.

```powershell
pnpm install
pnpm test            # kiểm thử (vitest): nghiệm thu khuôn + test tiệm hoa theo mã BR
pnpm typecheck
pnpm build           # build web (Vite) + bundle server (esbuild)
pnpm package         # đóng gói release/ (launcher C#, runtime Node, portable zip, Setup.exe nếu có NSIS)
```

Test không phụ thuộc múi giờ máy: chạy được cả với `TZ=UTC pnpm test`.

Chạy thử khi phát triển: `pnpm --filter @flower/server dev` (cổng 48300, dữ liệu theo `FL_DATA_DIR`) và `pnpm --filter @flower/web dev` (Vite proxy `/api`).

Cấu trúc:

| Thư mục | Nội dung |
|---|---|
| `apps/server` | Fastify + node:sqlite, nghiệp vụ trong `src/application` (đơn đặt `orders.ts`, lô `lots.ts`, mùa vụ `seasons.ts`), HTTP trong `src/http` |
| `apps/web` | React + Vite + Tailwind; bán tại quầy `src/pages/pos`, đơn đặt `src/pages/Orders.tsx` |
| `packages/shared` | Tiền tệ số nguyên, VietQR, mã vạch, phân quyền, schema zod, hàm thuần lô (`lot.ts`) và đơn đặt (`flower.ts`) |
| `launcher` | Launcher C# .NET Framework 4.8 (khay hệ thống, chạy server ẩn, mở Edge `--app`) |
| `installer` | Script NSIS |
| `docs` | Mô tả, đặc tả (mã BR), kế hoạch, ADR, hướng dẫn |

## Giấy phép

Copyright © HOLO Flower contributors. Phát hành theo [GNU GPL v3 hoặc mới hơn](LICENSE). Phần mềm cung cấp "nguyên trạng", không bảo hành. Các thành phần bên thứ ba giữ giấy phép riêng (xem `THIRD_PARTY_LICENSES.txt` trong bản phát hành).

## Miễn trừ trách nhiệm, điều khoản bổ sung, bảo mật

HOLO Flower được cung cấp **nguyên trạng, không có bảo hành**. Tác giả chỉ chịu trách nhiệm về bản phát hành chính thức tại kho mã này; **bản do người khác sửa đổi, đóng gói lại hoặc tải từ nguồn khác thuộc trách nhiệm của người sửa đổi, phân phối**, kể cả lỗi bảo mật do họ gây ra.

- [MIEN-TRU-TRACH-NHIEM.md](MIEN-TRU-TRACH-NHIEM.md): miễn trừ trách nhiệm (tiếng Việt, có tóm tắt tiếng Anh).
- [DIEU-KHOAN-BO-SUNG.md](DIEU-KHOAN-BO-SUNG.md): điều khoản bổ sung theo Điều 7 GPL-3 (bản sửa đổi phải ghi rõ, không dùng tên và thương hiệu HOLO, bồi hoàn).
- [SECURITY.md](SECURITY.md): cơ chế bảo mật và cách báo lỗ hổng (báo riêng, không mở issue công khai).

The additional terms under GPLv3 section 7 in `DIEU-KHOAN-BO-SUNG.md` apply to this program and all modified versions.
