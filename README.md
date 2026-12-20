# Quizzy Web

Bản web responsive của Quizzy, dùng được trên điện thoại và máy tính qua một đường link.

## Chạy thử trên máy

Yêu cầu Node.js 18 trở lên:

```bash
npm install
npm start
```

Mở `http://localhost:3000`.

## Đưa lên mạng

Thư mục này có sẵn `Dockerfile` và `render.yaml` để triển khai lên Render. Khi triển khai, cần bật persistent disk (đã cấu hình trong `render.yaml`) để tài khoản, tiến độ, tài liệu PDF và ảnh không mất sau mỗi lần deploy.

Biến môi trường tùy chọn:

- `PORT`: cổng web, hosting thường tự cấp.
- `QUIZZY_DATA`: thư mục lưu dữ liệu; mặc định là `data/` khi chạy trực tiếp, còn Docker dùng `/var/lib/quizzy`.

Sau khi deploy, gửi URL HTTPS của dịch vụ cho người dùng. Không cần cài app Windows.
