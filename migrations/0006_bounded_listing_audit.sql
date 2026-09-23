-- Distinguish pages fetched from pages reported by the official source. A
-- successful bounded crawl may be intentionally partial to stay inside the
-- Workers CPU budget; partial runs must never drive disappearance inference.
ALTER TABLE crawler_runs ADD COLUMN source_page_count INTEGER
  CHECK (source_page_count IS NULL OR source_page_count >= 0);

ALTER TABLE crawler_runs ADD COLUMN listing_complete INTEGER
  CHECK (listing_complete IS NULL OR listing_complete IN (0, 1));

UPDATE crawler_runs
SET source_page_count = page_count,
    listing_complete = CASE WHEN success = 1 THEN 1 ELSE NULL END;
