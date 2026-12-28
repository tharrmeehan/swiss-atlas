/**
 * Turns published minutes into seconds.
 *
 * The timetable gives whole minutes, so several stops in a row can share one. Taken literally, a
 * vehicle would jump over all of them at once. Published minutes are cut off rather than rounded, so
 * events that share a minute are spread evenly over it, in order. Every event keeps the minute that
 * was published, and the first one in a minute happens exactly on it.
 */
export function eventSeconds(
  first: Uint32Array,
  run: ArrayLike<number>,
  dwell: ArrayLike<number>,
): { arrival: Int32Array; departure: Int32Array } {
  const arrival = new Int32Array(run.length);
  const departure = new Int32Array(run.length);
  for (let profile = 0; profile + 1 < first.length; profile++) {
    const end = first[profile + 1]!;
    let minute = 0;
    // Stops from `open` on share the current minute, and `open` is reached exactly on it.
    let open = first[profile]!;
    // A vehicle that departs on a new minute starts that minute before it reaches the next stop.
    let before = 0;
    const close = (until: number) => {
      const events = before + until - open;
      for (let stop = open; stop < until; stop++) {
        const second = minute * 60 + Math.floor((60 * (before + stop - open)) / events);
        arrival[stop] = second;
        departure[stop] = second;
      }
    };
    for (let stop = open; stop < end; stop++) {
      if (run[stop]! > 0) {
        close(stop);
        minute += run[stop]!;
        open = stop;
        before = 0;
      }
      if (dwell[stop]! > 0) {
        close(stop + 1);
        minute += dwell[stop]!;
        departure[stop] = minute * 60;
        open = stop + 1;
        before = 1;
      }
    }
    close(end);
  }
  return { arrival, departure };
}
