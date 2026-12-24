// Settings page shown inside the Zepp app: pick the destination here.
// Writes to settingsStorage; app-side/index.js reacts to the keys.

// events and their default scene: keep in step with shared/haptics.js DEFAULT_SCENES
const VIBE_EVENTS = [
  ['turnSoon', 'Còn ~10 giây tới chỗ rẽ / điểm dừng / điểm đến', 'DURATION'],
  ['turnNow', 'Còn ~4 giây, rẽ ngay', 'STRONG_REMINDER'],
  ['overspeed', 'Chạy quá tốc độ', 'CALL'],
  ['offRoute', 'Lệch tuyến, đang tính lại', 'TIMER'],
]
// shared/haptics.js SCENE_TIMES, plus off
const VIBE_SCENES = [
  ['DURATION', '1 nhịp dài'],
  ['DURATION_LONG', '1 nhịp rất dài'],
  ['STRONG_REMINDER', '4 nhịp mạnh'],
  ['NOTIFICATION', 'Thông báo'],
  ['CALL', 'Cuộc gọi'],
  ['TIMER', 'Báo thức'],
  ['OFF', 'Tắt'],
]

// meters from the route's start, like the watch shows distances
function km(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km` : `${Math.round(m / 10) * 10} m`
}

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
    const car = storage.getItem('vehicle') === 'car'
    // kept apart: a motorbike stays off cao tốc unless told, a car uses them unless told
    const avoidKey = car ? 'carAvoidMotorway' : 'avoidMotorway'
    const avoid = car ? storage.getItem(avoidKey) === 'true' : storage.getItem(avoidKey) !== 'false'
    const speedAlert = storage.getItem('speedAlert') !== 'false'
    const theme = storage.getItem('theme') || 'auto'
    const vibes = readJSON(storage, 'vibes', {})
    const tilt = Number(storage.getItem('mapTilt')) || 0
    const frames = Number(storage.getItem('frames')) || 4
    // the route's steps (app-side saveSteps), only while a route goes with this destination
    const route = dest && !dest.free ? readJSON(storage, 'steps', null) : null
    const steps = (route && route.steps) || []
    const stepsOpen = storage.getItem('stepsOpen') === 'true'
    const preview = readJSON(storage, 'preview', null)
    const paused = storage.getItem('mode') === 'preview'
    // a row of pill buttons, the picked one blue
    const pills = (options, picked, onPick) =>
      View(
        { style: { display: 'flex', flexDirection: 'row', flexWrap: 'wrap', marginTop: '6px' } },
        options.map(([value, label]) =>
          Button({
            label,
            style: {
              fontSize: '13px',
              marginRight: '6px',
              marginTop: '4px',
              borderRadius: '14px',
              background: picked === value ? '#1a73e8' : '#e8eaed',
              color: picked === value ? '#ffffff' : '#202124',
            },
            onClick: () => onPick(value),
          }),
        ),
      )

    const pick = (place) => {
      storage.setItem('dest', JSON.stringify({ ...place, t: Date.now() }))
      storage.setItem('steps', '')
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

      steps.length
        ? View({ style: { display: 'flex', flexDirection: 'row', marginTop: '16px' } }, [
            Button({
              // Pause: the watch shows a step (the next one, or one tapped below);
              // Start: it follows the rider again
              label: paused ? '▶ Bắt đầu' : '⏸ Tạm dừng',
              style: { fontSize: '14px', marginRight: '8px', borderRadius: '16px', background: '#1a73e8', color: '#ffffff' },
              // read again on tap: the page may not have redrawn since the last one
              onClick: () => storage.setItem('mode', storage.getItem('mode') === 'preview' ? 'nav' : 'preview'),
            }),
            Button({
              label: `${stepsOpen ? '▾' : '▸'} Các bước (${steps.length})`,
              style: { fontSize: '14px', borderRadius: '16px', background: '#e8eaed', color: '#202124' },
              onClick: () => storage.setItem('stepsOpen', String(!stepsOpen)),
            }),
          ])
        : null,
      steps.length
        ? line(
            { fontSize: '12px', color: '#999', marginTop: '6px' },
            paused
              ? 'Đồng hồ đang xem trước một bước. Bấm Bắt đầu để quay lại theo vị trí của bạn.'
              : 'Tạm dừng hoặc bấm một bước để xem trước chỗ đó trên đồng hồ.',
          )
        : null,
      ...(stepsOpen ? steps : []).map((st) => {
        const picked = paused && preview && preview.at === route.at && preview.i === st.i
        return View({ style: { marginTop: '6px' } }, [
          Button({
            label: `${km(st.d)} · ${st.t}`,
            color: picked ? 'primary' : 'default',
            style: { width: '100%', textAlign: 'left', fontSize: '14px' },
            onClick: () => {
              storage.setItem('mode', 'preview')
              storage.setItem('preview', JSON.stringify({ at: route.at, i: st.i, t: Date.now() }))
            },
          }),
        ])
      }),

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

      line({ fontSize: '14px', color: '#888', marginTop: '20px' }, 'PHƯƠNG TIỆN', true),
      pills(
        [
          ['motorbike', 'Xe máy'],
          ['car', 'Ô tô'],
        ],
        car ? 'car' : 'motorbike',
        (v) => storage.setItem('vehicle', v),
      ),
      View({ style: { marginTop: '8px' } }, [
        Toggle({
          label: car ? 'Tránh đường cao tốc' : 'Tránh đường cao tốc (xe máy không được đi)',
          value: avoid,
          onChange: (value) => storage.setItem(avoidKey, String(value)),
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

      line({ fontSize: '14px', color: '#888', marginTop: '20px' }, 'MÀN HÌNH KHI DẪN ĐƯỜNG', true),
      pills(
        [
          ['map', 'Bản đồ'],
          ['guide', 'Chỉ dẫn'],
        ],
        storage.getItem('screen') || 'map',
        (v) => storage.setItem('screen', v),
      ),
      line(
        { fontSize: '12px', color: '#999', marginTop: '4px' },
        'Chỉ dẫn: không bản đồ, mũi tên rẽ to và khoảng cách ở giữa; không tải bản đồ, đỡ tốn pin. Đi tự do vẫn hiện bản đồ.',
      ),

      line({ fontSize: '14px', color: '#888', marginTop: '20px' }, 'HƯỚNG BẢN ĐỒ', true),
      pills(
        [-60, -30, 0, 30, 60].map((d) => [d, d < 0 ? `↖ ${-d}°` : d > 0 ? `↗ ${d}°` : 'Thẳng']),
        tilt,
        (d) => storage.setItem('mapTilt', String(d)),
      ),
      line(
        { fontSize: '12px', color: '#999', marginTop: '4px' },
        'Hướng đi tới trên bản đồ xoay chéo theo góc nhìn đồng hồ. ↗: lệch sang phải (đeo tay trái thường hợp), ↖: lệch sang trái.',
      ),

      line({ fontSize: '14px', color: '#888', marginTop: '20px' }, 'ZOOM BẢN ĐỒ', true),
      // meters per px; keep in step with ZOOM_STEPS in page/index.page.js
      pills(
        [['auto', 'Theo tốc độ'], ...['0.5', '1', '1.5', '2', '3'].map((z) => [z, `${z.replace('.', ',')} m/px`])],
        storage.getItem('zoom') || 'auto',
        (z) => storage.setItem('zoom', z),
      ),
      line(
        { fontSize: '12px', color: '#999', marginTop: '4px' },
        'Theo tốc độ: dưới 20 km/h 0,5 · 20–50 km/h 1 · 50–80 km/h 1,5 · 80–100 km/h 2 · trên 100 km/h 3 m/px.',
      ),

      line({ fontSize: '14px', color: '#888', marginTop: '20px' }, 'SỐ KHUNG HÌNH MỖI GIÂY', true),
      pills([1, 2, 4, 8, 16].map((n) => [n, String(n)]), frames, (n) => storage.setItem('frames', String(n))),
      line(
        { fontSize: '12px', color: '#999', marginTop: '4px' },
        'Số lần vẽ bản đồ mỗi giây, cả lúc xoay/zoom. Trên 1: giữa 2 lần GPS bản đồ đi tiếp theo tốc độ cho mượt. Càng nhiều càng tốn pin đồng hồ.',
      ),

      line({ fontSize: '14px', color: '#888', marginTop: '20px' }, 'KIỂU RUNG', true),
      ...VIBE_EVENTS.map(([event, label, fallback]) => {
        const chosen = vibes[event] || fallback
        return View({ style: { marginTop: '10px' } }, [
          line({ fontSize: '13px', color: '#444' }, label),
          View(
            { style: { display: 'flex', flexDirection: 'row', flexWrap: 'wrap', marginTop: '4px' } },
            VIBE_SCENES.map(([scene, name]) =>
              Button({
                label: name,
                style: {
                  fontSize: '12px',
                  marginRight: '6px',
                  marginTop: '4px',
                  borderRadius: '14px',
                  background: chosen === scene ? '#1a73e8' : '#e8eaed',
                  color: chosen === scene ? '#ffffff' : '#202124',
                },
                onClick: () => storage.setItem('vibes', JSON.stringify({ ...vibes, [event]: scene })),
              }),
            ),
          ),
        ])
      }),

      line({ fontSize: '14px', color: '#888', marginTop: '20px' }, 'MÁY CHỦ TÌM ĐƯỜNG', true),
      View({ style: { marginTop: '6px' } }, [
        TextInput({
          label: 'Valhalla riêng (để trống: máy chủ công cộng)',
          placeholder: 'VD: http://192.168.1.10:8002',
          value: storage.getItem('valhallaUrl') || '',
          onChange: (value) => storage.setItem('valhallaUrl', String(value || '').trim()),
        }),
      ]),
      line(
        { fontSize: '12px', color: '#999', marginTop: '4px' },
        `Đang dùng: ${storage.getItem('valhallaUrl') || 'valhalla1.openstreetmap.de'}. Không kết nối được thì tự quay về máy chủ công cộng.`,
      ),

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
