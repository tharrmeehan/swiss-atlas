# ADR 12: Published colours of lines

**Status:** accepted for 0.3.0

## What the sources have

Measured on 28 December 2026, against the timetable of 19 December 2026 with 3,431 routes.

| Source | Records | With a colour | Tied to the timetable by |
|---|---:|---:|---|
| National timetable, GTFS | 4,568 routes | 0, there is no such column | |
| National timetable, HRDF, file `LINIE` | 454 lines | 20, of which 9 with a text colour | Swiss Journey ID, then line number |
| Swiss line directory | 3,858 lines | 0, there is no such column | |
| Timetable of the ZVV, GTFS | 389 routes | 369 pairs | Swiss Journey ID |
| Träwelling list | 494 different rows | 494 | Operator number and name of the line |

So no official source covers the country, and the HRDF format promises more than the data holds.

## Which line a colour belongs to

A name never decides alone. SBB runs three lines called S9, and PostAuto has five lines called 1.

1. **Through journeys.** Both official feeds list journeys under the national Swiss Journey ID. A route gets the colour of the record that at least 80% of its journeys lead to. In practice it is one record and nearly all journeys: 96,723 of the 96,736 ZVV journeys are in the national timetable, and not one name differs.
2. **Through operator, name and region.** The community list has no journeys. Operator number and name must fit, and for operators with several networks also the place: an S-Bahn line has to call at a hub of its network, a PostAuto line must have at least half of its stops in the cantons of its network. The routes that fit have to be one line, which means that they share at least two stops. Otherwise nobody gets the colour.
3. **Otherwise none.** The line says why: not published, ambiguous, or two official sources disagree.

`NETWORKS` in `transit/colors.py` lists the networks somebody has looked at. A network that is new in the list stays unused until it is added there.

Names keep leading zeros and prefixes. Only spaces are ignored, because the list writes `IC 1` and the timetable `IC1`.

## Order of the sources

`ORIGINS` has a rank per source. Official sources share the first, the community list has the second. Sources of one rank must agree; if they do not, the line gets no colour, and no weaker source settles it. This has not happened yet.

64 routes have an official and a community colour, 26 with the same background. The rest are other shades of the same colour, and the night buses of Zürich, which the ZVV shows as yellow on black and the list in the colours of the day lines. This is a check of the list, not a reason to mix the two.

## White is a colour

The ZVV gives 167 bus lines black text on white. These are also the default values of GTFS. They count as published, because the ZVV leaves the fields empty for 20 other routes, and because the community list independently shows white signs for the same lines.

Pairs that a source uses for eight lines or more are marked as shared: they are the look of a network or an operator, such as the yellow of PostAuto. That mark is derived from how often a pair occurs. 433 of the 771 coloured lines have such a pair.

## Text and background

- **HRDF:** `F` is documented as the colour of the line, `B` as its background. In the data `F` is always white and `B` always the strong colour. So `B` is the sign and `F` the text on it.
- **GTFS:** `route_color` and `route_text_color`, as the standard says.
- **Main lines:** HRDF can point from a line to its main line. No record does, and nothing says that colours pass on, so nothing is inherited.

## Published and shown

`colors.json` holds only published values. The app never changes a background. It adds what is needed around it:

- Text gets black or white when the published colour is missing or has a contrast below 4.5 to 1. White on the orange of IC5 has 2.3. The inspector shows the published values and says when the sign differs.
- Vehicles get a dark outline when their colour would vanish in the light one.
- A line without a colour is a dull tone of its mode and an outlined sign. Vehicle shapes stay.
- A selected route is yellow and black around the colour of the line. Selection never replaces the colour.
- Tracks and roads keep their map colours, because many lines share them.

`features/mobility/encoding.ts` is the only place that turns a route into a colour. The map, signs, board, inspector and legend all ask there.

## In the frame loop

An `Encoding` holds two packed colours per route, for moving and standing. A frame copies one number per vehicle. Changing what colours mean fills the buffer again from the last positions; nothing is evaluated.

Signs are pictures in one texture, drawn once per line. Each frame decides which signs have room: by class of service, first those that were there before. All vehicles are drawn at every zoom level, only signs wait for space.

## A line and its id

`colors.json` groups 3,431 routes into 3,293 lines: one operator, name and mode, at least two common stops, and the same answer. 269 have the number of the national line directory, because HRDF ties their journeys to it. The others are named after their first route, which is only stable within one timetable.

## Not used

- **[Swiss Transit Colors](https://github.com/vasile/swiss-transit-colors):** no licence, so nothing was copied.
- **OpenStreetMap `colour` tags:** ODbL would extend to the merged file, and the coverage of lines is not known.
- **Older editions:** a colour of a former timetable may belong to another line today.
