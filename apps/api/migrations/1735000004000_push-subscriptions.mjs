export const up = (pgm) => {
  pgm.createTable("push_subscriptions", {
    id: {
      type: "uuid",
      primaryKey: true,
      default: pgm.func("gen_random_uuid()"),
    },
    user_id: {
      type: "uuid",
      references: '"users"',
      onDelete: "SET NULL",
    },
    match_id: {
      type: "text",
      notNull: true,
      references: '"matches"',
      onDelete: "CASCADE",
    },
    endpoint: { type: "text", notNull: true, unique: true },
    p256dh: { type: "text", notNull: true },
    auth: { type: "text", notNull: true },
    user_agent: { type: "text" },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("now()"),
    },
  });
  pgm.createIndex("push_subscriptions", "match_id");
};

export const down = (pgm) => {
  pgm.dropTable("push_subscriptions");
};
