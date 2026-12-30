# ADR 15: Every car of the country

**Status:** accepted for 0.5.0. Replaces the choice of drivers, the queue and the files of [ADR 14](adr-014-drives.md). Tours, places and the plan of the day stay as decided there. The network is the one of [ADR 13](adr-013-road-network.md), now for all of Switzerland.

## One is one

One resident of the model is one resident, and one car is one car. Weights are gone from everything that moves on roads. Only then does the capacity of a road mean anything: a real limit is reached by a real number of cars.

The browser cannot hold nine million people. `population.bin` therefore keeps a sample of one household in fifty, which stands for the others with a weight and gives the totals and colours of the map. The sampled people are people of the model with the same day. Anybody else is read from `people.bin`, one commune at a time.

## Who drives

1. Private cars registered in a commune are spread over its households.
2. A tour is driven as a whole or not at all, and only if a car of the household is at home.
3. How likely that is depends on purpose, age, region, kind of commune and distance. The mobility survey publishes each of these on its own, never combined, so all of them are fitted at once.
4. The build stops if a group with at least 20,000 drives is more than 5% away from the survey.

**The fit.** Every margin is corrected after each round. With the whole correction for each of the four, an error they share is corrected four times and the fit can swing for good. The first rounds make the whole correction and the last ones a quarter of it, which is the stable size.

## Jams

At the end of a road, cars leave one after the other, at most as many as its lanes let through. Where there is a signal, it decides; elsewhere the kind of road does.

- **Point queue.** Waiting cars take no room, so a jam does not block the roads behind it. Real jams do.
- **People get used to it.** The day is repeated. Drivers in a jam look for a quicker way at their time of day, and after some days everybody decides again whether to take the car. Where jams cost much time fewer people drive, and more do elsewhere, because the totals of the survey still hold.
- **Averages are published, not single waits.** Every car waits as long as the average car at that road and time. A reader with the routes and the averages gets the same times to the millisecond, and the files stay small.
- **Being late is allowed.** Nobody leaves before the plan. Who arrives late shortens the stay, and the next drive starts when car and driver are back. The plan in `population.bin` does not change.

## Counts are a comparison, never a correction

The result is compared with the automatic counts of the Federal Roads Office. They include through traffic, vans and foreign cars, which the model does not have, so fewer cars than counted are expected on motorways. Nothing is tuned to them. Otherwise they could not say how good the model is.

## Files outside Git

Everything about cars and everybody's day lies in the folder `full`. It is too large for the repository and is made by `pnpm data:build`. A copy of the atlas without it works, and says that the cars are missing.

## Browser

The cars live in a worker. It moves all cars of an hour with the same whole-number arithmetic as the pipeline and sends the places in view about ten times a second. The graphics card moves them in between.

## Alternatives

- **A sample of cars with weights.** Smaller, but a queue of weighted cars moves in jumps, and a followed car would stand for fifty.
- **MATSim or SUMO.** Proven, but a second toolchain, and their events would be far larger than routes and averages.
- **Queues that take room.** More realistic, but a few wrong lanes or signals in the source can then block a whole city.
- **Scaling the demand to the counts.** Would hide what the model lacks.
