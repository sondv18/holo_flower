# 01 · Mô tả sản phẩm — HOLO Flower

HOLO Flower là phần mềm quản lý **tiệm hoa** thuộc bộ HOLO. Dựng từ khuôn HOLO POS
(`D:/ai_code/pos_local`) cộng lõi lô của HOLO Pharmacy, giữ nguyên bán hàng, mã vạch, đơn vị quy đổi,
tồn kho, ca, công nợ, sao lưu; bổ sung ba lõi riêng của tiệm hoa: **đơn đặt mẫu**, **giao theo giờ**,
**hao hụt hoa tươi**.

Chạy theo hai cách như khuôn: cài trên một máy Windows (exe, không cần Internet) hoặc máy chủ VPS
(Docker + HTTPS, vào bằng trình duyệt, kể cả điện thoại của thợ cắm và người giao).

## 1. Đối tượng
- Tiệm hoa, shop hoa tươi 1 điểm bán, có nhận đặt hoa theo mẫu và giao tận nơi.
- Người dùng: **Chủ tiệm**, **Quản lý**, **Thu ngân** (bán tại quầy, nhận đơn, thu cọc),
  **Thợ cắm hoa** (cắm, trừ nguyên liệu, chụp ảnh), **Nhân viên giao hàng** (chỉ thấy đơn của mình).

## 2. Lõi nghiệp vụ
| Lõi | Nội dung |
|---|---|
| Mặt hàng | Loại: hoa tươi (theo lô, số ngày tươi, màu, xuất xứ), mẫu hoa (bó, giỏ, lẵng, có công thức nguyên liệu), phụ kiện; đơn vị quy đổi Bó = 20 Cành, mã vạch từng đơn vị |
| Nhập hoa theo lô | Số lô tự sinh theo ngày nhập (`N` + ngày), hạn tươi = ngày nhập + số ngày tươi (sửa được); không nhập lô đã quá hạn tươi |
| Đơn đặt hoa | Dịp, mẫu, tông màu, lời chúc, giao tận nơi / khách đến lấy, giờ giao, quy tắc thay hoa; báo giá → cọc → chốt → cắm → ảnh duyệt → đóng gói → giao → đã giao; hủy, hoàn tiền |
| Giao theo giờ | Lịch giao xếp theo giờ, sắp đến giờ (≤ 60 phút), quá giờ; phân người giao; xác nhận người nhận; tính trễ theo số phút cho phép |
| Hao hụt | Hủy hoa theo lô với nhóm lý do (héo, dập gãy, sâu bệnh, tồn không bán được, khác); gia hạn tươi có duyệt; báo cáo tỷ lệ hao hụt |
| Giá mùa vụ | Khoảng ngày + % tăng chung + giá riêng từng mặt hàng; tự áp ở quầy |
| Báo cáo | Doanh thu theo dịp, lãi từng đơn sau chi phí hoa, hao hụt; giữ báo cáo bán tại quầy của khuôn |
| Giữ từ khuôn | Bán tại quầy (FEFO, chặn hoa quá hạn tươi), ca & đối soát tiền cuối ca (gồm tiền đơn đặt), công nợ khách, kiểm kê theo lô, trả nhà vườn, sao lưu, phân quyền + duyệt PIN, nhật ký thao tác, hướng dẫn từng bước, sáng / tối, Tiếng Việt / English |

## 3. Quy trình chính
1. **Nhập hoa**: tạo phiếu nhập từ nhà vườn → chọn hoa, số lượng, giá → số lô và hạn tươi tự điền →
   xác nhận ⇒ tạo / cộng lô, tồn tăng.
2. **Nhận đơn đặt**: khách gọi / nhắn → *Nhận đơn đặt*: khách, dịp, mẫu (giá + nguyên liệu tự điền), giờ giao,
   người nhận, lời chúc → thu cọc → *Chốt đơn*.
3. **Cắm**: thợ *Bắt đầu cắm* → chỉnh nguyên liệu nếu cần (theo quy tắc thay hoa) → *Cắm xong* ⇒ trừ hoa theo
   lô hết tươi trước, ghi giá vốn → chụp ảnh → khách duyệt (hoặc yêu cầu sửa).
4. **Giao**: *Đóng gói* → *Phân người giao* → người giao mở trên điện thoại, *Đã giao* + tên người nhận +
   thu tiền còn lại. Khách đến lấy thì thu ngân xác nhận.
5. **Cuối ngày**: màn *Lô hoa* xem lô sắp héo → bán / cắm trước, gia hạn nếu còn đẹp, hoặc *Hủy hoa* có lý do;
   kết ca đối soát tiền (gồm cọc / thu / hoàn của đơn đặt).

## 4. Không làm (cố ý)
- Không đánh giá chất lượng hoa thật; số ngày tươi và cảnh báo chỉ hỗ trợ, cửa hàng tự kiểm.
- Không gửi tin nhắn / Zalo / SMS cho khách, không kết nối đơn vị vận chuyển, không thanh toán online ở bản 0.1.
- Không hóa đơn điện tử ở bản 0.1 (xem `adr/0005`).

## 5. Phạm vi theo giai đoạn
- **GĐ0** dựng khung từ khuôn, đổi tên kỹ thuật, vai trò Thợ cắm hoa / Nhân viên giao hàng, đơn vị hoa.
- **GĐ1 → 0.1** lõi lô / hạn tươi / hao hụt, đơn đặt giao theo giờ, giá mùa vụ, báo cáo tiệm hoa,
  test theo mã BR, dữ liệu mẫu tiệm hoa.
- **GĐ2+** xem `03-ke-hoach.md`.
