#!/usr/bin/env python3
"""Collect a stratified sample of FPL squads after a gameweek deadline."""

import concurrent.futures
import datetime as dt
import email.utils
import json
import os
from pathlib import Path
import random
import tempfile
import threading
import time
import urllib.error
import urllib.request
from collections import Counter


BASE = "https://fantasy.premierleague.com/api/"
LIMITS = (10_000, 100_000, 500_000, 1_000_000, 2_000_000)
KEYS = ("top_10k", "top_100k", "top_500k", "top_1m", "top_2m")
SAMPLE_SIZE = 1000
PAGE_SIZE = 50
OUTPUT = Path("public/ownership")
RNG = random.SystemRandom()


class Client:
    def __init__(self):
        self.lock = threading.Lock()
        self.next_request = 0.0
        self.interval = 0.50

    def wait(self):
        with self.lock:
            now = time.monotonic()
            when = max(now, self.next_request)
            self.next_request = when + self.interval
        time.sleep(max(0, when - now))

    def slow_down(self, seconds):
        with self.lock:
            self.interval = min(2.0, self.interval * 1.5)
            self.next_request = max(self.next_request, time.monotonic() + seconds)

    def get(self, path):
        request = urllib.request.Request(
            BASE + path,
            headers={"Accept": "application/json", "User-Agent": "PlanFPLTeam ownership collector"},
        )
        for attempt in range(5):
            self.wait()
            try:
                with urllib.request.urlopen(request, timeout=30) as response:
                    return json.load(response)
            except urllib.error.HTTPError as error:
                if error.code not in (429, 500, 502, 503, 504) or attempt == 4:
                    raise RuntimeError(f"FPL request failed: {path} (HTTP {error.code})") from error
                retry_after = error.headers.get("Retry-After")
                delay = 2 ** (attempt + 1)
                if retry_after:
                    try:
                        retry_seconds = float(retry_after)
                    except ValueError:
                        try:
                            retry_time = email.utils.parsedate_to_datetime(retry_after)
                            retry_seconds = (retry_time - dt.datetime.now(dt.timezone.utc)).total_seconds()
                        except (TypeError, ValueError, OverflowError):
                            print("Invalid Retry-After header; using exponential backoff.", flush=True)
                            retry_seconds = 0
                    if retry_seconds > 300:
                        raise RuntimeError("FPL requested a retry delay over 5 minutes; retry on the next run") from error
                    delay = max(delay, retry_seconds)
                self.slow_down(delay)
                print(f"FPL HTTP {error.code}; retrying in at least {delay:.1f}s", flush=True)
            except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as error:
                if attempt == 4:
                    raise RuntimeError(f"FPL request failed: {path}") from error
                delay = 2 ** (attempt + 1)
                self.slow_down(delay)
                print(f"FPL request error; retrying in at least {delay}s: {error}", flush=True)
        raise RuntimeError(f"FPL request failed: {path}")


def deadline(event):
    return dt.datetime.fromisoformat(event["deadline_time"].replace("Z", "+00:00"))


def latest_event(bootstrap):
    now = dt.datetime.now(dt.timezone.utc)
    past = [event for event in bootstrap["events"] if deadline(event) <= now]
    return max(past, key=deadline) if past else None


def read_page(client, number):
    data = client.get(f"leagues-classic/314/standings/?page_standings={number}")
    if data["league"]["id"] != 314 or data["standings"]["page"] != number:
        raise ValueError(f"Unexpected standings response for page {number}")
    rows = data["standings"]["results"]
    if not rows or len(rows) > PAGE_SIZE:
        raise ValueError(f"Unexpected standings page size for page {number}")
    for offset, row in enumerate(rows):
        position = (number - 1) * PAGE_SIZE + offset + 1
        if row.get("rank_sort") != position or not isinstance(row.get("rank"), int) or row["rank"] < 1:
            raise ValueError(f"Unexpected standings rank on page {number}; ranks may not be ready")
        if not isinstance(row.get("entry"), int) or row["entry"] <= 0:
            raise ValueError(f"Invalid manager ID on standings page {number}")
    if any(rows[index]["rank"] > rows[index + 1]["rank"] for index in range(len(rows) - 1)):
        raise ValueError(f"Standings are not ordered by rank on page {number}")
    return rows


def find_boundaries(client, total_players):
    cache = {}

    def get_rank(position):
        number, offset = divmod(position - 1, PAGE_SIZE)
        number += 1
        if number not in cache:
            cache[number] = read_page(client, number)
        rows = cache[number]
        if offset >= len(rows):
            raise ValueError("Standings contain fewer ranked managers than expected")
        return rows[offset]["rank"]

    boundaries = [0]
    for limit in LIMITS:
        low, high = boundaries[-1], total_players + 1
        while low + 1 < high:
            mid = (low + high) // 2
            if get_rank(mid) <= limit:
                low = mid
            else:
                high = mid
        boundaries.append(low)
    return boundaries


def parallel_map(function, items):
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as executor:
        futures = [executor.submit(function, item) for item in items]
        try:
            return [future.result() for future in futures]
        except Exception:
            for future in futures:
                future.cancel()
            raise


def read_picks(client, entry, event_id, valid_players):
    data = client.get(f"entry/{entry}/event/{event_id}/picks/")
    picks = data["picks"]
    ids = [pick["element"] for pick in picks]
    if len(ids) != 15 or len(set(ids)) != 15 or not set(ids) <= valid_players:
        raise ValueError("A sampled squad did not contain 15 distinct known players")
    return ids


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as handle:
        temporary = handle.name
        try:
            json.dump(data, handle, separators=(",", ":"), sort_keys=True)
            handle.write("\n")
        except Exception:
            os.unlink(temporary)
            raise
    try:
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main():
    client = Client()
    bootstrap = client.get("bootstrap-static/")
    event = latest_event(bootstrap)
    if event is None:
        print("No gameweek deadline has passed; nothing to collect.")
        return
    first_event = next(item for item in bootstrap["events"] if item["id"] == 1)
    season = deadline(first_event).year
    gameweek = event["id"]
    snapshot = OUTPUT / str(season) / f"gw-{gameweek:02d}.json"
    if snapshot.exists():
        print(f"GW{gameweek} snapshot already exists; leaving it unchanged.")
        return

    player_ids = {item["id"] for item in bootstrap["elements"]}
    total_players = bootstrap["total_players"]
    if not player_ids or not isinstance(total_players, int) or total_players < 2_000_000:
        raise ValueError("The FPL player list or manager population is not ready")

    print(f"Collecting GW{gameweek} ranks after the deadline.", flush=True)
    boundaries = find_boundaries(client, total_players)
    sizes = [boundaries[i + 1] - boundaries[i] for i in range(len(LIMITS))]
    if any(size < SAMPLE_SIZE for size in sizes):
        raise ValueError(f"At least one rank band has fewer than {SAMPLE_SIZE} managers: {sizes}")
    print(f"Rank-band populations, including ties: {sizes}", flush=True)

    positions = [
        RNG.sample(range(boundaries[i] + 1, boundaries[i + 1] + 1), SAMPLE_SIZE)
        for i in range(len(LIMITS))
    ]
    page_numbers = sorted({(position - 1) // PAGE_SIZE + 1 for band in positions for position in band})
    print(f"Reading {len(page_numbers)} standings pages.", flush=True)
    pages = dict(zip(page_numbers, parallel_map(lambda number: read_page(client, number), page_numbers)))

    entries = []
    seen = set()
    for band_index, band in enumerate(positions):
        minimum = 1 if band_index == 0 else LIMITS[band_index - 1] + 1
        maximum = LIMITS[band_index]
        for position in band:
            number, offset = divmod(position - 1, PAGE_SIZE)
            rows = pages[number + 1]
            if offset >= len(rows):
                raise ValueError("Standings changed during sampling")
            row = rows[offset]
            if not minimum <= row["rank"] <= maximum or row["entry"] in seen:
                raise ValueError("Standings changed during sampling or contain duplicate managers")
            seen.add(row["entry"])
            entries.append((band_index, row["entry"]))
    print(f"Reading {len(entries)} unique 15-player squads.", flush=True)
    squads = parallel_map(lambda item: read_picks(client, item[1], gameweek, player_ids), entries)
    counts = [Counter() for _ in LIMITS]
    for (band_index, _), squad in zip(entries, squads):
        counts[band_index].update(squad)

    print("Checking sampled standings pages for changes.", flush=True)
    checked = parallel_map(lambda number: read_page(client, number), page_numbers)
    for number, rows in zip(page_numbers, checked):
        before = [(row["entry"], row["rank"], row["rank_sort"]) for row in pages[number]]
        after = [(row["entry"], row["rank"], row["rank_sort"]) for row in rows]
        if before != after:
            before_ranks = {entry: rank for entry, rank, _ in before}
            after_ranks = {entry: rank for entry, rank, _ in after}
            common = before_ranks.keys() & after_ranks.keys()
            print(
                f"Page {number}: "
                f"{len(before_ranks.keys() - after_ranks.keys())} managers left, "
                f"{len(after_ranks.keys() - before_ranks.keys())} entered, "
                f"{sum(before_ranks[e] != after_ranks[e] for e in common)} changed rank.",
                flush=True,
            )
            raise ValueError("Standings changed during collection; retry when ranks are stable")
    if find_boundaries(client, total_players) != boundaries:
        raise ValueError("Rank-band boundaries changed during collection")
    current = latest_event(client.get("bootstrap-static/"))
    if current is None or current["id"] != gameweek:
        raise ValueError("Another gameweek deadline passed during collection")

    players = {}
    for player_id in sorted(player_ids):
        values = {}
        weighted_owners = 0
        population = 0
        for index, key in enumerate(KEYS):
            weighted_owners += counts[index][player_id] * sizes[index]
            population += sizes[index]
            values[key] = round(100 * weighted_owners / (SAMPLE_SIZE * population), 4)
        players[str(player_id)] = values
    result = {
        "season": season,
        "gameweek": gameweek,
        "collected_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "sample_per_band": SAMPLE_SIZE,
        "band_populations": sizes,
        "players": players,
    }
    write_json(snapshot, result)
    write_json(OUTPUT / "latest.json", result)
    print(f"Saved GW{gameweek} ownership snapshot and latest data.", flush=True)


if __name__ == "__main__":
    main()
