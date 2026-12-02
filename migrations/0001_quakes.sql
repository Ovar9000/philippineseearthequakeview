-- Earthquake catalogue for the Philippine Earthquake Atlas (Cloudflare D1 / SQLite).
--
-- One real earthquake is often reported by several agencies. We keep ONE row per
-- earthquake in `quakes`, and remember every agency record we've linked to it in
-- `quake_sources`. That makes imports idempotent: seeing the same record again
-- updates the earthquake instead of creating a duplicate.

CREATE TABLE quakes (
	-- Canonical id: the source key of the first record we saw, e.g. 'usgs:us7000abcd'.
	id TEXT PRIMARY KEY,
	-- Origin time, epoch milliseconds UTC.
	time INTEGER NOT NULL,
	lat REAL NOT NULL,
	lon REAL NOT NULL,
	-- Depth below sea level, km.
	depth REAL NOT NULL,
	mag REAL NOT NULL,
	mag_type TEXT NOT NULL DEFAULT '',
	region TEXT NOT NULL DEFAULT '',
	-- Agency that authored the solution shown, e.g. 'PIVS' (PHIVOLCS) or 'us' (USGS).
	author TEXT NOT NULL DEFAULT '',
	-- Source key of the record whose values are shown, e.g. 'emsc:20261201_0000293'.
	source TEXT NOT NULL,
	-- Preference of that record: lower wins (0 = PHIVOLCS, 1 = USGS, 2 = other agencies).
	rank INTEGER NOT NULL,
	-- When the source last revised the shown record, epoch ms.
	updated INTEGER NOT NULL
);

-- Every query filters or sorts by time.
CREATE INDEX quakes_time ON quakes (time);

CREATE TABLE quake_sources (
	-- 'emsc:<unid>' or 'usgs:<id>'
	source_key TEXT PRIMARY KEY,
	quake_id TEXT NOT NULL REFERENCES quakes (id) ON DELETE CASCADE
);

CREATE INDEX quake_sources_quake ON quake_sources (quake_id);

-- Small key/value store for the scheduled job, e.g. how far it has read.
CREATE TABLE ingest_state (
	name TEXT PRIMARY KEY,
	value TEXT NOT NULL
);
