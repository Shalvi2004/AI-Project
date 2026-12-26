import { randomUUID } from "node:crypto";
import WebSocket from "ws";

const usage = `Usage: npm run smoke -- --url <api-base-url> [--admin-email <email>] [--admin-password <password>]

Admin credentials may also be supplied through SMOKE_ADMIN_EMAIL and
SMOKE_ADMIN_PASSWORD.`;

const parseArgs = (args) => {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const name = args[index];
    if (name === "--help") {
      options.help = true;
      continue;
    }
    if (!["--url", "--admin-email", "--admin-password"].includes(name)) {
      throw new Error(`Unknown option: ${name}`);
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${name}`);
    }
    index += 1;
    if (name === "--url") options.url = value;
    else if (name === "--admin-email") options.adminEmail = value;
    else options.adminPassword = value;
  }
  return options;
};

const sleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

let failures = 0;

const check = async (name, run) => {
  try {
    const detail = await run();
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
    return detail;
  } catch (error) {
    failures += 1;
    console.error(
      `FAIL ${name} — ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
};

const requireStatus = (response, expected, description) => {
  assert(
    response.status === expected,
    `${description}: expected HTTP ${expected}, received ${response.status}${response.body?.error ? ` (${response.body.error})` : ""}`,
  );
  return response.body;
};

const requireObject = (value, description) => {
  assert(isRecord(value), `${description}: expected a JSON object`);
  return value;
};

const validateBalls = (balls, since, description) => {
  assert(Array.isArray(balls), `${description}: response is missing balls[]`);
  let previous = since;
  for (const ball of balls) {
    assert(
      isRecord(ball) && Number.isSafeInteger(ball.seq) && ball.seq > since,
      `${description}: invalid ball sequence`,
    );
    assert(
      ball.seq > previous,
      `${description}: ball sequence is not strictly ascending`,
    );
    previous = ball.seq;
  }
  return balls;
};

const readApiResponse = async (response) => {
  const text = await response.text();
  let body;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: response.status, body, headers: response.headers };
};

const run = async () => {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(
      `FAIL command line — ${error instanceof Error ? error.message : String(error)}`,
    );
    console.error(usage);
    process.exitCode = 1;
    return;
  }

  if (options.help) {
    console.log(usage);
    return;
  }

  const rawUrl = options.url;
  if (!rawUrl) {
    console.error("FAIL command line — --url is required");
    console.error(usage);
    process.exitCode = 1;
    return;
  }

  let apiBase;
  try {
    const parsedUrl = new URL(rawUrl);
    assert(
      parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:",
      "--url must use http:// or https://",
    );
    assert(
      parsedUrl.pathname === "/" &&
        !parsedUrl.search &&
        !parsedUrl.hash &&
        !parsedUrl.username &&
        !parsedUrl.password,
      "--url must be a base origin without credentials, path, query, or fragment",
    );
    apiBase = parsedUrl.origin;
  } catch (error) {
    console.error(
      `FAIL command line — ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
    return;
  }

  const adminEmail = options.adminEmail ?? process.env.SMOKE_ADMIN_EMAIL;
  const adminPassword =
    options.adminPassword ?? process.env.SMOKE_ADMIN_PASSWORD;
  if (Boolean(adminEmail) !== Boolean(adminPassword)) {
    console.error(
      "FAIL command line — provide both admin email and password, or neither",
    );
    process.exitCode = 1;
    return;
  }

  const apiRequest = async (path, { method = "GET", token, body } = {}) => {
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${apiBase}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    return readApiResponse(response);
  };

  const matchPath = "/api/matches/demo";
  const fanEmail = `smoke-${randomUUID()}@example.test`;
  const fanPassword = `Smoke-${randomUUID()}`;
  const fanName = `Smoke-${randomUUID().slice(0, 8)}`;
  let fanToken;

  await check("GET /api/health returns the health contract", async () => {
    const response = await apiRequest("/api/health");
    const body = requireStatus(response, 200, "Health check");
    assert(body?.status === "ok", 'health response must be { status: "ok" }');
  });

  await check("signup creates a fresh fan and returns token/user", async () => {
    const response = await apiRequest("/api/auth/signup", {
      method: "POST",
      body: { email: fanEmail, password: fanPassword, name: fanName },
    });
    const body = requireObject(
      requireStatus(response, 201, "Fan signup"),
      "Fan signup",
    );
    assert(
      typeof body.token === "string" && body.token,
      "signup token missing",
    );
    assert(
      isRecord(body.user) &&
        body.user.email === fanEmail &&
        body.user.role === "fan",
      "signup did not return the new fan user",
    );
    fanToken = body.token;
  });

  let loginToken;
  await check("login returns token/user for the fresh fan", async () => {
    const response = await apiRequest("/api/auth/login", {
      method: "POST",
      body: { email: fanEmail, password: fanPassword },
    });
    const body = requireObject(
      requireStatus(response, 200, "Fan login"),
      "Fan login",
    );
    assert(typeof body.token === "string" && body.token, "login token missing");
    assert(
      isRecord(body.user) &&
        body.user.email === fanEmail &&
        body.user.role === "fan",
      "login did not return the fan user",
    );
    loginToken = body.token;
  });

  const tokenForChecks = () => loginToken ?? fanToken;
  await check(
    "protected endpoint rejects a missing token with 401",
    async () => {
      const response = await apiRequest(`${matchPath}/predictions`);
      requireStatus(response, 401, "Missing-token request");
    },
  );

  await check("protected endpoint rejects a bad token with 401", async () => {
    const response = await apiRequest(`${matchPath}/predictions`, {
      token: "not.a.valid.token",
    });
    requireStatus(response, 401, "Bad-token request");
  });

  await check("fan is forbidden from controlling the simulator", async () => {
    const response = await apiRequest(`${matchPath}/simulate`, {
      method: "POST",
      token: tokenForChecks(),
      body: { action: "start" },
    });
    requireStatus(response, 403, "Fan simulator request");
  });

  if (adminEmail && adminPassword) {
    let adminToken;
    await check("admin login returns an admin token", async () => {
      const response = await apiRequest("/api/auth/login", {
        method: "POST",
        body: { email: adminEmail, password: adminPassword },
      });
      const body = requireObject(
        requireStatus(response, 200, "Admin login"),
        "Admin login",
      );
      assert(
        typeof body.token === "string" && body.token,
        "admin token missing",
      );
      assert(
        isRecord(body.user) && body.user.role === "admin",
        "configured account is not an admin",
      );
      adminToken = body.token;
    });

    await check(
      "admin passes auth/role checks without changing simulator state",
      async () => {
        const response = await apiRequest(`${matchPath}/simulate`, {
          method: "POST",
          token: adminToken,
          body: { action: "speed", intervalMs: 249 },
        });
        assert(
          response.status !== 401 && response.status !== 403,
          `admin was rejected with HTTP ${response.status}`,
        );
        requireStatus(response, 422, "Admin dry-run validation");
      },
    );
  } else {
    console.log("SKIP admin auth check — admin credentials were not supplied");
  }

  await check("GET /api/matches includes the demo match", async () => {
    const response = await apiRequest("/api/matches");
    const body = requireObject(
      requireStatus(response, 200, "Match list"),
      "Match list",
    );
    assert(
      Array.isArray(body.matches) &&
        body.matches.some((match) => match?.id === "demo"),
      "match list does not contain demo",
    );
  });

  let latestSeq = 0;
  await check(
    "ball history exposes valid increasing sequence numbers",
    async () => {
      const response = await apiRequest(`${matchPath}/balls?since=0`);
      const body = requireObject(
        requireStatus(response, 200, "Ball history"),
        "Ball history",
      );
      const balls = validateBalls(body.balls, 0, "Ball history");
      latestSeq = balls.at(-1)?.seq ?? 0;
      return `${balls.length} stored balls; latest seq ${latestSeq}`;
    },
  );

  const since10 = Math.max(0, latestSeq - 10);
  await check(
    "GET balls since latest-10 returns ascending { balls }",
    async () => {
      const response = await apiRequest(`${matchPath}/balls?since=${since10}`);
      const body = requireObject(
        requireStatus(response, 200, "Ball tail"),
        "Ball tail",
      );
      const tail = validateBalls(body.balls, since10, "Ball tail");
      return `${tail.length} balls after seq ${since10}`;
    },
  );

  await check(
    "WebSocket replays missed balls in order and receives a live ball",
    async () => {
      const since = Math.max(0, latestSeq - 5);
      const expectedResponse = await apiRequest(
        `${matchPath}/balls?since=${since}`,
      );
      const expectedBody = requireObject(
        requireStatus(expectedResponse, 200, "Expected replay snapshot"),
        "Expected replay snapshot",
      );
      const expected = validateBalls(
        expectedBody.balls,
        since,
        "Expected replay snapshot",
      ).map((ball) => ball.seq);
      assert(expected.length > 0, "no persisted balls are available to replay");

      const websocketProtocol = apiBase.startsWith("https:") ? "wss:" : "ws:";
      const websocketUrl = new URL("/ws", apiBase);
      websocketUrl.protocol = websocketProtocol;
      websocketUrl.searchParams.set("matchId", "demo");
      websocketUrl.searchParams.set("since", String(since));

      const outcome = await new Promise((resolve, reject) => {
        const socket = new WebSocket(websocketUrl);
        const replayed = [];
        let lastReplaySeq = since;
        let settled = false;
        const timeout = setTimeout(() => {
          finish(new Error("no live ball arrived within 10 seconds"));
        }, 10_000);

        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          if (socket.readyState === WebSocket.OPEN) socket.close();
          else if (socket.readyState === WebSocket.CONNECTING)
            socket.terminate();
          if (error) reject(error);
          else resolve(value);
        };

        socket.on("message", (data) => {
          let message;
          try {
            message = JSON.parse(data.toString());
          } catch {
            finish(new Error("WebSocket sent invalid JSON"));
            return;
          }
          if (message?.type !== "ball") return;
          if (!Number.isSafeInteger(message.seq) || message.seq <= 0) {
            finish(new Error("WebSocket ball has an invalid seq"));
            return;
          }
          if (message.replay === true) {
            if (message.seq <= lastReplaySeq) {
              finish(new Error("replayed balls are not strictly ascending"));
              return;
            }
            replayed.push(message.seq);
            lastReplaySeq = message.seq;
            return;
          }
          if (message.seq <= lastReplaySeq) {
            finish(new Error("live ball seq did not increase after replay"));
            return;
          }
          const expectedPrefix = replayed.slice(0, expected.length);
          if (
            expectedPrefix.length !== expected.length ||
            expectedPrefix.some((seq, index) => seq !== expected[index])
          ) {
            finish(
              new Error(
                `replay did not include the expected persisted sequence range (${expected.join(",")})`,
              ),
            );
            return;
          }
          finish(undefined, { replayed, liveSeq: message.seq });
        });
        socket.on("error", (error) => finish(error));
        socket.on("close", (code) => {
          if (!settled)
            finish(new Error(`WebSocket closed before live ball (${code})`));
        });
      });

      assert(outcome.replayed.length > 0, "no replay messages were received");
      return `${outcome.replayed.length} replayed in order; live seq ${outcome.liveSeq}`;
    },
  );

  await check(
    "scorecard is available for prediction and Ask checks",
    async () => {
      const response = await apiRequest(`${matchPath}/scorecard`);
      const body = requireObject(
        requireStatus(response, 200, "Scorecard"),
        "Scorecard",
      );
      assert(Array.isArray(body.innings), "scorecard is missing innings[]");
    },
  );

  const nextPredictionTarget = async () => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const response = await apiRequest(`${matchPath}/scorecard`);
      const body = requireObject(
        requireStatus(response, 200, "Prediction scorecard"),
        "Prediction scorecard",
      );
      assert(Array.isArray(body.innings), "scorecard is missing innings[]");
      const current = body.innings.at(-1);
      if (!current) return { innings: 1, over: 0 };
      if (current.innings_over && current.innings === 1) {
        return { innings: 2, over: 0 };
      }
      if (current.innings_over && current.innings === 2) {
        await sleep(250);
        continue;
      }
      assert(
        Number.isSafeInteger(current.innings) &&
          Number.isSafeInteger(current.legal_balls),
        "scorecard has invalid innings/ball counts",
      );
      return {
        innings: current.innings,
        over: Math.floor(current.legal_balls / 6) + 1,
      };
    }
    throw new Error("could not find the next available over");
  };

  const predictionTarget = await check(
    "find the next prediction over",
    async () => {
      const target = await nextPredictionTarget();
      return `innings ${target.innings}, over ${target.over}`;
    },
  );

  await check("invalid prediction bucket is rejected", async () => {
    assert(predictionTarget, "next prediction over is unavailable");
    const target = await nextPredictionTarget();
    const response = await apiRequest(`${matchPath}/predictions`, {
      method: "POST",
      token: tokenForChecks(),
      body: { ...target, bucket: "invalid" },
    });
    requireStatus(response, 400, "Invalid prediction bucket");
  });

  await check(
    "valid prediction is accepted once and duplicate returns 409",
    async () => {
      let accepted;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const target = await nextPredictionTarget();
        const response = await apiRequest(`${matchPath}/predictions`, {
          method: "POST",
          token: tokenForChecks(),
          body: { ...target, bucket: "6-10" },
        });
        if (response.status === 201) {
          accepted = { target, body: response.body };
          break;
        }
        if (response.status !== 409) {
          requireStatus(response, 201, "Valid prediction");
        }
      }
      assert(accepted, "could not submit a prediction for an available over");
      assert(
        isRecord(accepted.body) && isRecord(accepted.body.prediction),
        "accepted response is missing prediction",
      );
      const duplicate = await apiRequest(`${matchPath}/predictions`, {
        method: "POST",
        token: tokenForChecks(),
        body: { ...accepted.target, bucket: "6-10" },
      });
      requireStatus(duplicate, 409, "Duplicate prediction");
      return `innings ${accepted.target.innings}, over ${accepted.target.over}`;
    },
  );

  await check("GET leaderboard returns a leaderboard array", async () => {
    const response = await apiRequest(`${matchPath}/leaderboard`);
    const body = requireObject(
      requireStatus(response, 200, "Leaderboard"),
      "Leaderboard",
    );
    assert(
      Array.isArray(body.leaderboard) && body.leaderboard.length > 0,
      "leaderboard is missing prediction data",
    );
  });

  await check("normal chat message is accepted", async () => {
    const response = await apiRequest(`${matchPath}/chat`, {
      method: "POST",
      token: tokenForChecks(),
      body: { text: `Smoke check ${randomUUID().slice(0, 8)}: great innings!` },
    });
    const body = requireObject(
      requireStatus(response, 201, "Normal chat message"),
      "Normal chat message",
    );
    assert(isRecord(body.message), "chat response is missing message");
  });

  await check("abusive chat message is rejected with 422", async () => {
    const response = await apiRequest(`${matchPath}/chat`, {
      method: "POST",
      token: tokenForChecks(),
      body: { text: "You are an idiot." },
    });
    requireStatus(response, 422, "Abusive chat message");
  });

  await check("six rapid chat messages trigger HTTP 429", async () => {
    const startedAt = [];
    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) => {
        startedAt.push(Date.now());
        return apiRequest(`${matchPath}/chat`, {
          method: "POST",
          token: tokenForChecks(),
          body: { text: `Smoke rate-limit check message ${index + 1}.` },
        });
      }),
    );
    assert(
      Math.max(...startedAt) - Math.min(...startedAt) < 10_000,
      "the six chat requests were not sent within 10 seconds",
    );
    assert(
      responses.every(
        (response) => response.status === 201 || response.status === 429,
      ),
      `unexpected chat status in rate-limit batch: ${responses.map((response) => response.status).join(", ")}`,
    );
    const limited = responses.filter((response) => response.status === 429);
    assert(
      limited.length > 0,
      "no request in the six-message batch returned 429",
    );
    return `${limited.length} of 6 requests rate-limited`;
  });

  await check("Ask top-scorer answer matches scorecard data", async () => {
    const beforeResponse = await apiRequest(`${matchPath}/scorecard`);
    const before = requireObject(
      requireStatus(beforeResponse, 200, "Pre-Ask scorecard"),
      "Pre-Ask scorecard",
    );
    const answerResponse = await apiRequest(`${matchPath}/ask`, {
      method: "POST",
      body: { question: "Who is the top scorer?" },
    });
    const answerBody = requireObject(
      requireStatus(answerResponse, 200, "Top-scorer question"),
      "Top-scorer question",
    );
    assert(
      typeof answerBody.answer === "string",
      "Ask response is missing answer",
    );
    const afterResponse = await apiRequest(`${matchPath}/scorecard`);
    const after = requireObject(
      requireStatus(afterResponse, 200, "Post-Ask scorecard"),
      "Post-Ask scorecard",
    );
    const scorecards = [before, after];
    const expectedAnswers = scorecards.flatMap((scorecard) => {
      const innings = scorecard.innings;
      const current = Array.isArray(innings) ? innings.at(-1) : undefined;
      if (!current || !Array.isArray(current.batters)) return [];
      const top = current.batters
        .slice()
        .sort((left, right) => right.runs - left.runs)[0];
      return top && typeof top.player === "string" && Number.isFinite(top.runs)
        ? [`${top.player} is the top scorer with ${top.runs} runs.`]
        : [];
    });
    assert(
      expectedAnswers.length > 0,
      "scorecard has no batter data to compare",
    );
    assert(
      expectedAnswers.includes(answerBody.answer),
      `answer does not match scorecard; received "${answerBody.answer}"`,
    );
    return answerBody.answer;
  });

  await check(
    "weather question is refused without numeric claims",
    async () => {
      const response = await apiRequest(`${matchPath}/ask`, {
        method: "POST",
        body: { question: "What is the weather?" },
      });
      const body = requireObject(
        requireStatus(response, 200, "Weather question"),
        "Weather question",
      );
      assert(typeof body.answer === "string", "Ask response is missing answer");
      assert(
        body.answer === "I can't answer that from this match's data.",
        `weather question was not refused: "${body.answer}"`,
      );
      assert(!/\d/.test(body.answer), "refusal contains a numeric claim");
    },
  );

  if (failures > 0) {
    console.error(`Smoke test failed: ${failures} check(s) failed.`);
    process.exitCode = 1;
  } else {
    console.log("Smoke test passed.");
  }
};

run().catch((error) => {
  console.error(
    `FAIL smoke runner — ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
