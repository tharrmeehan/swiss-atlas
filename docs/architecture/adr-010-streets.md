# ADR 10: Streets and paths for the whole country

**Status:** accepted for 0.3.0

## Source

swissTLM3D, which the pipeline already used for buses. It covers the country evenly, stores every junction as a shared line end with height, and may be [redistributed](../data-sources.md) when the source is named.

**OpenStreetMap** knows more: pavements, crossings, short ways between houses. We did not take it. Its share-alike licence (ODbL) would extend to the derived network and walks, and a second street network would lie beside the first one, metres apart, while buses follow the first. Reconsider if pavements or wheelchair access become a goal. Simulated cars use it since 0.4.0, in files of their own, see [ADR 13](adr-013-road-network.md).

## One archive, read in parts

All 258,383 km fit in one PMTiles file of 56 MB with three zoom levels:

| Zoom | Shown |
|---|---|
| below 11 | Generalised roads of swissTLMRegio, as before |
| 11 | Motorways, roads over 6.2 m, through and link roads |
| 12 | All other streets |
| 13 and closer | Tracks and footpaths. Closer views enlarge these tiles, which are exact to about half a metre |

The generalised roads stop where the detailed ones begin. The two never show at once.

- **One zoom level more** gives 66 MB before highlighting is possible, for detail nobody sees.
- **Splitting by region** would add files and logic. The browser reads only the byte ranges it needs anyway.
- **GitHub** refuses files over 100 MB and warns above 50 MB. A further attribute or zoom level has to be weighed against that.

## What a line says

Pieces between two junctions are joined when class, importance, structure, surface, name and road number agree. Without that, the map would have 2.1 million features instead of 1.3 million.

Lines have a number instead of an id. It is good for highlighting a selected street in one session, not for links, so links leave streets out.
