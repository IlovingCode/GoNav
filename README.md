# GoNav

Mini app Zepp OS chỉ đường từng chặng (turn-by-turn) cho Amazfit Bip 6, dùng với iPhone.
Điện thoại để trong balo, không cần gắn lên ghi đông.

## Cách hoạt động

```
iPhone (app Zepp)                                Đồng hồ Bip 6
┌──────────────────────────────┐   Bluetooth    ┌──────────────────────────────┐
│ setting/  chọn điểm đến      │                │ page/  GPS của đồng hồ        │
│ app-side/ tìm địa điểm        │ ◄── vị trí ─── │        bám tuyến, rung khi rẽ │
│           (Nominatim)         │                │        vẽ mũi tên + bản đồ    │
│           tính đường xe máy   │ ── lộ trình ─► │        bằng vector (nét)      │
│           (Valhalla)          │                │        lưu lộ trình offline   │
└──────────────────────────────┘                └──────────────────────────────┘
```

- **Tính đường:** Valhalla, chế độ `motor_scooter`, **né cao tốc**. Có thể tắt trong cài đặt.
  Server công cộng giới hạn 200 km mỗi lần, nên tuyến dài được tính cuốn chiếu từng chặng khoảng 140 km.
  Còn khoảng 15 km tới cuối chặng thì đồng hồ tự xin chặng tiếp theo.
- **Lệch tuyến:** cách đường hơn 45 m trong 3 lần GPS liên tiếp thì rung và tự tính lại đường (cần kết nối điện thoại).
  Trong lúc chờ, hoặc khi mất sóng, đồng hồ **tự chỉ đường quay lại tuyến mà không cần mạng**: mũi tên cam xoay chỉ về
  đoạn đường vừa rời, kèm khoảng cách và một nét cam trên bản đồ. Ở đèo tay áo, app ưu tiên quay lại đoạn vừa rời
  thay vì nhảy sang nhánh đèo bên kia. Khi đứng yên chưa biết hướng đi thì ghi hướng la bàn (ví dụ "hướng Tây").
- **Chỉ báo bằng rung, không có giọng nói**, dùng các kiểu rung có sẵn của đồng hồ ([shared/haptics.js](shared/haptics.js)):

  | Kiểu rung (có sẵn) | Nghĩa |
  | --- | --- |
  | `DURATION`: 1 nhịp dài | còn khoảng **10 giây** tới chỗ rẽ, điểm dừng hoặc điểm đến, tính theo tốc độ hiện tại, trong khoảng 80–200 m (30 km/h ≈ 85 m, 60 km/h ≈ 165 m, từ 72 km/h trở lên 200 m) |
  | `STRONG_REMINDER`: 4 nhịp mạnh | còn khoảng **4 giây**, rẽ ngay, trong khoảng 25–50 m (20 km/h ≈ 25 m, 30 km/h ≈ 33 m, từ 45 km/h trở lên 50 m) |
  | `CALL`: kiểu cuộc gọi, tự tắt sau 1,5 giây | chạy quá tốc độ |
  | `TIMER`: kiểu báo thức, tự tắt sau 1,5 giây | lệch tuyến, đang tính lại |

  Mỗi mốc chỉ rung 1 lần. Nếu chỗ rẽ xuất hiện khi đã ở trong một mốc (vừa rẽ xong đã phải rẽ tiếp), app rung ngay mốc
  gần nhất đã lọt vào, miễn là còn hơn 15 m tới chỗ rẽ. Các mốc xa hơn đã đi qua thì bỏ.

  Đi thẳng qua chỗ đường đổi tên thì không rung. Hai cảnh báo trùng lúc thì báo rẽ được ưu tiên, cảnh báo tốc độ được nhắc lại ở lần GPS sau.
- **Mất kết nối điện thoại:** lộ trình đã lưu trên đồng hồ vẫn dùng được. Chỉ không tính lại được khi đi sai.
- Chạm vào bản đồ để đổi mức zoom.

## Cài lên đồng hồ

1. Cài Node.js, rồi chạy `npm install`.
2. App đã đăng ký trên <https://console.zepp.com> (appId `1142945`, tên GoNav, trong
   [app.json](app.json)).
3. Bật chế độ nhà phát triển trong app Zepp: Hồ sơ → Cài đặt → Giới thiệu → chạm logo Zepp 7 lần.
4. `npx zeus login`, rồi `npx zeus preview`, chọn Amazfit Bip 6.
   Lệnh này hiện mã QR. Trong app Zepp, vào Hồ sơ → Chế độ nhà phát triển → Quét để cài.

## Sử dụng

1. App Zepp → Hồ sơ → Bip 6 → App → GoNav → **Cài đặt**. Ô nhập nhận 3 kiểu:
   - **Tên địa điểm**, ví dụ "Đồng Văn".
   - **Toạ độ**: nhấn giữ một điểm trên Google Maps rồi sao chép dòng `21.0285, 105.8542`.
   - **Link Google Maps**: lên lộ trình trong Google Maps (thêm điểm dừng, kéo đường xanh sang đường muốn đi),
     bấm **Chia sẻ chỉ đường**, rồi dán link vào ô này.
     App đọc các điểm dừng và điểm kéo tuyến, rồi tính đường xe máy đi qua đúng các điểm đó.
     Tuyến sẽ khớp với tuyến bạn đã chọn, nhưng không trùng từng mét với Google, vì Google không cho lấy hình dạng tuyến miễn phí.
     Điểm xuất phát trong link được bỏ qua, vì app luôn tính từ vị trí hiện tại.
2. Mở GoNav trên đồng hồ, chờ GPS bắt sóng. Lộ trình sẽ được tải về.
3. Nên mở app Zepp trên iPhone trước khi đi để side service chạy.

## Biển giới hạn tốc độ

Góc trái bản đồ có một biển tròn hiện giới hạn tốc độ, bên dưới là tốc độ hiện tại tính từ GPS (chuyển đỏ khi vượt).
Chạy quá giới hạn trong 3 lần GPS liên tiếp thì đồng hồ rung một lần. Mức vượt được tính theo giới hạn: 6% của giới hạn,
trong khoảng 3–5 km/h (giới hạn 40–50: vượt 3; 60–70: vượt 4; từ 80: vượt 5). Phải giảm xuống dưới giới hạn thì lần sau mới rung lại.

- **Viền đỏ:** theo dữ liệu biển báo trên OpenStreetMap. Đoạn ghi giới hạn của ô tô thì tự hạ xuống mức tối đa của xe máy.
- **Viền xám:** đoạn không có dữ liệu, ước tính theo Thông tư 38/2024 (Điều 6, xe mô tô): trong khu đông dân cư 60/50, ngoài khu dân cư 70/60 (đường đôi / đường hai chiều).
  Khu dân cư được đoán từ mật độ đường của Valhalla (`URBAN_DENSITY` trong [shared/speedlimit.js](shared/speedlimit.js)), nên thị trấn nhỏ trên núi thường bị coi là ngoài khu dân cư.
- Đo thử: QL1 Hà Nội → Ninh Bình có dữ liệu biển báo cho khoảng 92% quãng đường. Hà Giang → Đồng Văn chỉ khoảng 8%, phần còn lại là ước tính.
- Thông tư 38/2024 đã được sửa đổi bởi Thông tư 09/2025/TT-BXD. Các con số trên chưa được đối chiếu với văn bản sửa đổi.
- Chỉ để nhắc nhở: không có biển tạm thời, công trường hay đoạn nguy hiểm. **Luôn theo biển thật.**
- Tắt được trong cài đặt (**Biển tốc độ + rung khi chạy quá**).

## Tính đường bằng Google (tuỳ chọn)

Mặc định app dùng Valhalla (miễn phí). Nếu nhập Google Routes API key trong cài đặt:
- App tính đường bằng Google, có chế độ xe máy `TWO_WHEELER` (Việt Nam được hỗ trợ, Google ghi là bản thử nghiệm).
- Đồng hồ hiện câu chỉ dẫn tiếng Việt của Google.
- Nếu Google lỗi (key sai, hết hạn mức…), app tự quay về Valhalla. Lý do hiện trong phần cài đặt.

Hạn mức miễn phí mỗi tháng: chế độ xe máy **1.000 lần**, chế độ ô tô + tránh cao tốc **10.000 lần**.
Mỗi lần chọn điểm đến hoặc tính lại do đi sai đường là 1 lần.

Cách lấy key:
1. Vào <https://console.cloud.google.com>, đăng nhập Gmail, tạo project mới (ví dụ `phuot-nav`).
2. **Billing**: liên kết tài khoản thanh toán và thêm thẻ Visa/Mastercard. Google bắt buộc bước này kể cả khi chỉ dùng trong hạn mức miễn phí.
3. **APIs & Services → Library**: tìm **Routes API**, bấm **Enable**.
4. **APIs & Services → Credentials → Create credentials → API key**, rồi copy key.
5. Mở key vừa tạo, ở **API restrictions** chọn **Restrict key → Routes API**, rồi Save.
   Bước này giúp lộ key thì người khác cũng chỉ dùng được Routes API.
6. Phòng mất tiền:
   - **Billing → Budgets & alerts**: tạo ngân sách 1 USD có báo email. Ngân sách chỉ báo, không tự chặn.
   - **APIs & Services → Routes API → Quotas**: hạ hạn mức số request mỗi ngày xuống thấp, ví dụ 30. Bước này mới thật sự chặn.
7. Dán key vào app Zepp → GoNav → Cài đặt → **Google Routes API key**.

## Phát triển

- `npm test`: test phần logic (bám tuyến, cảnh báo, lệch tuyến, giải mã lộ trình) trên Node.
- `npm run build`: build gói `.zab` vào `dist/`.
- `npm run dev`: chạy với Zepp OS Simulator.

| Thư mục | Nội dung |
| --- | --- |
| [page/](page/) | màn hình đồng hồ, vẽ mũi tên ([arrow.js](page/arrow.js)) và bản đồ ([map.js](page/map.js)) |
| [shared/](shared/) | logic dùng chung: hình học, dẫn đường, định dạng chữ |
| [app-side/](app-side/) | side service chạy trong app Zepp: tìm địa điểm, tính đường |
| [setting/](setting/) | trang cài đặt trong app Zepp |

## Đã kiểm tra

- **Đường đất:** trên Hà Giang → Đồng Văn, Hà Giang → Mèo Vạc và Sa Pa → Lai Châu, tuyến Valhalla toàn đường nhựa,
  bật tuỳ chọn tránh đường đất thì tuyến không đổi. Dữ liệu loại mặt đường ở vùng núi có vẻ là giá trị mặc định, nên
  không thêm tuỳ chọn này.

## Lưu ý

- Màn hình đồng hồ được giữ sáng suốt khi dẫn đường. Nếu màn hình tắt thì app không chạy, nên không rung báo rẽ được. Pin sẽ tụt nhanh hơn bình thường.
- Nominatim, Valhalla (FOSSGIS) và OSRM là server công cộng miễn phí, chỉ nên dùng cá nhân với lượng truy vấn nhỏ.
