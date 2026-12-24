const baseUrl = process.env.BASE_URL ?? "http://localhost:3000";
const requests = Number(process.env.REQUESTS ?? 100);

if (!Number.isInteger(requests) || requests < 1) {
  throw new Error("REQUESTS must be a positive integer");
}

const startedAt = performance.now();
const results = await Promise.all(
  Array.from({ length: requests }, async () => {
    const response = await fetch(`${baseUrl}/api/health`);
    if (!response.ok) {
      throw new Error(`Health request failed with status ${response.status}`);
    }
    const body = await response.json();
    if (body.status !== "ok") {
      throw new Error("Health endpoint returned an unexpected response");
    }
  }),
);
const durationMs = performance.now() - startedAt;

console.log(
  `${results.length} health requests completed in ${durationMs.toFixed(0)} ms (${(
    results.length /
    (durationMs / 1000)
  ).toFixed(1)} requests/s)`,
);
