"""Command line entry point."""

import argparse
import datetime as dt
import sys

from atlas_geo import build, fixture, snapshots, sources
from atlas_geo.report import ValidationError


def main() -> None:
    parser = argparse.ArgumentParser(prog="atlas-geo", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("fetch", help="download and verify all pinned sources")
    run = commands.add_parser("build", help="build the web artifacts")
    run.add_argument("--fixture", action="store_true", help="build offline from data/fixtures")
    run.add_argument("--emissions", action="store_true", help="rebuild only the emission factors")
    check = commands.add_parser("verify", help="check published artifacts against their catalog")
    check.add_argument("--fixture", action="store_true")
    commands.add_parser("make-fixture", help="cut data/fixtures from the full sources")
    cut = commands.add_parser(
        "snapshot-statistics", help="cut the vendored statistics again from the official tables"
    )
    cut.add_argument("table", nargs="*", help="file names; all tables without any")
    commands.add_parser(
        "population-sensitivity", help="repeat the population model with other seeds and numbers"
    )
    pin = commands.add_parser("repin", help="accept the current edition of a rolling source")
    pin.add_argument("source")
    pin.add_argument("--version", required=True, help="edition date, YYYY-MM-DD")
    args = parser.parse_args()

    try:
        _dispatch(args)
    except (sources.SourceError, ValidationError) as error:
        sys.exit(f"error: {error}")


def _dispatch(args: argparse.Namespace) -> None:
    match args.command:
        case "fetch":
            for source in sources.load_manifest().values():
                print(f"{source.id}: {sources.open_member(source)}")
        case "build":
            profile = build.FIXTURE if args.fixture else build.FULL
            catalog = build.run_emissions(profile) if args.emissions else build.run(profile)
            for artifact in catalog.artifacts:
                print(f"{artifact.path:<20} {artifact.size_bytes / 1e6:8.2f} MB")
            print(f"wrote {profile.output}")
        case "verify":
            profile = build.FIXTURE if args.fixture else build.FULL
            catalog = build.verify(profile.output)
            print(f"{len(catalog.artifacts)} artifacts match {profile.output / 'catalog.json'}")
        case "make-fixture":
            fixture.make()
        case "population-sensitivity":
            build.population_sensitivity()
        case "snapshot-statistics":
            snapshots.make(args.table)
        case "repin":
            today = dt.datetime.now(dt.UTC).date().isoformat()
            source = sources.repin(args.source, args.version, today)
            print(f"{source.id} is now pinned to {source.version} ({source.sha256[:12]})")
