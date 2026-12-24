-- Version 2: news coverage and measured impact for each earthquake.
-- Both tables only add to the catalogue. Nothing in `quakes` changes.

-- Headlines about Philippine earthquakes, from the outlets in src/lib/news/outlets.ts.
-- We store the headline and link, never the story itself.
CREATE TABLE articles (
	-- The story's address, without tracking parameters.
	url TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	-- Outlet id, e.g. 'mindanews'.
	outlet TEXT NOT NULL,
	-- Publication time, epoch ms.
	published INTEGER NOT NULL,
	-- 'report' (of the quake itself), 'aftermath' (damage, relief) or 'general' (no match).
	kind TEXT NOT NULL,
	quake_id TEXT REFERENCES quakes (id) ON DELETE SET NULL
);
CREATE INDEX articles_published ON articles (published);
CREATE INDEX articles_quake ON articles (quake_id);

-- What people felt and what the shaking did, where an agency has measured it.
CREATE TABLE quake_impact (
	quake_id TEXT PRIMARY KEY REFERENCES quakes (id) ON DELETE CASCADE,
	-- "I felt it" reports sent to EMSC and to USGS.
	felt_emsc INTEGER,
	felt_usgs INTEGER,
	-- Strongest shaking on the Modified Mercalli scale: reported (cdi) and modelled (mmi).
	cdi REAL,
	mmi REAL,
	-- USGS PAGER estimate of losses: 'green', 'yellow', 'orange' or 'red'.
	alert TEXT,
	tsunami INTEGER NOT NULL DEFAULT 0
);

-- "Strongest quakes near this town" reads only the strong ones, not all 75,000. The index
-- holds just those, because D1 counts every index entry as a row written, and a full index
-- would push the split history import (see README) over the free plan's daily limit.
CREATE INDEX quakes_strong ON quakes (mag) WHERE mag >= 5.5;
