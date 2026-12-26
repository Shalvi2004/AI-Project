export const up = (pgm) => {
  pgm.createTable("moderation_events", {
    id: { type: "bigserial", primaryKey: true },
    user_id: {
      type: "uuid",
      notNull: true,
      references: '"users"',
      onDelete: "CASCADE",
    },
    decision: { type: "text", notNull: true },
    layer: { type: "text", notNull: true },
    provider: { type: "text", notNull: true },
    preview: { type: "varchar(80)", notNull: true },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });
  pgm.addConstraint("moderation_events", "moderation_events_decision_check", {
    check: "decision IN ('allowed', 'blocked')",
  });
  pgm.addConstraint("moderation_events", "moderation_events_layer_check", {
    check: "layer IN ('keyword', 'llm', 'heuristic')",
  });
  pgm.createIndex("moderation_events", ["user_id", "created_at"]);

  pgm.createTable("chat_user_mutes", {
    user_id: {
      type: "uuid",
      primaryKey: true,
      references: '"users"',
      onDelete: "CASCADE",
    },
    muted_until: { type: "timestamptz", notNull: true },
  });
};

export const down = (pgm) => {
  pgm.dropTable("chat_user_mutes");
  pgm.dropTable("moderation_events");
};
