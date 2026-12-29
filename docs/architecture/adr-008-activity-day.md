# ADR 8: One modelled weekday

**Status:** accepted for 0.3.0

## The state of a resident

At every moment a resident is in exactly one state: at home, at work, in education, on an errand, at leisure, or on the way.

- A day is a list of trips with departure, travel time, destination and purpose.
- Intervals are half open. Somebody who leaves at 07:30 is on the way at 07:30, and at the destination in the minute of arrival.
- While on the way, people count as present nowhere. They still belong to the commune they live in.
- Everybody is at home at midnight. The day can be repeated without a jump.

`atlas_geo/population/activities.py` rejects overlapping trips and trips past midnight.

## Only weekdays

The model describes Monday to Friday during school term. It is the same day each time. On weekends and listed holidays the app shows no activity estimate and offers a modelled day. `population/build.py` calculates exclusions for 2026 and 2027 independently of GTFS. There is no cantonal or school holiday calendar.

**Service day and calendar day.** Trains after midnight belong to the day before. People follow the calendar day of the clock. Both read the same instant of `PlaybackClock`.

**Clock changes** fall on Sundays, for which there is no model.

## Where people go

| Purpose | Destination |
|---|---|
| Work | Commuter matrix |
| Education up to 14 | Own commune |
| Education from 15, errands, leisure | Service jobs of the commune, less likely with distance |

The strength of the distance effect is fitted to the average distance in the mobility survey. Distances are straight lines between the settlement centres of two communes in LV95, times 1.3. Within a commune they depend on the built-up area. Centres come from the land cover of the map, weighted by area.

Travel time is a fixed part per purpose plus 1.2 minutes per kilometre. **There is no route and no means of transport**, except for the [walks](adr-011-walks.md) of four communes, which keep these times. Nobody is put on a train. A trip that starts at 07:42 does not know whether a train leaves.

## Not tuned to the comparison

Limits for the fit were set before the first run and stop the build: residents 0.1%, age classes 0.5 points, work and education commuters 1%, work, errand and leisure trip rates 5%. Education trip rates are a comparison, not a target. The model also has too many people on the move in the evening. We report the effect of changing evening outings separately.

## Alternatives

- **Draw whole days from survey diaries:** the diaries are not public.
- **Fifteen-minute steps:** smaller, but a person would be in two places within one step. Minutes cost nothing here.
- **Gravity model for work:** not needed where the matrix is published.
