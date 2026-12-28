# ADR 4: Service days, minutes and the playback clock

**Status:** accepted for 0.2.0

## Service time

The timetable counts minutes per **service day**, and a service day does not end at midnight. A night train can arrive at 32:10. The latest time in the current edition is 44:05.

- The pipeline keeps these numbers as they are and never wraps them at 24:00.
- An instant is `noon of the service day − 12 hours + service time`, as the [GTFS reference](https://gtfs.org/documentation/schedule/reference/#field-types) defines it. On all but two days a year this equals midnight.
- To show 01:30, the engine also looks at earlier service days. How many follows from the latest time in the file.
- The feed names `Europe/Berlin` as its timezone. Its rules equal those of Zürich, so the app uses the feed's value and shows it as Swiss time.

**Clock changes.** On 28 March and 31 October 2027, "noon minus 12 hours" is 23:00 of the evening before and 01:00. Trips after the change run at the published wall clock time. Trips before it appear an hour off the printed time. That is what the reference prescribes; the feed does not say whether its producers follow it.

The rule exists twice: in `transit/calendar.py` and in `engine/time.ts`. Both test suites check the same instants.

## Whole minutes

All 20 million stop times are whole minutes. In 10 % of all steps, two neighbouring stops share one. Taken literally, a bus would leap over three stops at once.

Published minutes are cut off, not rounded. Events that share a minute are therefore **spread evenly over it, in order**. Every event stays inside its published minute and the first one falls exactly on it. Texts always show the published minute.

A side effect: on short legs a vehicle can look faster than it is, because one published minute can stand for almost two.

## Interval rules

- A trip runs from its first departure up to, but not including, its last arrival.
- It stands from an arrival up to, but not including, the departure.
- Between two stops it moves at even speed along its path. Real trains accelerate, brake and wait; none of that is modelled.

## Clock

`PlaybackClock` stores one fixed point: this simulated instant belongs to that real instant. Everything else is derived, so the frame rate cannot change the result. Pausing, seeking and changing speed set a new fixed point.

- **Hidden page:** playback pauses and goes on when the page is visible again.
- **Late frames:** if a frame comes more than a second late, time continues from the last frame instead of leaping ahead.
- **End of the timetable:** the clock stops there. No timetable is repeated or extended.

## Evaluation

`Evaluator.snapshot(instant)` depends only on the timetable and the instant. An index per service day sorts trips into ten-minute slots. It narrows the search and holds no state between frames. A second, deliberately simple evaluator in the tests checks every trip without an index; both agree on random feeds, also after playing, pausing and seeking around.

## Closed calls

Some trains stop where passengers may only leave, or only board: 139,784 calls without boarding and 48,416 without alighting. The journey names the restriction, and station boards leave such departures and arrivals out.

## Not supported

Services with `exact_times=0` promise an interval, not departures. Showing departures would mean inventing them, so these 1,717 entries are left out and counted. Most are cableways.
