export const up = (pgm) => {
  pgm.sql(`
    INSERT INTO matches (id, home_team, away_team, format, status)
    VALUES ('demo', 'Harbour Hawks', 'Mountain Lions', 'T20', 'live')
    ON CONFLICT (id) DO NOTHING
  `);

  pgm.createTable("match_simulations", {
    match_id: {
      type: "text",
      primaryKey: true,
      references: '"matches"',
      onDelete: "CASCADE",
    },
    is_running: { type: "boolean", notNull: true, default: true },
    interval_ms: { type: "integer", notNull: true, default: 3000 },
    cycle_start_seq: { type: "integer", notNull: true, default: 1 },
    updated_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });
  pgm.addConstraint("match_simulations", "match_simulations_interval_check", {
    check: "interval_ms BETWEEN 250 AND 60000",
  });
  pgm.addConstraint(
    "match_simulations",
    "match_simulations_cycle_start_seq_check",
    { check: "cycle_start_seq > 0" },
  );
};

export const down = (pgm) => {
  pgm.dropTable("match_simulations");
};
