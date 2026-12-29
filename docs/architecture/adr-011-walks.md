# ADR 11: Walks are trips of the population

**Status:** accepted for 0.3.0

## A walk adds a way, nothing else

The population already makes 216,810 trips that stay inside one commune. A walk is one of them, with the same number, departure and arrival. `walks-*.bin` holds only the outcome and the way.

- Nobody is counted twice, because nobody is added. `population.bin` is byte for byte the file it was before.
- Moving a departure to suit a way would have to change the plan, the counts and the flows as well. So the way has to fit the time, not the other way round.

## Which trips are walks

1. Every household, workplace and school gets one junction, every errand and outing its own. They are drawn once, with keyed random numbers.
2. The preferred way between two junctions is searched: the shortest, but with a preference for small streets.
3. If its real distance fits the planned minutes at 0.82 to 1.60 m/s, the trip is a walk. Otherwise it stays without a route, with the reason: too far, too short, or no suitable place.

The limits are two standard deviations below and one above the mean of 1.34 m/s in [Weidmann (1993)](https://www.research-collection.ethz.ch/entities/publication/5487ce3c-2ef3-40fd-a96f-dc1899576d75).

**This is not a choice of transport.** Drawing again until a way fits would turn nearly every local trip into a walk and claim that everybody walks. Drawing once keeps the distances of the population model, in which many local trips are too long to walk. The price is a small cohort: 2,826 of 25,919 local trips in the four communes. It must not be read as a share of walking.

## Places are junctions

Junctions of the connected network, in built-up areas, with at least five ordinary buildings within 100 m. The chance grows with the number of buildings. Schools use the nearest junction of a school ground of the right level. A junction is public ground, belongs to nobody and is no address.

## The network

- Lines meet only where the source gives them a common end. Lines that cross do not, bridge or not. Loose ends are never joined.
- All ends that share a place also share their height. In this edition the largest gap is 0.0 m. The build stops above 0.5 m.
- Left out: motorways and their ramps, road tunnels, military and closed roads, fords, mountain and alpine trails, routes without a visible path, and everything whose access is not recorded.
- Bans for vehicles do not apply to people on foot. One-way streets do not either.
- The source links parallel axes with short virtual connectors. They are used. They make up 0.1 to 0.4% of the length walked, and none is longer than 21 m.
- A metre along a road over 6.2 m, a through road or a link road costs 1.3 times as much, because the source does not record pavements.

At least 97% of the built-up junctions of a commune must be connected. That limit was set before the first run.

## Search

Dijkstra with a limit, compiled with Numba like the search for buses, so no routing library was added. The way there and back is searched once. Of two ways with the same cost, the first in the order of the source ids is taken. A second solver in the tests has to agree on random networks.

## Alternatives

- **Routes in the browser:** would need the whole network of a city there. The published ways of Zürich take 0.4 MB, its network has 48,844 lines.
- **Extra pedestrians for a livelier map:** would be a second population that no count includes.
- **All communes:** the method allows it. It needs a look at the communes that fail the gate, and 2,110 files.
