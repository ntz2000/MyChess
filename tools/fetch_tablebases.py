"""Download the Syzygy WDL files needed for development verification."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import urlretrieve

BASE = "https://tablebase.lichess.ovh/tables/standard/3-4-5-wdl"
MATERIAL = (
    "KBBvK", "KBNvK", "KPPvK", "KPPvKP", "KPvK", "KPvKP",
    "KQBvKR", "KQNvKR", "KQRvK", "KQRvKR", "KQvK", "KQvKP",
    "KQvKQ", "KQvKR", "KRBvK", "KRBvKR", "KRNvK", "KRNvKR",
    "KRPvK", "KRPvKB", "KRPvKN", "KRPvKQ", "KRPvKR", "KRRvK",
    "KRRvKQ", "KRRvKR", "KRvK", "KRvKP", "KRvKR",
)


def fetch(directory, name):
    target = directory / (name + ".rtbw")
    # Syzygy table sizes must be 16 modulo 64.
    if target.is_file() and target.stat().st_size % 64 == 16:
        return
    temporary = target.with_suffix(".part")
    urlretrieve(f"{BASE}/{target.name}", temporary)
    if temporary.stat().st_size % 64 != 16:
        raise ValueError(f"Incomplete table: {target.name}")
    temporary.replace(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    args.directory.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(lambda name: fetch(args.directory, name), MATERIAL))
    print(f"{len(MATERIAL)} WDL tables in {args.directory}")


if __name__ == "__main__":
    main()
