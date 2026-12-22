# ADR-0001: node:sqlite + SQL thuần, không dùng ORM

- Trạng thái: Đã chấp nhận (lệch so với SRS v1.2: SRS gợi ý better-sqlite3 + Drizzle)
- Bối cảnh: Bản phát hành phải chạy offline, không cần trình biên dịch native khi cài. `better-sqlite3` cần binary native theo đúng phiên bản Node; Drizzle thêm một lớp trừu tượng mà nghiệp vụ (tồn kho, giá vốn bình quân, transaction lồng) vẫn phải viết SQL tay.
- Quyết định: Dùng `node:sqlite` (có sẵn trong Node ≥ 22, ổn định ở Node 26), SQL thuần, migration là file `.sql` đánh số, transaction `BEGIN IMMEDIATE` + SAVEPOINT.
- Hệ quả: Không có binary native ⇒ đóng gói chỉ cần `node.exe` + 1 file `main.cjs`. Phải tự viết helper truy vấn; kiểu dữ liệu trả về kiểm bằng TypeScript thủ công.
