export const up = (pgm) => {
  pgm.sql(`
    DO $migration$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'innings_summaries'::regclass
          AND contype IN ('p', 'u')
          AND conkey = ARRAY[
            (
              SELECT attnum
              FROM pg_attribute
              WHERE attrelid = 'innings_summaries'::regclass
                AND attname = 'match_id'
            ),
            (
              SELECT attnum
              FROM pg_attribute
              WHERE attrelid = 'innings_summaries'::regclass
                AND attname = 'innings'
            )
          ]::smallint[]
      ) THEN
        ALTER TABLE innings_summaries
        ADD CONSTRAINT innings_summaries_match_innings_unique
        UNIQUE (match_id, innings);
      END IF;
    END
    $migration$;
  `);
};

export const down = (pgm) => {
  pgm.dropConstraint(
    "innings_summaries",
    "innings_summaries_match_innings_unique",
    { ifExists: true },
  );
};
