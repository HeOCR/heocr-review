-- Pick-one: find a line across rounds without a table scan (the importer skips lines already live in another round).
CREATE INDEX pick_items_line ON pick_items(line_id);
