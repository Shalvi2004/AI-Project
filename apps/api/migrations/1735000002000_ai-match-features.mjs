export const up = (pgm) => {
  pgm.addColumn("innings_summaries", {
    highlights: { type: "jsonb" },
  });
};

export const down = (pgm) => {
  pgm.dropColumn("innings_summaries", "highlights");
};
