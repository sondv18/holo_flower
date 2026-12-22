# HOLO Flower — ghi chú cho Claude

- Phần mềm quản lý **tiệm hoa**: đơn đặt mẫu, giao theo giờ, hao hụt hoa tươi. Đặc tả nghiệp vụ & mã quy tắc (BR) ở `docs/02-dac-ta.md`; mô tả ở
  `docs/01-mo-ta-san-pham.md`; tên kỹ thuật & giai đoạn ở `docs/03-ke-hoach.md`.
- Dựng từ khuôn HOLO POS (`D:/ai_code/pos_local`, chỉ đọc) → khuôn gốc `D:/ai_code/content_holoai/docs/KHUON-DU-AN.md`.
  Monorepo pnpm: `apps/server` (Fastify 5 + node:sqlite), `apps/web` (React 19 + Vite + Tailwind 4),
  `packages/shared` (`@flower/shared`: zod, quyền, i18n, hàm lô thuần), `launcher` (C#), `installer` (NSIS).
- **Lõi lô + hạn tươi** (chép từ HOLO Pharmacy): `packages/shared/src/lot.ts` (`fefoPlan`,
  `expiryState` thuần), `apps/server/src/application/stock.ts` (`postMovement` nhận `lotId`, lô không âm,
  `reconcileLots`), `application/lots.ts` (danh sách, trạng thái, gia hạn tươi, truy vết, trả NCC / hủy hoa có mã lý do).
  Bất biến: mặt hàng `track_lots` thì Σ `lot_balances` = `stock_balances`; mọi biến động phải có `lotId`.
- Hạn tươi là ngày lịch `YYYY-MM-DD` theo múi giờ cửa hàng; quá hạn khi `expiry < hôm nay`.
- **Đơn đặt hoa**: `application/orders.ts` + `packages/shared/src/flower.ts` (`ORDER_FLOW`, `minDeposit`, `isLate`, `dueState`).
  Giờ giao `deliver_at` là ms UTC, giao diện hiển thị theo giờ máy; test phải chạy được với `TZ=UTC pnpm test`.
  Cắm xong trừ nguyên liệu theo FEFO (`order_use`); thu / hoàn tiền đơn đặt gắn ca đang mở.
- **Giá mùa vụ**: `application/seasons.ts` (`seasonPriceMap`), tự áp ở bán tại quầy.
- Tên kỹ thuật `FlowerHoloAI`; tiền tố biến `FL_`; cổng 48300; localStorage `fl.`; DB `flower.db`.
- Node portable trên máy dev: `export PATH="/d/ai_code/pos_local/.tools/node:$PATH"`.
- Trước khi commit: `pnpm typecheck && pnpm lint && pnpm test && pnpm build`. Test tiệm hoa đặt tên theo
  mã BR trong `tests/flower-lots.test.ts`, `tests/flower-orders.test.ts`; `tests/i18n.test.ts` đòi mọi `t('...')` có bản dịch
  (`node scripts/i18n.mjs missing`, thêm bản dịch vào `packages/shared/src/i18n/en/flower.ts`).
- Bất biến khuôn: tiền số nguyên đồng; số lượng milli; thời gian ms UTC; ghi trong `tx()` + audit;
  migration chỉ thêm mới; lỗi `{code,message,details}`; 428 APPROVAL_REQUIRED ⇒ PIN + `X-Approval-Token`.
- Không font-weight 800 (dùng 700). Không nhúng khóa / mật khẩu mặc định. Dữ liệu thử ở `.devdata/` (gitignore).
- Giấy phép & miễn trừ bắt buộc: MIEN-TRU-TRACH-NHIEM / DIEU-KHOAN-BO-SUNG / SECURITY + ô đồng ý Thiết lập lần đầu.
