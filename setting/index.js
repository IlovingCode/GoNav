// Settings page shown inside the Zepp app: pick the destination here.
// Writes to settingsStorage; app-side/index.js reacts to the keys.

function readJSON(storage, key, fallback) {
  try {
    const v = storage.getItem(key)
    return v ? JSON.parse(v) : fallback
  } catch (e) {
    return fallback
  }
}

// Text renders as an inline <span> in the Zepp app: wrap each line in a View so it
// gets its own row (and so marginTop applies)
function line(style, text, bold) {
  const { marginTop, ...textStyle } = style
  return View({ style: { marginTop: marginTop || '0px' } }, [Text({ bold: !!bold, style: textStyle }, text)])
}

function lines(style, texts) {
  return View({ style: { marginTop: style.marginTop || '0px' } }, texts.map((t) => line({ ...style, marginTop: '2px' }, t)))
}

function placeRow(place, onPick, highlight) {
  return View({ style: { marginTop: '8px' } }, [
    Button({
      label: place.detail ? `${place.name} — ${place.detail}` : place.name,
      color: highlight ? 'primary' : 'default',
      style: { width: '100%', textAlign: 'left', fontSize: '15px' },
      onClick: () => onPick(place),
    }),
  ])
}

AppSettingsPage({
  build(props) {
    const storage = props.settingsStorage
    const dest = readJSON(storage, 'dest', null)
    const results = readJSON(storage, 'results', [])
    const recent = readJSON(storage, 'recent', [])
    const status = storage.getItem('searchStatus') || ''
    const avoid = storage.getItem('avoidMotorway') !== 'false'
    const speedAlert = storage.getItem('speedAlert') !== 'false'
    const theme = storage.getItem('theme') || 'auto'

    const pick = (place) => {
      storage.setItem('dest', JSON.stringify({ ...place, t: Date.now() }))
      const rest = recent.filter((p) => p.id !== place.id)
      storage.setItem('recent', JSON.stringify([place, ...rest].slice(0, 8)))
      storage.setItem('results', '[]')
    }

    return View({ style: { padding: '16px' } }, [
      line({ fontSize: '14px', color: '#888' }, 'ĐIỂM ĐẾN', true),
      line({ fontSize: '20px', marginTop: '4px' }, dest ? dest.name : 'Chưa chọn', true),
      dest && dest.detail ? line({ fontSize: '13px', color: '#666' }, dest.detail) : null,
      dest && dest.stops && dest.stops.length > 1
        ? lines(
            { fontSize: '13px', color: '#444', marginTop: '4px' },
            dest.stops.filter((s) => !s.via).map((s, i) => `${i + 1}. ${s.name}`),
          )
        : null,
      line(
        { fontSize: '13px', color: '#888', marginTop: '6px' },
        dest && dest.free ? 'Bản đồ quanh bạn, không dẫn đường.' : 'Mở app trên đồng hồ để tải lộ trình mới.',
      ),
      View({ style: { display: 'flex', flexDirection: 'row', marginTop: '10px' } }, [
        dest && dest.free
          ? null
          : Button({
              label: 'Đi tự do',
              style: { fontSize: '14px', marginRight: '8px', borderRadius: '16px', background: '#1a73e8', color: '#ffffff' },
              // no destination, just the map around the rider (app-side route() -> { free })
              onClick: () => storage.setItem('dest', JSON.stringify({ free: true, name: 'Đi tự do', id: 'free', t: Date.now() })),
            }),
        dest
          ? Button({
              label: 'Kết thúc chuyến đi',
              style: { fontSize: '14px', borderRadius: '16px', background: '#e8eaed', color: '#c5221f' },
              // the watch drops its saved route or free map the next time it asks (app-side route())
              onClick: () => storage.setItem('dest', ''),
            })
          : null,
      ].filter(Boolean)),

      View({ style: { marginTop: '20px' } }, [
        TextInput({
          label: 'Tìm địa điểm, dán toạ độ hoặc link Google Maps',
          placeholder: 'VD: Đồng Văn  ·  23.2786, 105.3626  ·  https://maps.app.goo.gl/…',
          onChange: (value) => {
            // the side service answers only while GoNav is open on the watch; until it
            // replaces this, say so instead of showing nothing
            storage.setItem('searchStatus', 'Đang gửi… Nếu đứng mãi: mở GoNav trên đồng hồ rồi tìm lại')
            storage.setItem('query', JSON.stringify({ q: value, t: Date.now() }))
          },
        }),
      ]),
      status ? line({ fontSize: '14px', color: '#888', marginTop: '8px' }, status) : null,
      ...results.map((p) => placeRow(p, pick, true)),

      View({ style: { marginTop: '20px' } }, [
        Toggle({
          label: 'Tránh đường cao tốc (xe máy)',
          value: avoid,
          onChange: (value) => storage.setItem('avoidMotorway', String(value)),
        }),
      ]),

      View({ style: { marginTop: '8px' } }, [
        Toggle({
          label: 'Biển tốc độ + rung khi chạy quá',
          value: speedAlert,
          onChange: (value) => storage.setItem('speedAlert', String(value)),
        }),
      ]),
      line(
        { fontSize: '12px', color: '#999', marginTop: '4px' },
        'Viền đỏ: theo dữ liệu biển báo. Viền xám: ước tính theo Thông tư 38/2024 (đường núi hầu như không có dữ liệu). Chỉ để nhắc, luôn theo biển thật.',
      ),

      line({ fontSize: '14px', color: '#888', marginTop: '20px' }, 'MÀU BẢN ĐỒ', true),
      View(
        { style: { display: 'flex', flexDirection: 'row', marginTop: '6px' } },
        [
          ['auto', 'Tự động'],
          ['light', 'Sáng'],
          ['dark', 'Tối'],
        ].map(([value, label]) =>
          Button({
            label,
            style: {
              fontSize: '14px',
              marginRight: '8px',
              borderRadius: '16px',
              background: theme === value ? '#1a73e8' : '#e8eaed',
              color: theme === value ? '#ffffff' : '#202124',
            },
            onClick: () => storage.setItem('theme', value),
          }),
        ),
      ),
      line(
        { fontSize: '12px', color: '#999', marginTop: '4px' },
        'Tự động: nền sáng ban ngày, nền tối từ lúc mặt trời lặn, tính theo vị trí GPS.',
      ),

      line({ fontSize: '14px', color: '#888', marginTop: '20px' }, 'CÁC KIỂU RUNG', true),
      lines({ fontSize: '13px', color: '#444', marginTop: '4px' }, [
        '1 nhịp dài: còn ~10 giây tới chỗ rẽ / điểm dừng / điểm đến (80–200 m theo tốc độ)',
        '4 nhịp mạnh: còn ~4 giây, rẽ ngay (25–50 m theo tốc độ)',
        'Rung kiểu cuộc gọi 1,5 giây: chạy quá tốc độ',
        'Rung kiểu báo thức 1,5 giây: lệch tuyến, đang tính lại',
      ]),

      recent.length
        ? line({ fontSize: '14px', color: '#888', marginTop: '20px' }, 'GẦN ĐÂY', true)
        : null,
      ...recent.map((p) => placeRow(p, pick, dest && p.id === dest.id)),
      recent.length
        ? View({ style: { marginTop: '12px' } }, [
            Button({
              label: 'Xoá hết Gần đây',
              style: { fontSize: '14px', borderRadius: '16px', background: '#e8eaed', color: '#c5221f' },
              onClick: () => storage.setItem('recent', '[]'),
            }),
          ])
        : null,
    ].filter(Boolean))
  },
})
