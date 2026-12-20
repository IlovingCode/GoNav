// Simulator only: drive along the route instead of using the GPS, which the
// simulator pins to one spot. Keep kmh at 0 for real builds.
//   kmh:    top fake riding speed, 0 = off (use the real GPS); it slows for turns
//   startM: where on the first route to start; negative = that far before its end,
//           e.g. -20000 to test fetching the next chunk of a long trip
//   from:   [lat, lon] to stand at before the route arrives (routes start there),
//           e.g. to try a Vietnamese route; null = the simulator's GPS
export const FAKE_DRIVE = { kmh: 0, startM: 0, from: [10.7769, 106.7009] }
