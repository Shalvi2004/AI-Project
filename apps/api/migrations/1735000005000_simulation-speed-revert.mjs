export const up = (pgm) => {
  pgm.addColumn("match_simulations", {
    speed_reverts_at: { type: "timestamptz" },
  });
  pgm.dropConstraint("match_simulations", "match_simulations_interval_check");
  pgm.sql(`
    UPDATE match_simulations
    SET interval_ms = LEAST(interval_ms, 3000),
        speed_reverts_at = NULL
  `);
  pgm.addConstraint("match_simulations", "match_simulations_interval_check", {
    check: "interval_ms BETWEEN 250 AND 3000",
  });
};

export const down = (pgm) => {
  pgm.dropConstraint("match_simulations", "match_simulations_interval_check");
  pgm.addConstraint("match_simulations", "match_simulations_interval_check", {
    check: "interval_ms BETWEEN 250 AND 60000",
  });
  pgm.dropColumn("match_simulations", "speed_reverts_at");
};
