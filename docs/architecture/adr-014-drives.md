# ADR 14: Drives are trips of the population

**Status:** accepted for 0.4.0. Since 0.5.0, [ADR 15](adr-015-every-car.md) decides who drives, how cars queue and what the files hold.

## The plan stays as it is

The population plans a trip from 18:10 to 18:40. The car leaves at 18:10 and needs 14 minutes and 55 seconds. The driver then **waits at the destination** until 18:40.

- The planned time holds the drive and the wait. So `population.bin` does not change, and every count of residents, presence and flows is the same with and without cars.
- A drive that does not fit, with one minute to spare, is refused as `too_late`. It is never squeezed.
- Moving later activities would have needed a second version of the day, and every other view would have had to know which one it shows.

The wait has a median of 8 min 40 s. It stands for everything the plan has and the road model has not: parking, walking to the door, traffic.

## Who drives

1. A **tour** is everything between leaving home and coming back. The whole tour is driven or none of it, so no car is left behind.
2. It has to stay inside the canton, and the resident must not have a [walk](adr-011-walks.md) that day.
3. The resident is 25 or older. That is the first age class in which everybody may drive. Licences are not in the data.
4. Half of the tours that are left are drawn at random. **This is an illustration, not a share of people who drive.**
5. A household has one car. Whoever leaves first takes it. It can leave again in the minute it comes back.

Every trip of the 15,574 resident records in Aargau has exactly one outcome, also the ones without a car.

## Where drives start

A point on a tertiary road, minor road or street, drawn by the number of buildings nearest to it. The point lies on the road itself. No connection to a building is drawn, so none can cross a river or a railway. A home belongs to the household and a workplace to the person, for the whole day.

## Two runs instead of a forecast

The second run has the same cars, routes and departures. At the ends of the three tubes of the Baregg tunnel, one car leaves every 90 seconds at most, in order of arrival.

- **Point queue.** Waiting cars take no room. The map shows their number, not a tailback, because its length is not modelled.
- **40 cars an hour is made up.** One record is one car here, so a real capacity would never be reached, and scaling it down would only look like evidence.
- Delay moves on: a car that waits reaches the next place later and is sorted there by its new time.
- **Nobody may be late.** The build stops if a car misses its planned arrival, because residents would then be in other places than the population says. 30 cars an hour would also pass; at 20, nine cars are late and the build refuses. Every drive keeps one minute to spare, because otherwise one car with a few seconds left was late at every limit tried, from 40 to 60.

## No colour for jams

Roads are coloured by the number of cars, in blue. A busy road can flow freely. In the first run nobody ever waits for another car, and the view is named "Free flow". Railways are drawn faintly in this view, because red lines between the roads looked like jams.

## Alternatives

- **Leave later to arrive on time.** Would move departures away from the plan and from the arcs of the flows.
- **More cars by using weights.** 50 cars on the same route at the same second say nothing more than one.
- **Counters instead of routes in the files.** Smaller, but then neither a car nor any other window than the chosen one could be shown.
