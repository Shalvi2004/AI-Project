export const up = (pgm) => {
  pgm.createTable("users", {
    id: {
      type: "uuid",
      primaryKey: true,
      default: pgm.func("gen_random_uuid()"),
    },
    email: { type: "varchar(254)", notNull: true, unique: true },
    password_hash: { type: "text", notNull: true },
    name: { type: "varchar(100)", notNull: true },
    role: { type: "varchar(20)", notNull: true, default: "fan" },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });
  pgm.addConstraint("users", "users_role_check", {
    check: "role IN ('fan', 'admin')",
  });

  pgm.createTable("matches", {
    id: { type: "text", primaryKey: true },
    home_team: { type: "varchar(100)", notNull: true },
    away_team: { type: "varchar(100)", notNull: true },
    format: { type: "varchar(30)", notNull: true },
    status: { type: "varchar(20)", notNull: true, default: "scheduled" },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
    updated_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });

  pgm.createTable("balls", {
    id: {
      type: "uuid",
      primaryKey: true,
      default: pgm.func("gen_random_uuid()"),
    },
    match_id: {
      type: "text",
      notNull: true,
      references: '"matches"',
      onDelete: "CASCADE",
    },
    seq: { type: "integer", notNull: true },
    innings: { type: "smallint", notNull: true },
    over: { type: "integer", notNull: true },
    ball_in_over: { type: "smallint", notNull: true },
    batter: { type: "varchar(100)", notNull: true },
    bowler: { type: "varchar(100)", notNull: true },
    runs_bat: { type: "smallint", notNull: true, default: 0 },
    extra_type: { type: "varchar(20)" },
    extra_runs: { type: "smallint", notNull: true, default: 0 },
    is_legal: { type: "boolean", notNull: true, default: true },
    wicket_type: { type: "varchar(30)" },
    player_out: { type: "varchar(100)" },
    commentary: { type: "text" },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });
  pgm.addConstraint("balls", "balls_match_seq_unique", {
    unique: ["match_id", "seq"],
  });
  pgm.addConstraint("balls", "balls_positive_values_check", {
    check:
      "seq > 0 AND innings > 0 AND over >= 0 AND ball_in_over > 0 AND runs_bat >= 0 AND extra_runs >= 0",
  });

  pgm.createTable("predictions", {
    id: {
      type: "uuid",
      primaryKey: true,
      default: pgm.func("gen_random_uuid()"),
    },
    user_id: {
      type: "uuid",
      notNull: true,
      references: '"users"',
      onDelete: "CASCADE",
    },
    match_id: {
      type: "text",
      notNull: true,
      references: '"matches"',
      onDelete: "CASCADE",
    },
    innings: { type: "smallint", notNull: true },
    over: { type: "integer", notNull: true },
    bucket: { type: "varchar(10)", notNull: true },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });
  pgm.addConstraint("predictions", "predictions_user_match_over_unique", {
    unique: ["user_id", "match_id", "innings", "over"],
  });
  pgm.addConstraint("predictions", "predictions_bucket_check", {
    check: "bucket IN ('0-5', '6-10', '11+')",
  });

  pgm.createTable("prediction_scores", {
    id: {
      type: "uuid",
      primaryKey: true,
      default: pgm.func("gen_random_uuid()"),
    },
    prediction_id: {
      type: "uuid",
      notNull: true,
      unique: true,
      references: '"predictions"',
      onDelete: "CASCADE",
    },
    points: { type: "integer", notNull: true, default: 0 },
    scored_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });

  pgm.createTable("chat_messages", {
    id: {
      type: "uuid",
      primaryKey: true,
      default: pgm.func("gen_random_uuid()"),
    },
    match_id: {
      type: "text",
      notNull: true,
      references: '"matches"',
      onDelete: "CASCADE",
    },
    user_id: {
      type: "uuid",
      notNull: true,
      references: '"users"',
      onDelete: "CASCADE",
    },
    text: { type: "varchar(1000)", notNull: true },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });

  pgm.createTable(
    "innings_summaries",
    {
      match_id: {
        type: "text",
        notNull: true,
        references: '"matches"',
        onDelete: "CASCADE",
      },
      innings: { type: "smallint", notNull: true },
      runs: { type: "integer", notNull: true, default: 0 },
      wickets: { type: "smallint", notNull: true, default: 0 },
      legal_balls: { type: "integer", notNull: true, default: 0 },
      updated_at: {
        type: "timestamptz",
        notNull: true,
        default: pgm.func("now()"),
      },
    },
    { primaryKey: ["match_id", "innings"] },
  );
};

export const down = (pgm) => {
  pgm.dropTable("innings_summaries");
  pgm.dropTable("chat_messages");
  pgm.dropTable("prediction_scores");
  pgm.dropTable("predictions");
  pgm.dropTable("balls");
  pgm.dropTable("matches");
  pgm.dropTable("users");
};
