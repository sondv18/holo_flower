# ADR-0003: Giấy phép GPL-3.0-or-later

- Trạng thái: Đã chấp nhận
- Bối cảnh: Dự án chia sẻ công khai, miễn phí, dùng cá nhân. Muốn mọi bản sửa đổi được phân phối lại cũng phải mở mã.
- Quyết định: GPL-3.0-or-later (copyleft). Mọi thư viện đi kèm phải tương thích (MIT/BSD/ISC/Apache-2.0...), kiểm bằng `scripts/check-licenses.mjs` khi đóng gói.
- Hệ quả: Người khác được dùng, sửa, bán lại, nhưng khi phân phối phải kèm mã nguồn theo GPL. Không cấm thương mại (GPL không cho phép điều khoản "phi thương mại").
