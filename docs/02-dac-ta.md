# 02 · Đặc tả nghiệp vụ và kỹ thuật — HOLO Flower

Tiền lưu **số nguyên đồng**. Số lượng lưu **milli** theo đơn vị cơ bản (ví dụ Cành): 1 bó 20 cành =
`20000`. **Giờ giao, giờ đã giao, mọi thời điểm** lưu **mili-giây UTC**, giao diện hiển thị theo giờ của máy
đang xem. **Ngày nhập, hạn tươi, khoảng ngày mùa giá** là ngày lịch `YYYY-MM-DD` theo múi giờ cửa hàng.
Test không phụ thuộc múi giờ máy (`TZ=UTC pnpm test`).

Giữ mọi bất biến của khuôn POS: tồn chỉ đổi qua `postMovement` trong `ctx.db.tx()` + audit; API lỗi
`{code,message,details}`; 428 `APPROVAL_REQUIRED` ⇒ hỏi PIN rồi gửi lại với `X-Approval-Token`;
thanh toán / tạo đơn có `Idempotency-Key`; migration chỉ thêm mới.

## 1. Mô hình dữ liệu
### 1.1 Lô hoa (migration `0002_flower_lots`)
| Bảng | Vai trò |
|---|---|
| `products` + cột | `track_lots`, `item_kind` (`flower`/`design`/`accessory`/`other`), `vase_life_days`, `color`, `origin` |
| `lots` | Một lô của một biến thể: `lot_no`, `received_date`, `expiry_date` (hạn tươi), `supplier_id`, `receipt_id`, `unit_cost_minor`, `status` (`active`/`quarantine`/`recalled` = đang bán / cách ly / ngừng bán). UNIQUE (`store_id`,`variant_id`,`lot_no`) |
| `lot_balances` | Tồn của lô (`qty_milli`, CHECK ≥ 0) |
| `lot_movements` | Biến động lô, mỗi dòng trỏ về `stock_movements.id` |
| `lot_status_events` | Lịch sử đổi trạng thái lô + lý do + người |
| `lot_expiry_changes` | Lịch sử gia hạn tươi (hạn cũ, hạn mới, lý do, người, người duyệt) |
| `sale_item_lots` | Dòng hóa đơn đã xuất từ lô nào, bao nhiêu, giá vốn |
| `lot_docs` / `lot_doc_items` | Phiếu trả nhà vườn (`TN-`) / phiếu hủy hoa (`HH-`, có `reason_code`), `idempotency_key` UNIQUE |
| `stock_count_lots` | Số đếm kiểm kê theo lô |
| `seasons` / `season_prices` | Mùa giá: tên, `start_date`, `end_date`, `markup_bp`, `active`; giá riêng theo đơn vị bán |

### 1.2 Đơn đặt hoa (migration `0003_flower_orders`)
| Bảng | Vai trò |
|---|---|
| `design_recipes` | Công thức nguyên liệu của mẫu hoa (đơn vị bán + số lượng) |
| `flower_orders` | Đơn: khách, dịp, mẫu, yêu cầu, tông màu, lời chúc, `fulfillment` (`delivery`/`pickup`), người nhận, địa chỉ, `deliver_at` (ms UTC), `substitution`, giá, phí giao, giảm giá, tổng, `paid_minor`, `refunded_minor`, `materials_cost_minor`, thợ cắm, người giao, duyệt ảnh, `delivered_at`, `received_by`, hủy, `version`, `idempotency_key` UNIQUE |
| `flower_order_items` | Nguyên liệu dự kiến và đã trừ (`consumed_milli`, `cost_minor`) |
| `flower_order_item_lots` | Nguyên liệu đã trừ từ lô nào |
| `flower_order_payments` | Thu (`TT-`) / hoàn (`HT-`), hình thức, `shift_id` (bắt buộc), `idempotency_key` UNIQUE |
| `flower_order_photos` | Ảnh thành phẩm (JPEG/PNG/WebP, ≤ 1,5 MB, ≤ 10 ảnh / đơn) |
| `flower_order_events` | Lịch sử đơn: hành động, trạng thái trước / sau, ghi chú, người, người duyệt |

Loại biến động kho thêm `supplier_return`, `disposal`, `order_use` (trừ nguyên liệu đơn đặt).

**Bất biến lô:** với mặt hàng `track_lots`, Σ `lot_balances` của biến thể = `stock_balances`
(`reconcileLots` kiểm; test chạy sau mỗi ca kiểm thử).

## 2. Hạn tươi
`expiryState(expiry, today, nearDays)`: `daysLeft = expiry − today`.
- `daysLeft < 0` → **quá hạn tươi** (bán được **hết ngày** hạn tươi).
- `0 ≤ daysLeft ≤ nearExpiryDays` → **sắp héo** (cài đặt, mặc định 1 ngày).
- còn lại → còn tươi.

`fefoPlan` (thuần, `packages/shared/src/lot.ts`): bỏ lô quá hạn, cách ly, ngừng bán, tồn 0; sắp theo hạn
tươi tăng dần rồi theo thời điểm tạo; lấy dần đến đủ. Dùng cho cả bán tại quầy và trừ nguyên liệu đơn đặt.

## 3. Trạng thái đơn đặt
`quoted` (báo giá) → `confirmed` (đã chốt) → `arranging` (đang cắm) → `review` (chờ duyệt ảnh) →
`approved` (khách đã duyệt) → `ready` (đã đóng gói) → `delivering` (đang giao) → `delivered` (đã giao).
`cancelled` từ mọi trạng thái chưa giao. Hành động (`ORDER_FLOW` trong `packages/shared/src/flower.ts`):
`confirm`, `start`, `finish`, `approve`, `reject` (review/approved → arranging), `pack`, `dispatch`,
`fail` (delivering → ready), `deliver` (delivering, hoặc ready với đơn khách đến lấy), `cancel`.
Bấm lặp một hành động đã tới trạng thái đích thì coi như xong (an toàn khi mất mạng).

## 4. Quy tắc nghiệp vụ (BR)
| Mã | Quy tắc | Test |
|---|---|---|
| BR‑01 | **Nhập hoa theo lô**: hoa `track_lots` có lô; số lô bỏ trống tự đặt `N`+ngày nhập, hạn tươi bỏ trống = ngày nhập + `vase_life_days` (không có thì `defaultVaseLifeDays`, mặc định 5); không nhập lô đã quá hạn tươi (`LOT_EXPIRED`), hạn tươi không trước ngày nhập; điều chỉnh kho hoa theo lô phải chỉ rõ lô; không bật/tắt *theo lô* khi đã có giao dịch | `flower-lots.test.ts` |
| BR‑02 | Tồn từng lô không âm (`INSUFFICIENT_LOT_STOCK`); bỏ qua *cho bán âm* với hoa theo lô | BR‑03, BR‑07 |
| BR‑03 | **Không bán / không cắm hoa quá hạn tươi** hoặc lô cách ly / ngừng bán; thiếu ⇒ 409 `INSUFFICIENT_VALID_STOCK`; đổi trạng thái lô cần `lots.manage` (hoặc PIN) + lý do | ✓ |
| BR‑04 | **FEFO**: xuất lô hết tươi trước, tự chia nhiều lô; bán theo Bó quy về Cành | ✓ |
| BR‑05 | **Cảnh báo sắp héo**: danh sách lô sắp héo / quá hạn tươi, số lô cần chú ý ở Tổng quan, nhãn ở màn bán, xuất Excel tồn theo lô | ✓ |
| BR‑06 | **Gia hạn tươi**: hạn mới sau hạn cũ, tối đa 7 ngày kể từ hôm nay (`EXTEND_TOO_LONG`), cần lý do + `lots.manage` hoặc PIN, lưu `lot_expiry_changes` | ✓ |
| BR‑07 | **Hủy hoa (hao hụt)** bắt buộc nhóm lý do (`WASTE_REASON_REQUIRED`) + lý do, quyền `inventory.dispose` hoặc PIN; trả nhà vườn theo lô cần nhà cung cấp; lô cách ly vẫn trả / hủy được; chống gửi trùng | ✓ |
| BR‑08 | **Nhận đơn**: giao tận nơi cần người nhận, SĐT, địa chỉ; giờ giao không ở quá khứ (`DELIVER_TIME_PAST`); lưu ms UTC; `Idempotency-Key` chỉ tạo một đơn; mã đơn `DH-` | `flower-orders.test.ts` |
| BR‑09 | **Cọc để chốt**: cọc tối thiểu = `depositMinPct` % tổng (mặc định 30, làm tròn lên 1.000 đ); thiếu thì cần `orders.approve` hoặc PIN; chưa báo giá không chốt được | ✓ |
| BR‑10 | **Thay hoa**: khách chọn *không thay* ⇒ đổi nguyên liệu sau khi chốt cần duyệt; *hỏi trước* ⇒ cần ghi xác nhận của khách; *cho phép* ⇒ ghi lại sự kiện | ✓ |
| BR‑11 | **Nguyên liệu**: mẫu hoa có công thức (chỉ mặt hàng loại mẫu, không tự chứa chính nó, giá vốn ước tính); *cắm xong* cần danh sách nguyên liệu (`MATERIALS_REQUIRED`), trừ kho `order_use` theo FEFO, cộng giá vốn vào đơn; thiếu hoa còn tươi ⇒ từ chối; khách yêu cầu sửa thì phần thêm được trừ tiếp, phần đã trừ không xóa được | ✓ |
| BR‑12 | **Phân thợ cắm**: thợ tự nhận việc; chỉ người nhận đơn / quản lý phân cho người khác; chỉ thợ được phân (hoặc người có quyền duyệt) báo cắm xong | ✓ |
| BR‑13 | **Duyệt ảnh**: cần ảnh thành phẩm (`PHOTO_REQUIRED`); bỏ qua cần lý do + duyệt; khách yêu cầu sửa ghi nội dung, quay lại *đang cắm* | ✓ |
| BR‑14 | **Giao**: đơn giao tận nơi phải phân người giao trước; giao không thành công cần lý do, quay lại *đã đóng gói*; *đã giao* cần tên người nhận (`RECEIVER_REQUIRED`), có thể thu tiền còn lại; giao sau `deliver_at + lateGraceMinutes` (mặc định 15) là **trễ** | ✓ |
| BR‑15 | **Thu tiền** đơn đặt cần ca đang mở, không vượt số còn lại, chống gửi trùng | ✓ (BR‑17, BR‑21) |
| BR‑16 | **Hủy đơn** cần lý do; đơn đã bắt đầu cắm hủy cần duyệt; nguyên liệu đã dùng không hoàn kho (tính vào chi phí đơn hủy) | ✓ |
| BR‑17 | **Hoàn tiền** cần lý do, không vượt số đã thu thuần, quyền `orders.refund` hoặc PIN, chống gửi trùng | ✓ |
| BR‑18 | **Giá mùa vụ**: trong khoảng ngày của mùa đang bật, giá bán lẻ = giá riêng nếu có, không thì giá niêm yết × (1 + markup) làm tròn 1.000 đ; ngoài khoảng giá thường; trùng mùa lấy mùa bắt đầu sau | ✓ |
| BR‑19 | **Sửa đơn đã chốt** cần lý do (`EDIT_REASON_REQUIRED`); đổi giá / phí giao / giảm giá cần `orders.approve` hoặc PIN; tổng mới không nhỏ hơn số đã thu (`TOTAL_BELOW_PAID`); lưu lịch sử | ✓ |
| BR‑20 | **Báo cáo**: doanh thu, chi phí hoa, lãi theo dịp và từng đơn; số đơn trễ, đơn hủy, tiền hoàn; hao hụt theo mặt hàng + nhóm lý do, tỷ lệ hủy / nhập trong kỳ; xuất Excel | ✓ |
| BR‑21 | **Đối soát ca**: tiền mặt cọc / thu / hoàn của đơn đặt cộng vào tiền dự kiến cuối ca; chuyển khoản / thẻ tách riêng | ✓ |
| BR‑22 | **Lịch giao**: trạng thái *quá giờ* / *sắp đến giờ* (≤ 60 phút) / *sau*; danh sách *đang làm* xếp theo giờ giao, lọc *giao trễ* | ✓ |
| BR‑23 | **Phạm vi theo vai trò**: người giao chỉ thấy đơn được phân cho mình + đơn đã đóng gói chờ nhận giao; tìm theo mã, tên, SĐT, địa chỉ; lọc dịp, khoảng giờ giao, *việc của tôi* | ✓ |
| BR‑24 | Bán tại quầy: hủy hóa đơn hoàn về đúng lô; thanh toán cùng `Idempotency-Key` chỉ trừ lô một lần | ✓ |
| BR‑25 | **Truy vết lô**: nhập từ nhà vườn nào, bán ở hóa đơn nào cho ai, dùng cho đơn đặt nào, trả / hủy ở phiếu nào, còn bao nhiêu | ✓ |
| BR‑26 | **Kiểm kê theo lô**: hoa theo lô đếm từng lô, chênh lệch ghi vào đúng lô | ✓ |

Ca làm việc, công nợ, phân quyền + PIN, sao lưu, nhật ký thao tác giữ từ khuôn (`acceptance.test.ts` T01–T24).

## 5. Phân quyền (thêm so với khuôn)
| Quyền | Chủ | Quản lý | Thu ngân | Thợ cắm | Giao hàng |
|---|---|---|---|---|---|
| `orders.read` | ✓ | ✓ | ✓ | ✓ | ✓ (đơn của mình) |
| `orders.write` (nhận / sửa / chốt / hủy / phân việc) | ✓ | ✓ | ✓ | — | — |
| `orders.payment` (thu cọc / thu tiền) | ✓ | ✓ | ✓ | — | — |
| `orders.arrange` (cắm, nguyên liệu, ảnh) | ✓ | ✓ | — | ✓ | — |
| `orders.deliver` (nhận giao, xác nhận giao, thu khi giao) | ✓ | ✓ | — | — | ✓ |
| `orders.approve` (cọc thấp, bỏ duyệt ảnh, đổi giá đơn đã chốt, hủy đơn đã cắm) | ✓ | ✓ | PIN | PIN | — |
| `orders.refund` | ✓ | ✓ | PIN | — | — |
| `seasons.manage` | ✓ | ✓ | — | — | — |
| `lots.manage` (cách ly, ngừng bán, gia hạn tươi) | ✓ | ✓ | PIN | — | — |
| `inventory.dispose` (hủy hoa) / `inventory.supplier_return` | ✓ | ✓ | PIN | — | — |

Quản lý = toàn quyền trừ người dùng, cài đặt, khôi phục dữ liệu. Hạn mức giảm giá mặc định: thu ngân 5 %,
thợ cắm và giao hàng 0, quản lý không giới hạn.

## 6. API thêm (tiền tố `/api/v1`)
- Lô: `GET /lots?q&status&expiry=expired|near|attention&format=xlsx`, `GET /lots/summary`, `GET /lots/:id`,
  `GET /lots/:id/trace`, `POST /lots/:id/status`, `POST /lots/:id/extend`; `GET/POST /lot-docs`, `GET /lot-docs/:id`.
- Mùa giá: `GET/POST /seasons`, `PUT /seasons/:id`.
- Mẫu hoa: `GET /designs`, `GET/PUT /designs/:id/recipe`.
- Đơn đặt: `GET /flower-orders?view=active|late|all&q&status&occasion&from&to&mine=1&format=xlsx`,
  `GET /flower-orders/staff`, `GET /flower-orders/:id`, `POST /flower-orders`, `PUT /flower-orders/:id`,
  `PUT /flower-orders/:id/items`, `POST /flower-orders/:id/actions`, `POST /flower-orders/:id/payments`,
  `POST /flower-orders/:id/photos`, `GET /flower-orders/:id/photos/:photoId`.
- Báo cáo: `GET /flower-reports/occasions|profit|waste?from&to&format=xlsx`.

## 7. Cài đặt thêm
`defaultVaseLifeDays` (5), `nearExpiryDays` (1, 0–30), `depositMinPct` (30), `lateGraceMinutes` (15) —
màn Cài đặt › *Hoa tươi & đơn đặt*.
