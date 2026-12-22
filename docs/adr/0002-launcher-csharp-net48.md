# ADR-0002: Launcher viết bằng C# trên .NET Framework 4.8

- Trạng thái: Đã chấp nhận
- Bối cảnh: Cần một exe nhỏ: khay hệ thống, chạy server ẩn, mở Edge, sao lưu khi thoát. Ứng viên: Go, .NET.
- Quyết định: C# 5 + WinForms, biên dịch bằng `csc.exe` có sẵn trong Windows (`launcher/build.ps1`), không cần Visual Studio/SDK.
- Hệ quả: .NET Framework 4.8 có sẵn trên Windows 10 (1903+) / 11 ⇒ không phải cài thêm runtime; exe ~30 KB. Chỉ chạy trên Windows (đúng phạm vi). Cú pháp C# 5 (không có `$""`, `?.`).
